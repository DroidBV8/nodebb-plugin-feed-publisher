'use strict';

/*
 * guard.js
 * Rôle : refuser un HTML piégé AVANT sa lecture complète. Compte les balises
 * et leur imbrication au fil du texte (sans construire de page), et s'arrête
 * dès qu'une limite est dépassée.
 * - Limites fixes (constants.js, READER), larges pour tout le web : une page
 *   courante a une quinzaine de niveaux et 600 balises, les plus lourdes
 *   moins de 100 niveaux et 10 000 balises.
 * Ne fait pas : aucun nettoyage (sanitize.js), aucun minuteur (reader.js).
 * Attention : ce contrôle ne suffit pas seul (une page juste sous les limites
 * coûte encore des secondes) ; il va avec le fil séparé de reader.js.
 */

const { Parser } = require('htmlparser2');
const { READER } = require('./constants');

/** Content refused by the guard. */
class GuardError extends Error {
	constructor(detail) {
		super(`content refused: ${detail}`);
		this.code = 'too-complex';
		this.detail = detail;
	}
}

/**
 * Counts the tags of an HTML text and their nesting.
 * @param {string} html
 * @param {{maxDepth: number, maxTags: number}} [limits]
 * @returns {{depth: number, tags: number}}
 * @throws {GuardError} as soon as a limit is passed
 */
function check(html, limits = READER) {
	let depth = 0;
	let deepest = 0;
	let tags = 0;
	if (typeof html !== 'string' || !html.includes('<')) {
		return { depth: 0, tags: 0 };
	}
	const parser = new Parser({
		onopentagname() {
			tags += 1;
			depth += 1;
			if (depth > deepest) {
				deepest = depth;
			}
			if (depth > limits.maxDepth) {
				throw new GuardError('depth');
			}
			if (tags > limits.maxTags) {
				throw new GuardError('tags');
			}
		},
		onclosetag() {
			depth -= 1;
		},
	});
	parser.write(html);
	parser.end();
	return { depth: deepest, tags };
}

module.exports = { GuardError, check };
