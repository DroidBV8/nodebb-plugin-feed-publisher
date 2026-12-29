'use strict';

/*
 * keys.js
 * Rôle : SEUL endroit qui fabrique les noms de clés en base. Toute clé écrite
 * par le plugin commence par "feed-publisher:" et est construite ici, ce qui
 * permet de toutes les retrouver (désinstallation propre, contrôle de cohérence).
 * Ne fait pas : aucun accès à la base.
 * Attention : une nouvelle famille de clés doit être ajoutée ici ET dans
 * lifecycle.collectKeys() pour être prise en compte par « Tout effacer »
 * (le balayage final du préfixe rattrape de toute façon un oubli).
 */

const { NAMESPACE, PRIVILEGES } = require('./constants');

const PREFIX = `${NAMESPACE}:`;

/** Validates numeric ids before they are used inside a key name. */
function id(value) {
	const n = Number(value);
	if (!Number.isSafeInteger(n) || n <= 0) {
		throw new Error('[[feed-publisher:error.invalid-id]]');
	}
	return n;
}

/** Validates an article fingerprint (SHA-256, 64 lowercase hex) before it is used inside a key name. */
function fingerprint(value) {
	const text = String(value || '');
	if (!/^[0-9a-f]{64}$/.test(text)) {
		throw new Error('[[feed-publisher:error.invalid-id]]');
	}
	return text;
}

const keys = {
	PREFIX,

	// Fixed keys
	schema: () => `${PREFIX}schema`,
	counters: () => `${PREFIX}counters`,
	state: () => `${PREFIX}state`,
	audit: () => `${PREFIX}audit`,

	// Feeds
	feeds: () => `${PREFIX}feeds`,
	feedsDue: () => `${PREFIX}feeds:due`,
	feed: fid => `${PREFIX}feed:${id(fid)}`,
	stats: fid => `${PREFIX}stats:${id(fid)}`,
	seen: fid => `${PREFIX}seen:${id(fid)}`,

	// Templates
	templates: () => `${PREFIX}templates`,
	template: tplid => `${PREFIX}template:${id(tplid)}`,

	// Decided items
	item: iid => `${PREFIX}item:${id(iid)}`,
	itemsByStatus: status => `${PREFIX}items:${status}`,
	itemsDue: () => `${PREFIX}items:due`,
	itemsAll: () => `${PREFIX}items:all`,
	itemsByFeed: fid => `${PREFIX}items:feed:${id(fid)}`,
	lock: iid => `${PREFIX}lock:${id(iid)}`,
	// Import of the configuration: one at a time, on every process (0.5.7).
	configLock: () => `${PREFIX}lock:config`,
	// First decision on an article still in memory: one per feed and fingerprint,
	// shared by every process, short lived (0.3.4).
	claim: (fid, hash) => `${PREFIX}claim:${id(fid)}:${fingerprint(hash)}`,
	topics: () => `${PREFIX}topics`,
	// Replies in existing topics: post id -> item (0.5.3).
	replies: () => `${PREFIX}replies`,
	hashes: fid => `${PREFIX}hashes:${id(fid)}`,
	bots: () => `${PREFIX}bots`,
	daily: (uid, day) => `${PREFIX}daily:${id(uid)}:${String(day).replace(/[^0-9]/g, '')}`,
	compose: uid => `${PREFIX}compose:${id(uid)}`,
	// Full text of a decided item, kept until it is published.
	content: iid => `${PREFIX}content:${id(iid)}`,
	// Composer draft waiting to be opened on the forum, named by the SHA-256
	// of its one-time token (the token itself is never stored).
	composeDraft: digest => `${PREFIX}compose-draft:${String(digest).replace(/[^0-9a-f]/g, '').slice(0, 64)}`,

	// Hosted images registry
	uploads: () => `${PREFIX}uploads`,

	/** Item statuses that own an index sorted set. */
	ITEM_STATUSES: Object.freeze(['queued', 'held', 'scheduled', 'moderation', 'published', 'failed', 'ignored']),

	/** True when a key belongs to the plugin namespace. */
	isOwn: key => typeof key === 'string' && key.startsWith(PREFIX),

	/** Keys that expire by themselves (locks, claims, daily counts, composer drafts): in no index. */
	expires: key => /^(?:lock|claim|daily|compose|compose-draft):/.test(String(key).slice(PREFIX.length)),

	/** Glob used by db.scan() to find every key of the plugin. */
	scanPattern: () => `${PREFIX}*`,

	/** meta.settings storage keys (outside the prefix, owned by NodeBB's settings module). */
	settingsKeys: () => [`settings:${NAMESPACE}`, `settings:${NAMESPACE}:sorted-lists`],

	/**
	 * NodeBB system groups that store the plugin privileges.
	 * User-level grants live in "cid:0:privileges:<priv>",
	 * group-level grants in "cid:0:privileges:groups:<priv>".
	 */
	privilegeGroups: () => Object.values(PRIVILEGES).flatMap(priv => [
		`cid:0:privileges:${priv}`,
		`cid:0:privileges:groups:${priv}`,
	]),
};

module.exports = keys;
