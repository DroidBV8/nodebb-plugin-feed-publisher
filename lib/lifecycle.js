'use strict';

/*
 * lifecycle.js
 * Rôle : démarrage, arrêt et effacement complet du plugin.
 * - start() : contrôle de compatibilité, création du schéma s'il est absent
 *   (jamais d'écrasement), abonnements pubsub, boucle planifiée.
 * - stop() : libère minuteur et abonnements (désactivation du plugin).
 * - wipe() : « Tout effacer » ; supprime chaque clé du plugin, ses réglages,
 *   ses privilèges, puis recompte pour prouver qu'il ne reste rien.
 * Ne fait pas : ne touche jamais aux sujets publiés (contenu du forum) ni à une
 * clé hors du périmètre listé dans keys.js.
 * Attention : NodeBB ne charge plus un plugin désactivé et déclenche
 * action:plugin.uninstall après la suppression du paquet ; le nettoyage passe
 * donc par wipe(), à lancer avant la désactivation.
 */

const keys = require('./keys');
const settings = require('./settings');
const state = require('./state');
const scheduler = require('./scheduler');
const housekeeping = require('./housekeeping');
const feeds = require('./feeds');
const cache = require('./cache');
const {
	SCHEMA_VERSION, TESTED_NODEBB_RANGE, CHANNELS, EVENT_TYPES, BATCH_SIZE, LOOP_INTERVAL_MS,
} = require('./constants');
const { core, log, checkCompatibility } = require('./nodebb');

let started = false;
/** Removes the state listener registered by start(). */
let stopListening = null;

/** Creates the schema marker on first install only. */
async function ensureSchema() {
	const exists = await core.db.exists(keys.schema());
	if (!exists) {
		await core.db.setObject(keys.schema(), {
			version: SCHEMA_VERSION,
			installedAt: Date.now(),
		});
		log.info(`installed (schema v${SCHEMA_VERSION})`);
		return { installed: true, version: SCHEMA_VERSION };
	}
	const version = parseInt(await core.db.getObjectField(keys.schema(), 'version'), 10) || 0;
	if (version > SCHEMA_VERSION) {
		log.warn(`stored schema v${version} is newer than this plugin (v${SCHEMA_VERSION}); downgrade not supported`);
	}
	return { installed: false, version };
}

/** static:app.load: every process. */
async function start() {
	if (started) {
		return;
	}
	started = true;
	const compat = checkCompatibility(TESTED_NODEBB_RANGE);
	if (compat.missingRequired.length) {
		log.error('plugin disabled: required NodeBB features are missing (see ACP)');
		return;
	}
	await ensureSchema();
	settings.subscribe();
	state.subscribe();
	feeds.subscribe();
	await state.load();
	await settings.load();
	await feeds.configureCache();
	// The memory cache is emptied on pause and after "Erase all" (every process).
	stopListening = state.onChange((current) => {
		if (current.paused || current.wiped) {
			cache.clear();
			require('./history').clear();
			require('./content').clear();
			require('./images').clear();
		}
	});
	housekeeping.register();
	scheduler.register('feeds', LOOP_INTERVAL_MS, feeds.runDue);
	scheduler.register('publish', LOOP_INTERVAL_MS, require('./publisher').runDue);
	scheduler.register('disk', LOOP_INTERVAL_MS, require('./disk').watch);
	scheduler.start();
}

/** action:plugin.deactivate and process shutdown. */
function stop() {
	scheduler.stop();
	if (stopListening) {
		stopListening();
		stopListening = null;
	}
	cache.clear();
	require('./history').clear();
	require('./content').clear();
	require('./images').clear();
	require('./reader').stop();
	scheduler.unregisterAll();
	settings.unsubscribe();
	state.unsubscribe();
	feeds.unsubscribe();
	started = false;
}

/** Deletes keys in batches. */
async function deleteKeys(list) {
	let deleted = 0;
	for (let i = 0; i < list.length; i += BATCH_SIZE) {
		const batch = list.slice(i, i + BATCH_SIZE);
		// eslint-disable-next-line no-await-in-loop
		await core.db.deleteAll(batch);
		deleted += batch.length;
	}
	return deleted;
}

/** Reads every member of a sorted set in batches. */
async function membersOf(setKey) {
	const out = [];
	const card = await core.db.sortedSetCard(setKey);
	for (let start = 0; start < card; start += BATCH_SIZE) {
		// eslint-disable-next-line no-await-in-loop
		const page = await core.db.getSortedSetRange(setKey, start, start + BATCH_SIZE - 1);
		out.push(...page);
	}
	return out;
}

/**
 * Lists every key of the plugin by walking its own indexes (no global scan).
 * A new family of keys must be added here.
 */
