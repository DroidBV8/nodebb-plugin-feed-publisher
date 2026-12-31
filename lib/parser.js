'use strict';

/*
 * parser.js
 * Rôle : lire le XML d'un flux RSS ou Atom (rss-parser, en mode parseString
 * uniquement) et normaliser chaque entrée en un petit objet sûr :
 *   { hash, title, link, date, author, excerpt, image, categories, relay }.
 * - hash : empreinte SHA-256 du guid (ou du lien, ou du titre), qui sert à
 *   reconnaître un article d'une récupération à l'autre.
 * - titre et auteur en texte brut, sans caractères de contrôle, bornés.
 * - extrait en Markdown sûr (sanitize.js), borné en octets.
 * - liens et images limités à http(s) ; lien sans paramètres de suivi (1.0.5).
 * - relay : page de l'article sur le site du flux, quand ce flux relaie les
 *   articles d'autres sites (1.0.5).
 * Ne fait pas : aucun téléchargement (rss-parser ne reçoit jamais d'URL),
 * aucun filtrage par âge ou doublon (feeds.js).
 * Un article refusé par guard.js (HTML piégé) est écarté seul et compté dans
 * "refused" ; les autres passent.
 * Appelé seulement dans le fil séparé (reader-thread.js), jamais dans le
 * process du forum.
 * Attention : le XML brut et l'objet parsé ne sont jamais conservés ; seuls
 * les objets normalisés sortent d'ici. xml2js (via sax) ne résout pas les
 * entités externes ni les DTD : pas de XXE ni de « billion laughs ».
 */

const crypto = require('node:crypto');
const Parser = require('rss-parser');
const guard = require('./guard');
const links = require('./links');
const sanitize = require('./sanitize');
const { strip } = require('./strip');
const videos = require('./videos');
const { MAX_URL_LENGTH } = require('./constants');

