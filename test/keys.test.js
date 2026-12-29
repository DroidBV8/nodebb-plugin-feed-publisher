'use strict';

/*
 * test/keys.test.js
 * Rôle : toutes les clés restent dans le préfixe et refusent les identifiants invalides.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const keys = require('../lib/keys');

test('every builder stays inside the prefix', () => {
	const built = [
		keys.schema(), keys.counters(), keys.state(), keys.audit(), keys.feeds(),
		keys.feed(1), keys.stats(1), keys.seen(1), keys.templates(), keys.template(2),
		keys.item(3), keys.itemsByStatus('published'), keys.itemsDue(), keys.itemsAll(),
		keys.itemsByFeed(1), keys.lock(3), keys.topics(), keys.uploads(), keys.claim(1, 'a'.repeat(64)),
	];
	built.forEach(k => assert.ok(keys.isOwn(k), k));
});

test('ids must be positive safe integers (no injection in key names)', () => {
	['0', '-1', '1.5', 'abc', '1:x', '', null, undefined, 2 ** 60].forEach((bad) => {
		assert.throws(() => keys.feed(bad), /invalid-id/, String(bad));
	});
	assert.equal(keys.feed('12'), 'feed-publisher:feed:12');
});

test('privilege groups cover user and group grants for both levels', () => {
	assert.deepEqual(keys.privilegeGroups(), [
		'cid:0:privileges:admin:feed-publisher-publish',
		'cid:0:privileges:groups:admin:feed-publisher-publish',
		'cid:0:privileges:admin:feed-publisher-manage',
		'cid:0:privileges:groups:admin:feed-publisher-manage',
	]);
});

test('keys that expire by themselves are told apart', () => {
	const hash = 'a'.repeat(64);
	[keys.lock(1), keys.claim(1, hash), keys.configLock(), keys.daily(1, '2026-12-27'), keys.compose(1), keys.composeDraft(hash)]
		.forEach(key => assert.ok(keys.expires(key), key));
	[keys.item(1), keys.hashes(1), keys.counters(), keys.replies(), keys.uploads()].forEach(key => assert.ok(!keys.expires(key), key));
});
