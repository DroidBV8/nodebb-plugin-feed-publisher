'use strict';

/*
 * content.js
 * Rôle : le texte complet des articles.
 * - Mode de contenu d'un flux : "auto" (texte du flux, ou de la page de
 *   l'article s'il est nettement plus long), "feed" (texte du flux seulement),
 *   "excerpt" (extrait). Réglage par flux, sinon réglage global.
 * - Cache mémoire séparé du cache des articles (pour ne jamais chasser un
 *   article de la file) : textes des flux et pages extraites, borné en octets
 *   et en durée. Chaque process a le sien.
 * - Extraction d'une page : même téléchargement protégé que les flux (SSRF,
 *   taille, délai, redirections revérifiées), page limitée à 2 Mo, une seule
 *   extraction à la fois par process, puis Mozilla Readability (le mode
 *   lecture de Firefox) et la liste blanche de sanitize.js, dans le fil séparé
 *   de reader.js : une page piégée ne bloque pas le forum (0.5.0).
 * - Texte d'un article décidé : copié en base ("feed-publisher:content:{iid}")
 *   au moment de la décision, effacé une fois le sujet publié. Le même
 *   enregistrement garde le titre et le texte écrits à la main dans la
 *   fenêtre « Éditer » (champs customTitle, customBody).
 * - Image de la page (0.4.1) : la page lue pour le texte donne aussi son
 *   og:image (ou twitter:image), prise comme image principale quand le flux
 *   n'en a pas. Aucune requête de plus : seulement quand la page est lue de
 *   toute façon (mode "auto" et modèle qui utilise le texte complet).
 * Ne fait pas : aucune publication, aucune coupe. Un texte plus grand que la
 * limite réglée est refusé avec un message, jamais tronqué.
 * Attention : le HTML d'une page est hostile ; il ne sort d'ici qu'après
 * Readability ET la liste blanche (reader-thread.js). Ne jamais lire du HTML
 * du web dans ce fichier.
 */

const keys = require('./keys');
const fetcher = require('./fetcher');
const reader = require('./reader');
const sanitize = require('./sanitize');
const { readRules } = require('./strip');
const { NAMESPACE } = require('./constants');
const { keyError } = require('./errors');
const { core, log } = require('./nodebb');

// Lazy: feeds.js requires this module.
const feeds = () => require('./feeds');

const MODES = Object.freeze(['auto', 'feed', 'excerpt']);
/** Largest page handed to Readability (its DOM costs about 15 times the HTML). */
const PAGE_MAX_BYTES = 2 * 1024 * 1024;
/** A page wins over the feed text when its text is this much longer. */
const PAGE_ADVANTAGE = 1.2;
/** Below this many characters, Readability's result is not trusted. */
const PAGE_MIN_CHARS = 200;
const PAGE_TTL_MS = 60 * 60 * 1000;
/** A page refused by the reader is tried again after this delay. */
const PAGE_REFUSED_MS = 10 * 60 * 1000;
const MAX_WAITING = 10;
/** Download problems that have their own message for an article page. */
const PAGE_ERRORS = Object.freeze(['http-status', 'bot-check', 'timeout', 'dns', 'too-large', 'forbidden-address', 'forbidden-port',
	'too-many-redirects', 'network', 'invalid-url', 'invalid-scheme', 'credentials-in-url', 'bad-content-type', 'bad-encoding']);
/** Refusals of the reader that have their own message for an article page. */
const READ_ERRORS = Object.freeze({
	'too-complex': 'error.page-too-complex',
	'too-slow': 'error.page-too-slow',
	'reader-busy': 'error.content-busy',
	'reader-unavailable': 'error.reader-unavailable',
});

/* ---------- memory cache (oldest first, bounded) ---------- */

let limits = { maxBytes: 16 * 1024 * 1024, ttlMs: 24 * 60 * 60 * 1000 };
/** key -> { value, size, at, ttl } ; Map keeps insertion order (oldest first). */
const store = new Map();
let totalBytes = 0;
/** Images of the pages already read: page address -> { image, until }, oldest first. */
const pageImages = new Map();

