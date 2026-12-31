'use strict';

/*
 * sanitize.js
 * Rôle : transformer le HTML d'un flux (contenu hostile) en texte ou en
 * Markdown sûr, et trouver la première image d'un contenu.
 * - Liste blanche stricte (paragraphes, gras, italique, listes, citations,
 *   liens, code) appliquée par sanitize-html AVANT la conversion Markdown.
 * - Liens limités à http(s) ; tout le reste (script, iframe, style, on*,
 *   javascript:, data:, images...) est supprimé.
 * - Coupe propre à une taille en octets, sans laisser de lien à moitié.
 * - Texte complet : même principe avec une liste un peu plus large
 *   (intertitres, images http(s), séparateurs) ; une vidéo intégrée devient
 *   un simple lien (iframe ici, balises <video> et <audio> dans media.js).
 *   Jamais coupé ici : la taille est contrôlée par l'appelant.
 * - Image principale (0.4.1) : le texte perd sa copie de l'image que le
 *   modèle affiche déjà, reconnue même sous une autre adresse (autre format,
 *   suffixe de taille WordPress ou Hugo, CDN) ; en tête du texte, une variante
 *   nommée d'après elle part aussi (0.4.2). Les autres images restent.
 * - Légendes (1.0.5) : en italique, sur la ligne juste sous l'image. Celle de
 *   l'image principale est rendue à part, le modèle la met sous son image.
 * - Tableaux (1.0.5) : tables.js. Liens sans paramètres de suivi : links.js.
 * Ne fait pas : ne touche pas au titre du sujet (échappé par le
 * modèle) ; le nettoyage Markdown et HTML de NodeBB repasse derrière.
 * Le HTML venu du web n'est converti que dans le fil séparé (reader.js) ; les
 * fonctions sur du Markdown servent aussi dans le process du forum : elles
 * restent en temps borné, même sur un texte piégé (0.5.0).
 * Attention : ne jamais élargir la liste blanche sans ajouter un test.
 */

const sanitizeHtml = require('sanitize-html');
const TurndownService = require('turndown');

const links = require('./links');
const media = require('./media');
const tables = require('./tables');
const { isAddress } = require('./videos');

/** Tags kept in excerpts. Headings become paragraphs (no giant titles in posts). */
const EXCERPT_OPTIONS = Object.freeze({
	allowedTags: ['p', 'br', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li', 'blockquote', 'a', 'code', 'pre'],
	allowedAttributes: { a: ['href'] },
	allowedSchemes: ['http', 'https'],
	allowedSchemesAppliedToAttributes: ['href'],
	allowProtocolRelative: false,
	disallowedTagsMode: 'discard',
	nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'object', 'embed', 'svg', 'math', 'template', 'head', 'title'],
	transformTags: {
		h1: 'p', h2: 'p', h3: 'p', h4: 'p', h5: 'p', h6: 'p', div: 'p', section: 'p', article: 'p', figcaption: 'p', td: 'p', th: 'p', dt: 'p', dd: 'p',
	},
	// A link without a safe href is useless: keep its text only.
	exclusiveFilter: frame => frame.tag === 'a' && !frame.attribs.href && !frame.text.trim(),
});

/**
 * Absolute http(s) form of a link or image address found in an article, or ''.
 * Relative addresses are resolved against the article's own address; without
 * one they are dropped (they would point to the forum itself). Anchors alone
 * ("#part") are dropped too.
 */
function absoluteUrl(value, base) {
	const raw = String(value || '').trim();
	if (!raw || raw.startsWith('#')) {
		return '';
	}
	try {
		const url = base ? new URL(raw, base) : new URL(raw);
		return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
	} catch (err) {
		return '';
	}
}

/** transformTags entries that make a/img addresses absolute (or remove them). */
function urlTransforms(base) {
	return {
		a: (tagName, attribs) => {
			const href = links.cleanLink(absoluteUrl(attribs.href, base));
			return { tagName: 'a', attribs: href ? { href } : {} };
		},
		img: (tagName, attribs) => {
			const src = absoluteUrl(attribs.src, base);
			return { tagName: 'img', attribs: src ? { src, alt: attribs.alt || '' } : {} };
		},
	};
}

