'use strict';

/*
 * templates.js
 * Rôle : modèles de post (titre, corps Markdown, bloc source) et leur rendu.
 * - Deux modèles fournis, "fr" et "en", en lecture seule (on les duplique
 *   pour les personnaliser) ; les modèles personnalisés sont en base :
 *   "feed-publisher:templates" (sorted set) + "feed-publisher:template:{tplid}".
 * - Deux modèles « Réponse » fournis (fr-reply, en-reply), pour une
 *   publication dans un sujet existant : le titre de l'article devient un
 *   vrai titre en haut du message.
 * - Rendu par simple substitution de texte : aucune expression, aucun code,
 *   aucune boucle. Seule logique : {si x}...{fin} (ou {if x}...{end}).
 * - Valeurs échappées pour le Markdown avant substitution : un titre ou un
 *   nom de source ne peut pas fabriquer un lien, une image ou du HTML.
 * - Variable inconnue laissée telle quelle (visible dans l'aperçu).
 * - {texte} suit le réglage de contenu du flux (article complet ou extrait),
 *   {contenu} donne toujours l'article complet, {extrait} toujours l'extrait.
 *   needs() dit lesquels un modèle utilise : le texte complet n'est cherché
 *   (flux, page) que s'il sert.
 * - {sources_origine}, {libelle_source}, {site}, {relais} (1.0.5) : sources
 *   citées à la fin de l'article, et flux qui relaie d'autres sites.
 * Ne fait pas : aucune publication ; l'aperçu HTML passe par le parseur
 * Markdown de NodeBB (filter:parse.raw).
 */

const keys = require('./keys');
const audit = require('./audit');
const ending = require('./ending');
const links = require('./links');
const sanitize = require('./sanitize');
const { keyError } = require('./errors');
const { core } = require('./nodebb');

/**
 * Source line of the built-in templates: the sources given by the article,
 * then the site itself; for a feed that relays other sites, the real site and
 * "via" the feed. Two lines: the links, then who and when.
 */
const SOURCE_FR = '---\n**{libelle_source} :** {si sources_origine}{sources_origine} - {fin}[{site}]({lien})  \n{si auteur}{auteur} - {fin}{date}{si relais} - via {relais}{fin}';
const SOURCE_EN = '---\n**{source_label}:** {if origins}{origins} - {end}[{site}]({link})  \n{if author}{author} - {end}{date}{if relay} - via {relay}{end}';

const BUILTIN = Object.freeze({
	fr: Object.freeze({
		id: 'fr',
		name: 'Modèle français (fourni)',
		lang: 'fr',
		title: '{titre}',
		body: '{si image}![]({image})\n\n{fin}{si texte}{texte}\n\n{fin}{bloc_source}',
		sourceBlock: SOURCE_FR,
		builtin: true,
	}),
	en: Object.freeze({
		id: 'en',
		name: 'English template (built in)',
		lang: 'en',
		title: '{title}',
		body: '{if image}![]({image})\n\n{end}{if text}{text}\n\n{end}{source_block}',
		sourceBlock: SOURCE_EN,
		builtin: true,
	}),
	'fr-reply': Object.freeze({
		id: 'fr-reply',
		name: 'Réponse dans un sujet existant (fourni)',
		lang: 'fr',
		title: '{titre}',
		body: '## {titre}\n\n{si image}![]({image})\n\n{fin}{si texte}{texte}\n\n{fin}{bloc_source}',
		sourceBlock: SOURCE_FR,
		builtin: true,
		reply: true,
	}),
	'en-reply': Object.freeze({
		id: 'en-reply',
		name: 'Reply in an existing topic (built in)',
		lang: 'en',
		title: '{title}',
		body: '## {title}\n\n{if image}![]({image})\n\n{end}{if text}{text}\n\n{end}{source_block}',
		sourceBlock: SOURCE_EN,
		builtin: true,
		reply: true,
	}),
});

