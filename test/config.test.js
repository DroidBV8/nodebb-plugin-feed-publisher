'use strict';

/*
 * test/config.test.js
 * Rôle : export et import de la configuration (0.5.7), sans NodeBB réel :
 * aller-retour sans changement, restauration sur le même forum, import sur un
 * autre forum (numéros différents), éléments introuvables, flux ajoutés
 * désactivés, plusieurs flux à la même adresse, fichiers refusés, aperçu
 * périmé, rien en base avant la confirmation, et « Tout effacer ».
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const settings = require('../lib/settings');
const state = require('../lib/state');
const cache = require('../lib/cache');
const feeds = require('../lib/feeds');
const bots = require('../lib/bots');
const templates = require('../lib/templates');
const config = require('../lib/config');
const images = require('../lib/images');
const audit = require('../lib/audit');
const lifecycle = require('../lib/lifecycle');

const ADMIN = 1;
const ACTOR = { uid: ADMIN, ip: '127.0.0.1' };
const NEWS = 'https://news.example/feed';

let core;
let db;

const ownKeys = () => [...db.store.keys()].filter(k => k.startsWith('feed-publisher:'));
const snapshot = () => JSON.stringify([...db.store.entries()].map(([k, v]) => [k, v.type === 'zset' ? [...v.value] : v.value]));
const template = (name, body = '{texte}') => ({ name, lang: 'fr', title: '{titre}', body, sourceBlock: '' });

async function setup(options = {}) {
	if (core) {
		lifecycle.stop();
	}
	core = createFakeCore({
		admins: [ADMIN],
		usernames: { redaction: 5, revue: 6, boss: ADMIN },
		nconf: { runJobs: false, url: 'https://un.example' },
		categories: [{ cid: 1, name: 'Actualités &amp; Tech' }, { cid: 2, name: 'Divers' }],
		...options,
	});
	nodebb.setOverrides(core);
	db = core['./src/database'];
	state._reset();
	settings.invalidate();
	cache.clear();
	await lifecycle.start();
}

/** A forum with a bit of everything; returns its topic. */
async function fill() {
	await settings.save({ ...(await settings.get()), maxPerHour: 7, titlePrefix: '[Actu]', republishAfterPurge: true });
	await bots.add('redaction', 'publish', ADMIN);
	await bots.add('revue', 'manage', ADMIN);
	const first = await templates.create(template('Court'), ADMIN);
	const second = await templates.create(template('Court', '{extrait}'), ADMIN); // same name
	await settings.save({ ...(await settings.get()), defaultTemplate: second.id });
	const { tid } = await core['./src/topics'].post({ uid: ADMIN, cid: 2, title: 'Revue de presse', content: 'Bonjour à tous ici.' });
	await feeds.create({ name: 'News', url: NEWS, cid: 1, botUsername: 'revue', tags: 'a, b', mode: 'auto', templateId: first.id }, ADMIN);
	await feeds.create({ name: 'News bis', url: NEWS, cid: 2, enabled: false }, ADMIN);
	await feeds.create({ name: 'Revue', url: 'https://revue.example/rss', target: 'topic', targetTid: tid, replyTemplateId: second.id }, ADMIN);
	return tid;
}

const exported = async () => JSON.parse(JSON.stringify((await config.exportConfig(ADMIN)).config));

async function importAll(file, options = {}) {
	const { digest } = await config.check(file, options, ADMIN);
	return config.apply(file, { ...options, digest }, ACTOR);
}

beforeEach(() => setup());
afterEach(() => lifecycle.stop());

