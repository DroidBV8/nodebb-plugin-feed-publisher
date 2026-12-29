'use strict';

/*
 * housekeeping.js
 * Rôle : mesure de l'utilisation (base et mémoire) et ménage quotidien.
 * - Mesure : clés du plugin, journal, flux, images hébergées, espace libre du
 *   disque, cache mémoire.
 * - Ménage : journal ramené à son plafond, entrées expirées du cache, fiches et
 *   empreintes trop anciennes, sujets et réponses purgés pendant un arrêt du
 *   plugin, images hébergées (fichiers inutilisés, total recompté).
 * Ne fait pas : ne supprime jamais une clé hors du préfixe "feed-publisher:".
 * Attention : une nouvelle donnée stockée doit avoir ici sa propre purge,
 * toujours par paquets et bornée.
 */

const keys = require('./keys');
const settings = require('./settings');
const state = require('./state');
const audit = require('./audit');
const { HOUSEKEEPING_INTERVAL_MS } = require('./constants');
const { core, log } = require('./nodebb');
const scheduler = require('./scheduler');
const cache = require('./cache');
const hosting = require('./hosting');
const disk = require('./disk');

/**
 * Current storage usage of the plugin.
 * @returns {Promise<object>} keyCount, auditEntries, auditMax, feedCount, feedMax, images, disk,
 *   alertPercent, alert, memory
 */
async function usage() {
	const conf = await settings.get();
	const [ownKeys, auditEntries, feedCount, hosted, space] = await Promise.all([
		core.db.scan({ match: keys.scanPattern() }),
		audit.count(),
		core.db.sortedSetCard(keys.feeds()),
		hosting.usage(),
		disk.describe(conf),
	]);
	// Memory figures are those of the process that answers (each process has its own cache).
	const stats = cache.stats();
	const ratio = (value, max) => (max ? (value / max) * 100 : 0);
	// The journal is not counted: once full, its oldest entries are replaced, which is normal.
	const highest = Math.max(
		ratio(feedCount, conf.maxFeeds),
		ratio(hosted.bytes, conf.imageQuotaMb * 1024 * 1024),
		ratio(stats.items, conf.cacheMaxItems),
		ratio(stats.bytes, conf.cacheMaxMb * 1024 * 1024)
	);
	return {
		keyCount: ownKeys.length,
		auditEntries,
		auditMax: conf.auditMaxEntries,
		feedCount,
		feedMax: conf.maxFeeds,
		images: {
			files: hosted.files,
			mb: Math.round((hosted.bytes / 1024 / 1024) * 10) / 10,
			quotaMb: conf.imageQuotaMb,
		},
		disk: space,
		alertPercent: conf.usageAlertPercent,
		alert: highest >= conf.usageAlertPercent,
		memory: {
			cacheItems: stats.items,
			cacheMax: conf.cacheMaxItems,
			cacheMb: Math.round((stats.bytes / 1024 / 1024) * 10) / 10,
			cacheMaxMb: conf.cacheMaxMb,
		},
	};
}

/** Daily cleanup. */
async function run() {
	if (state.get().wiped) {
		return;
	}
	const { auditMaxEntries } = await settings.get();
	await audit.trim(auditMaxEntries);
	cache.purgeExpired();
	// Retention of the stored items and fingerprints, and topics purged
	// while the plugin was off (lazy requires: these modules load this one).
	const removed = await require('./items').cleanup();
	const purged = await require('./publisher').checkTopics();
	const purgedReplies = await require('./publisher').checkReplies();
	const rejected = await require('./publisher').checkQueue();
	const hosted = await hosting.reconcile();
	log.verbose(`housekeeping done (${JSON.stringify({ ...removed, purged: purged + purgedReplies, rejected, hosted })})`);
}

/** Registers the daily task with the scheduler. */
function register() {
	scheduler.register('housekeeping', HOUSEKEEPING_INTERVAL_MS, run, { runWhenPaused: true });
}

module.exports = {
	usage,
	run,
	register,
};
