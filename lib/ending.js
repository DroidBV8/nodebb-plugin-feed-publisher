'use strict';

/*
 * ending.js
 * Rôle : le texte d'un article avant le modèle (1.0.5), surtout sa fin. Le modèle ajoute déjà la source et le
 * lien ; ce que le site a mis à la même place ferait double emploi.
 * - Réglage du flux « Éléments à retirer » : une phrase est retirée partout,
 *   elle seule ; « Début* » retire tout paragraphe qui commence ainsi.
 * - Signature : dernier paragraphe court dont tous les liens mènent à
 *   l'article lui-même, à l'accueil du site ou à la page du relais.
 * - « Source : » ou « Sources : » suivi seulement de liens : ces liens sont
 *   donnés au modèle ({sources_origine}), s'il sait les montrer. Sinon la
 *   ligne reste dans le texte : une source n'est jamais perdue.
 * Ne fait pas : hors de ce réglage, ne touche jamais au milieu de
 * l'article ; ni à un bloc de code, ni à l'adresse d'un lien.
 * Attention : travaille sur du Markdown déjà sûr, dans le process du forum :
 * tout est en temps borné, même sur un texte piégé.
 */

const links = require('./links');
const sanitize = require('./sanitize');
const { readRules } = require('./strip');

/** Longer blocks are never an ending. */
const BLOCK_MAX = 4000;
/** Words around the links of a signature. */
const SIGNATURE_MAX = 200;
const MAX_ORIGINS = 5;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const RULE_LINE = /^\s{0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/;
const LINK = /\[((?:[^[\]\\\n]|\\.){0,300})\]\((https?:\/\/[^()\s]{1,2048})\)/g;
const LIST = /^\s{0,3}(?:[-+*]|\d{1,9}[.)])\s/;
/** What comes before the words of a heading, a quote or a point. */
const MARK = /^\s*(?:#{1,6}|>|[-+*]|\d{1,9}[.)])\s+/;
/** Not a plain paragraph: heading, quote, list, table. */
const SPECIAL = /^(?:#{1,6} |>|[-+*] |\d{1,9}[.)] |\|)/;
const SOURCE = /^[*_]{0,3}sources?\s{0,3}[*_]{0,3}\s{0,3}:[*_]{0,3}\s{0,3}/i;
const SEPARATORS = /^(?:[\s,;|/·•&+.\\*_–-]|\bet\b|\band\b)*$/i;

/** Positions of the blocks of a Markdown text (separated by blank lines; a code block is one). */
function blocksOf(text) {
	const blocks = [];
	let current = null;
	let fence = '';
	let at = 0;
	for (const line of text.split('\n')) {
		const end = at + line.length;
		const mark = FENCE.exec(line);
		if (!fence && !line.trim()) {
			current = null;
		} else {
			if (!current) {
				current = { start: at, end, code: false };
				blocks.push(current);
			}
			current.end = end;
			if (mark && !fence) {
				fence = mark[1];
				current.code = true;
			} else if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length) {
				fence = '';
			}
		}
		at = end + 1;
	}
	return blocks;
}

/** What a reader sees of a short Markdown block. */
function plain(block) {
	return sanitize.decodeBasicEntities(block.replace(LINK, '$1'))
		.replace(/\\([^\w\s])/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
}

const fold = text => text.replace(/\s+/g, ' ').replace(/\u2019/g, '\'').trim().toLowerCase();

/** What may be written in another way than the person typed it. */
const SAME = { '\'': '[\'\u2019]', '\u2019': '[\'\u2019]', '&': '(?:&amp;|&)', '<': '(?:&lt;|<)', '>': '(?:&gt;|>)' };

/**
 * Finds a phrase in Markdown: any spaces, bold or italic words, escaped
 * signs. Never inside a word, nor in an address.
 */
function finderOf(phrase) {
	const words = phrase.trim().split(/\s+/).map(word => Array.from(word, (char) => {
		if (SAME[char]) {
			return SAME[char];
		}
		return /[\p{L}\p{N}]/u.test(char) ? char : `\\\\?${char.replace(/[\\^$.*+?()[\]{}|/]/, '\\$&')}`;
	}).join(''));
	const edge = (char, look) => (/[\p{L}\p{N}]/u.test(char) ? look : '');
	const start = edge(phrase[0], '(?<![\\p{L}\\p{N}])');
	const end = edge(phrase[phrase.length - 1], '(?![\\p{L}\\p{N}])');
	const seen = `${start}${words.join('[*_]{0,3}\\s{1,4}[*_]{0,3}')}${end}`;
	const target = '\\]\\([^()\\s]{0,2048}\\)';
	// A link whose label is the phrase goes with it; any other address is stepped over.
	return new RegExp(`\\[()()${seen}${target}|${target}|https?://[^\\s)]+|(_?)(\\*{0,2})${seen}\\4\\3`, 'giu');
}

/** Removes these phrases wherever they are, and what they leave empty. */
function dropPhrases(text, phrases) {
	if (!text || !phrases.length) {
		return text;
	}
	const finders = phrases.map(finderOf);
	const whole = new Set(phrases.map(phrase => fold(phrase)));
	const parts = [];
	let at = 0;
	let changed = false;
	for (const { start, end, code } of blocksOf(text)) {
		const block = text.slice(start, end);
		// A paragraph that is only this phrase goes, even when part of it is a link.
		let out = !code && block.length <= BLOCK_MAX && whole.has(fold(plain(block.replace(/^(?:#{1,6}|>|[-+*]) /, '')))) ? '' : block;
		if (!code && out) {
			finders.forEach((finder) => {
				out = out.replace(finder, (found, link, same, italic, bold, offset, all) => {
					if (link === undefined && italic === undefined) {
						return found; // an address
					}
					// One space between the words around it, none next to a mark or an edge.
					return /[\s*_([]$/.test(all.slice(Math.max(0, offset - 1), offset)) || offset === 0 ? '\uE001' : '';
				});
			});
			if (out !== block) {
				// A line that only held the phrase goes, with its list or heading mark.
				out = out.split('\n').filter(line => !/^\s*(?:(?:[-+*]|\d{1,9}[.)]|#{1,6}|>)\s+)?\uE001[\s\uE001]*$/.test(line)).join('\n')
					.replace(/[ \t]{1,4}\uE001(?=[*_)])/g, '')
					.replace(/\uE001[ \t]{1,4}/g, '').replace(/\uE001/g, '').trimEnd();
			}
		}
		changed = changed || out !== block;
		parts.push(out ? text.slice(at, start) + out : '');
		at = end;
	}
	return changed ? parts.join('').replace(/\n{3,}/g, '\n\n').trim() : text;
}

/** Removes the paragraphs that begin with one of these words, wherever they are. */
function dropStarts(text, asked) {
	const starts = asked.map(line => fold(plain(line))).filter(Boolean);
	if (!text || !starts.length) {
		return text;
	}
	const begins = words => starts.some(value => fold(plain(words.replace(MARK, ''))).startsWith(value));
	let out = '';
	let at = 0;
	for (const { start, end, code } of blocksOf(text)) {
		const block = text.slice(start, end);
		let kept = block;
		if (!code && block.length <= BLOCK_MAX) {
			// In a list, only the points that begin so.
			kept = LIST.test(block) ? block.split('\n').filter(line => !begins(line)).join('\n') : (begins(block) ? '' : block);
		}
		out += kept ? text.slice(at, start) + kept : '';
		at = end;
	}
	return out === text ? text : out.replace(/\n{3,}/g, '\n\n').trim();
}

/** Applies "Éléments à retirer" to a safe Markdown text (blocks of the page apart, see strip.js). */
function dropAsked(text, feed) {
	if (!text || !feed || !feed.removeRules) {
		return text;
	}
	const { phrases, starts } = readRules(feed.removeRules);
	return dropStarts(dropPhrases(String(text), phrases), starts);
}

/** Last paragraph of a text, or null (code, heading, list, image, too long...). */
function lastParagraph(text) {
	const blocks = blocksOf(text);
	// A line drawn at the very end separates nothing any more.
	while (blocks.length && RULE_LINE.test(text.slice(blocks[blocks.length - 1].start, blocks[blocks.length - 1].end))) {
		blocks.pop();
	}
	const last = blocks[blocks.length - 1];
	if (!last || last.code || last.end - last.start > BLOCK_MAX) {
		return null;
	}
	const block = text.slice(last.start, last.end).trim();
	return SPECIAL.test(block) || block.includes('![') ? null : { block, start: last.start };
}

/** Text before a position, without the lines drawn at its end. */
function before(text, start) {
	let out = text.slice(0, start).trimEnd();
	for (;;) {
		const line = out.slice(out.lastIndexOf('\n') + 1);
		if (!line || !RULE_LINE.test(line)) {
			return out;
		}
		out = out.slice(0, out.length - line.length).trimEnd();
	}
}

const linksIn = block => Array.from(block.matchAll(LINK), ([, label, url]) => ({ label: label.trim(), url }));

/** Is this paragraph only there to point to the article itself? */
function isSignature(block, item, feed) {
	const found = linksIn(block);
	if (!found.length || plain(block.replace(LINK, '')).length > SIGNATURE_MAX) {
		return false;
	}
	const own = [item.link, item.relay].map(links.canonicalLink).filter(Boolean);
	const toArticle = url => !url.includes('#') && own.includes(links.canonicalLink(url));
	const toHome = url => links.isHome(url) && [item.link, feed && feed.siteUrl].some(site => links.sameSite(url, site));
	return found.some(({ url }) => toArticle(url)) && found.every(({ url }) => toArticle(url) || toHome(url));
}

/** Links of a "Source :" paragraph that holds nothing else, or null. */
function originsOf(block, item) {
	const head = SOURCE.exec(block);
	if (!head) {
		return null;
	}
	const rest = block.slice(head[0].length);
	const found = linksIn(rest);
	if (!found.length || found.length > MAX_ORIGINS || !SEPARATORS.test(rest.replace(LINK, ' '))) {
		return null;
	}
	const seen = new Set([links.canonicalLink(item.link)]);
	return found.filter(({ label, url }) => {
		const key = links.canonicalLink(url);
		return key && !seen.has(key) && seen.add(key) && label;
	});
}

/**
 * Tidies the end of one text.
 * @param {string} text safe Markdown
 * @param {object} item article (link, relay)
 * @param {object|null} feed its feed (siteUrl, removeRules)
 * @param {boolean} takesOrigins the template shows {sources_origine}
 * @returns {{text: string, origins: {label: string, url: string}[]}}
 */
function tidy(text, item, feed, takesOrigins) {
	let out = dropAsked(String(text || ''), feed);
	for (let i = 0; i < 2; i += 1) {
		const last = lastParagraph(out);
		if (!last || !isSignature(last.block, item, feed)) {
			break;
		}
		out = before(out, last.start);
	}
	const last = takesOrigins ? lastParagraph(out) : null;
	const origins = last && originsOf(last.block, item);
	return origins ? { text: before(out, last.start), origins } : { text: out, origins: [] };
}

/**
 * Same for every text given to a template.
 * @param {{text?: string, content?: string, excerpt?: string}} texts
 * @returns {object} the same texts, and origins
 */
function tidyAll(texts, item, feed, takesOrigins) {
	const out = { origins: [] };
	if (texts.caption) {
		out.caption = dropAsked(texts.caption, feed);
	}
	for (const key of ['text', 'content', 'excerpt']) {
		if (texts[key] !== undefined) {
			const done = tidy(texts[key], item, feed, takesOrigins);
			out[key] = done.text;
			if (!out.origins.length) {
				out.origins = done.origins;
			}
		}
	}
	return out;
}

module.exports = { tidy, tidyAll, dropAsked };
