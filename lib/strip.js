'use strict';

/*
 * strip.js
 * Rôle : retirer du HTML d'un article ce qui n'en fait pas partie (1.0.5),
 * avant le mode lecture et la liste blanche.
 * - Encadré de l'auteur (photo, biographie), reconnu aux noms de blocs des
 *   extensions et thèmes courants. Un bloc de plus de AUTHOR_MAX caractères
 *   n'est pas un encadré : il reste.
 * - Bouton « Ajouter ce site à mes sources préférées » de Google, reconnu à son
 *   adresse et au site de l'article ; la courte phrase autour part avec.
 * - Blocs indiqués dans le réglage du flux « Éléments à retirer » : .classe
 *   ou #identifiant. Les phrases et les débuts de paragraphe du même réglage
 *   sont traités dans le texte (ending.js).
 * - Légende d'image écrite dans un paragraphe (anciens WordPress) : devient
 *   une vraie légende (figcaption), que sanitize.js met sous l'image.
 * Ne fait pas : aucun nettoyage de sécurité, la liste blanche de sanitize.js
 * reste seule juge de ce qui sort.
 * Attention : HTML hostile, lu en une seule passe, dans le fil séparé
 * seulement. Un bloc jamais fermé reste : l'article pourrait partir avec.
 */

const { Parser } = require('htmlparser2');

const { sameSite } = require('./links');

/** Names of the author boxes of common plugins and themes (class or id, whole names only). */
const AUTHOR = new Set([
	'aioseo-author-bio', 'aioseo-author-bio-compact', // All in One SEO
	'saboxplugin-wrap', // Simple Author Box
	'abh_box', // Starbox
	'm-a-box', // Molongui
	'ts-fab-wrapper', // Fancier Author Box
	'pp-multiple-authors-wrapper', 'pp-multiple-authors-boxes-wrapper', // PublishPress Authors
	'wp-block-post-author', 'wp-block-post-author-biography',
	'author-box', 'author_box', 'authorbox', 'author-box-wrap', 'post-author-box', 'entry-author-box',
	'author-bio', 'author_bio', 'author-bio-box', 'post-author-bio', 'entry-author-bio', 'author-biography',
	'about-author', 'about-the-author', 'author-about', 'author-card', 'author-profile',
]);
const CAPTION = new Set(['wp-caption-text', 'caption', 'image-caption', 'img-caption', 'photo-caption', 'legende']);
/** An author box says a few sentences: a longer block is something else. */
const AUTHOR_MAX = 1500;
/** Sentence that goes with its "preferred sources" link. */
const PREFERRED_MAX = 200;
const PREFERRED = /^https?:\/\/(?:www\.)?google\.[a-z.]{2,6}\/preferences\/source\?/i;
/** Never removed as a whole, whatever their class. */
const PAGE_TAGS = new Set(['html', 'body', 'main', 'article']);
const INLINE = new Set(['span', 'strong', 'b', 'em', 'i', 'small', 'u']);
const MAYBE = /author|saboxplugin|abh_box|m-a-box|ts-fab|preferences\/source|caption|legende/i;
/** A line of the setting that names a block. */
const BLOCK_RULE = /^([.#])([^\s.#>,:[\]()]+)$/;

const withoutStar = line => line.replace(/[*\s]+$/, '');

/**
 * Splits the lines of "Éléments à retirer".
 * @param {string} setting one element per line
 * @returns {{blocks: string[], starts: string[], phrases: string[]}} blocks:
 *   ".class" and "#id"; starts: "First words*", without the star; phrases: the rest
 */
function readRules(setting) {
	const all = String(setting || '').split('\n').map(line => line.trim()).filter(Boolean);
	const words = all.filter(line => !/^[.#]/.test(line));
	return {
		blocks: all.filter(line => BLOCK_RULE.test(line)),
		starts: words.filter(line => line.endsWith('*')).map(withoutStar),
		phrases: words.filter(line => !line.endsWith('*')),
	};
}

/** Is this one line of the setting usable? ".a .b" or "#" name nothing. */
function isRule(line) {
	return /^[.#]/.test(line) ? BLOCK_RULE.test(line) : withoutStar(line).length >= 3;
}

/** The link asks to prefer the site of the article (an article about this button keeps its links). */
function isPreferred(href, base) {
	if (!PREFERRED.test(href || '')) {
		return false;
	}
	try {
		const site = new URL(href).searchParams.get('q') || '';
		return sameSite(/^https?:\/\//i.test(site) ? site : `https://${site}`, base);
	} catch (err) {
		return false;
	}
}

/**
 * @param {string} html
 * @param {{base?: string, blocks?: string[]}} [options] base: address of the
 *   article; blocks: ".class" and "#id" to remove (readRules)
 * @returns {string}
 */
function strip(html, { base = '', blocks = [] } = {}) {
	if (typeof html !== 'string' || !html || (!blocks.length && !MAYBE.test(html))) {
		return html;
	}
	const wanted = new Set(blocks);
	const edits = []; // { start, end, text }
	const open = []; // elements being read, outermost first
	const parser = new Parser({
		onopentag(name, attribs) {
			const classes = String(attribs.class || '').split(/\s+/).filter(Boolean);
			const names = attribs.id ? classes.concat(attribs.id) : classes;
			let kind = '';
			if (!['html', 'body'].includes(name) &&
				(classes.some(value => wanted.has(`.${value}`)) || (attribs.id && wanted.has(`#${attribs.id}`)))) {
				kind = 'asked';
			} else if (!PAGE_TAGS.has(name) && names.some(value => AUTHOR.has(value.toLowerCase()))) {
				kind = 'author';
			} else if (name === 'a' && isPreferred(attribs.href, base)) {
				kind = 'preferred';
			} else if (['p', 'div', 'span'].includes(name) && classes.some(value => CAPTION.has(value.toLowerCase()))) {
				kind = 'caption';
			}
			open.push({ name, kind, start: parser.startIndex, openEnd: parser.endIndex + 1, length: 0, preferred: false });
		},
		ontext(text) {
			if (open.length) {
				open[open.length - 1].length += text.trim().length;
			}
		},
		onclosetag(name, implied) {
			const el = open.pop();
			if (!el) {
				return;
			}
			const parent = open[open.length - 1];
			if (parent) {
				parent.length += el.length;
			}
			if (implied) {
				return;
			}
			const whole = () => edits.push({ start: el.start, end: parser.endIndex + 1, text: '' });
			if (el.kind === 'asked' || (el.kind === 'author' && el.length <= AUTHOR_MAX)) {
				whole();
			} else if (el.kind === 'preferred') {
				whole();
				if (parent) {
					parent.preferred = true;
				}
			} else if (el.kind === 'caption') {
				edits.push({ start: el.start, end: el.openEnd, text: '<figcaption>' });
				edits.push({ start: parser.startIndex, end: parser.endIndex + 1, text: '</figcaption>' });
			} else if (el.preferred && ['p', 'li'].includes(name) && el.length <= PREFERRED_MAX) {
				whole();
			} else if (el.preferred && parent && INLINE.has(name)) {
				parent.preferred = true;
			}
		},
	});
	parser.write(html);
	parser.end();
	if (!edits.length) {
		return html;
	}
	// Outermost first: what is inside a removed block is gone with it.
	edits.sort((a, b) => a.start - b.start || b.end - a.end);
	let out = '';
	let at = 0;
	for (const edit of edits) {
		if (edit.start >= at) {
			out += html.slice(at, edit.start) + edit.text;
			at = edit.end;
		}
	}
	return out + html.slice(at);
}

module.exports = { strip, readRules, isRule };