test('export: names beside the numbers, no state, then nothing to change on the same forum', async () => {
	await fill();
	const { config: file, filename, counts } = await config.exportConfig(ADMIN);
	assert.match(filename, /^feed-publisher-config-\d{4}-\d\d-\d\d\.json$/);
	assert.deepEqual(counts, { templates: 2, bots: 2, feeds: 3 });
	assert.deepEqual([file.format, file.formatVersion, file.forum], ['feed-publisher-config', 1, 'https://un.example']);
	assert.deepEqual(file.settings.defaultTemplate, { name: 'Court', nth: 2 });
	assert.deepEqual(file.feeds[0].category, { cid: 1, name: 'Actualités & Tech' });
	assert.deepEqual([file.feeds[0].bot, file.feeds[0].template], ['revue', { name: 'Court', nth: 1 }]);
	assert.equal(file.feeds[2].topic.title, 'Revue de presse');
	assert.ok(!('etag' in file.feeds[0]) && !('failures' in file.feeds[0]) && !('fid' in file.feeds[0]));
	const before = snapshot();
	const view = await config.check(await exported(), {}, ADMIN);
	assert.equal(view.total, 0, JSON.stringify(view));
	assert.ok([...view.templates, ...view.bots, ...view.feeds].every(row => row.action === 'same' && !(row.notices || []).length));
	assert.equal(snapshot(), before, 'nothing written by an export or a check');
});

test('same forum: values come back, nothing is deleted, one journal entry', async () => {
	const tid = await fill();
	const file = await exported();
	const list = await feeds.list();
	await settings.save({ ...(await settings.get()), maxPerHour: 9, titlePrefix: '' });
	await feeds.update(list[0].fid, { tags: 'c', cid: 2, mode: 'manual', enabled: false, botUsername: '' }, ADMIN);
	await feeds.update(list[2].fid, { target: 'category' }, ADMIN);
	await bots.update(5, { level: 'manage' }, ADMIN);
	await feeds.create({ name: 'En plus', url: 'https://plus.example/rss' }, ADMIN);
	const view = await config.check(file, { activate: true }, ADMIN);
	assert.deepEqual(view.settings.changes.map(c => [c.key, c.from, c.to]).sort(), [['maxPerHour', 9, 7], ['titlePrefix', '', '[Actu]']]);
	assert.deepEqual(view.feeds.map(row => row.action), ['update', 'same', 'update']);
	assert.deepEqual(view.feeds[0].changes.find(c => c.key === 'cid'), { key: 'cid', type: 'text', from: 'Divers', to: 'Actualités & Tech' });
	const entries = (await audit.list()).total;
	const result = await importAll(file, { activate: true });
	assert.deepEqual(result, { counts: { settings: 2, added: 0, updated: 3, order: false }, problems: [] });
	const after = await feeds.list();
	assert.equal(after.length, 4);
	assert.deepEqual([after[0].tags, after[0].cid, after[0].mode, after[0].enabled, after[0].botUsername], ['a, b', 1, 'auto', true, 'revue']);
	assert.deepEqual([after[2].target, after[2].targetTid], ['topic', tid]);
	assert.equal((await bots.list()).find(b => b.uid === 5).level, 'publish');
	assert.equal((await settings.get()).maxPerHour, 7);
	assert.equal((await audit.list()).total, entries + 1);
	assert.equal((await config.check(file, {}, ADMIN)).total, 0);
	assert.equal(core['./src/events'].logged.at(-1).type, 'feed-publisher-config-import');
});

test('a known feed is not switched back on without the box', async () => {
	await fill();
	const file = await exported();
	const [first] = await feeds.list();
	await feeds.setEnabled(first.fid, false, ADMIN);
	const view = await config.check(file, {}, ADMIN);
	assert.deepEqual(view.feeds[0].notices, [{ key: 'enabled', reason: 'stays-off', name: '' }]);
	assert.equal(view.total, 0);
	await importAll(file, { activate: true });
	assert.equal((await feeds.list())[0].enabled, true);
});

