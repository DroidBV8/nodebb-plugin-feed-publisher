'use strict';

/*
 * test/cache.test.js
 * Rôle : vérifie le cache mémoire des articles : éviction par nombre total,
 * par flux, par taille et par durée de vie, rafraîchissement d'un article
 * déjà présent, vidage complet, et cohérence des deux index.
 */

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const cache = require('../lib/cache');

const item = (hash, extra = '') => ({ hash, title: `t${hash}${extra}`, excerpt: '' });

beforeEach(() => {
	cache.clear();
	cache.configure({ ...cache.DEFAULTS });
});

test('items are listed newest first and counted once', () => {
	assert.equal(cache.put(1, [item('a'), item('b')]), 2);
	assert.equal(cache.put(1, [item('b'), item('c')]), 1, 'b was already there');
	assert.deepEqual(cache.list(1).map(i => i.hash), ['c', 'b', 'a']);
	assert.equal(cache.stats().items, 3);
});

test('per-feed limit evicts the oldest of that feed only', () => {
	cache.configure({ maxPerFeed: 2 });
	cache.put(1, [item('a'), item('b'), item('c')]);
	cache.put(2, [item('x')]);
	assert.deepEqual(cache.list(1).map(i => i.hash), ['c', 'b']);
	assert.deepEqual(cache.list(2).map(i => i.hash), ['x']);
});

test('global count limit evicts the oldest across feeds', () => {
	cache.configure({ maxItems: 3 });
	cache.put(1, [item('a'), item('b')]);
	cache.put(2, [item('x'), item('y')]);
	assert.equal(cache.stats().items, 3);
	assert.equal(cache.has(1, 'a'), false);
	assert.equal(cache.has(2, 'y'), true);
});

test('size limit evicts until the estimate fits; an oversized item is never stored', () => {
	const big = 'x'.repeat(5000);
	cache.configure({ maxBytes: 25000 });
	cache.put(1, [item('a', big), item('b', big), item('c', big)]);
	assert.ok(cache.stats().bytes <= 25000);
	assert.equal(cache.has(1, 'c'), true);
	assert.equal(cache.has(1, 'a'), false);
	cache.configure({ maxBytes: 1000 });
	cache.put(2, [item('huge', big)]);
	assert.equal(cache.has(2, 'huge'), false);
});

test('expired entries are purged, oldest first', () => {
	cache.configure({ ttlMs: 1000 });
	cache.put(1, [item('a'), item('b')]);
	assert.equal(cache.purgeExpired(Date.now() + 500), 0);
	assert.equal(cache.purgeExpired(Date.now() + 2000), 2);
	assert.equal(cache.stats().items, 0);
	assert.equal(cache.stats().bytes, 0);
});

test('clearFeed, remove and clear keep both indexes consistent', () => {
	cache.put(1, [item('a'), item('b')]);
	cache.put(2, [item('x')]);
	assert.equal(cache.remove(1, 'a'), true);
	assert.equal(cache.count(1), 1);
	assert.equal(cache.clearFeed(1), 1);
	assert.equal(cache.count(1), 0);
	assert.equal(cache.stats().feeds, 1);
	cache.clear();
	assert.deepEqual({ items: cache.stats().items, feeds: cache.stats().feeds, bytes: cache.stats().bytes }, { items: 0, feeds: 0, bytes: 0 });
});

test('lowering limits applies at once', () => {
	cache.put(1, Array.from({ length: 50 }, (_, i) => item(`h${i}`)));
	cache.configure({ maxPerFeed: 10 });
	assert.equal(cache.count(1), 10);
	assert.deepEqual(cache.list(1)[0].hash, 'h49');
});
