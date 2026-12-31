'use strict';

/*
 * test/feeds.test.js
 * Rôle : vérifie les flux de bout en bout sans NodeBB : validation des
 * saisies, récupération (cache, statistiques, 304), délai entre deux
 * récupérations manuelles, flux mort avec notification, boucle planifiée
 * et pause, suppression, ordre, duplication, OPML, et « Tout effacer » qui
 * ne laisse aucune clé, même si une récupération finit après une suppression.
 */

const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const settings = require('../lib/settings');
const state = require('../lib/state');
const cache = require('../lib/cache');
const fetcher = require('../lib/fetcher');
const feeds = require('../lib/feeds');
const io = require('../lib/io');
const lifecycle = require('../lib/lifecycle');
const keys = require('../lib/keys');
const bots = require('../lib/bots');

const RSS = fs.readFileSync(path.join(__dirname, 'fixtures', 'rss.xml'), 'utf8');
const ADMIN = 1;
const BOT = 5;

let core;
let db;
let server;
let base;
let failing = false;
let slowResolvers = [];

function ownKeys() {
	return [...db.store.keys()].filter(k => k.startsWith('feed-publisher:'));
}

before(async () => {
	server = http.createServer((req, res) => {
		if (req.url.startsWith('/slow')) {
			slowResolvers.push(() => {
				res.writeHead(200, { 'content-type': 'application/rss+xml' });
				res.end(RSS);
			});
			return;
		}
		if (failing || req.url.startsWith('/broken')) {
			res.writeHead(500);
			return res.end();
		}
		if (req.headers['if-none-match'] === '"r1"') {
			res.writeHead(304);
			return res.end();
		}
		res.writeHead(200, { 'content-type': 'application/rss+xml', etag: '"r1"' });
		res.end(RSS);
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${server.address().port}`;
	fetcher._allowAddressesForTests(['127.0.0.1']);
});

after(() => {
	fetcher._allowAddressesForTests(null);
	server.close();
});

beforeEach(async () => {
	core = createFakeCore({
		admins: [ADMIN],
		usernames: { botty: BOT, boss: ADMIN },
		nconf: { runJobs: false },
	});
	nodebb.setOverrides(core);
	db = core['./src/database'];
	core['./src/groups'].groupMembers.set('administrators', new Set([ADMIN]));
	state._reset();
	settings.invalidate();
	cache.clear();
	failing = false;
	await lifecycle.start();
	// The local test server listens on a random port; the real age limit would hide the fixture.
	await settings.save({ ...(await settings.get()), allowedPorts: '1-65535', maxArticleAgeDays: 365, deadFeedThreshold: 3 });
	await bots.add('botty', 'publish', ADMIN);
});

afterEach(() => {
	lifecycle.stop();
});

async function newFeed(extra = {}) {
	return feeds.create({ name: 'Exemple', url: `${base}/feed`, ...extra }, ADMIN);
}

/** Lets a manual fetch run again without waiting a minute. */
async function forgetLastFetch(fid) {
	await db.setObject(keys.feed(fid), { lastFetchAt: 0 });
}

test('creation applies defaults and refuses invalid input', async () => {
	const feed = await newFeed({ tags: ' a, b,, a ,c ', cid: 2, botUsername: 'botty' });
	assert.equal(feed.fid, 1);
	assert.equal(feed.intervalMin, 30, 'default interval from the settings');
	assert.equal(feed.mode, 'manual');
	assert.equal(feed.tags, 'a, b, c');
	assert.equal(feed.botUid, BOT);
	assert.equal(feed.categoryName, 'Tech');
	assert.equal(feed.health, 'pending');

	const invalid = async (input, field) => assert.rejects(
		feeds.create({ name: 'x', url: 'https://ok.example/feed', ...input }, ADMIN),
		err => err.message.includes('error.invalid-feed') && err.message.includes(field),
		field
	);
	await invalid({ name: '' }, 'name');
	await invalid({ url: 'http://192.168.1.1/feed' }, 'url');
	await invalid({ url: 'ftp://example.com/' }, 'url');
	await invalid({ intervalMin: 2 }, 'intervalMin');
	await invalid({ cid: 99 }, 'cid');
	await invalid({ botUsername: 'nobody' }, 'botUid');
	await invalid({ botUsername: 'boss' }, 'botAdmin');
});

test('the number of feeds is capped', async () => {
	await settings.save({ ...(await settings.get()), maxFeeds: 1 });
	await newFeed();
	await assert.rejects(newFeed(), err => err.message.includes('error.max-feeds'));
});

test('a fetch fills the cache and the statistics; the next one is a cheap 304', async () => {
	const feed = await newFeed();
	const result = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	assert.equal(result.status, 'ok');
	assert.equal(result.entries, 3);
	assert.equal(result.tooOld, 1, 'the 2024 entry is older than a year');
	assert.equal(result.added, 2);
	assert.equal(cache.count(feed.fid), 2);
	let saved = await feeds.get(feed.fid);
	assert.equal(saved.etag, '"r1"');
	assert.equal(saved.health, 'ok');
	assert.equal(saved.stats.received, 2);
	assert.equal(saved.feedTitle, 'Exemple & Co');
	assert.ok(saved.nextFetchAt > Date.now());

	await assert.rejects(feeds.fetchFeed(feed.fid, { trigger: 'manual' }), err => err.message.includes('error.fetch-too-soon'));

	await forgetLastFetch(feed.fid);
	const again = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	assert.equal(again.status, 'not-modified');
	saved = await feeds.get(feed.fid);
	assert.equal(saved.stats.notModified, 1);
	assert.equal(saved.stats.received, 2, 'not counted twice');

	// After a restart the cache is empty: the next fetch must download again.
	cache.clear();
	await forgetLastFetch(feed.fid);
	const afterRestart = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	assert.equal(afterRestart.status, 'ok');
	assert.equal(cache.count(feed.fid), 2);
	assert.equal((await feeds.get(feed.fid)).stats.received, 2, 'still not counted twice');
});

test('two fetches of the same feed at the same moment: one download; a refused one leaves nothing behind', async () => {
	const feed = await feeds.create({ name: 'Once', url: `${base}/feed` }, ADMIN);
	const results = await Promise.allSettled([feeds.fetchFeed(feed.fid), feeds.fetchFeed(feed.fid)]);
	assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
	assert.match(results.find(r => r.status === 'rejected').reason.message, /error\.fetch-running/);
	await assert.rejects(feeds.fetchFeed(feed.fid, { trigger: 'manual' }), /error\.fetch-too-soon/);
	await assert.rejects(feeds.fetchFeed(99), /error\.feed-not-found/);
	assert.equal(feeds._inFlight.size, 0);
});

test('age and count limits keep the newest entries', async (t) => {
	// The fixture has fixed dates (December 2026 and January 2024): so does this test.
	t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 15) });
	await settings.save({ ...(await settings.get()), maxArticleAgeDays: 30 });
	const feed = await newFeed({ maxEntries: 1 });
	const result = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	assert.equal(result.tooOld, 1);
	assert.equal(result.kept, 1);
	assert.equal(cache.list(feed.fid)[0].link, 'https://news.example.com/a1');
});

test('repeated failures disable the feed and notify administrators once', async () => {
	const feed = await newFeed({ url: `${base}/broken` });
	for (let i = 1; i <= 3; i += 1) {
		 
		await forgetLastFetch(feed.fid);
		 
		const result = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
		assert.equal(result.status, 'error');
		assert.equal(result.code, 'http-status');
		assert.equal(result.dead, i === 3);
	}
	const saved = await feeds.get(feed.fid);
	assert.equal(saved.health, 'dead');
	assert.equal(saved.enabled, false);
	assert.equal(await db.isSortedSetMember(keys.feedsDue(), feed.fid), false);
	const sent = core['./src/notifications'].sent;
	assert.equal(sent.length, 1);
	assert.deepEqual(sent[0].uids, [ADMIN]);
	assert.match(sent[0].notification.bodyShort, /notif\.feed-dead, Exemple/);

	const revived = await feeds.setEnabled(feed.fid, true, ADMIN);
	assert.equal(revived.health, 'pending');
	assert.equal(revived.failures, 0);
});

test('the loop fetches due feeds and does nothing while paused', async () => {
	const feed = await newFeed();
	await state.set({ paused: true });
	assert.deepEqual(await feeds.runDue(), { fetched: 0 });
	assert.equal(cache.count(feed.fid), 0);
	await state.set({ paused: false });
	assert.deepEqual(await feeds.runDue(), { fetched: 1 });
	assert.equal(cache.count(feed.fid), 2);
	assert.deepEqual(await feeds.runDue(), { fetched: 0 }, 'not due again before its interval');
	await state.set({ paused: true });
	assert.equal(cache.stats().items, 0, 'pause empties the cache');
});

test('editing, duplicating, reordering and deleting', async () => {
	const a = await newFeed({ botUsername: 'botty' });
	const b = await newFeed({ name: 'B', url: 'https://b.example/feed' });
	const updated = await feeds.update(a.fid, { intervalMin: 60, name: 'A2' }, ADMIN);
	assert.equal(updated.intervalMin, 60);
	assert.equal(updated.name, 'A2');

	const copy = await feeds.duplicate(a.fid, ADMIN, 'A2 (copie)');
	assert.equal(copy.name, 'A2 (copie)');
	assert.equal(copy.botUid, BOT);
	assert.equal(copy.url, a.url);

	const order = await feeds.reorder([copy.fid, b.fid, a.fid], ADMIN);
	assert.deepEqual(order.map(f => f.fid), [copy.fid, b.fid, a.fid]);
	await assert.rejects(feeds.reorder([a.fid], ADMIN), err => err.message.includes('error.feed-order'));

	await feeds.fetchFeed(a.fid, { trigger: 'manual' });
	await feeds.remove(a.fid, ADMIN);
	assert.equal(cache.count(a.fid), 0);
	assert.ok(!ownKeys().some(k => k.endsWith(`:${a.fid}`)), 'no key left for the deleted feed');
	await assert.rejects(feeds.get(a.fid), err => err.message.includes('error.feed-not-found'));
});

test('"Éléments à retirer": the articles are read again, cleaned in the new way; a disabled feed keeps its cards', async () => {
	const feed = await newFeed();
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const held = cache.count(feed.fid);
	assert.ok(held > 0);
	await feeds.update(feed.fid, { name: 'Autre nom', removeRules: '' }, ADMIN);
	assert.equal(cache.count(feed.fid), held, 'same rules: nothing is read again');
	const changed = await feeds.update(feed.fid, { removeRules: 'Source :\n.pub' }, ADMIN);
	assert.equal(changed.removeRules, 'Source :\n.pub');
	assert.equal(cache.count(feed.fid), 0);
	await forgetLastFetch(feed.fid);
	assert.equal((await feeds.fetchFeed(feed.fid, { trigger: 'manual' })).status, 'ok', 'a full download, not a 304');
	assert.equal(cache.count(feed.fid), held);
	await feeds.setEnabled(feed.fid, false, ADMIN);
	await feeds.update(feed.fid, { removeRules: '' }, ADMIN);
	assert.equal(cache.count(feed.fid), held);
	await assert.rejects(feeds.update(feed.fid, { removeRules: '.a .b' }, ADMIN), /removeRules/);
});

test('a fetch that ends after the feed was deleted writes nothing', async () => {
	const feed = await newFeed({ url: `${base}/slow` });
	const pending = feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	await new Promise(resolve => setTimeout(resolve, 100));
	await feeds.remove(feed.fid, ADMIN);
	slowResolvers.forEach(fn => fn());
	slowResolvers = [];
	const result = await pending;
	assert.equal(result.status, 'cancelled');
	assert.ok(!ownKeys().some(k => k.endsWith(`:${feed.fid}`)), ownKeys().join(', '));
	assert.equal(cache.count(feed.fid), 0);
});

test('dry-run test writes nothing and finds the feeds of a web page', async () => {
	const before = ownKeys().sort();
	const result = await feeds.test(`${base}/feed`);
	assert.equal(result.ok, true);
	assert.equal(result.entries, 3);
	assert.equal(result.preview.length, 2);
	assert.deepEqual(ownKeys().sort(), before);
	const refused = await feeds.test('http://10.0.0.1/feed');
	assert.deepEqual([refused.ok, refused.code], [false, 'forbidden-address']);
});

test('OPML: export, then check and import skip duplicates and refused addresses', async () => {
	await newFeed();
	const { opml, count } = await io.exportOpml();
	assert.equal(count, 1);
	assert.match(opml, /xmlUrl="http:\/\/127\.0\.0\.1:\d+\/feed"/);
	const checked = await io.check([
		{ name: 'Same', url: `${base}/feed/` },
		{ name: 'New', url: 'https://new.example/rss' },
		{ name: 'Twice', url: 'https://NEW.example/rss' },
		{ name: 'Internal', url: 'http://127.0.0.2/rss' },
	]);
	assert.deepEqual(checked.entries.map(e => e.status), ['duplicate', 'new', 'duplicate', 'invalid']);
	const done = await io.importEntries(checked.entries, ADMIN);
	assert.deepEqual(done, { created: 1, skipped: 3, limitReached: false });
	assert.equal(await feeds.count(), 2);
	await assert.rejects(io.check(Array.from({ length: 101 }, () => ({ url: 'https://x.example' }))), err => err.message.includes('error.opml-batch'));
});

test('erase all after real use leaves zero plugin keys, five times in a row', async () => {
	for (let cycle = 0; cycle < 5; cycle += 1) {
		if (cycle) {
			lifecycle.stop();
			state._reset();
			settings.invalidate();
			 
			await lifecycle.start();
			 
			await settings.save({ ...(await settings.get()), allowedPorts: '1-65535', maxArticleAgeDays: 365 });
		}
		 
		const feed = await newFeed();
		 
		await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
		 
		await newFeed({ name: 'Broken', url: `${base}/broken` }).then(f => feeds.fetchFeed(f.fid, { trigger: 'manual' }));
		assert.ok(ownKeys().length > 5);
		 
		const result = await lifecycle.wipe({ uid: ADMIN, ip: '127.0.0.1' });
		assert.equal(result.remainingKeys, 0);
		assert.deepEqual(ownKeys(), []);
		assert.equal(cache.stats().items, 0);
		assert.equal(db.store.has('settings:feed-publisher'), false);
	}
});

test('endurance: hundreds of fetches leave no timer, socket or memory growth behind', async () => {
	await settings.save({ ...(await settings.get()), cacheMaxPerFeed: 10 });
	const list = [];
	for (let i = 0; i < 5; i += 1) {
		 
		list.push(await newFeed({ name: `F${i}`, url: i === 4 ? `${base}/broken` : `${base}/feed?n=${i}` }));
	}
	const handlesBefore = process.getActiveResourcesInfo().filter(r => r !== 'TTYWrap').length;
	global.gc && global.gc();
	const heapBefore = process.memoryUsage().heapUsed;
	for (let round = 0; round < 60; round += 1) {
		for (const feed of list) {
			 
			await forgetLastFetch(feed.fid);
			 
			await db.setObject(keys.feed(feed.fid), { etag: '', enabled: 1, failures: 0 });
			 
			await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
		}
	}
	await new Promise(resolve => setTimeout(resolve, 200));
	global.gc && global.gc();
	const handlesAfter = process.getActiveResourcesInfo().filter(r => r !== 'TTYWrap').length;
	assert.ok(handlesAfter <= handlesBefore, `handles ${handlesBefore} -> ${handlesAfter}`);
	assert.ok(cache.stats().items <= 50, 'cache stays bounded');
	// Heap figures only mean something after a real collection (node --expose-gc).
	if (global.gc) {
		assert.ok(process.memoryUsage().heapUsed - heapBefore < 20 * 1024 * 1024, 'no significant heap growth');
	}
});

test('several processes: another one read the feed, its ETag never hides the new articles here', async () => {
	const feed = await newFeed({ maxEntries: 1 });
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const saved = await feeds.get(feed.fid);
	assert.equal(feeds.isBehind(saved), false);
	// Another process read a newer version: its mark and its ETag are in the database.
	await db.setObject(keys.feed(feed.fid), { etag: '"r1-other"', receivedUntil: saved.receivedUntil + 1000, lastFetchAt: 0 });
	assert.equal(feeds.isBehind(await feeds.get(feed.fid)), true);
	const again = await feeds.fetchFeed(feed.fid, { trigger: 'refill' });
	assert.equal(again.status, 'ok', 'whole reading, not a 304');
	assert.equal(feeds.isBehind(await feeds.get(feed.fid)), false, 'one reading is enough');
	await forgetLastFetch(feed.fid);
	assert.equal((await feeds.fetchFeed(feed.fid, { trigger: 'manual' })).status, 'not-modified', 'then cheap again');
	// Same ETag as the one another process left, but not ours: read whole.
	await db.setObject(keys.feed(feed.fid), { etag: '"r0"', lastFetchAt: 0 });
	assert.equal((await feeds.fetchFeed(feed.fid)).status, 'ok');
});