function sizeOf(value) {
	return ((value.text ? value.text.length : 0) * 2) + 256;
}

function drop(key) {
	const entry = store.get(key);
	if (entry) {
		store.delete(key);
		totalBytes -= entry.size;
	}
}

function enforce() {
	while (totalBytes > limits.maxBytes && store.size) {
		drop(store.keys().next().value);
	}
}

function put(key, value, ttl) {
	drop(key);
	const entry = { value, size: sizeOf(value), at: Date.now(), ttl: ttl || limits.ttlMs };
	if (entry.size > limits.maxBytes) {
		return; // larger than the whole budget: not cached, fetched again when needed
	}
	store.set(key, entry);
	totalBytes += entry.size;
	enforce();
}

function get(key) {
	const entry = store.get(key);
	if (!entry) {
		return null;
	}
	if (Date.now() - entry.at > entry.ttl) {
		drop(key);
		return null;
	}
	return entry.value;
}

/** Applies the memory settings. */
function configure(conf) {
	limits = {
		maxBytes: conf.contentCacheMb * 1024 * 1024,
		ttlMs: conf.cacheTtlHours * 60 * 60 * 1000,
	};
	enforce();
}

const feedKey = (fid, hash) => `f:${fid}:${hash}`;
/** The same page may be cleaned in another way by another feed. */
const pageKey = (url, remove) => `p:${remove.length ? `${remove.join(' ')} ` : ''}${url}`;

/**
 * Converts (in the thread) and keeps the full text of freshly read entries.
 * An article refused by the reader has no full text; its excerpt stays.
 */
async function remember(fid, entries, conf) {
	const withHtml = entries.filter(entry => entry.html);
	const values = await reader.readTexts(withHtml, conf.contentMaxKb * 1024, feeds().forumLang());
	withHtml.forEach((entry, i) => {
		if (values[i]) {
			put(feedKey(fid, entry.hash), values[i]);
		}
	});
}

/** Forgets the texts of a feed (feed removed or its address changed). */
function forgetFeed(fid) {
	const prefix = `f:${fid}:`;
	Array.from(store.keys()).filter(key => key.startsWith(prefix)).forEach(drop);
}

function clear() {
	store.clear();
	pageImages.clear();
	totalBytes = 0;
}

function stats() {
	return { entries: store.size, bytes: totalBytes, maxBytes: limits.maxBytes };
}

/* ---------- modes ---------- */

/** Content mode of a feed: its own, else the global default. */
function modeOf(feed, conf) {
	const own = feed && feed.contentMode;
	return MODES.includes(own) ? own : (MODES.includes(conf.defaultContentMode) ? conf.defaultContentMode : 'auto');
}

/* ---------- images of the pages ---------- */

/*
 * Address of the image of the pages already read (never the image itself):
 * kept longer than the text of the page, so that the cards of the queue do
 * not read a page again. '' = the page gives none, or could not be read.
 */
const PAGE_IMAGES_MAX = 2000;
/** A page that could not be read is tried again after this delay. */
const PAGE_IMAGE_RETRY_MS = 10 * 60 * 1000;

function rememberPageImage(url, image, ttl) {
	pageImages.delete(url);
	pageImages.set(url, { image: image || '', until: Date.now() + ttl });
	while (pageImages.size > PAGE_IMAGES_MAX) {
		pageImages.delete(pageImages.keys().next().value);
	}
}

/** Image of a page this process has read: an address, '' (none), or null (page not read). */
function knownPageImage(url) {
	const entry = pageImages.get(url);
	if (!entry) {
		return null;
	}
	if (Date.now() > entry.until) {
		pageImages.delete(url);
		return null;
	}
	return entry.image;
}

/* ---------- page extraction ---------- */

let running = 0;
const waiting = [];

