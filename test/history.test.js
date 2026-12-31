'use strict';

/*
 * test/history.test.js
 * Rôle : articles plus anciens que la première page d'un flux WordPress
 * (1.0.8) : jusqu'où on remonte, ce qui arrête la lecture, mémoire, plusieurs
 * lectures, flux automatiques, anciennes sauvegardes.
 */

const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const settings = require('../lib/settings');
const state = require('../lib/state');
const cache = require('../lib/cache');
const config = require('../lib/config');
const content = require('../lib/content');
const fetcher = require('../lib/fetcher');
const feeds = require('../lib/feeds');
const history = require('../lib/history');
const items = require('../lib/items');
const keys = require('../lib/keys');
const lifecycle = require('../lib/lifecycle');

const ADMIN = 1;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
let core;
let db;
let server;
let base;
let now;
/** What the test site does: { every: hours between two articles, total, perPage, ... } */
let site;
let asked = [];

function rss(list) {
	return `<rss version="2.0"><channel><title>Site</title><link>${base}/</link>${site.generator ? '<generator>https://wordpress.org/?v=7.1</generator>' : ''}${
		list.map(n => `<item><title>Article ${n}</title><link>${base}/a/${n}</link><guid>a${n}</guid>${
			site.undated ? '' : `<pubDate>${new Date(now - ((n + 0.5) * site.every * HOUR)).toUTCString()}</pubDate>`
		}<description>Texte ${n}, assez court.</description></item>`).join('')}</channel></rss>`;
}