async function collectKeys() {
	const found = new Set([
		keys.schema(), keys.counters(), keys.state(), keys.audit(),
		keys.feeds(), keys.feedsDue(), keys.templates(), keys.bots(), keys.itemsDue(), keys.itemsAll(),
		keys.topics(), keys.replies(), keys.uploads(),
	]);
	keys.ITEM_STATUSES.forEach(status => found.add(keys.itemsByStatus(status)));

	const toId = v => parseInt(v, 10);
	const valid = n => Number.isSafeInteger(n) && n > 0;

	const fids = (await membersOf(keys.feeds())).map(toId).filter(valid);
	fids.forEach((fid) => {
		found.add(keys.feed(fid));
		found.add(keys.stats(fid));
		found.add(keys.seen(fid));
		found.add(keys.itemsByFeed(fid));
		found.add(keys.hashes(fid));
	});

	const tplids = (await membersOf(keys.templates())).map(toId).filter(valid);
	tplids.forEach(tplid => found.add(keys.template(tplid)));

	const itemSets = [keys.itemsAll(), keys.itemsDue(), ...keys.ITEM_STATUSES.map(keys.itemsByStatus)];
	const iids = new Set();
	for (const setKey of itemSets) {
		// eslint-disable-next-line no-await-in-loop
		(await membersOf(setKey)).map(toId).filter(valid).forEach(iid => iids.add(iid));
	}
	iids.forEach((iid) => {
		found.add(keys.item(iid));
		found.add(keys.lock(iid));
		found.add(keys.content(iid));
	});

	return Array.from(found);
}

/**
 * « Tout effacer ». Admins only (checked by the route).
 * @returns {Promise<{deletedKeys: number, remainingKeys: number, privilegeGroups: number}>}
 */
async function wipe({ uid, ip }) {
	// 1. Freeze every process: no more writes after this point.
	scheduler.stop();
	core.pubsub.publish(CHANNELS.wiped, {});
	state.markWiped();

	// 2. Hosted images no post shows. The others stay with their topics, as
	// ordinary uploads of the forum (NodeBB removes them with their post).
	await require('./hosting').releaseUnused(0).catch(err => log.warn(`wipe: unused images not removed: ${err.message}`));

	// 3. Keys found through the plugin's own indexes.
	const indexed = await collectKeys();
	let deletedKeys = await deleteKeys(indexed);

	// 4. Safety net: anything else under the prefix (only our namespace).
	const leftovers = (await core.db.scan({ match: keys.scanPattern() })).filter(keys.isOwn);
	if (leftovers.length) {
		// Keys that expire by themselves are expected here; the others are worth a line.
		const lost = leftovers.filter(key => !keys.expires(key)).length;
		if (lost) {
			log.warn(`wipe: ${lost} key(s) were not reachable from the indexes, removing them`);
		}
		deletedKeys += await deleteKeys(leftovers);
	}

	// 5. Global settings stored by meta.settings.
	await core.db.deleteAll(keys.settingsKeys());
	core.cache.del(keys.settingsKeys()[0]);
	settings.invalidate();

	// 6. Privileges: remove every grant and the system groups themselves.
	const privilegeGroups = keys.privilegeGroups();
	await core.groups.destroy(privilegeGroups);

	// 7. Entries the plugin wrote into NodeBB's event log (ACP > Advanced > Events).
	const deletedEvents = await purgeOwnEvents();

	// 8. Proof: count what is left.
	const remainingKeys = (await core.db.scan({ match: keys.scanPattern() })).length;

	// The wipe itself is traced in NodeBB's server log only: writing an event
	// now would recreate the keys we just removed.
	log.info(`wipe done by uid ${uid} (${ip || 'no ip'}): ${deletedKeys} key(s) and ${deletedEvents} event(s) deleted, ${remainingKeys} remaining`);

	return { deletedKeys, deletedEvents, remainingKeys, privilegeGroups: privilegeGroups.length };
}

/**
 * Removes the events written by the plugin (types listed in EVENT_TYPES) from
 * NodeBB's event log, including every index that points at them. Done here
 * rather than with events.deleteEvents(), which leaves ids behind in the
 * per-user index (it reads the "type" field only, NodeBB 4.16).
 * Events written by NodeBB itself (plugin activation, install...) are kept.
 */
async function purgeOwnEvents() {
	let deleted = 0;
	for (const type of Object.values(EVENT_TYPES)) {
		const typeSet = `events:time:${type}`;
		// eslint-disable-next-line no-await-in-loop
		const eids = await membersOf(typeSet);
		for (let i = 0; i < eids.length; i += BATCH_SIZE) {
			const batch = eids.slice(i, i + BATCH_SIZE);
			// eslint-disable-next-line no-await-in-loop
			const data = await core.db.getObjectsFields(batch.map(eid => `event:${eid}`), ['uid']);
			const userSets = [...new Set(data.filter(d => d && d.uid).map(d => `events:time:uid:${d.uid}`))];
			// eslint-disable-next-line no-await-in-loop
			await core.db.sortedSetRemove(['events:time', typeSet, ...userSets], batch);
			// eslint-disable-next-line no-await-in-loop
			await core.db.deleteAll(batch.map(eid => `event:${eid}`));
			deleted += batch.length;
		}
		// eslint-disable-next-line no-await-in-loop
		await core.db.delete(typeSet);
	}
	return deleted;
}

module.exports = {
	start,
	stop,
	ensureSchema,
	collectKeys,
	wipe,
};
