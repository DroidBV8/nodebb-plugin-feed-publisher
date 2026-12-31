'use strict';

/*
 * reader-thread.js
 * Rôle : le code qui tourne dans le fil séparé ouvert par reader.js. C'est le
 * seul endroit où le HTML et le XML venus du web sont lus.
 * - "feed"  : XML d'un flux vers des articles normalisés (parser.js).
 * - "texts" : HTML des articles d'un flux vers leur texte complet (Markdown).
 * - "page"  : page d'un article vers son texte et son image (Readability).
 * Un message { id, step } part avant chaque article : reader.js sait ainsi
 * lequel était en cours si le fil doit être arrêté.
 * Ne fait pas : aucun accès à NodeBB, à la base, au réseau ou au disque.
 * Attention : ne jamais charger ici un module qui charge nodebb.js (il a besoin
 * du process principal). Aucun script d'une page n'est exécuté : linkedom
 * construit un DOM sans moteur JavaScript.
 */

const { parentPort } = require('node:worker_threads');
const { Readability } = require('@mozilla/readability');
const { parseHTML } = require('linkedom');

const guard = require('./guard');
const media = require('./media');
const parser = require('./parser');
const sanitize = require('./sanitize');
const { strip } = require('./strip');
const videos = require('./videos');

/** Error with a stable code, sent back to reader.js. */
function codeError(code) {
	return Object.assign(new Error(code), { code });
}

/** Meta tags that name a page's own image, best first. */
const PAGE_IMAGE_META = Object.freeze([
	'meta[property="og:image:secure_url"]', 'meta[property="og:image"]', 'meta[name="og:image"]',
	'meta[name="twitter:image"]', 'meta[property="twitter:image"]', 'meta[name="twitter:image:src"]',
]);

/** Absolute http(s) address of the page's own image (og:image...), or ''. */
function pageImageOf(document, base, maxLength) {
	for (const selector of PAGE_IMAGE_META) {
		const el = document.querySelector(selector);
		const value = el ? String(el.getAttribute('content') || '').trim() : '';
		const url = value ? sanitize.absoluteUrl(value, base) : '';
		if (url && url.length <= maxLength) {
			return url;
		}
	}
	return '';
}

const TASKS = {
	async feed({ xml, limits, pageUrl, skip }, step) {
		try {
			return await parser.parse(xml, limits, { skip, step });
		} catch (err) {
			if (pageUrl && parser.looksLikeHtml(xml)) {
				err.suggestions = parser.discoverFeeds(xml, pageUrl);
			}
			throw err;
		}
	},

	texts({ entries, maxBytes, skip }, step) {
		return entries.map((entry, i) => {
			if (skip.includes(i)) {
				return null;
			}
			step(i);
			try {
				guard.check(entry.html);
				const text = sanitize.toFullMarkdown(entry.html, { base: entry.link });
				const bytes = Buffer.byteLength(text, 'utf8');
				return bytes > maxBytes ? { tooLarge: bytes } : { text };
			} catch (err) {
				return null; // this article only: the others go on
			}
		});
	},

	page({ html, url, minChars, maxBytes, maxUrlLength, remove }) {
		// <base> first: Readability then turns every relative address into an
		// absolute one (linkedom has no document URL of its own).
		const base = `<base href="${String(url).replace(/"/g, '%22')}">`;
		const head = /<head(\s[^<>]*)?>/i;
		const withBase = head.test(html) ? html.replace(head, m => m + base) : base + html;
		guard.check(withBase);
		let image;
		let article;
		try {
			const { document } = parseHTML(videos.toFrames(strip(withBase, { base: url, blocks: remove })));
			// Read before Readability, which changes the document.
			image = pageImageOf(document, url, maxUrlLength);
			article = new Readability(document, { charThreshold: minChars }).parse();
		} catch (err) {
			throw codeError('page-unreadable');
		}
		const text = article && article.content ? sanitize.toFullMarkdown(videos.toAddresses(article.content), { base: url }) : '';
		if (sanitize.textLength(text) < minChars) {
			throw codeError('page-unreadable');
		}
		const bytes = Buffer.byteLength(text, 'utf8');
		return bytes > maxBytes ? { tooLarge: bytes, image } : { text, image };
	},
};

parentPort.on('message', async ({ id, job }) => {
	try {
		media.setLanguage(job.lang); // forum language, for "Voir la vidéo"
		const result = await TASKS[job.task](job, step => parentPort.postMessage({ id, step }));
		parentPort.postMessage({ id, result });
	} catch (err) {
		parentPort.postMessage({
			id,
			error: {
				// No code: something broke on this content (stack overflow...).
				code: typeof err.code === 'string' ? err.code : 'too-complex',
				detail: String(err.detail || '').slice(0, 200),
				suggestions: err.suggestions || [],
			},
		});
	}
});
parentPort.postMessage({ ready: true });