test('another forum: other numbers, same names; what is missing is said and the feed waits', async () => {
	await fill();
	const file = await exported();
	await setup({
		usernames: { boss: ADMIN, revue: 42, redaction: 43 },
		banned: [43],
		nconf: { runJobs: false, url: 'https://deux.example' },
		categories: [{ cid: 1, name: 'Accueil' }, { cid: 9, name: 'actualités &amp; tech' }],
	});
	// Numbers already used by something else here.
	await templates.create(template('Autre'), ADMIN);
	const view = await config.check(file, { activate: true }, ADMIN);
	assert.equal(view.sameForum, false);
	assert.deepEqual(view.bots.map(b => [b.name, b.action, b.reason]).sort(), [['redaction', 'ignored', 'bot-banned'], ['revue', 'add', '']]);
	assert.deepEqual(view.feeds.map(f => [f.action, f.enabled]), [['add', true], ['add', false], ['add', false]]);
	assert.deepEqual(view.feeds[1].notices, [{ key: 'cid', reason: 'missing', name: 'Divers' }]);
	assert.deepEqual(view.feeds[2].notices, [{ key: 'targetTid', reason: 'missing', name: 'Revue de presse' }]);
	const result = await importAll(file, { activate: true });
	assert.deepEqual(result.problems, []);
	const [news, bis, revue] = await feeds.list();
	const custom = (await templates.list()).filter(t => !t.builtin);
	assert.deepEqual([news.cid, news.botUid, news.enabled, news.mode], [9, 42, true, 'auto']);
	assert.equal(news.templateId, custom.find(t => t.name === 'Court' && t.body === '{texte}').id);
	assert.equal((await settings.get()).defaultTemplate, custom.find(t => t.body === '{extrait}').id);
	assert.deepEqual([bis.cid, bis.enabled], [0, false]);
	assert.deepEqual([revue.target, revue.mode, revue.enabled], ['ask', 'manual', false]);
	assert.equal(await bots.defaultUid(), 42);
	// Imported again: nothing new, the two feeds at the same address are told apart.
	const again = await config.check(file, {}, ADMIN);
	assert.deepEqual(again.feeds.map(f => f.action), ['same', 'same', 'same'], JSON.stringify(again.feeds));
	assert.deepEqual(again.templates.map(t => t.action), ['same', 'same']);
});

test('new feeds are added disabled by default; only the chosen parts are imported', async () => {
	await fill();
	const file = await exported();
	await setup();
	const none = await importAll(file, { sections: ['bots', 'feeds'] });
	assert.equal(none.counts.settings, 0);
	assert.ok((await feeds.list()).every(feed => !feed.enabled));
	assert.equal(await db.sortedSetCard('feed-publisher:feeds:due'), 0);
	assert.equal((await settings.get()).maxPerHour, 20);
	assert.equal((await templates.list()).filter(t => !t.builtin).length, 0);
	// The template was not imported: default one, said in the preview.
	assert.equal((await feeds.list())[0].templateId, '');
});

test('refused files, stale preview, one import at a time', async () => {
	await fill();
	const file = await exported();
	const refused = (value, reason) => assert.rejects(config.check(value, {}, ADMIN), new RegExp(`error\\.${reason}`));
	for (const value of [null, [], 'x', {}, { ...file, format: 'autre' }, { ...file, formatVersion: '1' }]) {
		await refused(value, 'config-not-ours');
	}
	await refused({ ...file, formatVersion: 2, plugin: '9.0.0' }, 'config-newer, 9\\.0\\.0');
	await refused({ ...file, feeds: 'x' }, 'config-damaged');
	await refused({ ...file, bots: [null] }, 'config-damaged');
	await refused({ format: file.format, formatVersion: 1 }, 'config-damaged');
	await refused({ ...file, bots: Array.from({ length: 201 }, () => ({})) }, 'config-too-many, 200');
	file.settings.maxPerHour = 3;
	const { digest } = await config.check(file, {}, ADMIN);
	await settings.save({ ...(await settings.get()), maxPerHour: 12 });
	const before = snapshot();
	await assert.rejects(config.apply(file, { digest }, ACTOR), /error\.config-changed/);
	await assert.rejects(config.apply(file, undefined, ACTOR), /error\.config-changed/);
	assert.equal(snapshot(), before);
	const fresh = await config.check(file, {}, ADMIN);
	const both = await Promise.allSettled([1, 2].map(() => config.apply(file, { digest: fresh.digest }, ACTOR)));
	assert.deepEqual(both.map(r => r.status).sort(), ['fulfilled', 'rejected']);
	assert.ok(!db.store.has('feed-publisher:lock:config'));
});

