'use strict';

/*
 * publisher.js
 * Rôle : décisions sur les articles et création des sujets.
 * - Publier : verrou, contrôles (pause, mode test, catégorie, bot, droits,
 *   plafonds), rendu du modèle, tags selon les règles du forum, puis
 *   api.topics.create() au nom du bot : le sujet passe par tous les contrôles
 *   et effets d'un sujet normal (modération, notifications, fédération...).
 * - Planifier, goutte à goutte, ignorer, mettre de côté, remettre en file,
 *   composer pré-rempli, rattrapage, actions en masse.
 * - Boucle (process runJobs) : publie les articles planifiés arrivés à
 *   échéance, dans la limite du plafond par heure.
 * - Article trop long pour un message : premier message puis réponses
 *   numérotées (2/3) du bot dans le même sujet (split.js) ; si le sujet part en
 *   modération, les suites sont publiées quand il est accepté.
 * - Sujet existant (targets.js) : l'article devient une réponse du bot, avec
 *   les mêmes protections qu'un sujet. Trop long pour un message : extrait,
 *   ou plusieurs réponses ; la personne est interrogée avant toute décision.
 *   Réponse purgée : sa fiche et son image partent, le sujet reste.
 * - Hooks NodeBB : délai entre posts levé pour le bot pendant NOS
 *   publications seulement, file de modération forcée (option), date de
 *   l'article, sujet accepté en modération, sujet créé via le composer,
 *   sujets purgés.
 * - Sécurité : NodeBB recopie tout le corps d'une requête dans les données
 *   du sujet, donc n'importe qui peut y glisser "_feedPublisher". Le marqueur
 *   ne porte qu'un jeton aléatoire, reconnu seulement s'il est en cours dans
 *   CE process (Map pending) ou, au retour de la file de modération, égal à
 *   celui enregistré sur la fiche. Tout marqueur inconnu est retiré.
 * - Composer du forum : brouillon à usage unique, nommé par l'empreinte
 *   SHA-256 d'un jeton aléatoire, lié au compte, valable 10 minutes.
 * - Fenêtre « Éditer » de l'ACP : titre et texte écrits à la main, qui
 *   remplacent le modèle (gardés avec le texte de l'article, content.js).
 * - Une news n'est jamais une question : le marquage du plugin Q&A
 *   (catégorie en mode question) est retiré des sujets du plugin.
 * - Filet anti-doublon (duplicates.js) : à la main, un sujet semblable sur
 *   le forum est signalé et la publication attend une confirmation ;
 *   en automatique (planifiée, goutte à goutte), l'article passe en échec
 *   « Doublon probable » avec le lien du sujet existant.
 * - Image hébergée : téléchargée et enregistrée (hosting.js) au dernier
 *   moment, une fois tous les contrôles passés ; supprimée si le sujet
 *   n'est pas créé ou est refusé en modération.
 * Ne fait pas : aucun téléchargement (feeds.js, content.js, images.js,
 * hosting.js).
 * Attention : un sujet ou une réponse n'est créé qu'ici, dans publishStored()
 * (et postReplies() pour les suites).
 */

const crypto = require('node:crypto');

const keys = require('./keys');
const settings = require('./settings');
const state = require('./state');
const audit = require('./audit');
const items = require('./items');
const bots = require('./bots');
const tags = require('./tags');
const templates = require('./templates');
const content = require('./content');
const duplicates = require('./duplicates');
const images = require('./images');
const targets = require('./targets');
const hosting = require('./hosting');
const { split } = require('./split');
const { decodeBasicEntities } = require('./sanitize');
const { NAMESPACE } = require('./constants');
const { keyError } = require('./errors');
const { core, log } = require('./nodebb');

const feeds = () => require('./feeds');

// Long enough for a page download and a long article posted in several replies.
const LOCK_TTL_SEC = 300;
const HOUR = 60 * 60 * 1000;
const MAX_BULK = 500;
const COMPOSE_TTL_SEC = 2 * 60 * 60;
const DRAFT_TTL_SEC = 10 * 60;
const MARKER = '_feedPublisher';
const COMPOSE_MARKER = '_feedPublisherCompose';
const TOKEN = /^[0-9a-f]{48}$/;
const TITLE_MAX = 255;
/** NodeBB refuses JSON bodies over 1 MB by default: a hand-written text stays below. */
const CUSTOM_BODY_MAX = 900 * 1024;
// Control characters other than tab and line feed (kept out of hand-written text).
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
/** Bots publishing right now through this process (uid -> count). */
const publishing = new Map();
/** Topic and reply creations running in this process: nonce -> { iid, timestamp, forceQueue }. */
const pending = new Map();

function token() {
	return crypto.randomBytes(24).toString('hex');
}

function sha256(text) {
	return crypto.createHash('sha256').update(String(text)).digest('hex');
}

