'use strict';

/*
 * test/disk.test.js
 * Rôle : vérifie l'espace gardé libre pour le serveur (0.5.2) : calcul selon
 * la taille du disque, réglage qui ne peut que demander plus, niveaux, disque
 * illisible, une seule notification par seuil franchi, rien d'écrit quand
 * tout va bien, aucune alerte sur un forum qui n'héberge pas d'image.
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const settings = require('../lib/settings');
const state = require('../lib/state');
const keys = require('../lib/keys');
const disk = require('../lib/disk');

const GB = 1024 * 1024 * 1024;
let core;
let sent;

const space = (total, free) => disk._readWith(async () => ({ total: total * GB, free: free * GB }));
const told = () => core['./src/database'].getObjectField(keys.state(), 'diskLevel');

beforeEach(() => {
	core = createFakeCore({ admins: [1, 2], uploads: os.tmpdir(), nconf: { upload_path: os.tmpdir() } });
	nodebb.setOverrides(core);
	nodebb.checkCompatibility('>=4.14.0');
	core['./src/groups'].groupMembers.set('administrators', new Set([1, 2]));
	settings.invalidate();
	state._reset();
	sent = [];
	const notifications = core['./src/notifications'];
	notifications.create = async data => data;
	notifications.push = async (data, uids) => sent.push([data.bodyShort, uids]);
});
afterEach(() => disk._readWith());

test('space kept free: by size of the disk, never under 5 GB, the setting only asks for more', () => {
	const keep = (total, own = 0) => Math.round((disk.keepFree(total * GB, { diskKeepFreeGb: own }) / GB) * 10) / 10;
	assert.deepEqual([10, 20, 25, 40, 50, 100, 300, 1000].map(total => keep(total)), [5, 5, 5, 8, 10, 10, 30, 50]);
	assert.equal(keep(300, 10), 30, 'less than the calculation: no effect');
	assert.equal(keep(300, 120), 120);
});

test('levels, and the real disk of this computer can be read', async () => {
	const level = async (total, free) => {
		space(total, free);
		return (await disk.measure({ diskKeepFreeGb: 0 })).level;
	};
	assert.deepEqual([await level(100, 15), await level(100, 14.9), await level(100, 10), await level(100, 9.9)], ['ok', 'warning', 'warning', 'stopped']);
	assert.equal(await level(0, 0), 'unknown');
	disk._readWith();
	const real = await disk.measure({ diskKeepFreeGb: 0 });
	assert.ok(real.total > 0 && real.free > 0 && real.free <= real.total);
});

test('one notification per threshold, none on the way back, a margin around it', async () => {
	await settings.save({ ...(await settings.get()), defaultImageMode: 'hosted' });
	const steps = [[50, 'ok'], [14, 'warning'], [13, 'warning'], [9, 'stopped'], [10.1, 'stopped'], [9, 'stopped'], [12, 'warning'], [15.2, 'warning'], [40, 'ok'], [14, 'warning']];
	for (const [free, expected] of steps) {
		space(100, free);
		await disk.watch();
		assert.equal((await told()) || 'ok', expected, `${free} GB free`);
	}
	assert.deepEqual(sent.map(([text]) => text.replace(/^\[\[feed-publisher:notif\.disk-(\w+).*$/, '$1')), ['warning', 'stopped', 'warning']);
	assert.equal(sent[1][0], '[[feed-publisher:notif.disk-stopped, 9, 10]]');
	assert.deepEqual(sent[0][1].map(Number).sort(), [1, 2]);
});

test('nothing written while all is well, no alert when no image is ever hosted', async () => {
	space(100, 80);
	await disk.watch();
	assert.equal(core['./src/database'].store.has(keys.state()), false);
	space(100, 2);
	await disk.watch();
	assert.equal(sent.length, 0);
	assert.equal(core['./src/database'].store.has(keys.state()), false);
	const seen = await disk.describe(await settings.get());
	assert.deepEqual([seen.level, seen.banner], ['stopped', ''], 'the dashboard still tells it');
	assert.equal(await disk.problem(await settings.get()), 'disk-low');
});