/**
 * One extraction at a time per process: a Readability DOM is heavy. The
 * slot goes straight to the next waiting call, so that no new call can slip
 * in between.
 */
async function exclusive(task) {
	if (running) {
		if (waiting.length >= MAX_WAITING) {
			throw keyError('error.content-busy');
		}
		await new Promise(resolve => waiting.push(resolve));
	} else {
		running = 1;
	}
	try {
		return await task();
	} finally {
		const next = waiting.shift();
		if (next) {
			next();
		} else {
			running = 0;
		}
	}
}

/**
 * Main text of a web page, as safe Markdown, and the page's own image.
 * Throws a translated error. The text keeps every image: the copy of the
 * lead image is removed when the text is used (resolve), whatever it is.
 * @returns {Promise<{text?: string, tooLarge?: number, image: string}>}
 */
async function extractPage(url, conf, feed = null) {
	const remove = readRules(feed && feed.removeRules).blocks;
	const key = pageKey(url, remove);
	const known = () => {
		const cached = get(key);
		if (cached && cached.refused) {
			throw keyError(cached.refused);
		}
		return cached;
	};
	const cached = known();
	if (cached) {
		return cached;
	}
	return exclusive(async () => {
		// Read (or refused) by another call while this one was waiting.
		const meanwhile = known();
		if (meanwhile) {
			return meanwhile;
		}
		let result;
		const maxBytes = Math.min(PAGE_MAX_BYTES, conf.fetchMaxSizeMb * 1024 * 1024);
		try {
			result = await fetcher.fetchUrl(url, {
				...feeds().fetchOptions(conf),
				maxBytes,
				accept: 'text/html, application/xhtml+xml;q=0.9, */*;q=0.1',
			});
		} catch (err) {
			// Readable reason, built from known codes only (and numbers).
			const code = PAGE_ERRORS.includes(err.code) ? err.code : 'unknown';
			let detail = '';
			if (code === 'http-status' && /^\d{3}$/.test(String(err.detail))) {
				detail = `, ${err.detail}`;
			} else if (code === 'too-large') {
				detail = `, ${Math.round((maxBytes / 1024 / 1024) * 10) / 10}`;
			}
			throw new Error(`[[${NAMESPACE}:page-error.${code}${detail}]]`, { cause: err });
		}
		if (!/html|xml/i.test(result.contentType || '')) {
			throw keyError('error.page-not-html');
		}
		const html = fetcher.decodeBody(result.body, result.contentType);
		let value;
		try {
			value = await reader.readPage(html, {
				url: String(result.finalUrl),
				minChars: PAGE_MIN_CHARS,
				maxBytes: conf.contentMaxKb * 1024,
				maxUrlLength: fetcher.MAX_URL_LENGTH,
				lang: feeds().forumLang(),
				remove,
			});
		} catch (err) {
			log.verbose(`page extraction failed for ${url}: ${err.message}`);
			const refused = READ_ERRORS[err.code] || 'error.page-unreadable';
			if (!reader.TEMPORARY.includes(err.code)) {
				put(key, { refused }, PAGE_REFUSED_MS);
			}
			throw keyError(refused);
		}
		value.image = value.image || '';
		put(key, value, PAGE_TTL_MS);
		rememberPageImage(url, value.image, limits.ttlMs);
		return value;
	});
}

/** Full text given by the feed: memory, else a new download of the feed. */
async function feedText(item, feed, conf) {
	const cached = get(feedKey(item.fid, item.hash));
	if (cached) {
		return cached;
	}
	if (!feed || !feed.url) {
		return null;
	}
	let parsed;
	let finalUrl;
	try {
		const result = await fetcher.fetchUrl(feed.url, feeds().fetchOptions(conf));
		({ finalUrl } = result);
		const xml = fetcher.decodeBody(result.body, result.contentType);
		parsed = await reader.readFeed(xml, feeds().parseLimits(conf, feed));
	} catch (err) {
		log.verbose(`feed ${item.fid} could not be read again for item ${item.hash}: ${err.message}`);
		return null;
	}
	// An article of an older page (history.js) is no longer in the first one.
	const entry = parsed.items.find(e => e.hash === item.hash) ||
		await feeds().findOlder(item, feed, conf, parsed, String(finalUrl));
	if (!entry) {
		return null;
	}
	try {
		await remember(item.fid, [entry], conf);
	} catch (err) {
		log.verbose(`text of item ${item.hash} not read: ${err.message}`);
		return null;
	}
	return get(feedKey(item.fid, item.hash));
}