/** Video and embed hosts whose iframe becomes a plain link in the full text. */
const EMBED_LINK = /^https?:\/\//i;

/**
 * Full article: the excerpt list plus headings (kept small), images, their
 * captions, tables and rules.
 * Images keep only src and alt; iframes become links to their source.
 */
const FULL_OPTIONS = Object.freeze({
	allowedTags: EXCERPT_OPTIONS.allowedTags.concat(['h3', 'h4', 'img', 'hr', 'figcaption', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']),
	allowedAttributes: { a: ['href'], img: ['src', 'alt'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'] },
	allowedSchemes: ['http', 'https'],
	allowedSchemesByTag: { img: ['http', 'https'] },
	allowedSchemesAppliedToAttributes: ['href', 'src'],
	allowProtocolRelative: false,
	disallowedTagsMode: 'discard',
	nonTextTags: EXCERPT_OPTIONS.nonTextTags.filter(tag => tag !== 'iframe'),
	transformTags: {
		h1: 'h3', h2: 'h3', h5: 'h4', h6: 'h4',
		div: 'p', section: 'p', article: 'p', figure: 'p', caption: 'figcaption', dt: 'p', dd: 'p',
		iframe: (tagName, attribs) => (EMBED_LINK.test(attribs.src || '') ?
			{ tagName: 'a', attribs: { href: attribs.src }, text: attribs.src } :
			{ tagName: 'span', attribs: {} }),
	},
	exclusiveFilter: frame => (frame.tag === 'a' && !frame.attribs.href && !frame.text.trim()) ||
		(frame.tag === 'img' && !frame.attribs.src),
});

const TEXT_OPTIONS = Object.freeze({
	allowedTags: [],
	allowedAttributes: {},
	nonTextTags: EXCERPT_OPTIONS.nonTextTags,
});

/** Invisible or direction-changing characters that could disguise a title. */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

const turndown = new TurndownService({
	headingStyle: 'atx',
	codeBlockStyle: 'fenced',
	emDelimiter: '_',
	strongDelimiter: '**',
	bulletListMarker: '-',
	linkStyle: 'inlined',
});
// Parentheses, spaces and angle brackets in a URL would break the Markdown link.
turndown.addRule('safeLinks', {
	filter: node => node.nodeName === 'A' && node.getAttribute('href'),
	replacement: (content, node) => {
		const href = encodeTarget(node.getAttribute('href'));
		// A video alone in its paragraph (videos.js): its bare address, which a forum turns into a player.
		const { parentNode } = node;
		if (parentNode && parentNode.nodeName === 'P' && parentNode.textContent.trim() === href && isAddress(href)) {
			return href;
		}
		const text = content.trim() || href;
		return `[${text}](${href})`;
	},
});

/** Percent-encodes the characters that would end a Markdown link or image target. */
function encodeTarget(url) {
	return String(url).replace(/[()\s<>]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
}

turndown.addRule('safeImages', {
	filter: node => node.nodeName === 'IMG' && node.getAttribute('src'),
	replacement: (content, node) => {
		// Brackets and line breaks in the alt text would break the image syntax.
		const alt = String(node.getAttribute('alt') || '').replace(/[[\]\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);
		const image = `![${alt}](${encodeTarget(node.getAttribute('src'))})`;
		// Inside a link the image must stay inline, or the link syntax breaks.
		return node.parentNode && node.parentNode.nodeName === 'A' ? image : `\n\n${image}\n\n`;
	},
});

/** Marks a caption between its conversion and attachCaptions(); removed from every text read. */
const CAPTION_MARK = '\uE000';
const CAPTION_MARKS = /\uE000/g;
/** A paragraph in italics longer than this under an image is not its caption. */
const CAPTION_MAX = 400;
const ONLY_IMAGE = /^(?:\[!\[[^\]\n]{0,500}\]\([^()\n]{1,4096}\)\]\([^()\n]{0,4096}\)|!\[[^\]\n]{0,500}\]\([^()\n]{1,4096}\))$/;
/** A paragraph all in italics, on one line ("_" elsewhere is escaped, or part of an address). */
function isItalic(text) {
	return text.length > 2 && text.startsWith('_') && text.endsWith('_') && !text.includes('\n') &&
		!text.slice(1, -1).replace(/\\.|\]\([^()\s]*\)/g, '').includes('_');
}

turndown.addRule('captions', {
	filter: 'figcaption',
	replacement: (content) => {
		// Already in italics, or partly: one pair of "_" for the whole (addresses keep theirs).
		const text = content.replace(/\]\([^()\s]*\)|\\.|_/g, m => (m === '_' ? '' : m)).replace(/\s+/g, ' ').trim();
		return !text || text.includes('![') ? `\n\n${content}\n\n` : `\n\n${CAPTION_MARK}_${text}_\n\n`;
	},
});
tables.addRules(turndown);

/**
 * Puts each caption on the line under its image: a real caption (marked by
 * the rule above), or a short paragraph all in italics just after an image.
 */
function attachCaptions(markdown) {
	if (!markdown.includes('![') && !markdown.includes(CAPTION_MARK)) {
		return markdown;
	}
	const out = [];
	let waiting = ''; // caption written before its image
	let fence = '';
	for (const block of markdown.split('\n\n')) {
		const marks = block.match(/^\s{0,3}(?:`{3,}|~{3,})/gm) || [];
		if (fence || marks.length) {
			// Inside a code block nothing is a caption, whatever it looks like.
			marks.forEach((mark) => {
				fence = fence ? (mark.trim().startsWith(fence) ? '' : fence) : mark.trim();
			});
			out.push(block);
			continue;
		}
		const last = out.length - 1;
		const marked = block.startsWith(CAPTION_MARK);
		const text = marked ? block.slice(1) : block;
		const words = text.trim();
		const isCaption = marked || (words.length <= CAPTION_MAX && isItalic(words));
		if (isCaption && last >= 0 && ONLY_IMAGE.test(out[last].trim())) {
			out[last] = `${out[last].trim()}\n${words}`;
		} else if (marked && waiting === '') {
			waiting = text;
			out.push(text);
		} else {
			if (waiting && ONLY_IMAGE.test(block.trim()) && out[last] === waiting) {
				out[last] = `${block.trim()}\n${waiting}`;
			} else {
				out.push(text);
			}
			waiting = '';
		}
	}
	return out.join('\n\n');
}

/** Decodes the few entities sanitize-html leaves in its text output. */
function decodeBasicEntities(text) {
	return text
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&#x27;|&apos;/g, '\'')
		.replace(/&#(\d{1,7});/g, (m, n) => safeCodePoint(parseInt(n, 10), m))
		.replace(/&#x([0-9a-f]{1,6});/gi, (m, n) => safeCodePoint(parseInt(n, 16), m))
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&');
}

function safeCodePoint(code, fallback) {
	try {
		return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : fallback;
	} catch (err) {
		return fallback;
	}
}

/** Removes control and bidi characters. */
function stripControls(text) {
	return String(text || '').replace(CONTROL_CHARS, '');
}

/**
 * HTML (or text with entities) to a single line of plain text.
 * @param {string} html
 * @param {number} [maxChars] cut length in characters (code points)
 */
function toText(html, maxChars) {
	const raw = typeof html === 'string' ? html : String(html || '');
	const text = stripControls(decodeBasicEntities(sanitizeHtml(raw, TEXT_OPTIONS)))
		.replace(/\s+/g, ' ')
		.trim();
	if (!maxChars) {
		return text;
	}
	const chars = Array.from(text);
	return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('').trimEnd()}…` : text;
}

/**
 * Cuts Markdown to a byte budget: never in the middle of a character, a word
 * or a link; adds an ellipsis when something was cut.
 */
function truncateBytes(markdown, maxBytes) {
	if (Buffer.byteLength(markdown, 'utf8') <= maxBytes) {
		return markdown;
	}
	const budget = Math.max(0, maxBytes - 4); // room for " …"
	let cut = Buffer.from(markdown, 'utf8').subarray(0, budget).toString('utf8').replace(/\uFFFD+$/, '');
	const lastSpace = cut.search(/\s\S*$/);
	if (lastSpace > budget * 0.5) {
		cut = cut.slice(0, lastSpace);
	}
	// Drop a link or emphasis left open by the cut.
	cut = cut.replace(/\[[^\]]*$/, '').replace(/\[[^\]]*\]\([^)]*$/, '').trimEnd();
	return `${cut} …`;
}

/**
 * HTML from a feed to safe Markdown, cut to maxBytes. Relative links are
 * resolved against `base` (the article's address) or dropped.
 * @returns {string} '' when nothing readable is left
 */
function toMarkdown(html, maxBytes, base) {
	if (!html || typeof html !== 'string') {
		return '';
	}
	const clean = sanitizeHtml(media.toLinks(html, url => absoluteUrl(url, base)), {
		...EXCERPT_OPTIONS,
		transformTags: { ...EXCERPT_OPTIONS.transformTags, a: urlTransforms(base).a },
	});
	let markdown = stripControls(turndown.turndown(clean))
		.replace(/\n{3,}/g, '\n\n')
		.trim();
	if (maxBytes) {
		markdown = truncateBytes(markdown, maxBytes);
	}
	return markdown;
}

/**
 * Full HTML article to safe Markdown, never cut.
 * @param {string} html
 * @param {object} [options]
 * @param {string} [options.skipImage] image URL already shown by the template (removed from the text)
 * @param {string} [options.base] address of the article, to resolve relative links and images
 * @returns {string}
 */
function toFullMarkdown(html, options = {}) {
	if (!html || typeof html !== 'string') {
		return '';
	}
	const clean = sanitizeHtml(media.toLinks(html, url => absoluteUrl(url, options.base)), {
		...FULL_OPTIONS,
		transformTags: { ...FULL_OPTIONS.transformTags, ...urlTransforms(options.base) },
	});
	const markdown = attachCaptions(stripControls(turndown.turndown(clean.replace(CAPTION_MARKS, '')))
		.replace(/\n{3,}/g, '\n\n')
		.trim());
	// The lead image is shown by the template already: its copy goes.
	return options.skipImage ? dropLeadImage(markdown, options.skipImage) : markdown;
}

/** Image file extensions ignored when two addresses are compared. */
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|avif)$/;
/**
 * Size and variant suffixes of image files: WordPress, retina and edits
 * ("-1024x570", "-scaled", "@2x", "-e17000000"), Hugo resized images
 * ("_hu_dba5a8d2078dbcd9", older "_hu5f2c..._12345_800x0_resize_q75_box").
 * One suffix at a time: a "+" around these choices could take years on a
 * trapped address.
 */
const IMAGE_VARIANT = /(?:_hu_?[0-9a-f]{8,}(?:_[0-9a-z]+)*|-\d{2,5}x\d{2,5}|-scaled|@[23]x|-e\d{10,13})$/;
/** Only the end of an address is looked at, and a few suffixes in a row. */
const VARIANT_MAX_LENGTH = 300;
const VARIANT_MAX_COUNT = 5;

function withoutVariants(path) {
	let out = path;
	for (let i = 0; i < VARIANT_MAX_COUNT; i += 1) {
		const from = Math.max(0, out.length - VARIANT_MAX_LENGTH);
		const at = out.slice(from).search(IMAGE_VARIANT);
		if (at < 0) {
			break;
		}
		out = out.slice(0, from + at);
	}
	return out;
}
/**
 * Images in Markdown: a linked image first (the link goes with it), then a
 * plain one. Every part is bounded, so that a trap cannot make them slow.
 */
const MD_LINKED_IMAGE = /\[!\[[^\]\n]{0,500}\]\(\s{0,9}<?([^)\s>]{1,4096})>?(?:\s{1,9}"[^"\n]{0,500}")?\s{0,9}\)\]\([^)\n]{0,4096}\)/g;
const MD_IMAGE = /!\[[^\]\n]{0,500}\]\(\s{0,9}<?([^)\s>]{1,4096})>?(?:\s{1,9}"[^"\n]{0,500}")?\s{0,9}\)/g;
/** Above this many images, no search for copies of the lead image (no real article has as many). */
const MAX_IMAGES_COMPARED = 2000;

/**
 * What identifies an image whatever its variant: host (without www, or the
 * site behind a Jetpack i0.wp.com proxy) and path, lower case, without
 * extension, size suffix, query or fragment. '' when it is no http(s) address.
 *   https://blog.example/a/a-1.png and https://www.blog.example/a/a-1.jpg?w=800 -> blog.example/a/a-1
 */
function imageKey(raw) {
	let url;
	try {
		url = new URL(String(raw || '').trim());
	} catch (err) {
		return '';
	}
	if (!['http:', 'https:'].includes(url.protocol)) {
		return '';
	}
	let host = url.hostname.toLowerCase().replace(/^www\./, '');
	let path = url.pathname;
	if (/^i\d\.wp\.com$/.test(host)) {
		const parts = path.split('/');
		host = String(parts[1] || '').toLowerCase().replace(/^www\./, '');
		path = `/${parts.slice(2).join('/')}`;
	}
	try {
		path = decodeURIComponent(path);
	} catch (err) {
		// Malformed escapes: compared as they are.
	}
	path = withoutVariants(path.toLowerCase().replace(IMAGE_EXT, ''));
	return host && path.length > 1 ? host + path : '';
}

/** Removes the images that begin a block when they are the lead image (a figure before its caption). */
function dropLeading(block, same, onRemove) {
	let rest = block;
	for (;;) {
		const trimmed = rest.replace(/^\s+/, '');
		const match = trimmed.match(new RegExp(`^(?:${MD_LINKED_IMAGE.source}|${MD_IMAGE.source})`));
		if (!match || !same(match[1] || match[2])) {
			return rest.trim();
		}
		onRemove();
		rest = trimmed.slice(match[0].length);
	}
}

/**
 * Removes from an article's Markdown the copies of its lead image (shown by
 * the template above the text): every image of the first blocks (headings
 * aside), before the article's first words, that is the same image or a
 * variant named after it; else its first exact copy (same imageKey) further
 * down. Other images stay. Safe to run twice.
 */
function dropLeadImage(markdown, leadUrl) {
	return takeLeadImage(markdown, leadUrl).text;
}

/** A caption on the line under an image (attachCaptions). */
const CAPTIONED = /^([^\n]+)\n(_[^\n]+_)$/;

/**
 * Same, and gives the caption that was under the removed image: the template
 * shows the image elsewhere.
 * @returns {{text: string, caption: string}}
 */
function takeLeadImage(markdown, leadUrl) {
	const key = imageKey(leadUrl);
	if (!key || !markdown || String(markdown).split('![').length > MAX_IMAGES_COMPARED) {
		return { text: markdown || '', caption: '' };
	}
	let caption = '';
	const same = url => imageKey(url) === key;
	// Before the article's first words, a variant named after the lead image
	// also counts ("…-1" and "…-1_large", "…-1-thumb"; never "…-10").
	const sameLead = (url) => {
		const other = imageKey(url);
		return other === key || (other.startsWith(key) && /[-_.]/.test(other.charAt(key.length)));
	};
	const blocks = String(markdown).split(/\n{2,}/);
	let removed = false;
	const drop = text => text
		.replace(MD_LINKED_IMAGE, (match, url) => (sameLead(url) ? ((removed = true), '') : match))
		.replace(MD_IMAGE, (match, url) => (sameLead(url) ? ((removed = true), '') : match))
		.trim();
	/** The block without its image, and without the caption of that image. */
	const takeCaptioned = (block, isSame) => {
		const parts = CAPTIONED.exec(block);
		const image = parts && ONLY_IMAGE.test(parts[1]) && new RegExp(`^(?:${MD_LINKED_IMAGE.source}|${MD_IMAGE.source})$`).exec(parts[1]);
		if (!image || !isSame(image[1] || image[2])) {
			return false;
		}
		caption = caption || parts[2];
		removed = true;
		return true;
	};
	let start = 0;
	for (; start < blocks.length; start += 1) {
		if (takeCaptioned(blocks[start], sameLead)) {
			blocks[start] = '';
			continue;
		}
		if (/^#{1,6} [^\n]*$/.test(blocks[start])) {
			continue; // a heading (often the article's title) comes before the lead image
		}
		const onlyImages = !blocks[start].replace(MD_LINKED_IMAGE, '').replace(MD_IMAGE, '').trim();
		if (!onlyImages) {
			// The first words: a figure with its caption may still begin with the image.
			blocks[start] = dropLeading(blocks[start], sameLead, () => {
				removed = true;
			});
			break;
		}
		blocks[start] = drop(blocks[start]);
	}
	for (let i = start; !removed && i < blocks.length; i += 1) {
		if (takeCaptioned(blocks[i], same)) {
			blocks[i] = '';
			break;
		}
		let done = false;
		const once = (match, url) => {
			if (!done && same(url)) {
				done = true;
				removed = true;
				return '';
			}
			return match;
		};
		blocks[i] = blocks[i].replace(MD_LINKED_IMAGE, once).replace(MD_IMAGE, once).trim();
	}
	return { text: blocks.filter(Boolean).join('\n\n'), caption };
}

/**
 * Replaces every "[label](target)" (or "![label](target)") by its label (or
 * nothing). Same result as a regular expression, in a time that only follows
 * the length of the text: a page full of "[" cannot make it slow.
 */
function unlink(text, opening, keepLabel) {
	let out = '';
	let from = 0;
	let close = -1;
	let end = -1;
	for (let at = text.indexOf(opening); at >= 0; at = text.indexOf(opening, at)) {
		const label = at + opening.length;
		if (close < label) {
			close = text.indexOf(']', label);
		}
		if (close < 0) {
			break;
		}
		if (text[close + 1] !== '(') {
			at += 1;
			continue;
		}
		if (end < close + 2) {
			end = text.indexOf(')', close + 2);
		}
		if (end < 0) {
			break;
		}
		out += text.slice(from, at) + (keepLabel ? text.slice(label, close) : '');
		from = end + 1;
		at = from;
	}
	return out + text.slice(from);
}

/** Length of the readable text of some Markdown (for comparisons only). */
function textLength(markdown) {
	return unlink(unlink(String(markdown || ''), '![', false), '[', true)
		.replace(/[#*_>`-]/g, '')
		.replace(/\s+/g, ' ')
		.trim().length;
}

/** First http(s) image of an HTML fragment, or ''. */
function firstImage(html) {
	if (!html || typeof html !== 'string') {
		return '';
	}
	let found = '';
	sanitizeHtml(html, {
		allowedTags: ['img'],
		allowedAttributes: { img: ['src'] },
		allowedSchemes: ['http', 'https'],
		allowProtocolRelative: false,
		exclusiveFilter: (frame) => {
			if (!found && frame.tag === 'img' && /^https?:\/\//i.test(frame.attribs.src || '')) {
				found = frame.attribs.src;
			}
			return true;
		},
	});
	return found;
}

module.exports = {
	toText,
	toMarkdown,
	toFullMarkdown,
	imageKey,
	dropLeadImage,
	takeLeadImage,
	textLength,
	encodeTarget,
	absoluteUrl,
	firstImage,
	truncateBytes,
	stripControls,
	decodeBasicEntities,
};
