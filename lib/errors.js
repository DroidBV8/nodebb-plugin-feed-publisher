'use strict';

/*
 * errors.js
 * Rôle : une erreur dont le message est une clé de traduction du plugin.
 * L'API la renvoie telle quelle (voir handle() dans api.js) et l'ACP
 * l'affiche dans la langue de la personne.
 * Ne fait pas : aucune journalisation.
 */

const { NAMESPACE } = require('./constants');

/**
 * @param {string} key key of the language files, e.g. "error.no-category"
 * @param {...*} args values of %1, %2...; the characters that would break the
 *   translation token are removed
 * @returns {Error}
 */
function keyError(key, ...args) {
	const suffix = args.length ? `, ${args.map(a => String(a).replace(/[[\],%]/g, '')).join(', ')}` : '';
	return new Error(`[[${NAMESPACE}:${key}${suffix}]]`);
}

module.exports = { keyError };