/** Constant-time comparison of two hex strings. */
function sameSecret(a, b) {
	const x = Buffer.from(String(a || ''), 'utf8');
	const y = Buffer.from(String(b || ''), 'utf8');
	return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** The plugin's marker of a topic or post payload, when it is well formed. */
function markerOf(data) {
	const m = data && data[MARKER];
	return m && typeof m === 'object' && typeof m.n === 'string' && TOKEN.test(m.n) &&
		Number.isSafeInteger(m.iid) && m.iid > 0 ? m : null;
}

/**
 * Item whose moderation token matches a marker coming back from the queue.
 * The record keeps only the SHA-256 of the token (it is shown in the ACP).
 */
async function queuedItemOf(marker) {
	const item = await items.getStored(marker.iid);
	return item && item.status === 'moderation' && sameSecret(item.queueNonce, sha256(marker.n)) ? item : null;
}

/** Runs a creation with the bot's post delays lifted and its marker registered. */
async function asBot(botUid, entry, create) {
	const n = token();
	pending.set(n, entry);
	publishing.set(botUid, (publishing.get(botUid) || 0) + 1);
	try {
		return await create({ n, iid: entry.iid });
	} finally {
		pending.delete(n);
		const left = (publishing.get(botUid) || 1) - 1;
		if (left > 0) {
			publishing.set(botUid, left);
		} else {
			publishing.delete(botUid);
		}
	}
}

function isAdminLevel(actor) {
	return actor.level === 'admin' || actor.level === 'system';
}

function dayKey(now = new Date()) {
	return `${now.getUTCFullYear()}${String(now.getUTCMonth() + 1).padStart(2, '0')}${String(now.getUTCDate()).padStart(2, '0')}`;
}

/* ---------- limits ---------- */

/** Daily cap of a non-admin person: throws when `count` more would exceed it. */
async function checkDailyCap(actor, count, conf) {
	if (isAdminLevel(actor) || !actor.uid) {
		return;
	}
	const used = parseInt(await core.db.getObjectField(keys.daily(actor.uid, dayKey()), 'n'), 10) || 0;
	if (used + count > conf.dailyCapPerUser) {
		throw keyError('error.daily-cap', conf.dailyCapPerUser, Math.max(0, conf.dailyCapPerUser - used));
	}
}

async function countDaily(actor, count) {
	if (isAdminLevel(actor) || !actor.uid) {
		return;
	}
	const key = keys.daily(actor.uid, dayKey());
	await core.db.incrObjectFieldBy(key, 'n', count);
	await core.db.expire(key, 2 * 24 * 60 * 60);
}

async function publishedLastHour() {
	return core.db.sortedSetCount(keys.itemsByStatus('published'), Date.now() - HOUR, '+inf');
}

/* ---------- preparation ---------- */

/** Category, bot and tags asked for an item (card, then item, then feed), unchecked. */
function wantedTarget(item, feed, overrides = {}) {
	const cid = parseInt(overrides.cid, 10) || item.cid || (feed && feed.cid) || 0;
	const botUid = parseInt(overrides.botUid, 10) || item.botUid || (feed && feed.botUid) || 0;
	let wanted = overrides.tags !== undefined ? overrides.tags : (item.tags || (feed && feed.tags) || '');
	if (feed && feed.categoriesAsTags && overrides.tags === undefined && !item.tags) {
		wanted = tags.split(wanted).concat(item.categories || []);
	}
	return { cid, botUid, wanted };
}

/** A destination is chosen (its rights are checked at publication). */
function checkPlace(place) {
	if (place.kind === 'ask') {
		throw keyError('error.no-target');
	}
	if (place.kind === 'topic' && !place.tid) {
		throw keyError('error.no-topic');
	}
}

/**
 * Before a decision: a card without destination is refused at once (nothing
 * stored), rather than recorded as a failure.
 */
async function checkChosen(key, overrides) {
	const item = { ...await items.get(key), ...cardFields(overrides) };
	const feed = item.fid ? await feeds().getRaw(item.fid) : null;
	checkFixed(feed, overrides);
	checkPlace(targets.wanted(item, feed));
}

/** A feed with a fixed topic: another destination (old card, other tool) is refused, never ignored. */
function checkFixed(feed, overrides) {
	if (targets.leavesFixedTopic(feed, overrides)) {
		throw keyError('error.target-fixed');
	}
}

/** The bot that publishes, checked for this person's level. */
async function resolveBot(asked, actor) {
	const botUid = asked || await bots.defaultUid();
	const problem = await bots.problemFor(botUid, actor.level);
	if (problem) {
		throw keyError(`error.${problem}`);
	}
	return botUid;
}

/** Target category (or existing topic), bot and tags of an item, with every check. */
async function resolveTarget(item, feed, actor, overrides = {}) {
	const asked = wantedTarget(item, feed, overrides);
	const { cid, wanted } = asked;
	const place = targets.wanted(item, feed, overrides);
	checkFixed(feed, overrides);
	checkPlace(place);
	if (place.kind === 'topic') {
		const settingsNow = await settings.get();
		const bot = await resolveBot(asked.botUid, actor);
		const person = {
			uid: actor.level === 'system' ? 0 : actor.uid,
			checkReply: settingsNow.enforceCategoryRights && !isAdminLevel(actor),
		};
		const topic = await targets.check(place.tid, person, bot);
		return { cid: topic.cid, tid: topic.tid, topic, botUid: bot, wanted: '', conf: settingsNow };
	}
	if (!cid) {
		throw keyError('error.no-category');
	}
	if (!(await core.categories.exists(cid))) {
		throw keyError('error.category-missing');
	}
	const conf = await settings.get();
	if (conf.enforceCategoryRights && !isAdminLevel(actor) && actor.uid &&
		!(await core.privileges.categories.can('topics:create', cid, actor.uid))) {
		throw keyError('error.category-rights');
	}
	const botUid = await resolveBot(asked.botUid, actor);
	return { cid, tid: 0, topic: null, botUid, wanted, conf };
}

/** Cuts a title to the forum limits. */
function fitTitle(title, conf) {
	const max = parseInt(core.meta.config.maximumTitleLength, 10) || 255;
	const min = parseInt(core.meta.config.minimumTitleLength, 10) || 3;
	// Settings are saved trimmed: the spaces around the title are added here.
	let out = [conf.titlePrefix, title, conf.titleSuffix].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
	if (Array.from(out).length > max) {
		out = `${Array.from(out).slice(0, max - 1).join('').trimEnd()}…`;
	}
	if (Array.from(out).length < min) {
		throw keyError('error.title-too-short', min);
	}
	return out;
}

/**
 * Title and text from the template, or the hand-written ones. No check:
 * what the editor opens with, and the base of every publication.
 */
async function writeText(item, feed, conf, tagList, custom = {}, image = '') {
	const template = await templates.forFeed(feed, conf);
	// {image} shows the checked image only; the article's own copy of the
	// image is still removed from the text (content.js uses item.image).
	const shown = { ...item, image };
	if (feed && feed.asReply && custom.title) {
		shown.title = custom.title; // the title of a reply is in its text
	}
	const context = { source: (feed && feed.name) || '', tags: tagList };
	let texts;
	let rendered;
	if (custom.body) {
		// Written by hand: the template gives the title only (no text looked for).
		texts = { source: 'custom' };
		rendered = { ...templates.render(template, { ...shown, text: '', content: '' }, context), content: custom.body, unknown: [] };
	} else {
		const wants = templates.needs(template);
		if (feed && feed.excerptOnly) {
			texts = { source: 'excerpt', text: item.excerpt || '', content: item.excerpt || '' };
		} else {
			texts = wants.text || wants.content ?
				await content.resolve(item, feed, conf, wants) :
				{ source: 'excerpt' };
		}
		const finished = templates.finish(template, item, feed, texts);
		texts = { ...texts, ...finished.texts };
		context.relay = finished.relay;
		if (texts.source === 'excerpt') {
			// An excerpt says it is one, and links to the whole article.
			Object.assign(texts, templates.withExcerptNote(template, { ...item, excerpt: texts.excerpt }, texts));
		}
		const { text, content: whole, excerpt, origins, caption } = texts;
		rendered = templates.render(template, { ...shown, text, content: whole, excerpt, origins, caption }, context);
	}
	if (custom.title) {
		rendered.title = custom.title;
	}
	return { template, texts, rendered };
}

/** Matches the Markdown images of one address: ![alt](address "title"). Every part is bounded: never slow. */
function imagePattern(url, after = '') {
	const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	return new RegExp(`(!\\[[^\\]\\n]{0,500}\\]\\()<?${escaped}>?((?:\\s{1,9}"[^"\\n]{0,500}")?\\))${after}`, 'g');
}

/**
 * Both forms of an address found in a text: as it is, and as a template
 * writes it (( ) < > and spaces encoded).
 */
function addressForms(url) {
	return url ? Array.from(new Set([url, templates.escapeUrl(url)])) : [];
}

/**
 * Removes the Markdown images of one address from a hand-written text
 * (the article's image when it will not be shown: failing, or "sans image").
 */
function withoutImage(body, url) {
	return addressForms(url)
		.reduce((text, form) => text.replace(imagePattern(form, '[ \\t]*\\n?'), ''), body)
		.replace(/^\n+/, '');
}

/** Same images, shown from another address (the hosted copy). */
function swapImage(body, from, to) {
	return addressForms(from)
		.reduce((text, form) => text.replace(imagePattern(form), (m, start, end) => `${start}${to}${end}`), body);
}

/** Does the text show the image of this address? */
function showsImage(body, url) {
	return addressForms(url).some(form => imagePattern(form).test(body));
}

/** Longest title repeated on the messages of a long article. */
const PART_TITLE_MAX = 150;

/**
 * Title repeated on the next messages of a long article, as Markdown. In an
 * existing topic: the one the reply starts with (maybe written by hand), else
 * the article's, because other articles and members post there. In its own
 * topic: none, the title of the topic says it; the number is enough.
 */
function partTitle(body, title, isReply) {
	if (!isReply) {
		return '';
	}
	const heading = /^#{1,6} ([^\n]*\S)/.exec(body);
	if (heading && heading[1].length <= PART_TITLE_MAX) {
		return heading[1];
	}
	const chars = Array.from(String(title || ''));
	return templates.escapeMarkdown(chars.length > PART_TITLE_MAX ? `${chars.slice(0, PART_TITLE_MAX - 1).join('')}…` : chars.join(''));
}

const postMax = () => parseInt(core.meta.config.maximumPostLength, 10) || 32767;

/**
 * NodeBB's longest message is set so low that even a cut article does not
 * fit (number and "continued" mention included): said before publishing.
 */
function checkPostLimit(rendered) {
	const max = postMax();
	if (rendered.parts.some(part => part.length > max)) {
		throw keyError('error.post-limit-too-low', max);
	}
	return rendered;
}

/**
 * Renders title and content for an item. The full text is looked for only
 * when the template uses {texte} or {contenu}; nothing is ever cut: a post
 * longer than the forum allows is split into the first post and replies.
 */
async function render(item, feed, prepared, custom = {}) {
	const { conf, tags: tagList, image } = prepared;
	// A text written in the editor may hold the article's image: it goes when
	// the image is not shown (failing, or "sans image" chosen), and points to
	// the forum's copy once the image is hosted.
	let own = custom;
	if (custom.body && item.image && image.url !== item.image) {
		own = {
			...custom,
			body: image.hosted ? swapImage(custom.body, item.image, image.url) : withoutImage(custom.body, item.image),
		};
	}
	const { template, texts, rendered } = await writeText(item, feed, conf, tagList, own, image.url);
	const hooked = await core.plugins.hooks.fire('filter:feed-publisher.post.render', { title: rendered.title, content: rendered.content, item, feed });
	const body = String(hooked.content || '');
	const min = parseInt(core.meta.config.minimumPostLength, 10) || 0;
	if (body.trim().length < min) {
		throw keyError('error.content-too-short', min);
	}
	const title = hooked.title || item.title;
	const isReply = !!(feed && feed.asReply);
	return {
		// A reply keeps the title of its topic: this one is only shown on the card.
		title: isReply ? String(title || '').slice(0, TITLE_MAX) : fitTitle(title, prepared.conf),
		content: body,
		parts: split(body, postMax(), template.lang, { title: partTitle(body, title, isReply), heading: isReply }),
		contentSource: texts.source,
		contentNote: texts.pageError || '',
		unknown: rendered.unknown,
		templateId: template.id,
	};
}

/**
 * Title and text typed in the ACP editor. undefined = not sent (unchanged),
 * '' = back to the template. Throws when the text is too large.
 */
function textFields(overrides, conf) {
	const out = {};
	if (overrides.customTitle !== undefined) {
		out.title = String(overrides.customTitle || '').replace(CONTROLS, '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX);
	}
	if (overrides.customBody !== undefined) {
		const body = String(overrides.customBody || '').replace(/\r\n?/g, '\n').replace(CONTROLS, '');
		const max = Math.min(conf.contentMaxKb * 1024, CUSTOM_BODY_MAX);
		const bytes = Buffer.byteLength(body, 'utf8');
		if (bytes > max) {
			throw keyError('error.content-too-large', Math.ceil(bytes / 1024), Math.floor(max / 1024));
		}
		out.body = body.trim() ? body : '';
	}
	return out;
}

/** Hand-written title and text of an item: sent now, else stored, else none. */
async function customOf(item, overrides, conf) {
	const sent = textFields(overrides, conf);
	const kept = item.iid && item.custom === '1' ? await content.loadCustom(item.iid) : null;
	return {
		title: sent.title !== undefined ? sent.title : ((kept && kept.title) || ''),
		body: sent.body !== undefined ? sent.body : ((kept && kept.body) || ''),
	};
}

/**
 * Hand-written text used as a reply: a text written for a new topic has its
 * title apart, which goes on top of the message.
 */
function asReplyText(custom) {
	if (!custom.title || !custom.body) {
		return custom;
	}
	const heading = `## ${templates.escapeMarkdown(custom.title)}`;
	return { title: custom.title, body: custom.body.startsWith(heading) ? custom.body : `${heading}\n\n${custom.body}` };
}

/** The feed of an item, as seen from its destination (see targets.shape). */
async function feedOf(item, conf, overrides = {}) {
	return targets.shape(item, item.fid ? await feeds().getRaw(item.fid) : null, conf, overrides);
}

/** Stores the hand-written title and text sent with a decision on a stored item. */
async function applyText(item, overrides, conf) {
	if (overrides.customTitle === undefined && overrides.customBody === undefined) {
		return item;
	}
	if (['published', 'moderation'].includes(item.status)) {
		throw keyError('error.already-published');
	}
	const custom = await customOf(item, overrides, conf);
	await content.saveCustom(item.iid, custom);
	const flag = custom.title || custom.body ? '1' : '';
	await core.db.setObjectField(keys.item(item.iid), 'custom', flag);
	return { ...item, custom: flag };
}

/**
 * The article with its lead image: the feed's, else the page's own image
 * (og:image) when the template uses the full text and the page is read for
 * it anyway (content.pageImage). For a text written by hand, only when that
 * text shows the image of the page (no page is read for a text without image).
 */
async function withLeadImage(item, feed, conf, custom = {}) {
	if (item.image || (custom.body && !/!\[/.test(custom.body))) {
		return item;
	}
	const wants = templates.needs(await templates.forFeed(feed, conf));
	if (!wants.text && !wants.content) {
		return item;
	}
	const image = await content.pageImage(item, feed, conf);
	return image && (!custom.body || showsImage(custom.body, image)) ? { ...item, image } : item;
}

/**
 * Everything a publication would send, without sending it (preview, test
 * mode, composer). Throws the same errors as a real publication.
 * policy: who publishes, for the image (see images.resolve): "person"
 * (default), "preview" or "unattended".
 */
async function prepare(item, actor, overrides = {}, policy = 'person') {
	const conf = await settings.get();
	const feed = await feedOf(item, conf, overrides);
	const target = await resolveTarget(item, feed, actor, overrides);
	const tagResult = target.tid ? { tags: [], removed: [], missing: 0 } :
		await tags.prepare(target.wanted, target.cid, target.botUid);
	if (tagResult.missing) {
		throw keyError('error.not-enough-tags', tagResult.missing);
	}
	const written = await customOf(item, overrides, target.conf);
	const custom = target.tid ? asReplyText(written) : written;
	const article = await withLeadImage(item, feed, target.conf, custom);
	const image = { ...await images.resolve(article, feed, target.conf, policy), fromPage: article !== item };
	const prepared = { ...target, tags: tagResult.tags, removedTags: tagResult.removed, image };
	const base = { ...prepared, custom: !!(custom.title || custom.body), article, customText: custom, long: null };
	const rendered = await render(article, feed, prepared, custom);
	if (!target.tid || rendered.parts.length < 2) {
		return { feed, ...base, ...checkPostLimit(rendered) };
	}
	// A reply longer than one message: every part, or the excerpt instead.
	const rule = targets.longRule(item, feed, target.conf, overrides);
	const canExcerpt = !custom.body && rendered.contentSource !== 'excerpt';
	// Asked: a text written by hand is never replaced, a person says yes to several replies.
	const answered = !!targets.cardFields({ ...item, ...overrides }).longChoice;
	const asks = !answered && rule !== 'parts' && (canExcerpt ? rule === 'ask' : !!custom.body);
	const long = { parts: rendered.parts.length, asks, canExcerpt, used: 'parts' };
	if (!canExcerpt || rule === 'parts' || (asks && policy === 'preview')) {
		return { feed, ...base, ...checkPostLimit(rendered), long };
	}
	const short = targets.excerptOnly(feed);
	return { feed: short, ...base, ...checkPostLimit(await render(article, short, prepared, custom)), long: { ...long, used: 'excerpt' } };
}

/** The same publication with another image (hosted copy, fallback, none): nothing is looked for again. */
async function withImage(post, image) {
	const next = { ...post, image: { ...image, fromPage: post.image.fromPage } };
	return { ...next, ...await render(post.article, post.feed, next, post.customText) };
}

/**
 * Hosts the image of a prepared post when it must be, for the account that
 * publishes it. No file when the post does not show the image (template or
 * text without it).
 * @returns {Promise<{post: object, file: string}>} file: name in the registry
 *   ('' when nothing was hosted). Throws a HostError.
 */
async function hostImage(post, uid) {
	if (!post.image.host || !showsImage(post.content, post.image.url)) {
		return { post, file: '' };
	}
	const { name, url } = await hosting.store(post.image.url, uid);
	try {
		return { post: await withImage(post, { ...post.image, url, hosted: true }), file: name };
	} catch (err) {
		await hosting.release(name);
		throw err;
	}
}

/**
 * hostImage() inside a publication: when the hosting fails, a person gets
 * the reason (the article goes to "En échec"); with nobody there, the
 * setting "Quand l'image ne peut pas s'afficher" applies.
 */
async function hostForPublication(post, policy) {
	try {
		return await hostImage(post, post.botUid);
	} catch (err) {
		if (!(err instanceof hosting.HostError)) {
			throw err;
		}
		log.warn(`image ${post.image.url.slice(0, 200)}: ${err.message}`);
		if (policy === 'person') {
			throw keyError(`error.image-host-${err.state}`);
		}
		const spare = await images.withoutPerson(err.state, post.image.mode, post.feed, post.conf, post.image.url);
		return { post: await withImage(post, spare), file: '' };
	}
}

/** What the record says of an image left out against the feed's setting ('' when all is well). */
function imageNote(image) {
	if (image.insteadOfHosting) {
		return `remote-${image.insteadOfHosting}`; // published from its site, hosting was stopped
	}
	return image.fallback || !['ok', 'off', 'none'].includes(image.state) ? image.state : '';
}

/* ---------- publication ---------- */

async function lock(iid) {
	const key = keys.lock(iid);
	const n = await core.db.incrObjectField(key, 'n');
	await core.db.expire(key, LOCK_TTL_SEC);
	if (n > 1) {
		throw keyError('error.publish-running');
	}
	return () => core.db.delete(key);
}

async function bumpStats(fid, field) {
	if (fid && await core.db.isSortedSetMember(keys.feeds(), fid)) {
		await core.db.incrObjectFieldBy(keys.stats(fid), field, 1);
	}
}

/** Topic fields and lists of the Question and Answer plugin (nodebb-plugin-question-and-answer). */
const QUESTION_FIELDS = ['isQuestion', 'isSolved', 'solvedPid'];
const QUESTION_LISTS = ['topics:unsolved', 'topics:solved'];

/**
 * A news is never a question. The Q&A plugin marks every new topic of a
 * category in question mode while it is created (it cannot be asked not
 * to): those fields and list entries are taken back from the plugin's
 * topics only. Nothing happens without Q&A. Never blocks a publication.
 */
async function notAQuestion(tid) {
	try {
		const fields = await core.topics.getTopicFields(tid, QUESTION_FIELDS);
		if (!fields || !QUESTION_FIELDS.some(f => parseInt(fields[f], 10) > 0)) {
			return;
		}
		await core.topics.deleteTopicFields(tid, QUESTION_FIELDS);
		await core.db.sortedSetRemove(QUESTION_LISTS, tid);
	} catch (err) {
		log.warn(`topic ${tid}: question mark of the Q&A plugin not removed: ${err.message}`);
	}
}

/**
 * Marks a stored item as published (direct, from the moderation queue, or
 * via the composer). topic: the topic created, or, for a reply (item.reply
 * or extra.reply), the post created.
 */
async function markPublished(item, topic, extra = {}) {
	const tid = parseInt(topic.tid, 10);
	// The title the topic got (prefix, hand-written title...), shown in "Publiés".
	const isReply = !!(extra.reply !== undefined ? extra.reply : item.reply);
	const pid = parseInt((!isReply && topic.mainPid) || topic.pid, 10) || 0;
	const topicTitle = String(extra.topicTitle || item.topicTitle || '').replace(CONTROLS, '').trim().slice(0, TITLE_MAX);
	const done = await items.setStatus(item, 'published', {
		tid,
		pid,
		publishedAt: Date.now(),
		queueId: '',
		queueNonce: '',
		error: '',
		...extra,
		topicTitle,
	});
	if (isReply) {
		// By post: a topic may receive many articles, and it is not ours.
		await core.db.sortedSetAdd(keys.replies(), item.iid, pid);
	} else {
		await core.db.sortedSetAdd(keys.topics(), item.iid, tid);
	}
	if (done.hostedFile) {
		await hosting.attach(done.hostedFile, tid);
	}
	if (!isReply) {
		await notAQuestion(tid);
	}
	await bumpStats(item.fid, 'published');
	await core.plugins.hooks.fire('action:feed-publisher.published', { item: done, tid, pid });
	return done;
}

/**
 * Posts the continuation parts of an article as replies of the bot.
 * NodeBB's usual rules apply to each reply (a reply may go to moderation).
 * @returns {Promise<{posted: number, queued: number, error: string}>}
 */
async function postReplies(item, tid, botUid, parts, forceQueue) {
	const result = { posted: 0, queued: 0, error: '' };
	for (const part of parts) {
		try {
			// eslint-disable-next-line no-await-in-loop
			const reply = await asBot(botUid, { iid: item.iid, timestamp: 0, forceQueue }, marker => core.api.topics.reply(
				{ uid: botUid }, { tid, content: part, [MARKER]: marker }
			));
			if (reply && reply.queued) {
				result.queued += 1;
			} else {
				result.posted += 1;
			}
		} catch (err) {
			result.error = String((err && err.message) || 'error').slice(0, 300);
			log.warn(`continuation ${result.posted + result.queued + 2}/${parts.length + 1} of item ${item.iid} failed: ${result.error}`);
			break;
		}
	}
	return result;
}

/** After the first post: the replies, then the full text record goes. */
async function finishPublication(item, tid, botUid, parts, forceQueue) {
	let partsError = '';
	if (parts.length) {
		const replies = await postReplies(item, tid, botUid, parts, forceQueue);
		if (replies.error) {
			// Part 1 is the topic itself; the failed reply is the next one.
			partsError = `${replies.posted + replies.queued + 2}/${parts.length + 1}: ${replies.error}`;
			await core.db.setObjectField(keys.item(item.iid), 'partsError', partsError);
			await audit.add({ uid: 0, type: 'error', action: 'replies', data: { iid: item.iid, tid, error: replies.error } });
		}
	}
	await content.remove(item.iid);
	return partsError;
}

/**
 * Publishes a stored item. The only place where a topic, or a reply in an
 * existing topic, is created. When a reply is refused, no topic is created instead.
 * @returns {Promise<object>} the item after the attempt
 */
async function publishStored(item, actor, overrides = {}, options = {}) {
	const { paused, wiped, testMode } = state.get();
	if (wiped) {
		throw keyError('error.wiped');
	}
	if (paused) {
		throw keyError('error.paused');
	}
	if (['published', 'moderation'].includes(item.status)) {
		throw keyError('error.already-published');
	}
	const release = await lock(item.iid);
	try {
		const fresh = await items.getStored(item.iid);
		if (!fresh || ['published', 'moderation'].includes(fresh.status)) {
			throw keyError('error.already-published');
		}
		if (options.recorded) {
			actor = deciderOf(fresh); // changed by someone else a moment ago: that person's rights
		}
		const conf = await settings.get();
		if (await publishedLastHour() >= conf.maxPerHour) {
			throw keyError('error.hourly-cap', conf.maxPerHour);
		}
		let post;
		try {
			post = await prepare(fresh, actor, overrides, options.policy || 'unattended');
		} catch (err) {
			return await fail(fresh, err, actor);
		}
		if (!options.duplicateChecked && !testMode) {
			// Nobody to ask (scheduled, drip, auto): a probable duplicate waits in "En échec".
			// What the record says is read by every Publisher: shown as a guest would see it.
			const duplicate = await duplicateOf(fresh, post, conf, 0);
			if (duplicate) {
				const reason = duplicate.hidden ?
					keyError('error.duplicate-hidden') :
					keyError('error.duplicate', duplicate.title, duplicate.category);
				const target = attempted(fresh, post);
				return await fail(target, reason, actor, { duplicateTid: duplicate.tid });
			}
		}
		if (testMode) {
			const data = { iid: fresh.iid, title: post.title, cid: post.cid, bot: post.botUid };
			await audit.add({ uid: actor.uid, type: 'publish', action: 'test', data: post.tid ? { ...data, tid: post.tid } : data });
			const test = { title: post.title, cid: post.cid, botUid: post.botUid, tags: post.tags, parts: post.parts.length };
			return { ...fresh, test };
		}
		// Every check passed: the image is hosted now, never before.
		const target = attempted(fresh, post);
		let hostedFile;
		try {
			({ post, file: hostedFile } = await hostForPublication(post, options.policy || 'unattended'));
		} catch (err) {
			return await fail(target, err, actor);
		}
		const useArticleDate = fresh.useArticleDate ? fresh.useArticleDate === '1' : conf.topicDate === 'article';
		// A reply always has its own date: an older one would be lost up in the topic.
		const timestamp = !post.tid && useArticleDate && fresh.date && fresh.date < Date.now() ? fresh.date : 0;
		const forceQueue = conf.queueNonAdminPublishers && !isAdminLevel(actor);
		let result;
		let nonce = '';
		try {
			result = await asBot(post.botUid, { iid: fresh.iid, timestamp, forceQueue }, (marker) => {
				nonce = marker.n;
				if (post.tid) {
					return core.api.topics.reply({ uid: post.botUid }, {
						tid: post.tid, content: post.parts[0], [MARKER]: marker,
					});
				}
				return core.api.topics.create({ uid: post.botUid }, {
					cid: post.cid, title: post.title, content: post.parts[0], tags: post.tags, [MARKER]: marker,
				});
			});
		} catch (err) {
			// No topic: no file (kept only if a post was created before the error).
			await hosting.release(hostedFile);
			return await fail(target, err, actor);
		}
		const common = {
			cid: post.cid,
			botUid: post.botUid,
			tags: fresh.tags,
			removedTags: post.removedTags.join(', '),
			attempts: fresh.attempts + 1,
			contentSource: post.contentSource,
			contentNote: post.contentNote,
			parts: post.parts.length,
			partsError: '',
			topicTitle: post.title,
			imageNote: imageNote(post.image),
			hostedFile,
			reply: post.tid ? 1 : 0,
			longNote: post.long && post.long.used === 'excerpt' ? 'excerpt' : '',
		};
		if (result && result.queued) {
			// Waits for a moderator: the token proves later that the topic is ours.
			const queued = await items.setStatus(fresh, 'moderation', {
				...common, queueId: String(result.id || ''), queueNonce: sha256(nonce), queueTimestamp: timestamp, error: '',
			});
			if (post.parts.length > 1) {
				await content.saveParts(fresh.iid, post.parts.slice(1));
			}
			await audit.add({ uid: actor.uid, type: 'publish', action: 'queued', data: { iid: fresh.iid, title: post.title } });
			return queued;
		}
		const done = await markPublished(fresh, result, common);
		const partsError = await finishPublication(done, done.tid, post.botUid, post.parts.slice(1), forceQueue);
		await audit.add({ uid: actor.uid, type: 'publish', action: 'publish', data: { iid: fresh.iid, tid: done.tid, title: post.title, parts: post.parts.length } });
		return { ...done, partsError };
	} finally {
		await release();
	}
}

/**
 * The item as recorded by a failed attempt: with the category and the bot
 * used, except the category of an existing topic (not a choice of the card).
 */
function attempted(item, post) {
	return { ...item, cid: post.tid ? item.cid : post.cid, botUid: post.botUid };
}

/** The person whose rights apply to a scheduled article ("system": an automatic feed). */
function deciderOf(item) {
	return { uid: item.decidedBy, level: item.decidedLevel || 'system' };
}

/**
 * A scheduled article goes out later with the rights of the person who
 * decided it. Whoever changes it (category, bot, text...) answers for it from
 * then on: otherwise a Publisher could use the rights of an administrator, or
 * of an automatic feed, by editing what they scheduled.
 */
async function takeOver(item, actor) {
	if (item.status !== 'scheduled') {
		return item;
	}
	const fields = { decidedBy: actor.uid || 0, decidedLevel: actor.level };
	await core.db.setObject(keys.item(item.iid), fields);
	return { ...item, ...fields };
}

/** Records a failed attempt (translated message kept on the card). */
async function fail(item, err, actor, extra = {}) {
	const message = String((err && err.message) || 'error').slice(0, 300);
	if (!String(message).startsWith('[[')) {
		log.error(`publication of item ${item.iid} failed`, err);
	}
	const failed = await items.setStatus(item, 'failed', {
		cid: item.cid, botUid: item.botUid, error: message, attempts: (item.attempts || 0) + 1,
		duplicateTid: parseInt(extra.duplicateTid, 10) || 0,
	});
	await bumpStats(item.fid, 'failed');
	await audit.add({ uid: actor.uid, type: 'error', action: 'publish', data: { iid: item.iid, title: item.title, error: message } });
	return failed;
}

/** Turns a memory item into a stored one before acting on it. */
async function stored(key, actor, status, fields = {}) {
	const item = await items.get(key);
	if (item.iid) {
		return item;
	}
	return items.materialize(item, {
		status, decidedBy: actor.uid || 0, decidedLevel: actor.level, decidedAt: Date.now(), ...fields,
	});
}

function cardFields(overrides) {
	const fields = {};
	if (overrides.cid !== undefined) {
		fields.cid = Math.max(0, parseInt(overrides.cid, 10) || 0);
	}
	if (overrides.botUid !== undefined) {
		fields.botUid = Math.max(0, parseInt(overrides.botUid, 10) || 0);
	}
	if (overrides.tags !== undefined) {
		fields.tags = String(overrides.tags || '').slice(0, 200);
	}
	// "Sans image", "Héberger l'image": chosen by a person on the card, kept with the decision.
	if (overrides.imageChoice !== undefined) {
		fields.imageChoice = images.choiceOf(overrides.imageChoice);
	}
	return Object.assign(fields, targets.cardFields(overrides));
}

/**
 * Before a decision taken by a person on one card: the image will not show.
 * Nothing is decided, the ACP asks "publish without image?" (the answer
 * comes back with imageChoice "none", or "host" when hosting the image
 * solves the problem). Returns { imageProblem } or null.
 */
async function askImage(key, overrides) {
	if (overrides.imageChoice === 'none') {
		return null; // the person already chose
	}
	const item = { ...await items.get(key), ...cardFields(overrides) };
	const conf = await settings.get();
	const feed = await feedOf(item, conf);
	const custom = await customOf(item, overrides, conf);
	const article = await withLeadImage(item, feed, conf, custom);
	// "Héberger l'image" chosen, and the page of the article gives none now.
	const lost = !article.image && article.imageChoice === 'host' && !custom.body;
	const problem = lost ? { state: 'not-found', url: '', canHost: false, canRemote: false } : await images.problemFor(article, feed, conf);
	return problem ? { ...item, key: item.key || key, imageProblem: problem } : null;
}

/** An explicit "publish anyway", sent after the ACP confirmation. */
function allowsDuplicate(overrides) {
	return overrides.allowDuplicate === true || overrides.allowDuplicate === '1';
}

/**
 * Probable duplicate on the whole forum for this post, or null. viewerUid:
 * who will read the answer (0: as a guest). Never blocks on its own failure.
 */
async function duplicateOf(item, post, conf, viewerUid) {
	if (!conf.duplicateCheck) {
		return null;
	}
	try {
		return await duplicates.find({ titles: [post.title, item.title], link: item.link, uid: viewerUid });
	} catch (err) {
		log.warn(`duplicate check of "${String(item.title).slice(0, 80)}" skipped: ${err.message}`);
		return null;
	}
}

/**
 * Before a publication asked by a person: is the article already on the
 * forum? done: the check ran (publishStored does not run it again).
 * When the post cannot be prepared (no category...), the publication
 * itself reports why.
 */
async function askDuplicate(key, actor, overrides, conf) {
	if (allowsDuplicate(overrides)) {
		return { done: true };
	}
	if (!conf.duplicateCheck) {
		return { done: false };
	}
	const item = await items.get(key); // a card decided elsewhere stops here
	if (['published', 'moderation'].includes(item.status)) {
		throw keyError('error.already-published');
	}
	let post;
	try {
		post = await prepare({ ...item, ...cardFields(overrides) }, actor, overrides);
	} catch (err) {
		return { done: false };
	}
	const duplicate = await duplicateOf(item, post, conf, actor.uid);
	return duplicate ? { ...item, key: item.key || key, duplicate } : { done: true };
}

/**
 * Before a decision taken by a person on one card: a reply longer than one
 * message. Nothing is decided, the ACP asks "excerpt, or several replies?"
 * (the answer comes back in longChoice). Returns { tooLong } or null. When
 * the post cannot be prepared, the publication itself reports why.
 */
async function askLong(key, actor, overrides) {
	if (targets.cardFields(overrides).longChoice) {
		return null; // the person already chose
	}
	// An earlier answer does not count: the text may have changed since.
	const item = { ...await items.get(key), ...cardFields(overrides), longChoice: '' };
	let post;
	try {
		if (targets.wanted(item, item.fid ? await feeds().getRaw(item.fid) : null).kind !== 'topic') {
			return null;
		}
		post = await prepare(item, actor, overrides, 'preview');
	} catch (err) {
		return null;
	}
	if (!post.long || !post.long.asks) {
		return null;
	}
	const { parts, canExcerpt } = post.long;
	return { ...item, key: item.key || key, tooLong: { parts, canExcerpt, title: post.topic.title } };
}

/** "Publish now" from the queue. */
async function publish(key, actor, overrides = {}) {
	const { paused, testMode } = state.get();
	if (paused) {
		throw keyError('error.paused');
	}
	const conf = await settings.get();
	await checkDailyCap(actor, 1, conf);
	if (testMode) {
		// Test mode: every check and the rendering, no record, no topic.
		const item = await items.get(key);
		const post = await prepare({ ...item, ...cardFields(overrides) }, actor, overrides, 'preview');
		await audit.add({ uid: actor.uid, type: 'publish', action: 'test', data: { title: post.title, cid: post.cid, bot: post.botUid } });
		const { title, cid, botUid } = post;
		return { ...item, test: { title, cid, botUid, tags: post.tags, parts: post.parts.length } };
	}
	textFields(overrides, conf); // a text too large is refused before anything is stored
	await checkChosen(key, overrides);
	// Image that will not show, probable duplicate: nothing is decided, the ACP asks first.
	const imageAsked = await askImage(key, overrides);
	if (imageAsked) {
		return imageAsked;
	}
	const checked = await askDuplicate(key, actor, overrides, conf);
	if (checked.duplicate) {
		return checked;
	}
	const longAsked = await askLong(key, actor, overrides);
	if (longAsked) {
		return longAsked;
	}
	const wasStored = !items.parseKey(key).memory;
	const item = await stored(key, actor, 'held', cardFields(overrides));
	const edited = wasStored && Object.keys(cardFields(overrides)).length ? await items.edit(item, overrides) : item;
	const ready = await applyText(edited, overrides, conf);
	const result = await publishStored(ready, actor, overrides, { duplicateChecked: checked.done, policy: 'person' });
	if (['published', 'moderation'].includes(result.status)) {
		await countDaily(actor, 1);
	}
	return result;
}

/* ---------- other decisions ---------- */

const MINUTE_MS = 60 * 1000;
/** Nearer than this, a scheduled article is left alone: the loop may be on it. */
const RESPACE_MARGIN_MS = MINUTE_MS;

/** A slot of the drip is never on a whole minute: see items.isHandDated. */
const dripTime = at => (items.isHandDated(at) ? at + 1 : at);

/** A date chosen by hand: its minute, or the next one when that minute has begun. */
function handTime(at) {
	const minute = at - (at % MINUTE_MS);
	return minute > Date.now() ? minute : minute + MINUTE_MS;
}

/**
 * Entries of the index of the scheduled articles ({ value, score }) that come
 * from a drip, with the chosen start of their series (0: none).
 */
async function withStart(entries) {
	const slots = entries.filter(entry => !items.isHandDated(entry.score));
	const rows = slots.length ?
		await core.db.getObjectsFields(slots.map(entry => keys.item(entry.value)), ['dripFrom']) : [];
	return slots.map((entry, i) => ({
		iid: parseInt(entry.value, 10),
		from: entry.score,
		start: parseInt(rows[i] && rows[i].dripFrom, 10) || 0,
	}));
}

/**
 * Date of the last article of a drip (0: none), read by small pages from the
 * end. `start`: the series that begins at this date. Without it: the ordinary
 * drip, with the series already begun, but not those still to come.
 */
async function lastDripSlot(start) {
	const PAGE = 50;
	for (let first = 0; ; first += PAGE) {
		// eslint-disable-next-line no-await-in-loop
		const page = await core.db.getSortedSetRevRangeWithScores(keys.itemsDue(), first, first + PAGE - 1);
		// eslint-disable-next-line no-await-in-loop
		const found = (await withStart(page)).find(entry => (start ? entry.start === start : entry.start <= Date.now()));
		if (found) {
			return found.from;
		}
		if (page.length < PAGE) {
			return 0;
		}
	}
}

/**
 * Next free slot of the drip: after the last one of the same drip (not after
 * a date chosen by hand, nor after a series planned for later), never in the
 * past, and never before the chosen start.
 */
async function nextSlot(conf, after = 0, start = 0) {
	const lastAt = await lastDripSlot(start);
	const gap = conf.dripIntervalMin * MINUTE_MS;
	return dripTime(Math.max(start || (Date.now() + MINUTE_MS), lastAt ? lastAt + gap : 0, after));
}

/** Chosen start of a drip, on its minute (0: now). */
function startOf(value) {
	const at = parseInt(value, 10) || 0;
	if (!at) {
		return 0;
	}
	const start = at - (at % MINUTE_MS);
	if (start <= Date.now()) {
		throw keyError('error.schedule-past');
	}
	return start;
}

/** What a drip would give, for the window that starts it (nothing is written). */
async function dripPreview({ from, count } = {}) {
	const conf = await settings.get();
	const first = await nextSlot(conf, 0, startOf(from));
	const n = Math.max(1, Math.min(parseInt(count, 10) || 1, MAX_BULK));
	return { everyMin: conf.dripIntervalMin, first, last: first + ((n - 1) * conf.dripIntervalMin * MINUTE_MS) };
}

/**
 * New dates of the articles of the drip for an interval, in the same order.
 * - Series planned for later: its chosen start does not move.
 * - Ordinary drip: the next article leaves at most one interval from now, or
 *   one interval after the one about to leave (that one is left alone).
 * The dates chosen by hand never move.
 * @returns {Promise<{list: object[], total: number, hand: number}>} the drip,
 *   then the number of scheduled articles, and of those with a date chosen by hand
 */
async function respaced(everyMin) {
	const now = Date.now();
	const gap = everyMin * MINUTE_MS;
	const due = (await core.db.getSortedSetRevRangeWithScores(keys.itemsDue(), 0, -1)).reverse();
	const out = [];
	const series = new Map();
	let last = 0;
	(await withStart(due)).forEach((entry) => {
		if (entry.start > now) {
			const rank = series.get(entry.start) || 0;
			series.set(entry.start, rank + 1);
			out.push({ ...entry, to: dripTime(entry.start + (rank * gap)) });
		} else if (entry.from <= now + RESPACE_MARGIN_MS) {
			last = Math.max(entry.from, now);
		} else {
			last = dripTime(last ? last + gap : Math.min(entry.from, now + gap));
			out.push({ ...entry, to: last });
		}
	});
	return { list: out, total: due.length, hand: due.filter(entry => items.isHandDated(entry.score)).length };
}

/** A few milliseconds (see dripTime) are not a change. */
const isMoved = entry => Math.abs(entry.to - entry.from) >= 1000;

/** What a new interval would change, for the question of the ACP (nothing is written). */
async function respacePlan(everyMin) {
	const { list, total, hand } = await respaced(everyMin);
	const ends = (field) => {
		const dates = list.map(entry => entry[field]).sort((a, b) => a - b);
		return [dates[0] || 0, dates[dates.length - 1] || 0];
	};
	const [now, then] = [ends('from'), ends('to')];
	return {
		everyMin,
		total,
		count: list.length,
		moved: list.filter(isMoved).length,
		first: { from: now[0], to: then[0] },
		last: { from: now[1], to: then[1] },
		hand,
		later: list.some(entry => entry.start > Date.now()),
	};
}

/** Spaces the articles of the drip again. Who decided each article does not change. */
async function respace(everyMin, actor) {
	let count = 0;
	const { list } = await respaced(everyMin);
	for (const entry of list) {
		// eslint-disable-next-line no-await-in-loop
		const moved = isMoved(entry) && await items.moveDate(entry.iid, entry.from, entry.to);
		count += moved ? 1 : 0;
	}
	if (count) {
		await audit.add({ uid: actor.uid, type: 'publish', action: 'respace', data: { count, everyMin } });
	}
	return { count };
}

/**
 * options.ask: a person scheduling one card is asked first when the image
 * will not show, or when a reply is too long for one message (not for bulk
 * actions: the settings apply at publication). The answer is kept.
 * options.drip: `at` is a slot of the drip, not a date chosen by someone;
 * options.start: the chosen start of its series (0: none).
 */
async function schedule(key, at, actor, overrides = {}, options = {}) {
	const conf = await settings.get();
	await checkDailyCap(actor, 1, conf);
	await checkChosen(key, overrides);
	if (options.ask) {
		const question = await askImage(key, overrides) || await askLong(key, actor, overrides);
		if (question) {
			return question;
		}
	}
	const chosen = parseInt(at, 10) > Date.now() ? parseInt(at, 10) : 0;
	const when = chosen ? (options.drip ? chosen : handTime(chosen)) : await nextSlot(conf);
	const date = { scheduledAt: when, dripFrom: (options.drip && options.start) || 0 };
	textFields(overrides, conf);
	const wasStored = !items.parseKey(key).memory;
	const found = await stored(key, actor, 'scheduled', { ...cardFields(overrides), ...date });
	const item = await applyText(wasStored ? await takeOver(found, actor) : found, overrides, conf);
	let result = item;
	if (wasStored) {
		if (['published', 'moderation'].includes(item.status)) {
			throw keyError('error.already-published');
		}
		result = await items.setStatus(item, 'scheduled', { ...cardFields(overrides), ...date, decidedBy: actor.uid || 0, decidedLevel: actor.level, error: '' });
	}
	await countDaily(actor, 1);
	await audit.add({ uid: actor.uid, type: 'publish', action: 'schedule', data: { iid: result.iid, title: result.title, at: when } });
	return result;
}

async function hold(key, actor, overrides = {}) {
	const conf = await settings.get();
	textFields(overrides, conf);
	const wasStored = !items.parseKey(key).memory;
	const item = await applyText(await stored(key, actor, 'held', cardFields(overrides)), overrides, conf);
	if (!wasStored) {
		await audit.add({ uid: actor.uid, type: 'publish', action: 'hold', data: { iid: item.iid, title: item.title } });
		return item;
	}
	if (item.status === 'held') {
		return Object.keys(cardFields(overrides)).length ? items.edit(item, overrides) : item;
	}
	if (['published', 'moderation'].includes(item.status)) {
		throw keyError('error.already-published');
	}
	const result = await items.setStatus(item, 'held', { ...cardFields(overrides), decidedBy: actor.uid || 0, decidedLevel: actor.level });
	await audit.add({ uid: actor.uid, type: 'publish', action: 'hold', data: { iid: result.iid, title: result.title } });
	return result;
}

/**
 * Skip: the article goes to "Ignorés" (light record, bounded in time and
 * number) and never comes back from the feed.
 */
async function skip(key, actor) {
	const item = await items.get(key);
	if (['published', 'moderation'].includes(item.status)) {
		throw keyError('error.already-published');
	}
	let result;
	if (!item.iid) {
		result = await items.ignoreMemory(item, actor.uid);
	} else if (item.status === 'ignored') {
		return item;
	} else {
		result = await items.setStatus(item, 'ignored', { decidedBy: actor.uid || 0, decidedLevel: actor.level, decidedAt: Date.now() });
	}
	await items.trimIgnored(await settings.get());
	await bumpStats(item.fid, 'skipped');
	await core.plugins.hooks.fire('action:feed-publisher.skipped', { item });
	await audit.add({ uid: actor.uid, type: 'skip', action: 'skip', data: { title: item.title, fid: item.fid } });
	return { ...result, skipped: true };
}

/**
 * Back to "Nouveaux": the record stays (status "queued"), so the article is
 * there for every process, even when the feed no longer lists it.
 */
async function requeue(key, actor) {
	const item = await items.get(key);
	if (!item.iid || !['held', 'scheduled', 'failed', 'ignored'].includes(item.status)) {
		throw keyError('error.requeue-impossible');
	}
	const result = await items.setStatus(item, 'queued', {
		decidedBy: actor.uid || 0, decidedLevel: actor.level, decidedAt: Date.now(), scheduledAt: 0, error: '', queueId: '',
	});
	await audit.add({ uid: actor.uid, type: 'publish', action: 'requeue', data: { iid: item.iid, title: item.title } });
	return { ...result, requeued: true };
}

/** "Retirer de la liste": the record goes, the article does not come back, the topic stays. */
async function forget(key, actor) {
	const item = await items.get(key);
	if (!item.iid || !items.CLEARABLE.includes(item.status)) {
		throw keyError('error.remove-impossible');
	}
	await items.destroy(item);
	await audit.add({ uid: actor.uid, type: 'item', action: 'remove', data: { iid: item.iid, title: item.title, status: item.status } });
	return { key: item.key, removed: true };
}

/** "Vider l'onglet" (Manager level, checked by the route). */
async function clear(status, actor) {
	const removed = await items.clearStatus(String(status || ''));
	await audit.add({ uid: actor.uid, type: 'item', action: 'clear', data: { status, removed } });
	return { status, removed };
}

/** Edits the card fields of a stored item. */
async function update(key, changes, actor) {
	const item = await items.get(key);
	if (!item.iid) {
		throw keyError('error.item-not-stored');
	}
	if (['published', 'moderation'].includes(item.status)) {
		throw keyError('error.already-published');
	}
	const own = await takeOver(item, actor);
	let result = await applyText(await items.edit(own, changes || {}), changes || {}, await settings.get());
	if (changes && changes.scheduledAt !== undefined && item.status === 'scheduled') {
		const at = parseInt(changes.scheduledAt, 10);
		if (!(at > Date.now())) {
			throw keyError('error.schedule-past');
		}
		result = await items.setStatus(result, 'scheduled', { scheduledAt: handTime(at), dripFrom: 0 });
	}
	await audit.add({ uid: actor.uid, type: 'item', action: 'update', data: { iid: item.iid, title: item.title } });
	return result;
}

/**
 * What the ACP editor opens with: the post as it would be published (the
 * hand-written version when there is one), before the title prefix and the
 * plugin hook. `reset` gives the template's version back. Nothing is
 * checked here (category, bot, tags): the window is where they get fixed;
 * the preview and the publication check everything.
 */
async function draft(key, actor, options = {}) {
	const item = await items.get(key);
	if (['published', 'moderation'].includes(item.status)) {
		throw keyError('error.already-published');
	}
	const card = cardFields(options);
	const base = { ...item, ...card };
	const overrides = options.reset ? { ...card, customTitle: '', customBody: '' } : card;
	const conf = await settings.get();
	const feed = await feedOf(base, conf);
	const place = targets.wanted(base, feed);
	const isReply = place.kind === 'topic';
	const asked = wantedTarget(base, feed, overrides);
	const tagList = Array.from(new Set(tags.split(asked.wanted)));
	const written = await customOf(base, overrides, conf);
	const custom = isReply ? asReplyText(written) : written;
	const article = await withLeadImage(base, feed, conf, custom);
	const shownImage = images.draftImage(article, feed, conf);
	const { texts, rendered } = await writeText(article, feed, conf, tagList, custom, shownImage);
	return {
		// A reply has no title apart: it is in its text.
		title: isReply ? '' : String(rendered.title || ''),
		target: place.kind,
		targetTid: place.tid,
		body: String(rendered.content || ''),
		custom: !!(custom.title || custom.body),
		contentSource: texts.source,
		contentNote: texts.pageError || '',
		tags: tagList,
		cid: asked.cid,
		botUid: asked.botUid,
		maxBytes: Math.min(conf.contentMaxKb * 1024, CUSTOM_BODY_MAX),
		maxPostLength: postMax(),
		// For the "Héberger l'image" box: null when the post has no image to host.
		// fixed: hosting comes from the feed or the settings, not from this article.
		image: article.image && images.modeFor(article, feed, conf) !== 'none' ? {
			url: templates.escapeUrl(article.image),
			host: images.modeFor(article, feed, conf) === 'hosted',
			fixed: images.modeFor({ ...article, imageChoice: '' }, feed, conf) === 'hosted',
			// Why hosting cannot be chosen now ('' when it can).
			problem: await hosting.unavailable(conf),
		} : null,
	};
}

/**
 * "Vérifier" on a card: checks the article's image now (the known result is
 * ignored), as it will be used (overrides: "Héberger l'image" chosen on the
 * card). Nothing is written; the result stays in this process for 1 h.
 */
async function checkImage(key, overrides = {}) {
	const item = { ...await items.get(key), ...cardFields(overrides) };
	const conf = await settings.get();
	const feed = await feedOf(item, conf);
	const article = await withLeadImage(item, feed, conf, await customOf(item, overrides, conf));
	const mode = images.modeFor(article, feed, conf);
	const result = article.image ? await images.checkFor(mode, article.image, conf, { force: true }) : { state: 'none' };
	return { key: item.key || key, image: { ...result, mode } };
}

/**
 * Lead image of an article whose feed gives none, for its card: the page of
 * the article is read (one at a time per process, kept in memory, used again
 * by the preview and the publication). Only the address is given: the
 * browser loads the picture from its site. Nothing is written.
 */
async function cardImage(key) {
	const item = await items.get(key);
	const conf = await settings.get();
	const feed = await feedOf(item, conf);
	if (state.get().paused || images.modeFor(item, feed, conf) === 'none') {
		return { key: item.key || key, image: '' };
	}
	const { image } = await withLeadImage(item, feed, conf, await customOf(item, {}, conf));
	return { key: item.key || key, image: image || '' };
}

/**
 * Messages of an article in its own topic. Lighter than prepare(): the
 * category, the bot, the tags and the image are not checked here.
 */
async function newTopicParts(item, overrides) {
	const conf = await settings.get();
	const feed = await feedOf(item, conf, overrides);
	const custom = await customOf(item, overrides, conf);
	const article = await withLeadImage(item, feed, conf, custom);
	const image = { url: images.draftImage(article, feed, conf) };
	const { parts } = checkPostLimit(await render(article, feed, { conf, tags: [], image }, custom));
	return { parts: parts.length, used: 'parts', asks: false };
}

/**
 * How many messages an article would take, for its card and the editor.
 * Reads the page of the article when its text comes from there (kept in
 * memory, used again by the preview and the publication). Nothing is written.
 * parts 0: unknown (no destination chosen, page unreadable...); limitTooLow:
 * NodeBB's longest message is too short to publish this article.
 */
async function measure(key, actor, overrides = {}) {
	const item = { ...await items.get(key), ...cardFields(overrides) };
	const feed = item.fid ? await feeds().getRaw(item.fid) : null;
	const place = targets.wanted(item, feed);
	const unknown = { key: item.key || key, parts: 0, used: '', asks: false };
	if (state.get().paused || place.kind === 'ask' || (place.kind === 'topic' && !place.tid)) {
		return unknown;
	}
	try {
		if (place.kind === 'category') {
			return { key: unknown.key, ...await newTopicParts(item, overrides) };
		}
		const post = await prepare(item, actor, overrides, 'preview');
		const { parts, used, asks } = post.long || { parts: 1, used: '', asks: false };
		return { key: unknown.key, parts, used, asks };
	} catch (err) {
		return String(err.message).includes(':error.post-limit-too-low') ? { ...unknown, limitTooLow: true } : unknown;
	}
}

/** Exact rendering of the post, with NodeBB's Markdown. */
async function preview(key, actor, overrides = {}) {
	const item = await items.get(key);
	const post = await prepare({ ...item, ...cardFields(overrides) }, actor, overrides, 'preview');
	const parts = await Promise.all(post.parts.map(async (part) => {
		const html = await core.plugins.hooks.fire('filter:parse.raw', part);
		return typeof html === 'string' ? html : '';
	}));
	return {
		title: post.title,
		content: post.content,
		html: parts[0],
		parts,
		custom: post.custom,
		contentSource: post.contentSource,
		contentNote: post.contentNote,
		cid: post.cid,
		tid: post.tid,
		topicTitle: post.topic ? post.topic.title : '',
		long: post.long,
		botUid: post.botUid,
		tags: post.tags,
		removedTags: post.removedTags,
		unknown: post.unknown,
		image: {
			state: post.image.state,
			mode: post.image.mode,
			fromPage: post.image.fromPage,
			host: post.image.host,
			insteadOfHosting: post.image.insteadOfHosting || '',
		},
	};
}

/**
 * Composer: the item is set aside and a one-time draft is prepared. The ACP
 * opens the forum with the token after "#" (never sent to any server); the
 * forum script claims the draft and opens NodeBB's composer with category,
 * title, text and tags. The topic is posted by the signed-in person. For an
 * existing topic, the composer opens a reply in it, with the whole text (the
 * person shortens it when it is too long).
 */
async function compose(key, actor, overrides = {}) {
	const conf = await settings.get();
	textFields(overrides, conf);
	const imageAsked = await askImage(key, overrides);
	if (imageAsked) {
		return { imageProblem: imageAsked.imageProblem };
	}
	const checked = await askDuplicate(key, actor, overrides, conf);
	if (checked.duplicate) {
		return { duplicate: checked.duplicate };
	}
	const item = await applyText(await stored(key, actor, 'held', cardFields(overrides)), overrides, conf);
	// Like any image added in the composer, a hosted image is uploaded now, for
	// the person. A composer left without posting: removed by the daily check.
	let post = await prepare({ ...item, ...cardFields(overrides) }, actor, { ...overrides, longChoice: 'parts' });
	let hostedFile;
	try {
		({ post, file: hostedFile } = await hostImage(post, actor.uid));
	} catch (err) {
		throw err instanceof hosting.HostError ? keyError(`error.image-host-${err.state}`) : err;
	}
	await core.db.setObjectField(keys.item(item.iid), 'hostedFile', hostedFile);
	const secret = token();
	const link = token();
	const draftKey = keys.composeDraft(sha256(secret));
	await core.db.setObject(draftKey, {
		uid: actor.uid,
		iid: item.iid,
		cid: post.cid,
		tid: post.tid,
		title: post.topic ? post.topic.title : post.title, // of a reply: what the composer says it answers to
		body: post.content,
		tags: JSON.stringify(post.tags),
		link,
		at: Date.now(),
	});
	await core.db.expire(draftKey, DRAFT_TTL_SEC);
	// What links the posted topic to the article (only the digest is kept).
	await core.db.setObject(keys.compose(actor.uid), {
		iid: item.iid, title: post.title, cid: post.cid, tid: post.tid, link: sha256(link), at: Date.now(),
	});
	await core.db.expire(keys.compose(actor.uid), COMPOSE_TTL_SEC);
	await core.db.setObjectField(keys.item(item.iid), 'composeTitle', post.title);
	await audit.add({ uid: actor.uid, type: 'publish', action: 'compose', data: { iid: item.iid, title: post.title } });
	const max = postMax();
	return {
		iid: item.iid,
		url: `${core.nconf.get('relative_path') || ''}/${post.tid ? `topic/${post.tid}` : `category/${post.cid}`}#feed-publisher-compose=${secret}`,
		tags: post.tags,
		reply: !!post.tid,
		length: post.content.length,
		max,
	};
}

/**
 * The forum script claims a draft: once, by the person who prepared it, within
 * 10 minutes. Any other case gives the same "expired" answer.
 */
async function claimDraft(secret, uid) {
	const expired = keyError('error.compose-expired');
	if (typeof secret !== 'string' || !TOKEN.test(secret) || !(uid > 0)) {
		throw expired;
	}
	const draftKey = keys.composeDraft(sha256(secret));
	const owner = parseInt(await core.db.getObjectField(draftKey, 'uid'), 10);
	if (owner !== uid) {
		throw expired;
	}
	// One claim only, even when two requests arrive together.
	if (await core.db.incrObjectField(draftKey, 'claims') !== 1) {
		throw expired;
	}
	const draft = await core.db.getObject(draftKey);
	await core.db.delete(draftKey);
	if (!draft || parseInt(draft.uid, 10) !== uid) {
		throw expired; // expired between the two reads
	}
	let tags;
	try {
		tags = JSON.parse(draft.tags || '[]');
	} catch (err) {
		tags = [];
	}
	return {
		cid: parseInt(draft.cid, 10) || 0,
		tid: parseInt(draft.tid, 10) || 0,
		title: String(draft.title || ''),
		body: String(draft.body || ''),
		tags: Array.isArray(tags) ? tags.map(String).slice(0, 50) : [],
		link: String(draft.link || ''),
	};
}

/* ---------- bulk and catch-up ---------- */

const BULK_ACTIONS = Object.freeze(['publish', 'skip', 'hold', 'category', 'requeue', 'remove']);

/** Card values the ACP kept for one article (category, bot, tags). */
function overridesFor(data, key) {
	const all = data.overridesByKey;
	const own = all && typeof all === 'object' && Object.prototype.hasOwnProperty.call(all, key) ? all[key] : null;
	return own && typeof own === 'object' ? cardFields(own) : {};
}

/**
 * Runs one action on many items. "publish" is spread with the drip interval.
 * "category" changes stored items; memory articles (not decided yet) are
 * returned in memoryKeys so that the ACP changes their cards only.
 * @param {object} body { action, keys?, filter?, cid?, overridesByKey?, from? }
 *   from: "publish" only, when the drip starts (nothing: now)
 */
async function bulk(body, actor) {
	const data = body && typeof body === 'object' ? body : {};
	const action = String(data.action || '');
	if (!BULK_ACTIONS.includes(action)) {
		throw keyError('error.invalid-bulk');
	}
	let list = Array.isArray(data.keys) ? data.keys.map(String) : [];
	if (data.filter && typeof data.filter === 'object') {
		list = await items.keysOf(data.filter, MAX_BULK);
	}
	list = Array.from(new Set(list)).slice(0, MAX_BULK);
	const conf = await settings.get();
	const start = action === 'publish' ? startOf(data.from) : 0;
	if (action === 'publish') {
		await checkDailyCap(actor, list.length, conf);
	}
	const cid = parseInt(data.cid, 10) || 0;
	// "category": the articles of a feed with a fixed topic keep their topic.
	const fixed = action === 'category' ? new Set((await feeds().list()).filter(f => f.target === 'topic').map(f => f.fid)) : new Set();
	if (action === 'category' && !(cid > 0 && await core.categories.exists(cid))) {
		throw keyError('error.category-missing');
	}
	const result = { done: 0, failed: 0, errors: [], memoryKeys: [] };
	let slot = 0;
	for (const key of list) {
		try {
			const overrides = overridesFor(data, key);
			switch (action) {
				case 'publish':
					// eslint-disable-next-line no-await-in-loop
					slot = await nextSlot(conf, slot ? slot + (conf.dripIntervalMin * MINUTE_MS) : 0, start);
					// eslint-disable-next-line no-await-in-loop
					await schedule(key, slot, actor, overrides, { drip: true, start });
					break;
				case 'skip':
					// eslint-disable-next-line no-await-in-loop
					await skip(key, actor);
					break;
				case 'hold':
					// eslint-disable-next-line no-await-in-loop
					await hold(key, actor, overrides);
					break;
				case 'requeue':
					// eslint-disable-next-line no-await-in-loop
					await requeue(key, actor);
					break;
				case 'remove':
					// eslint-disable-next-line no-await-in-loop
					await forget(key, actor);
					break;
				default: {
					const parsed = items.parseKey(key);
					if (fixed.has(parsed.fid)) {
						throw keyError('error.target-fixed');
					}
					if (parsed.memory) {
						result.memoryKeys.push(key);
						break;
					}
					// eslint-disable-next-line no-await-in-loop
					const item = await items.get(key);
					if (['published', 'moderation'].includes(item.status)) {
						throw keyError('error.already-published');
					}
					if (fixed.has(item.fid)) {
						throw keyError('error.target-fixed');
					}
					// eslint-disable-next-line no-await-in-loop
					await items.edit(await takeOver(item, actor), { cid, target: 'category' });
				}
			}
			result.done += 1;
		} catch (err) {
			result.failed += 1;
			if (result.errors.length < 5) {
				result.errors.push(err.message);
			}
		}
	}
	return result;
}

/**
 * Catch-up over a period: the chosen articles are published with the drip,
 * the others that were shown are skipped. An article received since the list
 * was loaded is in neither list: it stays in the queue.
 * @param {object} body { from, to, fid?, publish: string[], skip: string[], useArticleDate: boolean }
 */
async function catchup(body, actor) {
	const data = body && typeof body === 'object' ? body : {};
	const keysIn = list => new Set((Array.isArray(list) ? list : []).slice(0, MAX_BULK * 4).map(String));
	const chosen = keysIn(data.publish);
	const refused = keysIn(data.skip);
	const filter = { status: 'new', from: data.from, to: data.to, fid: data.fid };
	const all = await items.keysOf(filter, MAX_BULK * 4);
	const conf = await settings.get();
	await checkDailyCap(actor, chosen.size, conf);
	let published = 0;
	let skipped = 0;
	let slot = 0;
	const errors = []; // articles left in the queue, and why
	for (const key of all) {
		try {
			if (chosen.has(key)) {
				// eslint-disable-next-line no-await-in-loop
				slot = await nextSlot(conf, slot ? slot + (conf.dripIntervalMin * 60 * 1000) : 0);
				// eslint-disable-next-line no-await-in-loop
				const item = await schedule(key, slot, actor, {}, { drip: true });
				if (data.useArticleDate !== undefined && item.iid) {
					// eslint-disable-next-line no-await-in-loop
					await core.db.setObjectField(keys.item(item.iid), 'useArticleDate', data.useArticleDate ? '1' : '0');
				}
				published += 1;
			} else if (refused.has(key)) {
				// eslint-disable-next-line no-await-in-loop
				await skip(key, actor);
				skipped += 1;
			}
		} catch (err) {
			log.verbose(`catch-up: ${key} ${err.message}`);
			errors.push(err.message);
		}
	}
	await audit.add({ uid: actor.uid, type: 'publish', action: 'catchup', data: { published, skipped } });
	return { published, skipped, failed: errors.length, errors: errors.slice(0, 5) };
}

/* ---------- loop ---------- */

/** Scheduler task: publishes due items within the hourly cap. */
async function runDue() {
	const { paused, wiped, testMode } = state.get();
	if (paused || wiped || testMode) {
		return { published: 0 };
	}
	const conf = await settings.get();
	const room = conf.maxPerHour - await publishedLastHour();
	if (room <= 0) {
		return { published: 0 };
	}
	const iids = await core.db.getSortedSetRangeByScore(keys.itemsDue(), 0, room, '-inf', Date.now());
	let published = 0;
	for (const iid of iids) {
		if (state.get().paused || state.get().wiped || state.get().testMode) {
			break;
		}
		// eslint-disable-next-line no-await-in-loop
		const item = await items.getStored(iid);
		if (!item || item.status !== 'scheduled') {
			// eslint-disable-next-line no-await-in-loop
			await core.db.sortedSetRemove(keys.itemsDue(), iid);
			continue;
		}
		const actor = deciderOf(item);
		try {
			// eslint-disable-next-line no-await-in-loop
			const result = await publishStored(item, actor, {}, { recorded: true });
			if (result.status === 'published' || result.status === 'moderation') {
				published += 1;
			}
		} catch (err) {
			const message = String(err.message);
			if (message.includes('error.hourly-cap')) {
				break;
			}
			if (/error\.(paused|wiped|publish-running|already-published)/.test(message)) {
				// Not a failure of the article: another process is on it, or the
				// plugin was paused meanwhile. Tried again at the next run.
				log.verbose(`due item ${iid}: ${message}`);
				continue;
			}
			// Anything else would be retried every minute without anyone
			// knowing: the article goes to "En échec" with the reason, unless
			// its topic was created before the error.
			// eslint-disable-next-line no-await-in-loop
			const current = await items.getStored(iid).catch(() => null);
			if (current && current.status === 'scheduled') {
				// eslint-disable-next-line no-await-in-loop
				await fail(current, err, actor).catch(e => log.error(`could not record the failure of item ${iid}`, e));
			}
		}
	}
	return { published };
}

/**
 * Auto mode: new articles of an automatic feed are scheduled with the drip,
 * under the feed's own bot (or the default one). Called after a fetch.
 */
async function scheduleAuto(feed, entries) {
	const { paused, wiped, testMode } = state.get();
	if (!entries.length || paused || wiped) {
		return 0;
	}
	if (testMode) {
		await audit.add({ uid: 0, type: 'publish', action: 'auto-test', data: { fid: feed.fid, name: feed.name, count: entries.length } });
		return 0;
	}
	const conf = await settings.get();
	let slot = 0;
	let count = 0;
	// Oldest first, so that the forum gets them in the feed's order.
	const ordered = entries.slice().sort((a, b) => (a.date || 0) - (b.date || 0));
	for (const entry of ordered) {
		// eslint-disable-next-line no-await-in-loop
		slot = await nextSlot(conf, slot ? slot + (conf.dripIntervalMin * 60 * 1000) : 0);
		try {
			// eslint-disable-next-line no-await-in-loop
			await items.materialize({ ...entry, fid: feed.fid }, {
				status: 'scheduled', scheduledAt: slot, decidedBy: 0, decidedLevel: 'system', decidedAt: Date.now(),
			});
		} catch (err) {
			if (String(err.message).includes('error.already-decided')) {
				continue; // another process (or a person) decided it meanwhile
			}
			throw err;
		}
		count += 1;
	}
	if (count) {
		await audit.add({ uid: 0, type: 'publish', action: 'auto', data: { fid: feed.fid, name: feed.name, count } });
	}
	return count;
}

/* ---------- NodeBB hooks ---------- */

/** filter:user.posts.isReady: no post delay for a bot while the plugin publishes with it. */
async function onIsReady(data) {
	if (data && data.user && publishing.has(parseInt(data.user.uid, 10))) {
		data.shouldIgnoreDelays = true;
	}
	return data;
}

/** Removes a marker that is not one of ours (forged, or from another process run). */
function stripMarker(data) {
	if (data && Object.prototype.hasOwnProperty.call(data, MARKER)) {
		delete data[MARKER];
	}
}

/**
 * filter:post.shouldQueue (topics and replies): option "send the
 * publications of non-admin Publishers to moderation". Only a marker being
 * created right now in this process counts; anything else is removed.
 */
async function onShouldQueue(hookData) {
	const payload = hookData && hookData.data;
	const marker = markerOf(payload);
	const entry = marker && pending.get(marker.n);
	if (!entry) {
		stripMarker(payload);
		return hookData;
	}
	if (entry.forceQueue) {
		hookData.shouldQueue = true;
	}
	return hookData;
}

/**
 * filter:topic.post: article date as topic date, when asked (past dates
 * only). Our creation running in this process, or our topic coming back
 * from the moderation queue with the token recorded on its item.
 */
async function onTopicPost(data) {
	const marker = markerOf(data);
	if (!marker) {
		stripMarker(data);
		return data;
	}
	const entry = pending.get(marker.n);
	let timestamp = entry ? entry.timestamp : 0;
	if (!entry) {
		const item = data.fromQueue ? await queuedItemOf(marker) : null;
		if (!item) {
			stripMarker(data);
			return data;
		}
		timestamp = item.queueTimestamp;
	}
	if (timestamp > 0 && timestamp < Date.now()) {
		data.timestamp = timestamp;
	}
	return data;
}

/** Links a topic (or a reply, topic being its post) posted through our composer to its article. */
async function linkComposed(topic, data, isReply = false) {
	const uid = parseInt(data && data.uid, 10);
	if (!(uid > 0)) {
		return;
	}
	const pendingCompose = await core.db.getObject(keys.compose(uid));
	if (!pendingCompose || !pendingCompose.iid) {
		return;
	}
	const proof = data[COMPOSE_MARKER];
	let matches;
	if (typeof proof === 'string' && TOKEN.test(proof)) {
		// The forum script added the link token: an exact proof.
		matches = sameSecret(pendingCompose.link, sha256(proof));
	} else if (isReply || parseInt(pendingCompose.tid, 10) > 0) {
		return; // a reply has no title to compare: only the token proves it
	} else {
		// No token (composer opened another way): same title only. A missed
		// link leaves the article in "De côté"; a wrong one would hide it.
		matches = String(pendingCompose.title || '').trim().toLowerCase() === String(topic.title || '').trim().toLowerCase();
	}
	if (!matches) {
		return;
	}
	const item = await items.getStored(pendingCompose.iid);
	await core.db.delete(keys.compose(uid));
	if (item && !['published', 'moderation'].includes(item.status)) {
		// The person may have removed the hosted image from the text.
		if (item.hostedFile && await hosting.release(item.hostedFile)) {
			item.hostedFile = '';
		}
		await markPublished(item, topic, { hostedFile: item.hostedFile, botUid: uid, cid: parseInt(topic.cid, 10), reply: isReply ? 1 : 0, topicTitle: !isReply && typeof data.title === 'string' ? data.title : pendingCompose.title });
		await content.remove(item.iid);
		await countDaily({ uid, level: await require('./access').getLevel(uid) || 'publish' }, 1);
		await audit.add({ uid, type: 'publish', action: 'composed', data: { iid: item.iid, tid: topic.tid, title: decodeBasicEntities(String(topic.title || item.title || '')).slice(0, 255) } });
	}
}

/** Our topic (or reply) left the moderation queue: record, then its continuation. */
async function acceptQueued(item, topic) {
	const done = await markPublished(item, topic);
	const parts = await content.takeParts(item.iid);
	const conf = await settings.get();
	const forceQueue = conf.queueNonAdminPublishers && !isAdminLevel({ level: item.decidedLevel || 'system' });
	await finishPublication(done, done.tid, item.botUid, parts, forceQueue);
	await audit.add({ uid: 0, type: 'publish', action: 'accepted', data: { iid: item.iid, tid: topic.tid, title: decodeBasicEntities(String((!item.reply && topic.title) || item.topicTitle || item.title || '')).slice(0, 255) } });
}

/**
 * action:topic.post: our topic accepted from the moderation queue (its
 * continuation replies follow), or a topic posted through our composer.
 */
async function onTopicPosted({ topic, data }) {
	try {
		const marker = markerOf(data);
		if (marker && data.fromQueue) {
			const item = await queuedItemOf(marker);
			if (item && !item.reply) {
				await acceptQueued(item, topic);
			}
			return;
		}
		if (!marker) {
			await linkComposed(topic, data || {});
		}
	} catch (err) {
		log.error('could not link a new topic to its article', err);
	}
}

/**
 * action:topic.reply: our reply accepted from the moderation queue (its
 * continuation follows), or a reply posted through our composer. A marker
 * alone proves nothing: the token of the record does.
 */
async function onTopicReplied({ post, data }) {
	try {
		const marker = markerOf(data);
		if (marker && data.fromQueue) {
			const item = await queuedItemOf(marker);
			if (item && item.reply) {
				await acceptQueued(item, post);
			}
			return;
		}
		if (!marker && data && data[COMPOSE_MARKER]) {
			await linkComposed(post, data, true);
		}
	} catch (err) {
		log.error('could not link a new reply to its article', err);
	}
}

/** A publication refused by a moderator: "En échec", its text and hosted image go. */
async function markRejected(item) {
	await hosting.release(item.hostedFile);
	await items.setStatus(item, 'failed', { error: `[[${NAMESPACE}:error.rejected]]`, queueId: '', queueNonce: '', hostedFile: '' });
	await content.remove(item.iid);
	await bumpStats(item.fid, 'failed');
}

/**
 * action:post-queue:removeFromQueue: a refused publication becomes "failed".
 * NodeBB gives the whole queue entry ({ id, type, data }): the marker is in
 * its inner data.
 */
async function onQueueRemoved({ data: entry }) {
	const marker = markerOf(entry && entry.data);
	if (!marker || !(await queuedItemOf(marker).catch(() => null))) {
		return;
	}
	// An accepted topic fires this hook too; give action:topic.post time to run first.
	setTimeout(async () => {
		try {
			const item = await queuedItemOf(marker);
			if (item) {
				await markRejected(item);
			}
		} catch (err) {
			log.error('could not update a refused publication', err);
		}
	}, 5000).unref();
}

/**
 * A topic of the plugin was purged: its record goes (the article does not
 * come back), or, with "republishAfterPurge", goes back to "Nouveaux" as a
 * "queued" record. Counted in the feed's "Supprimés".
 */
function forgetTopics(tids, actorUid) {
	return forgetPublished(keys.topics(), tids, actorUid, tid => ({ tid }));
}

/**
 * Same for the replies of the plugin in existing topics, by post. Only the
 * first message of an article counts; the topic is left alone.
 */
function forgetReplies(pids, actorUid) {
	return forgetPublished(keys.replies(), pids, actorUid, (pid, item) => ({ tid: item.tid, pid }));
}

/** index: sorted set "topic or post -> item"; describe: its ids for the journal. */
async function forgetPublished(index, ids, actorUid, describe) {
	const list = ids.map(t => parseInt(t, 10)).filter(Boolean);
	if (!list.length) {
		return 0;
	}
	const conf = await settings.get();
	const scores = await core.db.sortedSetScores(index, list);
	let count = 0;
	for (const [i, iid] of scores.entries()) {
		if (!iid) {
			continue;
		}
		// eslint-disable-next-line no-await-in-loop
		const item = await items.getStored(iid);
		// eslint-disable-next-line no-await-in-loop
		await core.db.sortedSetRemove(index, list[i]);
		if (!item) {
			continue;
		}
		// NodeBB removed the hosted file with the post, unless the forum keeps
		// unused uploads; a file another post shows stays.
		// eslint-disable-next-line no-await-in-loop
		await hosting.release(item.hostedFile);
		const back = conf.republishAfterPurge && item.status === 'published';
		if (back) {
			// Straight back to "Nouveaux" with its record (every process at once,
			// even if the feed no longer carries it); the fingerprint stays.
			// eslint-disable-next-line no-await-in-loop
			await items.setStatus(item, 'queued', {
				tid: 0, pid: 0, publishedAt: 0, topicTitle: '', parts: 0, partsError: '', queueId: '', queueNonce: '',
				hostedFile: '', imageNote: '', longNote: '', scheduledAt: 0, reply: 0,
				...(item.reply ? { cid: 0 } : {}), // the category of the topic was never a choice
				error: '', decidedBy: 0, decidedLevel: 'system', decidedAt: Date.now(),
			});
		} else {
			// eslint-disable-next-line no-await-in-loop
			await items.destroy(item);
		}
		// eslint-disable-next-line no-await-in-loop
		await bumpStats(item.fid, 'deleted');
		// eslint-disable-next-line no-await-in-loop
		await audit.add({ uid: actorUid || 0, type: 'purge', action: item.reply ? 'reply' : 'topic', data: { ...describe(list[i], item), title: item.title, requeued: back } });
		count += 1;
	}
	return count;
}

/** action:topics.purge */
async function onTopicsPurge({ topics: purged, uid }) {
	if (state.get().wiped) {
		return;
	}
	try {
		await forgetTopics((purged || []).map(t => t && t.tid), uid);
	} catch (err) {
		log.error('could not clean up purged topics', err);
	}
}

/**
 * action:post.edit: a hosted image taken out of a post goes at once when no
 * other post shows it. Any post: a member may have used the image too.
 */
async function onPostEdit({ post }) {
	if (state.get().wiped || !post || !post.changed) {
		return;
	}
	try {
		const removed = await hosting.releaseFrom(post.oldContent, post.newContent);
		const iid = removed.length ? await core.db.sortedSetScore(keys.replies(), post.pid) ||
			await core.db.sortedSetScore(keys.topics(), post.tid) : 0;
		const item = iid ? await items.getStored(iid) : null;
		if (item && removed.includes(item.hostedFile)) {
			await core.db.setObjectField(keys.item(item.iid), 'hostedFile', ''); // the card no longer says "hosted"
		}
	} catch (err) {
		log.error('could not clean up the images of an edited post', err);
	}
}

/**
 * action:posts.purge (posts purged alone or with their topic): same thing,
 * also for a topic whose record has expired. A reply of the plugin takes its
 * record with it.
 */
async function onPostsPurge({ posts: purged, uid }) {
	if (state.get().wiped) {
		return;
	}
	try {
		for (const post of purged || []) {
			// eslint-disable-next-line no-await-in-loop
			await hosting.releaseFrom(post && post.content);
		}
		await forgetReplies((purged || []).map(post => post && post.pid), uid);
	} catch (err) {
		log.error('could not clean up the images of purged posts', err);
	}
}

/**
 * Daily safety net: articles "En modération" whose queue entry is gone
 * (refused while the plugin was off, or before 0.4.3).
 */
async function checkQueue() {
	const iids = await core.db.getSortedSetRange(keys.itemsByStatus('moderation'), 0, 499);
	let rejected = 0;
	for (const iid of iids) {
		// eslint-disable-next-line no-await-in-loop
		const item = await items.getStored(iid);
		// eslint-disable-next-line no-await-in-loop
		if (item && item.queueId && !(await core.db.isSortedSetMember('post:queue', item.queueId))) {
			// Read again: it may have been accepted this very moment.
			// eslint-disable-next-line no-await-in-loop
			const current = await items.getStored(iid);
			if (current && current.status === 'moderation') {
				// eslint-disable-next-line no-await-in-loop
				await markRejected(current);
				rejected += 1;
			}
		}
	}
	return rejected;
}

/** Daily safety net: topics (and replies, below) purged while the plugin was off. */
function checkTopics() {
	return checkPublished(keys.topics(), tids => core.topics.exists(tids), forgetTopics);
}

function checkReplies() {
	return checkPublished(keys.replies(), pids => core.posts.exists(pids), forgetReplies);
}

async function checkPublished(index, existing, forgetGone) {
	let removed = 0;
	const total = await core.db.sortedSetCard(index);
	for (let start = 0; start < total; start += 500) {
		// eslint-disable-next-line no-await-in-loop
		const tids = await core.db.getSortedSetRange(index, start, start + 499);
		if (!tids.length) {
			break;
		}
		// eslint-disable-next-line no-await-in-loop
		const exists = await existing(tids);
		const gone = tids.filter((tid, i) => !exists[i]);
		// eslint-disable-next-line no-await-in-loop
		removed += await forgetGone(gone, 0);
		start -= gone.length;
	}
	return removed;
}

module.exports = {
	MARKER,
	COMPOSE_MARKER,
	publish,
	publishStored,
	schedule,
	respace,
	respacePlan,
	dripPreview,
	hold,
	skip,
	requeue,
	update,
	preview,
	measure,
	checkImage,
	cardImage,
	compose,
	draft,
	claimDraft,
	forget,
	clear,
	bulk,
	catchup,
	runDue,
	scheduleAuto,
	checkTopics,
	checkReplies,
	checkQueue,
	onIsReady,
	onShouldQueue,
	onTopicPost,
	onTopicPosted,
	onTopicReplied,
	onQueueRemoved,
	onTopicsPurge,
	onPostEdit,
	onPostsPurge,
	// exported for tests
	_publishing: publishing,
	_pending: pending,
	_dayKey: dayKey,
};
