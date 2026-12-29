'use strict';

/*
 * tags.js
 * Rôle : préparer les tags d'une publication selon les règles du forum,
 * AVANT d'appeler NodeBB, pour qu'un tag refusé soit retiré et signalé au
 * lieu de faire échouer toute la publication.
 * Règles appliquées (les mêmes que NodeBB, via ses propres fonctions) :
 * nettoyage et casse (topics.filterTags : utils.cleanUpTag, longueur
 * minimale, liste blanche de la catégorie), tags système retirés pour un
 * compte non privilégié, nombre maximal de la catégorie (on coupe), nombre
 * minimal (on bloque, avec un message clair).
 * Ne fait pas : aucune écriture.
 */

const { core } = require('./nodebb');

/** Splits "a, b,c" or an array into a list of trimmed, non empty strings. */
function split(value) {
	const list = Array.isArray(value) ? value : String(value || '').split(',');
	return list.map(tag => String(tag || '').trim()).filter(Boolean);
}

/**
 * Prepares the tags of one publication.
 * @param {string|string[]} wanted tags asked for (feed tags, card tags, feed categories)
 * @param {number} cid target category
 * @param {number} uid publishing account
 * @returns {Promise<{tags: string[], removed: string[], missing: number}>}
 *   missing > 0 means the category needs more tags: the publication must stop.
 */
async function prepare(wanted, cid, uid) {
	const asked = Array.from(new Set(split(wanted)));
	let tags = asked.length ? await core.topics.filterTags(asked.slice(), cid) : [];

	const systemTags = String(core.meta.config.systemTags || '').split(',').map(t => t.trim()).filter(Boolean);
	if (systemTags.length && tags.some(tag => systemTags.includes(tag))) {
		const privileged = await core.user.isPrivileged(uid);
		if (!privileged) {
			tags = tags.filter(tag => !systemTags.includes(tag));
		}
	}

	const category = await core.categories.getCategoryFields(cid, ['minTags', 'maxTags']);
	const minTags = parseInt(category && category.minTags, 10) || 0;
	const maxTags = parseInt(category && category.maxTags, 10);
	if (Number.isFinite(maxTags) && maxTags >= 0 && tags.length > maxTags) {
		tags = tags.slice(0, maxTags);
	}

	// Report what was asked and is not kept, in the asked spelling.
	const keptLower = new Set(tags.map(tag => tag.toLowerCase()));
	const removed = asked.filter(tag => !keptLower.has(tag.toLowerCase()) &&
		!keptLower.has(core.utils.cleanUpTag(tag, core.meta.config.maximumTagLength).toLowerCase()));

	return { tags, removed, missing: Math.max(0, minTags - tags.length) };
}

module.exports = {
	prepare,
	split,
};