function tooLargeError(value, conf) {
	return keyError('error.content-too-large', Math.ceil(value.tooLarge / 1024), conf.contentMaxKb);
}

/**
 * Full text of an article.
 * @param {object} item
 * @param {object|null} feed
 * @param {object} conf settings
 * @param {'auto'|'feed'} rule
 * @returns {Promise<{text: string, source: 'feed'|'page', pageError?: string}>}
 */
async function full(item, feed, conf, rule) {
	// A decided item keeps the text it was given: the extracted page as is,
	// the feed text as the candidate to compare with the page.
	let storedFeed = null;
	if (item.iid) {
		const stored = await load(item.iid);
		if (stored && stored.source === 'page' && rule === 'auto') {
			return { text: stored.text, source: 'page', image: stored.image || '' };
		}
		if (stored && stored.source === 'feed') {
			storedFeed = { text: stored.text };
		}
	}
	if (rule === 'feed') {
		const fromFeed = storedFeed || await feedText(item, feed, conf);
		if (!fromFeed) {
			throw keyError('error.content-unavailable');
		}
		if (fromFeed.tooLarge) {
			throw tooLargeError(fromFeed, conf);
		}
		return { text: fromFeed.text, source: 'feed' };
	}
	// auto: the page when it is clearly longer than what the feed gives.
	let page = null;
	let pageError = null;
	if (item.link) {
		try {
			page = await extractPage(item.link, conf, feed);
		} catch (err) {
			pageError = err;
		}
	}
	if (page && page.tooLarge) {
		// The page is longer than the limit, so longer than what the feed
		// gives: falling back to the feed text would publish a cut article.
		throw tooLargeError(page, conf);
	}
	const fromFeed = storedFeed || (page ? get(feedKey(item.fid, item.hash)) : await feedText(item, feed, conf));
	if (page) {
		const feedLength = fromFeed && fromFeed.text ? sanitize.textLength(fromFeed.text) : 0;
		if (!feedLength || sanitize.textLength(page.text) > feedLength * PAGE_ADVANTAGE) {
			if (item.iid) {
				// What the preview showed is what gets published, by any process.
				await persist(item.iid, page.text, 'page', page.image);
			}
			return { text: page.text, source: 'page', image: page.image };
		}
	}
	if (fromFeed && fromFeed.text) {
		// Said on the card and in the preview: the page could not be read.
		return { text: fromFeed.text, source: 'feed', pageError: pageError ? pageError.message : '' };
	}
	if (fromFeed && fromFeed.tooLarge) {
		throw tooLargeError(fromFeed, conf);
	}
	throw pageError || keyError('error.content-unavailable');
}

/**
 * Texts a template needs.
 * @param {{text: boolean, content: boolean}} wants
 * @returns {Promise<{text?: string, content?: string, source: string, mode: string, pageError?: string}>}
 */
async function resolve(item, feed, conf, wants) {
	const mode = modeOf(feed, conf);
	const out = { mode, source: 'excerpt' };
	if (wants.text && mode === 'excerpt') {
		out.text = item.excerpt || '';
	}
	if (wants.content || (wants.text && mode !== 'excerpt')) {
		const result = await full(item, feed, conf, mode === 'feed' ? 'feed' : 'auto');
		out.source = result.source;
		out.pageError = result.pageError || '';
		// The template shows the lead image above the text: its copies go.
		const { text, caption } = sanitize.takeLeadImage(result.text, item.image);
		out.caption = caption; // goes under the image of the template
		if (wants.text && mode !== 'excerpt') {
			out.text = text;
		}
		if (wants.content) {
			out.content = text;
		}
	}
	return out;
}

