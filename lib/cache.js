'use strict';

/*
 * cache.js
 * Rôle : cache mémoire des articles lus dans les flux (mode éphémère :
 * c'est la seule place où vit un article tant qu'aucune décision n'est prise).
 * Bornes, toutes réglables : nombre total d'articles, nombre par flux,
 * taille estimée en octets, durée de vie. Quand une borne est atteinte, les
 * premiers entrés sortent d'abord ; dans un flux, ce sont les articles les plus
 * anciens par leur date (1.0.8 : les vieilles pages sont lues après la première).
 * Ne fait pas : aucune écriture en base ; aucune copie entre process (chaque
 * process NodeBB a son propre cache).
 * Attention : l'index global garde l'ordre d'insertion, celui d'un flux l'ordre
 * des dates (trié à chaque lecture du flux). Toute modification doit garder
 * les deux index d'accord ; les tests le vérifient.
 */

const DEFAULTS = Object.freeze({
	maxItems: 2000,
	maxPerFeed: 100,
	maxBytes: 16 * 1024 * 1024,
	ttlMs: 24 * 60 * 60 * 1000,
});

/** Rough memory cost of an item (JS strings are UTF-16, plus object overhead). */
function sizeOf(item) {
	return (JSON.stringify(item).length * 2) + 256;
}

/** "fid:hash" key used by the global index. */
function keyOf(fid, hash) {
	return `${fid}:${hash}`;
}

let limits = { ...DEFAULTS };
/** Global index, oldest first: key -> { fid, hash, item, at, size } */
const entries = new Map();
/** Per-feed index, oldest article first: fid -> Set(hash) */
const byFeed = new Map();
let totalBytes = 0;

function removeKey(key) {
	const entry = entries.get(key);
	if (!entry) {
		return false;
	}
	entries.delete(key);
	totalBytes -= entry.size;
	const set = byFeed.get(entry.fid);
	if (set) {
		set.delete(entry.hash);
		if (!set.size) {
			byFeed.delete(entry.fid);
		}
	}
	return true;
}

/** Evicts the oldest entries until every limit is respected. */
function enforce(fid) {
	const set = fid !== undefined ? byFeed.get(fid) : null;
	while (set && set.size > limits.maxPerFeed) {
		const oldest = set.values().next().value;
		removeKey(keyOf(fid, oldest));
	}
	while (entries.size > limits.maxItems || (totalBytes > limits.maxBytes && entries.size)) {
		removeKey(entries.keys().next().value);
	}
}

/**
 * Applies new limits (settings changed) and evicts what no longer fits.
 * @param {{maxItems?: number, maxPerFeed?: number, maxBytes?: number, ttlMs?: number}} next
 */
function configure(next) {
	limits = { ...limits, ...next };
	for (const fid of Array.from(byFeed.keys())) {
		enforce(fid);
	}
	enforce();
}

/**
 * Stores the items of one fetch. An item already cached is refreshed and
 * moves to the newest position (the feed still exposes it).
 * @returns {number} how many items were not in the cache before
 */
function put(fid, items) {
	let added = 0;
	const now = Date.now();
	for (const item of items) {
		const key = keyOf(fid, item.hash);
		if (!removeKey(key)) {
			added += 1;
		}
		const size = sizeOf(item);
		if (size > limits.maxBytes) {
			continue;
		}
		entries.set(key, { fid, hash: item.hash, item, at: now, size });
		totalBytes += size;
		if (!byFeed.has(fid)) {
			byFeed.set(fid, new Set());
		}
		byFeed.get(fid).add(item.hash);
	}
	const set = byFeed.get(fid);
	if (set) {
		// Oldest article first, whatever the page it came from. Without date: order of arrival.
		const dateOf = hash => entries.get(keyOf(fid, hash)).item.date || 0;
		byFeed.set(fid, new Set(Array.from(set).sort((a, b) => dateOf(a) - dateOf(b))));
		enforce(fid);
	}
	return added;
}

/** Removes expired entries. They are the oldest, so the walk stops early. */
function purgeExpired(now = Date.now()) {
	let removed = 0;
	for (const [key, entry] of entries) {
		if (now - entry.at < limits.ttlMs) {
			break;
		}
		removeKey(key);
		removed += 1;
	}
	return removed;
}

/** Items of one feed, newest first, expired ones excluded. */
function list(fid) {
	purgeExpired();
	const set = byFeed.get(fid);
	if (!set) {
		return [];
	}
	return Array.from(set, hash => entries.get(keyOf(fid, hash)).item).reverse();
}

function has(fid, hash) {
	return entries.has(keyOf(fid, hash));
}

function count(fid) {
	const set = byFeed.get(fid);
	return set ? set.size : 0;
}

function remove(fid, hash) {
	return removeKey(keyOf(fid, hash));
}

function clearFeed(fid) {
	const set = byFeed.get(fid);
	if (!set) {
		return 0;
	}
	const hashes = Array.from(set);
	hashes.forEach(hash => removeKey(keyOf(fid, hash)));
	return hashes.length;
}

function clear() {
	entries.clear();
	byFeed.clear();
	totalBytes = 0;
}

function stats() {
	return {
		items: entries.size,
		feeds: byFeed.size,
		bytes: Math.max(0, totalBytes),
		maxItems: limits.maxItems,
		maxBytes: limits.maxBytes,
	};
}

module.exports = {
	configure,
	put,
	list,
	has,
	count,
	remove,
	clearFeed,
	clear,
	purgeExpired,
	stats,
	DEFAULTS,
};
