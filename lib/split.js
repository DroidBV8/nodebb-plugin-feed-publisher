'use strict';

/*
 * split.js
 * Rôle : découper un post trop long pour le forum en un premier message et
 * des réponses, tous numérotés (1/3, 2/3, 3/3), pour publier un article en
 * entier quelle que soit la limite de longueur d'un message NodeBB.
 * - Coupe entre deux paragraphes ; un paragraphe trop long est coupé entre
 *   deux lignes, puis entre deux mots ; un mot plus long que la limite (une
 *   adresse géante) est coupé net en dernier recours.
 * - Un bloc de code n'est jamais laissé ouvert : il est refermé à la fin d'un
 *   morceau et rouvert au début du suivant.
 * - Morceaux équilibrés (pas de petite dernière réponse). Le premier porte son
 *   numéro dans son titre (réponse) ou en tête (nouveau sujet : le numéro
 *   seul, sur tous). Dans un sujet existant, les suivants reprennent le
 *   titre de l'article, au même niveau, car des membres peuvent répondre
 *   entre deux messages.
 * Ne fait pas : aucune publication ; fonction pure (testée seule).
 * Attention : les longueurs sont comptées en unités JavaScript, comme NodeBB
 * (qui compte après avoir retiré les balises HTML : on reste en dessous).
 */

const LABELS = Object.freeze({
	fr: '_Suite dans le message suivant_',
	en: '_Continued in the next message_',
});
/** Room kept in each part for its number and the mention, besides the title. */
const RESERVE = 80;
/** A title on the first line. */
const HEADING = /^(#{1,6} [^\n]*\S)/;
const FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;

/** Blocks separated by blank lines; a fenced code block is one block. */
function blocks(text) {
	const out = [];
	let current = [];
	let fence = null;
	const flush = () => {
		if (current.length) {
			out.push({ text: current.join('\n'), fence: null });
			current = [];
		}
	};
	for (const line of text.split('\n')) {
		const m = FENCE.exec(line);
		if (fence) {
			current.push(line);
			if (m && m[2][0] === fence.marker[0] && m[2].length >= fence.marker.length && !m[3].trim()) {
				out.push({ text: current.join('\n'), fence });
				current = [];
				fence = null;
			}
			continue;
		}
		if (m) {
			flush();
			fence = { marker: m[2], open: line.trim() };
			current.push(line);
			continue;
		}
		if (!line.trim()) {
			flush();
			continue;
		}
		current.push(line);
	}
	if (fence) {
		// Unclosed fence in the source: keep it as one block, closed.
		out.push({ text: `${current.join('\n')}\n${fence.marker}`, fence });
	} else {
		flush();
	}
	return out;
}

/**
 * Cuts a string into pieces of at most `size` code units at a separator.
 * A stretch with no separator stays whole (longer than `size`), unless
 * `hard` is set: then it is cut where it must, never inside a surrogate pair.
 */
function cutAt(text, size, separator, hard = false) {
	const pieces = [];
	let rest = text;
	while (rest.length > size) {
		let at = separator ? rest.lastIndexOf(separator, size) : -1;
		if (at > 0) {
			pieces.push(rest.slice(0, at));
			rest = rest.slice(at + separator.length);
			continue;
		}
		if (!hard) {
			// No separator early enough: keep going to the next one, if any.
			const next = separator ? rest.indexOf(separator, size) : -1;
			if (next < 0) {
				break;
			}
			pieces.push(rest.slice(0, next));
			rest = rest.slice(next + separator.length);
			continue;
		}
		at = size;
		const code = rest.charCodeAt(at - 1);
		if (code >= 0xD800 && code <= 0xDBFF) {
			at -= 1;
		}
		pieces.push(rest.slice(0, at));
		rest = rest.slice(at);
	}
	if (rest.length) {
		pieces.push(rest);
	}
	return pieces;
}

/** Splits one block larger than the budget: between lines, then words, then anywhere. */
function splitBlock(block, size) {
	if (block.fence) {
		const lines = block.text.split('\n');
		const open = lines[0];
		const close = lines[lines.length - 1];
		const inner = lines.slice(1, -1).join('\n');
		const room = Math.max(1, size - open.length - close.length - 2);
		return cutAt(inner, room, '\n')
			.flatMap(piece => (piece.length > room ? cutAt(piece, room, '', true) : [piece]))
			.map(piece => ({ text: `${open}\n${piece}\n${close}`, fence: block.fence }));
	}
	return cutAt(block.text, size, '\n')
		.flatMap(line => (line.length > size ? cutAt(line, size, ' ') : [line]))
		.flatMap(word => (word.length > size ? cutAt(word, size, '', true) : [word]))
		.map(text => ({ text, fence: null }));
}

/** Greedy packing of blocks into chunks of at most `size`. */
function pack(list, size) {
	const chunks = [];
	let current = '';
	for (const block of list) {
		if (!current) {
			current = block.text;
		} else if (current.length + 2 + block.text.length <= size) {
			current += `\n\n${block.text}`;
		} else {
			chunks.push(current);
			current = block.text;
		}
	}
	if (current) {
		chunks.push(current);
	}
	return chunks;
}

/**
 * Splits a post.
 * @param {string} content Markdown of the whole post
 * @param {number} max maximum length of one message
 * @param {string} [lang] 'fr' | 'en' (continuation mentions)
 * @param {{title?: string, heading?: boolean}} [options] title: article title, as
 *   safe Markdown, on top of the next messages; heading: the text starts with
 *   its own title (reply), which gets the number and gives its level to the others
 * @returns {string[]} the first post, then the replies (one element when it fits)
 */
function split(content, max, lang, { title = '', heading = false } = {}) {
	const text = String(content || '').trim();
	if (text.length <= max) {
		return [text];
	}
	const more = LABELS[lang] || LABELS.en;
	const budget = Math.max(200, max - RESERVE - title.length);
	const units = blocks(text).flatMap(block => (block.text.length > budget ? splitBlock(block, budget) : [block]));
	let chunks = pack(units, budget);
	// Balance: aim at equal parts so that the last reply is not a crumb.
	if (chunks.length > 1) {
		const target = Math.ceil(text.length / chunks.length) + 1;
		const largest = units.reduce((m, u) => Math.max(m, u.text.length), 0);
		const balanced = pack(units, Math.min(budget, Math.max(target, largest)));
		if (balanced.length === chunks.length) {
			chunks = balanced;
		}
	}
	const n = chunks.length;
	const own = heading ? /^#{1,6}(?= )/.exec(text) : null;
	const level = own ? own[0] : '##';
	return chunks.map((chunk, i) => {
		if (i === 0) {
			const numbered = heading && HEADING.test(chunk) ? chunk.replace(HEADING, `$1 (1/${n})`) : `_(1/${n})_\n\n${chunk}`;
			return `${numbered}\n\n${more}`;
		}
		const number = `(${i + 1}/${n})`;
		return `${title ? `${level} ${title} ${number}` : `_${number}_`}\n\n${chunk}`;
	});
}

module.exports = {
	split,
	LABELS,
	// exported for tests
	_blocks: blocks,
	_cutAt: cutAt,
};
