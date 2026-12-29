'use strict';

/*
 * test/api.test.js
 * Rôle : vérifie le contenu enregistré au journal lors d'un changement de
 * paramètres (ancienne et nouvelle valeur, coupe des textes longs).
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');

nodebb.setOverrides(createFakeCore());
const api = require('../lib/api');

test('settings changes are journaled with type, old and new value', () => {
	const data = api._describeChanges(
		['dailyCapPerUser', 'storageMode'],
		{ dailyCapPerUser: 15, storageMode: 'ephemeral' },
		{ dailyCapPerUser: 20, storageMode: 'persistent' }
	);
	assert.deepEqual(data, {
		changes: [
			{ key: 'dailyCapPerUser', type: 'int', from: 15, to: 20 },
			{ key: 'storageMode', type: 'enum', from: 'ephemeral', to: 'persistent' },
		],
	});
});

test('long values are shortened and oversized payloads keep only the keys', () => {
	const long = 'x'.repeat(300);
	const one = api._describeChanges(['userAgent'], { userAgent: 'a' }, { userAgent: long });
	assert.equal(one.changes[0].to.length, 83);
	assert.ok(one.changes[0].to.endsWith('...'));

	const keys = Array.from({ length: 12 }, (_, i) => `k${i}`);
	const before = Object.fromEntries(keys.map(k => [k, 'a']));
	const after = Object.fromEntries(keys.map(k => [k, long]));
	assert.deepEqual(api._describeChanges(keys, before, after), { changed: keys });
});

test('card values from a request: only known fields, "publish anyway" only when explicit', () => {
	const pick = api._overridesOf;
	assert.deepEqual(pick({ cid: '3', botUid: 'x', tags: 'a, b', evil: 1, allowDuplicate: '1' }), { cid: 3, botUid: 0, tags: 'a, b', allowDuplicate: true });
	['0', 'true', 'yes', 1, null, {}].forEach(v => assert.equal(pick({ allowDuplicate: v }).allowDuplicate, undefined, String(v)));
	assert.equal(pick({ allowDuplicate: true }).allowDuplicate, true);
	assert.deepEqual(pick(null), {});
});