/**
 * Image of the article page, for an article whose feed gives none: only
 * when the page is read anyway (mode "auto", text from the page wanted by
 * the template). Same download and memory as the text; never throws.
 */
async function pageImage(item, feed, conf) {
	if (item.image || !item.link || modeOf(feed, conf) !== 'auto') {
		return '';
	}
	if (item.iid) {
		const stored = await load(item.iid);
		if (stored && stored.source === 'page') {
			return stored.image || '';
		}
	}
	try {
		const page = await extractPage(item.link, conf, feed);
		return page.image || '';
	} catch (err) {
		if (!/error\.(content-busy|reader-unavailable)/.test(err.message)) {
			rememberPageImage(item.link, '', PAGE_IMAGE_RETRY_MS);
		}
		return ''; // the text resolution says why the page could not be read
	}
}

/* ---------- stored texts (decided items) ---------- */

async function load(iid) {
	const data = await core.db.getObject(keys.content(iid));
	return data && typeof data.text === 'string' ? data : null;
}

async function persist(iid, text, source, image) {
	const fields = { text, source: source || 'feed', at: Date.now() };
	if (image) {
		fields.image = image; // the page's own image (og:image), for another process
	}
	await core.db.setObject(keys.content(iid), fields);
}

/**
 * Called when an item gets its record: copies the feed text this process
 * holds, so that a later publication (maybe by another process) has it.
 */
async function capture(item) {
	const value = get(feedKey(item.fid, item.hash));
	if (value && value.text) {
		await persist(item.iid, value.text, 'feed');
	}
}

async function remove(iid) {
	await core.db.delete(keys.content(iid));
}

/** Title and text written by hand in the ACP editor, or null. */
async function loadCustom(iid) {
	const data = await core.db.getObjectFields(keys.content(iid), ['customTitle', 'customBody']);
	const title = data && typeof data.customTitle === 'string' ? data.customTitle : '';
	const body = data && typeof data.customBody === 'string' ? data.customBody : '';
	return title || body ? { title, body } : null;
}

/** Keeps (or, both empty, forgets) the hand-written title and text. */
async function saveCustom(iid, custom) {
	if (custom.title || custom.body) {
		await core.db.setObject(keys.content(iid), { customTitle: custom.title || '', customBody: custom.body || '' });
	} else {
		await core.db.deleteObjectFields(keys.content(iid), ['customTitle', 'customBody']);
	}
}

/** Parts of a post waiting for its topic to leave the moderation queue. */
async function saveParts(iid, parts) {
	await core.db.setObjectField(keys.content(iid), 'parts', JSON.stringify(parts));
}

async function takeParts(iid) {
	const raw = await core.db.getObjectField(keys.content(iid), 'parts');
	if (!raw) {
		return [];
	}
	await core.db.deleteObjectField(keys.content(iid), 'parts');
	try {
		const parts = JSON.parse(raw);
		return Array.isArray(parts) ? parts.filter(p => typeof p === 'string') : [];
	} catch (err) {
		return [];
	}
}

module.exports = {
	MODES,
	configure,
	remember,
	forgetFeed,
	clear,
	stats,
	modeOf,
	resolve,
	pageImage,
	knownPageImage,
	extractPage,
	load,
	persist,
	capture,
	remove,
	loadCustom,
	saveCustom,
	saveParts,
	takeParts,
	// exported for tests
	_put: put,
	_get: get,
	_feedKey: feedKey,
	_exclusive: exclusive,
	_PAGE_IMAGES_MAX: PAGE_IMAGES_MAX,
	_rememberPageImage: rememberPageImage,
	PAGE_MAX_BYTES,
};