/** French and English names of each variable. */
const VARIABLES = Object.freeze({
	titre: 'title', lien: 'link', source: 'source', domaine: 'domain', extrait: 'excerpt',
	texte: 'text', contenu: 'content',
	image: 'image', date: 'date', auteur: 'author', tags: 'tags', bloc_source: 'source_block',
	libelle_source: 'source_label', sources_origine: 'origins', site: 'site', relais: 'relay',
});
const ENGLISH = new Set(Object.values(VARIABLES));
const LIMITS = Object.freeze({ name: 60, title: 200, body: 10000, sourceBlock: 2000 });
const CONDITIONAL = /\{(?:si|if) (titre|title|lien|link|source|domaine|domain|extrait|excerpt|texte|text|contenu|content|image|auteur|author|tags|sources_origine|origins|site|relais|relay)\}([\s\S]*?)\{(?:fin|end)\}/g;
const USES_TEXT = /\{(?:(?:si|if) )?(?:texte|text)\}/;
const USES_ORIGINS = /\{(?:sources_origine|origins)\}/;
const USES_IMAGE = /\{image\}/;
const USES_RELAY = /\{(?:relais|relay)\}/;
const USES_BLOCK = /\{(?:bloc_source|source_block)\}/;
const USES_CONTENT = /\{(?:(?:si|if) )?(?:contenu|content)\}/;

/** Canonical (English) name of a variable, or null. */
function canonical(name) {
	if (ENGLISH.has(name)) {
		return name;
	}
	return VARIABLES[name] || null;
}

