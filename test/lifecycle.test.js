'use strict';

/*
 * test/lifecycle.test.js
 * Rôle : installation idempotente, journal plafonné, pause, et « Tout effacer »
 * qui doit laisser zéro clé, sur plusieurs cycles installation/effacement.
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const lifecycle = require('../lib/lifecycle');
const settings = require('../lib/settings');
const state = require('../lib/state');
const audit = require('../lib/audit');
const scheduler = require('../lib/scheduler');
const keys = require('../lib/keys');

let core;

function ownKeys() {
	return [...core['./src/database'].store.keys()].filter(k => k.startsWith('feed-publisher:'));
}

beforeEach(() => {
	core = createFakeCore();
	nodebb.setOverrides(core);
	state._reset();
	settings.invalidate();
});

afterEach(() => {
	lifecycle.stop();
});

test('first start creates only the schema marker; a second start changes nothing', async () => {
	await lifecycle.start();
	assert.deepEqual(ownKeys(), ['feed-publisher:schema']);
	const first = await core['./src/database'].getObject(keys.schema());
	lifecycle.stop();
	await lifecycle.start();
	const second = await core['./src/database'].getObject(keys.schema());
	assert.deepEqual(first, second);
});

test('scheduler starts once, only on the jobs process', async () => {
	await lifecycle.start();
	assert.equal(scheduler.isRunning(), true);
	lifecycle.stop();
	assert.equal(scheduler.isRunning(), false);

	nodebb.setOverrides(createFakeCore({ nconf: { runJobs: false } }));
	await lifecycle.start();
	assert.equal(scheduler.isRunning(), false);
});

test('the log never grows beyond its cap', async () => {
	await lifecycle.start();
	await settings.save({ auditMaxEntries: 500 });
	for (let i = 0; i < 520; i += 1) {
		await audit.add({ uid: 1, type: 'control', action: 'pause' });
	}
	assert.equal(await audit.count(), 500);
	const page = await audit.list({ page: 1 });
	assert.equal(page.entries.length, 25);
	assert.equal(page.total, 500);
	// newest first
	assert.ok(page.entries[0].id > page.entries[1].id);
});

test('pause and test mode are stored and shared', async () => {
	await lifecycle.start();
	await state.set({ paused: true, testMode: true });
	const stored = await core['./src/database'].getObject(keys.state());
	assert.deepEqual(stored, { paused: '1', testMode: '1' });
	assert.equal(state.get().paused, true);
});

test('wipe leaves zero key, five times in a row, and blocks further writes', async () => {
	for (let cycle = 0; cycle < 5; cycle += 1) {
		await lifecycle.start();
		await settings.save({ dailyCapPerUser: 30 });
		await state.set({ paused: true });
		await audit.add({ uid: 1, type: 'settings', action: 'update' });
		// a stray key that no index knows about must be caught by the final scan
		await core['./src/database'].setObject('feed-publisher:stray', { a: 1 });
		assert.ok(ownKeys().length >= 4);

		const result = await lifecycle.wipe({ uid: 1, ip: '127.0.0.1' });
		assert.equal(result.remainingKeys, 0);
		assert.deepEqual(ownKeys(), []);
		assert.equal(core['./src/database'].store.has('settings:feed-publisher'), false);
		assert.deepEqual(core['./src/groups'].destroyedGroups.slice(-4), keys.privilegeGroups());

		// after a wipe nothing can be written any more (checked below)
		await audit.add({ uid: 1, type: 'settings', action: 'update' });
		await assert.rejects(state.set({ paused: false }), /wiped/);
		assert.deepEqual(ownKeys(), []);

		// simulate a NodeBB restart
		lifecycle.stop();
		state._reset();
		settings.invalidate();
	}
});

test('wipe removes the plugin events from NodeBB event log, and only those', async () => {
	await lifecycle.start();
	const events = core['./src/events'];
	const db = core['./src/database'];
	await events.log({ type: 'plugin-activate', uid: 1, text: 'nodebb-plugin-feed-publisher' });
	await audit.event('feed-publisher-access', 1, '127.0.0.1', { group: 'Modos' });
	await audit.event('feed-publisher-access', 1, '127.0.0.1', { group: 'Modos' });
	assert.equal(await db.sortedSetCard('events:time'), 3);

	const result = await lifecycle.wipe({ uid: 1, ip: '127.0.0.1' });
	assert.equal(result.deletedEvents, 2);
	assert.equal(await db.sortedSetCard('events:time'), 1);
	assert.equal(await db.sortedSetCard('events:time:uid:1'), 1);
	assert.equal(await db.exists('events:time:feed-publisher-access'), false);
	assert.equal(await db.exists('event:1'), true); // NodeBB's own event is kept
	assert.equal(await db.exists('event:2'), false);
	assert.equal(await db.exists('event:3'), false);
});

test('a task of one period runs at every tick, not every other one', async (t) => {
	t.mock.timers.enable({ apis: ['Date'], now: 1000000 });
	scheduler.unregisterAll();
	let runs = 0;
	scheduler.register('each', 60000, async () => {
		runs += 1;
		t.mock.timers.setTime(Date.now() + 40); // the work takes a moment
	});
	scheduler.register('daily', 24 * 3600 * 1000, async () => {});
	for (let i = 1; i <= 5; i += 1) {
		t.mock.timers.setTime(1000000 + (i * 60000));
		await scheduler._tick();
	}
	assert.equal(runs, 5);
	scheduler.unregisterAll();
});