before(async () => {
	server = http.createServer((req, res) => {
		const url = new URL(req.url, base);
		const page = site.ignores ? 1 : Number(url.searchParams.get('paged') || 1);
		asked.push(Number(url.searchParams.get('paged') || 1));
		if (site.broken === page) {
			res.writeHead(500);
			return res.end();
		}
		const all = Array.from({ length: site.total }, (v, i) => i - (site.fresh || 0));
		const list = all.slice((page - 1) * site.perPage, page * site.perPage);
		if (!list.length) {
			res.writeHead(404);
			return res.end('<html></html>');
		}
		const etag = `"${page}-${site.fresh || 0}"`;
		if (req.headers['if-none-match'] === etag) {
			res.writeHead(304);
			return res.end();
		}
		res.writeHead(200, { 'content-type': 'application/rss+xml', etag });
		res.end(rss(list));
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${server.address().port}`;
	fetcher._allowAddressesForTests(['127.0.0.1']);
	history._setPause(1);
});

after(() => {
	fetcher._allowAddressesForTests(null);
	server.close();
});

beforeEach(async () => {
	core = createFakeCore({ admins: [ADMIN], usernames: {}, nconf: { runJobs: false } });
	nodebb.setOverrides(core);
	db = core['./src/database'];
	state._reset();
	settings.invalidate();
	cache.clear();
	now = Date.now();
	asked = [];
	site = { every: 6, total: 200, perPage: 10, generator: true };
	await lifecycle.start();
	await settings.save({ ...(await settings.get()), allowedPorts: '1-65535' });
});

afterEach(() => {
	lifecycle.stop();
});

async function idle() {
	for (let i = 0; i < 500; i += 1) {
		await new Promise(resolve => setTimeout(resolve, 10));
		if (history._idle()) {
			return;
		}
	}
	assert.fail('older pages still being read');
}

const create = (extra = {}) => feeds.create({ name: 'Site', url: `${base}/feed/`, ...extra }, ADMIN);
async function read(fid, options) {
	const result = await feeds.fetchFeed(fid, options);
	await idle();
	return result;
}

test('a WordPress feed is read page after page up to the maximum age, without telling anything', async () => {
	const feed = await create();
	const result = await read(feed.fid);
	assert.equal(result.kept, 10, 'the first page answers at once');
	assert.equal(cache.count(feed.fid), 56, '14 days, 4 articles a day');
	assert.deepEqual(asked, [1, 2, 3, 4, 5, 6]);
	let saved = await feeds.get(feed.fid);
	assert.equal(saved.limitedTo, 0);
	assert.equal(saved.stats.received, 56);
	const list = cache.list(feed.fid);
	assert.deepEqual(list.map(i => i.title), Array.from({ length: 56 }, (v, i) => `Article ${i}`), 'newest first');

	// The next readings ask for the first page only, and nothing is counted twice.
	asked = [];
	assert.equal((await read(feed.fid)).status, 'not-modified');
	site.fresh = 1;
	assert.equal((await read(feed.fid)).added, 1);
	assert.deepEqual(asked, [1, 1]);
	saved = await feeds.get(feed.fid);
	assert.equal(saved.stats.received, 57);

	// Restart: everything is read again, still not counted twice.
	cache.clear();
	history.clear();
	await read(feed.fid);
	assert.ok(cache.count(feed.fid) >= 56);
	assert.equal((await feeds.get(feed.fid)).stats.received, 57);
});

test('the age of the feed wins over the one of the settings, and a change is followed at once', async () => {
	const feed = await create({ maxAgeDays: 4 });
	await read(feed.fid);
	assert.equal(cache.count(feed.fid), 16);
	await feeds.update(feed.fid, { maxAgeDays: 0 }, ADMIN);
	assert.equal(cache.count(feed.fid), 0, 'read again');
	await items.list({ status: 'new' });
	await idle();
	assert.equal((await items.list({ status: 'new' })).total, 56);
	// Changed in the settings: the queue asks again by itself.
	await settings.save({ ...(await settings.get()), maxArticleAgeDays: 20 });
	items._refilled.clear();
	await items.list({ status: 'new' });
	await idle();
	assert.equal((await items.list({ status: 'new' })).total, 80);
	// No older than the memory of the decisions: a decided article must not come back.
	await settings.save({ ...(await settings.get()), maxArticleAgeDays: 365, seenRetentionDays: 7 });
	assert.ok(history.limitsOf({ mode: 'manual' }, await settings.get()).oldest > Date.now() - (7 * DAY));
});

test('limits: number of articles, pages, room in memory; the list tells how far it went', async () => {
	site.every = 0.5;
	const many = await create();
	await read(many.fid);
	assert.equal(cache.count(many.fid), 100);
	assert.deepEqual(asked, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
	let saved = await feeds.get(many.fid);
	assert.ok(Math.abs(saved.limitedTo - (now - (50 * HOUR))) < HOUR, String(saved.limitedTo));

	const chosen = await create({ name: 'Chosen', maxEntries: 25 });
	await read(chosen.fid);
	assert.equal(cache.count(chosen.fid), 25, 'a number written in the feed is respected');

	site.perPage = 5;
	const pages = await create({ name: 'Pages' });
	asked = [];
	await read(pages.fid);
	assert.equal(asked.length, 10);
	assert.equal(cache.count(pages.fid), 50);
	assert.ok((await feeds.get(pages.fid)).limitedTo);

	await settings.save({ ...(await settings.get()), cacheMaxItems: 230 });
	const full = await create({ name: 'Full' });
	await read(full.fid);
	assert.equal(cache.count(full.fid), 5, 'the older articles never push out those of the other feeds');
	assert.equal(cache.count(many.fid), 100);
	saved = await feeds.get(full.fid);
	assert.ok(saved.limitedTo);
});

test('the reading stops where the site stops', async () => {
	site.total = 23;
	const short = await create();
	await read(short.fid);
	assert.equal(cache.count(short.fid), 23);
	assert.deepEqual(asked, [1, 2, 3, 4]);

	Object.assign(site, { total: 200, ignores: true });
	const same = await create({ name: 'Same' });
	asked = [];
	await read(same.fid);
	await read(same.fid);
	assert.equal(cache.count(same.fid), 10);
	assert.deepEqual(asked, [1, 2, 1], 'asked once, not at every fetch');

	Object.assign(site, { ignores: false, broken: 3 });
	const broken = await create({ name: 'Broken' });
	await read(broken.fid);
	const saved = await feeds.get(broken.fid);
	assert.equal(cache.count(broken.fid), 20, 'what was read is kept');
	assert.equal(saved.health, 'ok');

	Object.assign(site, { broken: 0, undated: true });
	const undated = await create({ name: 'Undated' });
	asked = [];
	await read(undated.fid);
	assert.deepEqual(asked, [1]);

	assert.equal(history.pageAddress('https://x.example/rss.xml', '', 2), '', 'not WordPress');
	assert.equal(history.pageAddress('https://x.example/feed/?paged=3', '', 2), '');
	assert.equal(history.pageAddress('https://x.example/feed/', '', 2), 'https://x.example/feed/?paged=2');
	assert.equal(history.pageAddress('https://x.example/?feed=rss2&cat=a%20b', '', 2), 'https://x.example/?feed=rss2&cat=a%20b&paged=2');
	assert.equal(history.pageAddress('https://x.example/actu.xml', 'https://wordpress.org/?v=7', 2), 'https://x.example/actu.xml?paged=2');
});

test('an automatic feed reads its first page only, 20 articles at most', async () => {
	site.perPage = 40;
	const feed = await create({ mode: 'auto', cid: 1 });
	const result = await read(feed.fid, { trigger: 'refill' });
	assert.equal(result.kept, 20);
	assert.deepEqual(asked, [1]);
	assert.equal((await feeds.get(feed.fid)).limitedTo, 0);
	const conf = await settings.get();
	assert.equal(history.maxEntries({ mode: 'auto' }, { ...conf, maxEntriesPerFetch: 50 }), 50, 'a chosen number stays');
	assert.equal(history.maxEntries({ mode: 'auto', maxEntries: 60 }, conf), 60);

	// Back to manual: the older pages follow.
	await feeds.update(feed.fid, { mode: 'manual' }, ADMIN);
	await read(feed.fid, { trigger: 'refill' });
	assert.equal(cache.count(feed.fid), 56);
	// Automatic again: the articles already in the queue are not published in one go.
	await feeds.update(feed.fid, { mode: 'auto' }, ADMIN);
	const again = await read(feed.fid);
	assert.equal(again.status, 'not-modified');
	assert.equal(cache.count(feed.fid), 56);
});

test('decided articles stay decided, and an old article still finds its text', async () => {
	const feed = await create({ contentMode: 'feed' });
	await read(feed.fid);
	const old = cache.list(feed.fid)[34];
	assert.equal(old.title, 'Article 34');
	await db.sortedSetAdd(keys.seen(feed.fid), Date.now(), cache.list(feed.fid)[40].hash);
	cache.clear();
	history.clear();
	await read(feed.fid);
	assert.equal(cache.count(feed.fid), 55, 'the decided one does not come back');
	content.clear();
	const conf = await settings.get();
	const text = await content.resolve({ ...old, fid: feed.fid }, await feeds.get(feed.fid), conf, { text: true });
	assert.match(text.text, /Texte 34/);
});

/** Waits until a feed holds more than n articles: its older pages are being read. */
async function reading(fid, n) {
	for (let i = 0; i < 500 && cache.count(fid) <= n; i += 1) {
		await new Promise(resolve => setTimeout(resolve, 2));
	}
	assert.ok(cache.count(fid) > n && !history._idle(), 'older pages being read');
}

/** The minute between two manual fetches is over, and the site gives its whole feed again. */
const again = fid => db.setObject(keys.feed(fid), { lastFetchAt: 1, etag: '' });

test('fetching again while the older pages are read does not stop them, and nothing is counted twice', async () => {
	history._setPause(20);
	try {
		const feed = await create();
		const first = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
		assert.deepEqual([first.received, first.inMemory, first.olderPending], [10, 10, true]);
		await reading(feed.fid, 10);
		await again(feed.fid);
		site.fresh = 1;
		const second = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
		assert.deepEqual([second.status, second.received, second.olderPending], ['ok', 1, true]);
		await reading(feed.fid, 25);
		await again(feed.fid);
		assert.equal((await feeds.fetchFeed(feed.fid, { trigger: 'manual', full: true })).received, 0);
		await idle();
		assert.equal(cache.count(feed.fid), 57, 'read to the end');
		assert.equal((await feeds.get(feed.fid)).stats.received, 57);
		assert.deepEqual(asked.filter(n => n > 1), [2, 3, 4, 5, 6], 'each older page once');

		// Restart: the memory is empty, but these articles are not new.
		cache.clear();
		history.clear();
		await again(feed.fid);
		const restarted = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
		assert.deepEqual([restarted.received, restarted.added, restarted.olderPending], [0, 10, true]);
		await idle();
		await again(feed.fid);
		const last = await feeds.fetchFeed(feed.fid, { trigger: 'manual', full: true });
		assert.deepEqual([last.received, last.inMemory, last.olderPending], [0, 57, false]);
		assert.equal((await feeds.get(feed.fid)).stats.received, 57);
	} finally {
		history._setPause(1);
	}
});

test('two readings that store at the same time count each article once', async () => {
	const feed = await create();
	history._setPause(0);
	try {
		for (let i = 0; i < 12; i += 1) {
			await feeds.fetchFeed(feed.fid, { full: true });
		}
		await idle();
		assert.equal(cache.count(feed.fid), 56);
		const saved = await feeds.get(feed.fid);
		assert.equal(saved.stats.received, 56);
		assert.ok(saved.receivedFrom <= Math.min(...cache.list(feed.fid).map(item => item.date)));
	} finally {
		history._setPause(1);
	}
});

test('a reading cut short starts again: copy forgotten, setting changed, pause', async () => {
	history._setPause(20);
	try {
		// Copy forgotten during the reading ("Revoir les articles retirés"): all pages again, at once.
		const feed = await create();
		await feeds.fetchFeed(feed.fid);
		await reading(feed.fid, 15);
		cache.clearFeed(feed.fid);
		history.forget(feed.fid);
		assert.equal((await feeds.fetchFeed(feed.fid, { full: true })).olderPending, true);
		await idle();
		assert.equal(cache.count(feed.fid), 56);

		// Other maximum age, while the feed waits behind another one, then while it is read.
		const before = await create({ name: 'Before' });
		const waits = await create({ name: 'Waits' });
		await feeds.fetchFeed(before.fid);
		await feeds.fetchFeed(waits.fid);
		await settings.save({ ...(await settings.get()), maxArticleAgeDays: 6 });
		await feeds.fetchFeed(waits.fid, { full: true });
		await idle();
		assert.equal(cache.count(waits.fid), 24, 'read with the new age');
		await settings.save({ ...(await settings.get()), maxArticleAgeDays: 14 });
		await feeds.fetchFeed(waits.fid, { full: true });
		await reading(waits.fid, 24);
		await settings.save({ ...(await settings.get()), maxArticleAgeDays: 20 });
		await feeds.fetchFeed(waits.fid, { full: true });
		await idle();
		assert.equal(cache.count(waits.fid), 80);

		// Pause: nothing more is read; the rest comes with the first fetch after it.
		const paused = await create({ name: 'Paused' });
		await feeds.fetchFeed(paused.fid);
		await reading(paused.fid, 15);
		await state.set({ paused: true });
		await idle();
		const held = cache.count(paused.fid);
		assert.ok(held < 80);
		await state.set({ paused: false });
		await feeds.fetchFeed(paused.fid);
		await idle();
		assert.equal(cache.count(paused.fid), 80);

		// Now automatic, or another address, told by another process: the reading ends there.
		const moved = await create({ name: 'Moved' });
		await feeds.fetchFeed(moved.fid);
		await reading(moved.fid, 15);
		await db.setObjectField(keys.feed(moved.fid), 'url', 'https://elsewhere.example/feed/');
		const kept = cache.count(moved.fid);
		await idle();
		assert.ok(cache.count(moved.fid) <= kept + 10, 'nothing of the old address any more');
	} finally {
		history._setPause(1);
	}
});

test('pause and deletion stop the reading; the test button counts the older pages', async () => {
	const result = await feeds.test(`${base}/feed/`, {});
	assert.deepEqual([result.pages, result.entries, result.kept, result.tooOld, result.limitedTo], [6, 60, 56, 4, 0]);
	const auto = await feeds.test(`${base}/feed/`, { mode: 'auto' });
	assert.deepEqual([auto.pages, auto.kept], [1, 10]);

	history._setPause(60);
	const feed = await create();
	await feeds.fetchFeed(feed.fid);
	await feeds.remove(feed.fid, ADMIN);
	await idle();
	assert.equal(cache.count(feed.fid), 0);
	assert.equal(await db.exists(keys.feed(feed.fid)), false, 'no orphan key');
	const paused = await create();
	await feeds.fetchFeed(paused.fid);
	await state.set({ paused: true });
	await idle();
	assert.equal(cache.count(paused.fid), 0);
	history._setPause(1);
});

test('a backup made before 1.0.8 does not bring back the old limit of 20', async () => {
	const file = (({ config: inner, ...rest }) => inner || rest)(await config.exportConfig(ADMIN));
	const plan = async (version, value) => {
		const copy = { ...file, plugin: version, settings: { ...file.settings, maxEntriesPerFetch: value } };
		const view = await config.check(copy, {}, ADMIN);
		return view.settings.changes.map(change => [change.key, change.to]);
	};
	assert.deepEqual(await plan('1.0.7', 20), []);
	assert.deepEqual(await plan('1.0.7', 30), [['maxEntriesPerFetch', 30]]);
	assert.deepEqual(await plan('1.0.8', 20), [['maxEntriesPerFetch', 20]]);
});
