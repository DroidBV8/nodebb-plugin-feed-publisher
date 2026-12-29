'use strict';

/*
 * state.js
 * Rôle : état de fonctionnement partagé par tous les process NodeBB :
 * interrupteur général (pause), mode test, et drapeau « données effacées ».
 * Stocké dans "feed-publisher:state", synchronisé par pubsub.
 * Ne fait pas : n'arrête pas lui-même les tâches (scheduler.js lit cet état).
 * Attention : « wiped » n'est jamais écrit en base ; il vit en mémoire jusqu'au
 * redémarrage, pour qu'aucune écriture ne recrée de clé après « Tout effacer ».
 */

const keys = require('./keys');
const { CHANNELS } = require('./constants');
const { core } = require('./nodebb');

const local = {
	paused: false,
	testMode: false,
	wiped: false,
};

let subscribed = false;
const listeners = new Set();

function notify() {
	for (const fn of listeners) {
		try {
			fn({ ...local });
		} catch (err) {
			// a listener must never break state propagation
		}
	}
}

async function load() {
	if (local.wiped) {
		return { ...local };
	}
	const stored = (await core.db.getObject(keys.state())) || {};
	local.paused = stored.paused === '1' || stored.paused === 1;
	local.testMode = stored.testMode === '1' || stored.testMode === 1;
	notify();
	return { ...local };
}

function get() {
	return { ...local };
}

/**
 * Updates one or more flags and tells every process.
 * @param {{paused?: boolean, testMode?: boolean}} changes
 */
async function set(changes) {
	if (local.wiped) {
		throw new Error('[[feed-publisher:error.wiped]]');
	}
	const data = {};
	if (typeof changes.paused === 'boolean') {
		data.paused = changes.paused ? '1' : '0';
	}
	if (typeof changes.testMode === 'boolean') {
		data.testMode = changes.testMode ? '1' : '0';
	}
	if (!Object.keys(data).length) {
		return get();
	}
	await core.db.setObject(keys.state(), data);
	await load();
	core.pubsub.publish(CHANNELS.state, {});
	return get();
}

/** Marks the plugin as wiped on this process (and, through pubsub, on all of them). */
function markWiped() {
	local.wiped = true;
	local.paused = true;
	notify();
}

function onChange(fn) {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

function subscribe() {
	if (subscribed) {
		return;
	}
	core.pubsub.on(CHANNELS.state, () => {
		load().catch(() => {});
	});
	core.pubsub.on(CHANNELS.wiped, () => markWiped());
	subscribed = true;
}

function unsubscribe() {
	if (!subscribed) {
		return;
	}
	core.pubsub.removeAllListeners(CHANNELS.state);
	core.pubsub.removeAllListeners(CHANNELS.wiped);
	subscribed = false;
}

/** Test helper. */
function _reset() {
	local.paused = false;
	local.testMode = false;
	local.wiped = false;
	listeners.clear();
}

module.exports = {
	load,
	get,
	set,
	markWiped,
	onChange,
	subscribe,
	unsubscribe,
	_reset,
};