/** Escapes text so that Markdown shows it literally. */
function escapeMarkdown(text) {
	return String(text || '')
		.replace(/[\r\n]+/g, ' ')
		.replace(/([\\`*_{}[\]()#+!|<>~])/g, '\\$1')
		.replace(/^(\s*)([-=]{2,})/, '$1\\$2')
		.replace(/^(\s*\d+)\./, '$1\\.'); // a backslash before the digit would show
}

/** Makes a URL safe inside Markdown link parentheses. */
const escapeUrl = url => sanitize.encodeTarget(url || '');

function domainOf(link) {
	try {
		return new URL(link).hostname.replace(/^www\./, '');
	} catch (err) {
		return '';
	}
}

function formatDate(ms, lang) {
	if (!ms) {
		return '';
	}
	try {
		return new Intl.DateTimeFormat(lang === 'fr' ? 'fr-FR' : 'en-GB', { dateStyle: 'long' }).format(new Date(ms));
	} catch (err) {
		return new Date(ms).toISOString().slice(0, 10);
	}
}

/** Link to a source named by the article; an address used as a label becomes the name of its site. */
function originLink({ label, url }) {
	return `[${/^https?:/i.test(label) ? escapeMarkdown(domainOf(url)) : label}](${escapeUrl(url)})`;
}

/**
 * Values of an article, raw (for titles) and escaped (for Markdown bodies).
 * @param {object} article { title, link, excerpt, image, date, author, origins: {label, url}[] }
 * @param {object} context { source, tags: string[], lang, relay: {name, url}|null, namesRelay }
 */
function values(article, context) {
	const relay = context.relay || null;
	const origins = article.origins || [];
	const raw = {
		title: sanitize.stripControls(article.title || ''),
		link: links.cleanLink(article.link),
		source: sanitize.stripControls(context.source || ''),
		domain: domainOf(article.link),
		excerpt: article.excerpt || '',
		// Filled by the caller (content.js) only when the template uses them.
		text: article.text !== undefined ? article.text : (article.excerpt || ''),
		content: article.content !== undefined ? article.content : (article.excerpt || ''),
		image: article.image || '',
		date: formatDate(article.date, context.lang),
		// The name given by a relay is often the member who shared the link, not
		// the author: a template that names the relay does not show it.
		author: relay && context.namesRelay ? '' : sanitize.stripControls(article.author || ''),
		tags: (context.tags || []).join(', '),
		// The same word in both languages.
		source_label: origins.length ? 'Sources' : 'Source',
		origins: origins.map(({ url }) => domainOf(url)).join(' - '),
		site: relay ? domainOf(article.link) : sanitize.stripControls(context.source || ''),
		relay: relay ? sanitize.stripControls(relay.name) : '',
	};
	const md = {
		title: escapeMarkdown(raw.title),
		link: escapeUrl(raw.link),
		source: escapeMarkdown(raw.source),
		domain: escapeMarkdown(raw.domain),
		excerpt: raw.excerpt, // already safe Markdown (sanitize.toMarkdown)
		text: raw.text, // safe Markdown too (sanitize.toMarkdown / toFullMarkdown)
		content: raw.content,
		image: escapeUrl(raw.image),
		date: escapeMarkdown(raw.date),
		author: escapeMarkdown(raw.author),
		tags: escapeMarkdown(raw.tags),
		source_label: raw.source_label,
		// Labels come from the text of the article: safe Markdown already.
		origins: origins.map(originLink).join(' - '),
		site: escapeMarkdown(raw.site),
		relay: relay ? `[${escapeMarkdown(raw.relay)}](${escapeUrl(relay.url)})` : '',
	};
	return { raw, md };
}

/**
 * Substitutes the variables of a text.
 * @returns {{text: string, unknown: string[]}}
 */
function substitute(text, vals, extra = {}) {
	const unknown = new Set();
	const kept = String(text || '').replace(CONDITIONAL, (m, name, inner) => (vals[canonical(name)] ? inner : ''));
	// Leftover conditional markers (typo, unknown name) stay visible too. Looked
	// for in the template only: an article may hold thousands of them on purpose.
	(kept.match(/\{(?:si|if) [^{}]*\}|\{(?:fin|end)\}/g) || []).forEach(m => unknown.add(m));
	const out = kept.replace(/\{([a-z_]+)\}/g, (m, name) => {
		const key = canonical(name);
		if (key === 'source_block') {
			return Object.prototype.hasOwnProperty.call(extra, 'source_block') ? extra.source_block : m;
		}
		if (!key || !Object.prototype.hasOwnProperty.call(vals, key)) {
			unknown.add(m);
			return m;
		}
		return vals[key];
	});
	return { text: out, unknown: Array.from(unknown) };
}

const EXCERPT_NOTES = Object.freeze({
	fr: { excerpt: 'Extrait', read: 'Lire l\'article complet sur' },
	en: { excerpt: 'Excerpt', read: 'Read the full article on' },
});
const USES_LINK = /\{(?:lien|link)\}/;

/**
 * Adds "Extrait - Lire l'article complet sur site.fr" under a published
 * excerpt. A template that shows only {extrait}, with its own link to the
 * article in its body, is left as written.
 * @param {object} texts { text?, content? } as content.resolve gives them
 * @returns {{excerpt: string, text?: string, content?: string}}
 */
function withExcerptNote(template, article, texts) {
	const words = EXCERPT_NOTES[template.lang] || EXCERPT_NOTES.en;
	const domain = domainOf(article.link);
	const read = domain ? ` - [${words.read} ${escapeMarkdown(domain)}](${escapeUrl(article.link)})` : '';
	const note = text => (text ? `${text}\n\n_**${words.excerpt}**${read}_` : text);
	const wants = needs(template);
	const out = { excerpt: article.excerpt || '' };
	if (!wants.text && !wants.content && !USES_LINK.test(template.body || '')) {
		out.excerpt = note(out.excerpt);
	}
	['text', 'content'].forEach((key) => {
		if (texts[key] !== undefined) {
			out[key] = note(texts[key]);
		}
	});
	return out;
}

/** Text that ends up in a post: the source block counts only when the body shows it. */
const shownBy = template => `${template.body || ''}\n${USES_BLOCK.test(template.body || '') ? template.sourceBlock || '' : ''}`;

/**
 * Tidies the end of the texts (ending.js) and says who relays the article.
 * @param {object} template
 * @param {object} article link, relay, excerpt
 * @param {object|null} feed
 * @param {{text?: string, content?: string}} texts as content.resolve gives them
 * @returns {{texts: {text?, content?, excerpt, origins}, relay: object|null}}
 */
function finish(template, article, feed, texts) {
	const { text, content, caption } = texts;
	const all = { text, content, caption, excerpt: article.excerpt || '' };
	return {
		texts: ending.tidyAll(all, article, feed, USES_ORIGINS.test(shownBy(template))),
		relay: links.relayOf(article, feed),
	};
}

/** Puts the caption of the lead image under it, where the template shows it. */
function withCaption(body, image, caption) {
	const mark = image && caption ? `](${image})` : '';
	const at = mark ? body.indexOf(mark) : -1;
	const end = at + mark.length;
	return at >= 0 && (body[end] === '\n' || end === body.length) ? `${body.slice(0, end)}\n${caption}${body.slice(end)}` : body;
}

/** Which texts a template needs: {texte}/{text} and {contenu}/{content}. */
function needs(template) {
	const all = `${template.title || ''}\n${template.body || ''}\n${template.sourceBlock || ''}`;
	return { text: USES_TEXT.test(all), content: USES_CONTENT.test(all) };
}

/**
 * Renders a template for an article.
 * @returns {{title: string, content: string, unknown: string[]}}
 */
function render(template, article, context) {
	const placed = !!article.image && USES_IMAGE.test(shownBy(template));
	if (article.caption && !placed) {
		// No image to go under: these words stay where they were, at the top of the text.
		article = { ...article };
		['text', 'content'].filter(key => article[key]).forEach((key) => {
			article[key] = `${article.caption}\n\n${article[key]}`;
		});
	}
	const namesRelay = USES_RELAY.test(shownBy(template));
	const { raw, md } = values(article, { ...context, lang: template.lang, namesRelay });
	const source = substitute(template.sourceBlock, md);
	if (!md.date) {
		// An article without a date leaves its separators alone: "Alice - ", " - via X".
		source.text = source.text.replace(/(?: - ){2,}/g, ' - ').replace(/^ - (?=via )/gm, '').replace(/ - $/gm, '');
	}
	const body = substitute(template.body, md, { source_block: source.text });
	const title = substitute(template.title || '{title}', raw);
	return {
		title: title.text.replace(/\s+/g, ' ').trim(),
		content: withCaption(body.text, md.image, article.caption).replace(/\n{3,}/g, '\n\n').trim(),
		unknown: Array.from(new Set([...title.unknown, ...body.unknown, ...source.unknown])),
	};
}

/* ---------- storage ---------- */

function fromStore(tplid, data) {
	if (!data) {
		return null;
	}
	return {
		id: String(tplid),
		name: data.name || '',
		lang: data.lang === 'en' ? 'en' : 'fr',
		title: data.title || '',
		body: data.body || '',
		sourceBlock: data.sourceBlock || '',
		builtin: false,
		updatedAt: parseInt(data.updatedAt, 10) || 0,
	};
}

/** Every template, built-in ones first. */
async function list() {
	const ids = await core.db.getSortedSetRange(keys.templates(), 0, -1);
	const custom = ids.length ? await core.db.getObjects(ids.map(id => keys.template(id))) : [];
	return Object.values(BUILTIN).concat(custom.map((data, i) => fromStore(ids[i], data)).filter(Boolean));
}

async function get(id) {
	const sid = String(id || '');
	if (Object.prototype.hasOwnProperty.call(BUILTIN, sid)) {
		return BUILTIN[sid];
	}
	if (!/^\d+$/.test(sid)) {
		return null;
	}
	return fromStore(sid, await core.db.getObject(keys.template(sid)));
}

/** Template used when nothing else is chosen: setting, else forum language. */
function defaultId(conf) {
	if (conf.defaultTemplate) {
		return String(conf.defaultTemplate);
	}
	const lang = String(core.meta.config.defaultLang || 'en-GB');
	return lang.startsWith('fr') ? 'fr' : 'en';
}

/**
 * The template of a feed, falling back to the default, then to a built-in
 * one. For a reply (feed.asReply, see targets.shape): the feed's reply
 * template, else the built-in one in the language of its usual template.
 */
async function forFeed(feed, conf) {
	const reply = feed && feed.asReply && feed.replyTemplateId ? await get(feed.replyTemplateId) : null;
	if (reply) {
		return reply;
	}
	const usual = (feed && feed.templateId && await get(feed.templateId)) ||
		(await get(defaultId(conf))) ||
		BUILTIN[defaultId({})];
	return feed && feed.asReply ? BUILTIN[`${usual.lang}-reply`] : usual;
}

function validate(input) {
	const data = input && typeof input === 'object' ? input : {};
	const out = {
		name: sanitize.stripControls(String(data.name || '')).trim(),
		lang: data.lang === 'en' ? 'en' : 'fr',
		title: sanitize.stripControls(String(data.title || '')).replace(/[\r\n]+/g, ' ').trim(),
		body: String(data.body || '').replace(/\r\n/g, '\n'),
		sourceBlock: String(data.sourceBlock || '').replace(/\r\n/g, '\n'),
	};
	const errors = [];
	Object.entries(LIMITS).forEach(([key, max]) => {
		if (out[key].length > max) {
			errors.push(key);
		}
	});
	if (!out.name) {
		errors.push('name');
	}
	if (!out.title) {
		errors.push('title');
	}
	if (errors.length) {
		throw keyError('error.invalid-template', errors.join(' '));
	}
	return out;
}

async function create(input, uid, { silent = false } = {}) {
	const values_ = validate(input);
	const tplid = await core.db.incrObjectField(keys.counters(), 'tplid');
	const now = Date.now();
	await core.db.setObject(keys.template(tplid), { ...values_, createdAt: now, updatedAt: now, createdBy: uid || 0 });
	await core.db.sortedSetAdd(keys.templates(), now, tplid);
	if (!silent) {
		await audit.add({ uid, type: 'template', action: 'create', data: { tplid, name: values_.name } });
	}
	return get(tplid);
}

async function update(id, input, uid, { silent = false } = {}) {
	const current = await get(id);
	if (!current || current.builtin) {
		throw keyError(current ? 'error.template-builtin' : 'error.template-not-found');
	}
	const values_ = validate(input);
	await core.db.setObject(keys.template(id), { ...values_, updatedAt: Date.now() });
	if (!silent) {
		await audit.add({ uid, type: 'template', action: 'update', data: { tplid: id, name: values_.name } });
	}
	return get(id);
}

/** Feeds that use each custom template: { tplid: [feed names] }. */
async function usage() {
	const fids = await core.db.getSortedSetRange(keys.feeds(), 0, -1);
	if (!fids.length) {
		return {};
	}
	const data = await core.db.getObjectsFields(fids.map(fid => keys.feed(fid)), ['templateId', 'replyTemplateId', 'name']);
	const out = {};
	data.forEach((feed, i) => {
		const used = new Set([feed && feed.templateId, feed && feed.replyTemplateId].filter(Boolean).map(String));
		for (const tplid of used) {
			(out[tplid] = out[tplid] || []).push({ fid: parseInt(fids[i], 10), name: String(feed.name || '') });
		}
	});
	return out;
}

/** Deletes a custom template; the feeds that used it go back to the default ones. */
async function remove(id, uid) {
	const current = await get(id);
	if (!current || current.builtin) {
		throw keyError(current ? 'error.template-builtin' : 'error.template-not-found');
	}
	const users = (await usage())[String(current.id)] || [];
	for (const { fid } of users) {
		// eslint-disable-next-line no-await-in-loop
		const used = await core.db.getObjectFields(keys.feed(fid), ['templateId', 'replyTemplateId']);
		const cleared = Object.keys(used).filter(field => String(used[field]) === String(current.id)).map(field => [field, '']);
		// eslint-disable-next-line no-await-in-loop
		await core.db.setObject(keys.feed(fid), Object.fromEntries(cleared));
	}
	await core.db.sortedSetRemove(keys.templates(), id);
	await core.db.delete(keys.template(id));
	await audit.add({ uid, type: 'template', action: 'delete', data: { tplid: id, name: current.name, feeds: users.length } });
	return { id: String(id), feeds: users.map(feed => feed.name) };
}

/**
 * Renders a template on an article and parses it with NodeBB's Markdown.
 * @returns {Promise<{title, content, html, unknown}>}
 */
async function preview(template, article, context) {
	const result = render(template, article, context);
	const html = await core.plugins.hooks.fire('filter:parse.raw', result.content);
	return { ...result, html: typeof html === 'string' ? html : '' };
}

/** Sample article used when no real one is available. */
const SAMPLE = Object.freeze({
	title: 'Exemple : un [titre] avec *des* caractères <spéciaux>',
	link: 'https://example.com/article?id=1',
	excerpt: 'Premier paragraphe de l\'extrait, avec du **gras** et un [lien](https://example.com/).',
	content: 'Premier paragraphe de l\'article, avec du **gras** et un [lien](https://example.com/).\n\n### Un intertitre\n\nSecond paragraphe : l\'article complet continue ici.',
	image: 'https://example.com/image.jpg',
	date: Date.UTC(2026, 11, 3, 9, 30),
	author: 'Alice',
});

module.exports = {
	validate,
	BUILTIN,
	SAMPLE,
	LIMITS,
	render,
	needs,
	finish,
	withExcerptNote,
	preview,
	list,
	usage,
	get,
	forFeed,
	defaultId,
	create,
	update,
	remove,
	escapeMarkdown,
	escapeUrl,
	// exported for tests
	_escapeMarkdown: escapeMarkdown,
	_substitute: substitute,
};