const MAX_AUTHOR = 100;
const MAX_CATEGORIES = 10;
const MAX_CATEGORY_LENGTH = 50;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif)(\?|#|$)/i;

const rssParser = new Parser({
	customFields: {
		item: [
			['media:content', 'mediaContent', { keepArray: true }],
			['media:thumbnail', 'mediaThumbnail', { keepArray: true }],
			['media:group', 'mediaGroup'],
			['content:encoded', 'contentEncoded'],
			['dc:creator', 'dcCreator'],
		],
	},
});

/** Error with a stable code, shown in the ACP as fetch-error.<code>. */
class ParseError extends Error {
	constructor(code, detail) {
		super(`parse failed: ${code}`);
		this.code = code;
		this.detail = detail ? String(detail).slice(0, 200) : '';
	}
}

/** Returns an absolute http(s) URL, or '' (also for an endless one). */
function safeUrl(value, base) {
	if (!value || typeof value !== 'string') {
		return '';
	}
	try {
		const url = new URL(value.trim(), base || undefined);
		const usable = ['http:', 'https:'].includes(url.protocol) && url.href.length <= MAX_URL_LENGTH;
		return usable ? url.href : '';
	} catch (err) {
		return '';
	}
}

/** rss-parser may give strings, objects ({_: text}) or arrays. */
function asText(value) {
	if (value === undefined || value === null) {
		return '';
	}
	if (Array.isArray(value)) {
		return asText(value[0]);
	}
	if (typeof value === 'object') {
		return asText(value._ || value.name || value['#'] || '');
	}
	return String(value);
}

function hashOf(value) {
	return crypto.createHash('sha256').update(String(value)).digest('hex');
}

/** Image candidates in order: media:content, media:thumbnail, enclosure, first <img>. */
function pickImage(item, html, base) {
	const media = [];
	const collect = (list) => {
		(Array.isArray(list) ? list : []).forEach((entry) => {
			const attrs = entry && entry.$ ? entry.$ : entry;
			if (attrs && attrs.url) {
				media.push(attrs);
			}
		});
	};
	collect(item.mediaContent);
	if (item.mediaGroup && item.mediaGroup['media:content']) {
		collect(item.mediaGroup['media:content']);
	}
	const isImage = attrs => attrs.medium === 'image' || /^image\//i.test(attrs.type || '') ||
		(!attrs.medium && !attrs.type && IMAGE_EXT.test(attrs.url));
	const content = media.find(isImage);
	if (content) {
		const url = safeUrl(content.url, base);
		if (url) {
			return url;
		}
	}
	const thumbs = [];
	const collectThumbs = (list) => {
		(Array.isArray(list) ? list : []).forEach((entry) => {
			const attrs = entry && entry.$ ? entry.$ : entry;
			if (attrs && attrs.url) {
				thumbs.push(attrs.url);
			}
		});
	};
	collectThumbs(item.mediaThumbnail);
	if (item.mediaGroup && item.mediaGroup['media:thumbnail']) {
		collectThumbs(item.mediaGroup['media:thumbnail']);
	}
	for (const thumb of thumbs) {
		const url = safeUrl(thumb, base);
		if (url) {
			return url;
		}
	}
	const { enclosure } = item;
	if (enclosure && enclosure.url && (/^image\//i.test(enclosure.type || '') || IMAGE_EXT.test(enclosure.url))) {
		const url = safeUrl(enclosure.url, base);
		if (url) {
			return url;
		}
	}
	return safeUrl(sanitize.firstImage(html), base);
}

function parseDate(item) {
	const candidates = [item.isoDate, item.pubDate, item.published, item.updated];
	for (const value of candidates) {
		if (value) {
			const ms = Date.parse(asText(value));
			if (Number.isFinite(ms)) {
				return ms;
			}
		}
	}
	return null;
}

/** Throws when a text of the entry is a trap (nested or endless tags). */
function checkEntry(item) {
	const { title, contentEncoded, content, summary, contentSnippet, dcCreator, creator, author } = item;
	[title, contentEncoded, content, summary, contentSnippet, dcCreator, creator, author]
		.concat(Array.isArray(item.categories) ? item.categories : [])
		.forEach(value => guard.check(asText(value)));
}

/**
 * Normalises one entry.
 * @param {object} item rss-parser item
 * @param {object} limits { titleMaxLength, excerptMaxBytes, remove }
 * @param {string} base feed site URL, used to resolve relative links
 * @returns {object|null} null when the entry has nothing to identify it; the
 *   "html" field is transient (see feeds.js)
 */
function normalise(item, limits, base) {
	const given = safeUrl(asText(item.link), base);
	const link = links.cleanLink(given);
	const title = sanitize.toText(asText(item.title), limits.titleMaxLength);
	const identity = asText(item.guid) || asText(item.id) || given || title; // as given: an article keeps its fingerprint
	if (!identity.trim()) {
		return null;
	}
	const source = asText(item.contentEncoded) || asText(item.content) || asText(item.summary) || '';
	const framed = videos.toFrames(strip(source, { base: link || base, blocks: limits.remove }));
	const html = videos.toAddresses(framed);
	const fallbackText = html ? '' : asText(item.contentSnippet);
	const excerpt = html ?
		sanitize.toMarkdown(framed, limits.excerptMaxBytes, link || base) :
		sanitize.truncateBytes(sanitize.toText(fallbackText), limits.excerptMaxBytes);
	const author = sanitize.toText(asText(item.dcCreator) || asText(item.creator) || asText(item.author), MAX_AUTHOR);
	const categories = (Array.isArray(item.categories) ? item.categories : [])
		.map(c => sanitize.toText(asText(c), MAX_CATEGORY_LENGTH))
		.filter(Boolean)
		.slice(0, MAX_CATEGORIES);
	const pages = [item.guid, item.comments].map(value => safeUrl(asText(value))).filter(Boolean);
	return {
		hash: hashOf(identity.trim()),
		title,
		link,
		date: parseDate(item),
		author,
		excerpt,
		image: pickImage(item, html, base),
		categories,
		relay: links.relayPage(link, base, pages),
		// Raw HTML of the entry, converted to the full text only for the new
		// articles of a fetch (feeds.js), then dropped. Never stored as is.
		html,
	};
}

/**
 * Parses a feed document.
 * @param {string} xml decoded document
 * @param {object} limits { titleMaxLength, excerptMaxBytes }
 * @param {object} [options]
 * @param {number[]} [options.skip] positions of the entries to leave out (they stopped the thread before)
 * @param {Function} [options.step] called with the position of each entry before it is read
 * @returns {Promise<{title: string, siteUrl: string, items: object[], invalid: number, refused: number}>}
 */
async function parse(xml, limits, { skip = [], step = () => {} } = {}) {
	if (typeof xml !== 'string' || !xml.trim()) {
		throw new ParseError('empty');
	}
	let feed;
	try {
		feed = await rssParser.parseString(xml);
	} catch (err) {
		throw new ParseError(looksLikeHtml(xml) ? 'not-a-feed' : 'invalid-xml', err && err.message);
	}
	if (!feed || !Array.isArray(feed.items)) {
		throw new ParseError('not-a-feed');
	}
	const siteUrl = safeUrl(asText(feed.link)) || '';
	const items = [];
	let invalid = 0;
	let refused = 0;
	for (const [i, raw] of feed.items.entries()) {
		let item;
		try {
			if (skip.includes(i)) {
				throw new Error('skipped');
			}
			step(i);
			checkEntry(raw);
			item = normalise(raw, limits, siteUrl || undefined);
		} catch (err) {
			refused += 1; // this article only: the others go on
			continue;
		}
		if (item) {
			items.push(item);
		} else {
			invalid += 1;
		}
	}
	let title = '';
	try {
		guard.check(asText(feed.title));
		title = sanitize.toText(asText(feed.title), 200);
	} catch (err) {
		// A trap in the title of the feed: shown without title.
	}
	const generator = asText(feed.generator).slice(0, 200);
	return { title, siteUrl, items, invalid, refused, generator };
}

function looksLikeHtml(text) {
	return /<html[\s>]|<!doctype html/i.test(text.slice(0, 2000));
}

/**
 * Finds feed links announced by a web page
 * (<link rel="alternate" type="application/rss+xml" href="...">).
 * Used by "Test" when someone pastes a site address instead of a feed.
 * @returns {string[]} at most 5 absolute URLs
 */
function discoverFeeds(html, pageUrl) {
	const found = [];
	const head = String(html || '').slice(0, 200 * 1024);
	const tags = head.match(/<link\b[^>]*>/gi) || [];
	for (const tag of tags) {
		if (!/rel\s*=\s*["']?alternate/i.test(tag) || !/type\s*=\s*["']?application\/(rss|atom)\+xml/i.test(tag)) {
			continue;
		}
		const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag);
		const url = href ? safeUrl(href[1].replace(/&amp;/g, '&'), pageUrl) : '';
		if (url && !found.includes(url)) {
			found.push(url);
		}
		if (found.length >= 5) {
			break;
		}
	}
	return found;
}

module.exports = {
	ParseError,
	parse,
	discoverFeeds,
	looksLikeHtml,
	safeUrl,
	hashOf,
};