test('hostile or hand-written values: checked like a form, never written as they are', async () => {
	await bots.add('redaction', 'publish', ADMIN);
	await feeds.create({ name: 'News', url: NEWS, cid: 1 }, ADMIN);
	const file = {
		format: 'feed-publisher-config', formatVersion: 1,
		settings: { maxPerHour: 99999, inconnu: 1, __proto__x: 1, dripIntervalMin: 6, defaultTemplate: { name: 'Absent' } },
		templates: [{ name: '' }, { name: 'Trop', title: 'x', body: 'y'.repeat(20000) }, template('Bon')],
		bots: [{ username: 'boss' }, { username: 'personne' }, { username: { a: 1 } }, { username: 'redaction', level: 'root' }],
		feeds: [
			{ name: 'Interne', url: 'file:///etc/passwd' },
			{ name: '', url: 'https://x.example/' },
			{ name: 'News', url: NEWS, intervalMin: 1, category: { cid: 77, name: 'Absente' }, bot: 'personne', mode: 'auto', target: 'ask' },
			{ name: '<img src=x>', url: 'https://y.example/rss', category: 'x', topic: 5, template: 'inconnu', target: 'topic', mode: 'auto', tags: 5 },
		],
	};
	const view = await config.check(file, { activate: true }, ADMIN);
	assert.deepEqual(view.settings.changes.map(c => c.key), ['dripIntervalMin']);
	assert.deepEqual(view.settings.ignored.map(i => i.reason).sort(), ['invalid', 'template-missing', 'unknown', 'unknown']);
	assert.deepEqual(view.templates.map(t => t.action), ['ignored', 'ignored', 'add']);
	assert.deepEqual(view.bots.map(b => [b.action, b.reason]), [['ignored', 'bot-admin'], ['ignored', 'bot-missing'], ['ignored', 'bot-missing'], ['same', '']]);
	assert.deepEqual(view.feeds.map(f => [f.action, f.reason]), [['ignored', 'invalid-url'], ['ignored', 'invalid-name'], ['update', ''], ['add', '']]);
	assert.deepEqual(view.feeds[2].notices.map(n => [n.key, n.reason]), [['intervalMin', 'kept'], ['botUsername', 'kept'], ['cid', 'kept']]);
	await importAll(file, { activate: true });
	const [news, other] = await feeds.list();
	assert.deepEqual([news.cid, news.target, news.mode], [1, 'ask', 'manual']);
	assert.deepEqual([other.enabled, other.target, other.mode, other.cid], [false, 'ask', 'manual', 0]);
});

test('fallback image: checked once per address, left out when it does not show', async (t) => {
	const asked = [];
	t.mock.method(images, 'checkFallback', async (url) => {
		asked.push(url);
		return url.includes('bad') ? 'not-found' : '';
	});
	const feed = (n, image) => ({ name: `F${n}`, url: `https://f${n}.example/rss`, fallbackImage: image });
	const file = {
		format: 'feed-publisher-config', formatVersion: 1,
		feeds: [feed(1, 'https://i.example/ok.png'), feed(2, 'https://i.example/ok.png'), feed(3, 'https://i.example/bad.png')],
	};
	const result = await importAll(file);
	assert.deepEqual(asked, ['https://i.example/ok.png', 'https://i.example/bad.png']);
	assert.deepEqual(result.problems, [{ name: 'F3', key: 'fallbackImage' }]);
	assert.deepEqual((await feeds.list()).map(f => f.fallbackImage), ['https://i.example/ok.png', 'https://i.example/ok.png', '']);
});

test('maximum number of feeds, and no key left after "Tout effacer"', async () => {
	await fill();
	const file = await exported();
	await setup();
	file.settings.maxFeeds = 2;
	const view = await config.check(file, {}, ADMIN);
	assert.deepEqual(view.feeds.map(f => [f.action, f.reason]), [['add', ''], ['add', ''], ['ignored', 'max-feeds']]);
	await importAll(file);
	assert.equal(await feeds.count(), 2);
	const { remainingKeys } = await lifecycle.wipe({ uid: ADMIN });
	assert.equal(remainingKeys, 0);
	assert.deepEqual(ownKeys(), []);
	assert.equal([...db.store.keys()].filter(k => k.includes('config-import')).length, 0);
});

test('only an administrator adds a bot, by hand or through a file; a Manager keeps the rest', async () => {
	const MANAGER = 7;
	core['./src/privileges'].admin.can = async (privilege, uid) => uid === MANAGER;
	await assert.rejects(bots.add('redaction', 'publish', MANAGER), /error\.bot-admin-only/);
	await assert.rejects(bots.add('redaction', 'publish', 0), /error\.bot-admin-only/);
	assert.deepEqual(await bots.list(), []);

	await bots.add('redaction', 'publish', ADMIN);
	const file = await exported();
	file.bots = [{ username: 'redaction', level: 'manage' }, { username: 'revue', level: 'publish', isDefault: true }];
	file.feeds = [{ name: 'News', url: NEWS, category: { cid: 1, name: 'Actualités & Tech' }, bot: 'revue' }];
	const seen = await config.check(file, {}, MANAGER);
	assert.deepEqual(seen.bots.map(b => [b.action, b.reason]), [['update', ''], ['ignored', 'bot-admin-only']]);
	assert.ok(seen.feeds[0].notices.some(n => n.key === 'botUsername'));
	// The preview of an administrator cannot be used by a Manager.
	const forAdmin = await config.check(file, {}, ADMIN);
	assert.deepEqual(forAdmin.bots.map(b => b.action), ['update', 'add']);
	await assert.rejects(config.apply(file, { digest: forAdmin.digest }, { uid: MANAGER, ip: '' }), /error\.config-changed/);
	await config.apply(file, { digest: seen.digest }, { uid: MANAGER, ip: '' });
	assert.deepEqual((await bots.list()).map(b => [b.uid, b.level]), [[5, 'manage']]);
	assert.equal((await feeds.list())[0].botUid, 0);
});

test('the order of the feeds comes back: known, added and missing feeds', async () => {
	await fill();
	const names = async () => (await feeds.list()).map(feed => feed.name);
	const file = await exported();
	const [news, bis, revue] = (await feeds.list()).map(feed => feed.fid);

	// Only the order changed: told in the preview, and restored.
	await feeds.reorder([revue, news, bis], ADMIN);
	const view = await config.check(file, {}, ADMIN);
	assert.deepEqual([view.order, view.total], [true, 1]);
	assert.ok(view.feeds.every(row => row.action === 'same'));
	const { counts } = await importAll(file);
	assert.deepEqual(counts, { settings: 0, added: 0, updated: 0, order: true });
	assert.deepEqual(await names(), ['News', 'News bis', 'Revue']);
	assert.equal((await config.check(file, {}, ADMIN)).total, 0);
	assert.equal((await config.check(file, { sections: ['settings'] }, ADMIN)).order, false, 'feeds not chosen');

	// A feed deleted since takes its place again; the ones the file does not know come after.
	await feeds.remove(news, ADMIN);
	const more = await feeds.create({ name: 'En plus', url: 'https://plus.example/rss' }, ADMIN);
	await feeds.reorder([more.fid, revue, bis], ADMIN);
	await importAll(file);
	assert.deepEqual(await names(), ['News', 'News bis', 'Revue', 'En plus']);

	// Empty forum: the order of the file, nothing to tell about it.
	for (const feed of await feeds.list()) {
		await feeds.remove(feed.fid, ADMIN);
	}
	assert.equal((await config.check(file, {}, ADMIN)).order, false);
	await importAll(file);
	assert.deepEqual(await names(), ['News', 'News bis', 'Revue']);
});
