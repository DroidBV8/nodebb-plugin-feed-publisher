'use strict';

/*
 * test/targets.test.js
 * Rôle : publication dans un sujet existant (0.5.3), sans NodeBB réel :
 * réponse du bot avec un vrai titre, réglage du flux et choix de la carte,
 * sujet verrouillé, supprimé, illisible ou fermé au bot (jamais de sujet créé
 * ailleurs), article trop long (question, extrait, plusieurs réponses, texte
 * écrit à la main), modération, purge d'une réponse, marqueur falsifié,
 * composer, recherche d'un sujet, et « Tout effacer » sans clé restante.
 */

const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const settings = require('../lib/settings');
const state = require('../lib/state');
const cache = require('../lib/cache');
const fetcher = require('../lib/fetcher');
const feeds = require('../lib/feeds');
const items = require('../lib/items');
const bots = require('../lib/bots');
const templates = require('../lib/templates');
const publisher = require('../lib/publisher');
const targets = require('../lib/targets');
const lifecycle = require('../lib/lifecycle');
const keys = require('../lib/keys');
const content = require('../lib/content');

const ADMIN = 1;
const MOD = 2;
const BOT = 5;
const ADMIN_ACTOR = { uid: ADMIN, level: 'admin' };
const MOD_ACTOR = { uid: MOD, level: 'publish' };
const MAX = 3000;

let core;
let db;
let server;
let base;

const topicsApi = () => core['./src/topics'];
const ownKeys = () => [...db.store.keys()].filter(k => k.startsWith('feed-publisher:'));

/** Two articles: a short one and one that takes several messages. */
function rss() {
	const item = (id, title, html) => `<item><title>${title}</title><link>https://news.example.com/${id}</link><guid>${id}</guid>
<pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>Extrait de ${id}.</p>]]></description>
<content:encoded><![CDATA[${html}]]></content:encoded></item>`;
	const long = Array.from({ length: 40 }, (_, i) => `<p>Paragraphe ${i} ${'texte '.repeat(30).trim()}</p>`).join('');
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
<title>Test</title><link>https://news.example.com/</link>
${item('short', 'Article *court* de test', '<p>Texte complet du premier article.</p>')}
${item('long', 'Article long de test', long)}
</channel></rss>`;
}

before(async () => {
	server = http.createServer((req, res) => {
		res.writeHead(200, { 'content-type': 'application/rss+xml' });
		res.end(rss());
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${server.address().port}`;
	fetcher._allowAddressesForTests(['127.0.0.1']);
});

after(() => {
	fetcher._allowAddressesForTests(null);
	server.close();
});

async function setup(options = {}) {
	core = createFakeCore({
		admins: [ADMIN],
		usernames: { botty: BOT, boss: ADMIN, modo: MOD },
		privilegeHolders: { 'admin:feed-publisher-publish': new Set([MOD]) },
		nconf: { runJobs: false },
		config: { maximumPostLength: MAX },
		...options,
	});
	nodebb.setOverrides(core);
	db = core['./src/database'];
	const { hooks } = core['./src/plugins'];
	Object.entries({
		'filter:user.posts.isReady': publisher.onIsReady,
		'filter:post.shouldQueue': publisher.onShouldQueue,
		'filter:topic.post': publisher.onTopicPost,
		'action:topic.post': publisher.onTopicPosted,
		'action:topic.reply': publisher.onTopicReplied,
		'action:topics.purge': publisher.onTopicsPurge,
		'action:posts.purge': publisher.onPostsPurge,
	}).forEach(([name, fn]) => hooks.register(name, fn));
	state._reset();
	settings.invalidate();
	cache.clear();
	items._refilled.clear();
	await lifecycle.start();
	content.clear();
	await settings.save({
		...(await settings.get()), allowedPorts: '1-65535', maxArticleAgeDays: 365, defaultContentMode: 'feed', defaultImageMode: 'none',
		...(options.settings || {}),
	});
	await bots.add('botty', 'publish', ADMIN);
}

beforeEach(() => setup());
afterEach(() => lifecycle.stop());

/** A member's topic. */
const memberTopic = (fields = {}) => topicsApi().post({
	uid: ADMIN, cid: 2, title: 'Revue de presse', content: 'Le sujet du forum', tags: ['presse'], timestamp: Date.now(), ...fields,
});

async function withFeed(fields = {}) {
	const feed = await feeds.create({ name: 'Exemple', url: `${base}/feed`, cid: 1, tags: 'actu', ...fields }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const list = (await items.list({ status: 'new' })).items;
	return { feed, short: list.find(i => /short$/.test(i.link)), long: list.find(i => /long$/.test(i.link)) };
}

async function runNow(iid) {
	await db.sortedSetAdd(keys.itemsDue(), Date.now() - 1000, iid);
	await publisher.runDue();
	return items.getStored(iid);
}

test('an article becomes a reply of the bot, with a real title; the topic is unchanged', async () => {
	const topic = await memberTopic();
	const { feed, short } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const done = await publisher.publish(short.key, ADMIN_ACTOR);
	assert.equal(done.status, 'published', done.error);
	const stored = topicsApi().created.get(topic.tid);
	assert.equal(topicsApi().created.size, 1, 'no topic created');
	assert.equal(stored.title, 'Revue de presse');
	assert.deepEqual(stored.tags, ['presse']);
	assert.equal(stored.replies.length, 1);
	const [reply] = stored.replies;
	assert.equal(reply.uid, BOT);
	assert.match(reply.content, /^## Article \\\*court\\\* de test\n\nTexte complet du premier article\./);
	assert.match(reply.content, /\*\*Source :\*\* \[Exemple\]\(https:\/\/news\.example\.com\/short\)/);
	assert.equal(done.tid, topic.tid);
	assert.equal(done.pid, reply.pid);
	assert.equal(done.reply, 1);
	assert.equal(done.topicTitle, 'Article *court* de test');
	assert.equal(await db.sortedSetScore(keys.replies(), reply.pid), done.iid);
	assert.equal(await db.sortedSetScore(keys.topics(), topic.tid), null, 'the topic is not the plugin\'s');
	assert.equal((await feeds.get(feed.fid)).stats.published, 1);
});

test('the card decides, except for a feed with a fixed topic', async () => {
	const topic = await memberTopic();
	const { short, long } = await withFeed();
	const reply = await publisher.publish(short.key, ADMIN_ACTOR, { target: 'topic', targetTid: topic.tid, textChoice: 'excerpt' });
	assert.equal(reply.tid, topic.tid);
	assert.equal(reply.contentSource, 'excerpt');
	assert.equal(topicsApi().created.get(topic.tid).replies.length, 1);
	await setup();
	const again = await memberTopic();
	const other = await withFeed({ target: 'topic', targetTid: again.tid });
	assert.ok(long);
	const elsewhere = await memberTopic({ title: 'Un autre sujet' });
	const before = ownKeys().length;
	for (const choice of [{ target: 'category' }, { target: 'topic', targetTid: elsewhere.tid }]) {
		await assert.rejects(publisher.publish(other.short.key, ADMIN_ACTOR, choice), /error\.target-fixed/);
		await assert.rejects(publisher.schedule(other.short.key, 0, ADMIN_ACTOR, choice), /error\.target-fixed/);
		await assert.rejects(publisher.preview(other.short.key, ADMIN_ACTOR, choice), /error\.target-fixed/);
	}
	assert.equal(ownKeys().length, before, 'nothing stored');
	// A choice recorded before the topic was fixed does not count any more.
	const held = await publisher.hold(other.short.key, ADMIN_ACTOR);
	await db.setObject(keys.item(held.iid), { target: 'category', cid: 1 });
	const done = await publisher.publish(String(held.iid), ADMIN_ACTOR, { target: 'topic', targetTid: again.tid });
	assert.equal(done.tid, again.tid);
});

test('"to choose on the card": nothing goes out before a choice; refused for an automatic feed', async () => {
	const { feed, short } = await withFeed({ target: 'ask' });
	const before = ownKeys().length;
	await assert.rejects(publisher.schedule(short.key, 0, ADMIN_ACTOR), /error\.no-target/);
	assert.equal(ownKeys().length, before, 'nothing stored');
	await assert.rejects(publisher.publish(short.key, ADMIN_ACTOR), /error\.no-target/);
	await assert.rejects(publisher.publish(short.key, ADMIN_ACTOR, { target: 'topic' }), /error\.no-topic/);
	assert.equal(ownKeys().length, before);
	assert.equal(topicsApi().created.size, 0);
	const done = await publisher.publish(short.key, ADMIN_ACTOR, { target: 'category', cid: 1 });
	assert.equal(done.status, 'published');
	await assert.rejects(feeds.update(feed.fid, { mode: 'auto' }, ADMIN), /invalid-feed, target/);
	await assert.rejects(feeds.create({ name: 'a', url: `${base}/b`, mode: 'auto', target: 'ask' }, ADMIN), /invalid-feed, target/);
});

test('feed form: the topic must exist, be readable, open, and accept the bot', async () => {
	await setup({ unreadable: { [MOD]: [2] }, noReply: { [BOT]: [1] } });
	const staff = await memberTopic();
	const closed = await memberTopic({ cid: 1, title: 'Sans le bot' });
	const make = (tid, uid) => feeds.create({ name: 'x', url: `${base}/x${tid}-${uid}`, target: 'topic', targetTid: tid }, uid);
	await assert.rejects(make(0, ADMIN), /invalid-feed, targetTid/);
	await assert.rejects(make(999, ADMIN), /invalid-feed, targetTid/);
	await assert.rejects(make(staff.tid, MOD), /invalid-feed, targetTid/);
	await assert.rejects(make(closed.tid, ADMIN), /invalid-feed, targetTid/);
	const feed = await make(staff.tid, ADMIN);
	// Locked later: the feed can still be edited (and copied), not pointed there again.
	topicsApi().created.get(staff.tid).locked = 1;
	assert.equal((await feeds.update(feed.fid, { name: 'y', target: 'topic', targetTid: staff.tid }, ADMIN)).name, 'y');
	assert.equal((await feeds.duplicate(feed.fid, ADMIN)).targetTid, staff.tid);
	await assert.rejects(make(staff.tid, ADMIN), /invalid-feed, targetTid/);
});

test('locked, deleted, purged or forbidden topic: failed with the reason, no topic elsewhere', async () => {
	const topic = await memberTopic();
	const { short } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const scheduled = await publisher.schedule(short.key, Date.now() + 3600000, ADMIN_ACTOR);
	const stored = topicsApi().created.get(topic.tid);
	for (const [change, reason] of [[{ locked: 1 }, 'topic-locked'], [{ locked: 0, deleted: 1 }, 'topic-deleted'], [{ deleted: 0, scheduled: true }, 'topic-deleted']]) {
		Object.assign(stored, change);
		const failed = await runNow(scheduled.iid);
		assert.equal(failed.status, 'failed');
		assert.match(failed.error, new RegExp(`error\\.${reason}`));
		await items.setStatus(failed, 'scheduled', { scheduledAt: Date.now() + 1000 });
	}
	topicsApi().created.delete(topic.tid);
	assert.match((await runNow(scheduled.iid)).error, /error\.topic-missing/);
	assert.equal(topicsApi().created.size, 0);
	assert.equal(stored.replies.length, 0);
	// A bot without the right to reply; a person who cannot read or reply.
	await setup({ noReply: { [BOT]: [2], [MOD]: [1] }, unreadable: { [MOD]: [2] } });
	const a = await memberTopic();
	const b = await memberTopic({ cid: 1 });
	const other = await withFeed();
	const to = tid => ({ target: 'topic', targetTid: tid });
	assert.match((await publisher.publish(other.short.key, ADMIN_ACTOR, to(a.tid))).error, /error\.topic-bot-rights/);
	assert.match((await publisher.publish(other.long.key, MOD_ACTOR, to(a.tid))).error, /error\.topic-missing/);
	const [failed] = (await items.list({ status: 'failed' })).items;
	assert.match((await publisher.publish(failed.key, MOD_ACTOR, to(b.tid))).error, /error\.topic-rights/);
	assert.equal(topicsApi().created.size, 2);
});

test('new topic: messages counted before publishing, without category; NodeBB limit too low said clearly', async () => {
	const { long, short } = await withFeed();
	const before = ownKeys().length;
	const known = await publisher.measure(long.key, ADMIN_ACTOR);
	assert.deepEqual([known.parts > 1, known.used, known.asks], [true, 'parts', false]);
	assert.equal((await publisher.preview(long.key, ADMIN_ACTOR, { cid: 1 })).parts.length, known.parts);
	assert.equal((await publisher.measure(short.key, ADMIN_ACTOR)).parts, 1);
	// The text being written in the editor counts, not the template.
	assert.equal((await publisher.measure(long.key, ADMIN_ACTOR, { customBody: 'Texte court écrit à la main.' })).parts, 1);
	assert.equal(ownKeys().length, before);
	core['./src/meta'].config.maximumPostLength = 200;
	assert.equal((await publisher.measure(long.key, ADMIN_ACTOR)).limitTooLow, true);
	await assert.rejects(publisher.preview(long.key, ADMIN_ACTOR, { cid: 1 }), /error\.post-limit-too-low, 200/);
	assert.match((await publisher.publish(long.key, ADMIN_ACTOR, { cid: 1 })).error, /error\.post-limit-too-low, 200/);
	assert.equal(topicsApi().created.size, 0);
});

test('too long: asked first, nothing decided; excerpt or several replies', async () => {
	const topic = await memberTopic();
	const { long } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const before = ownKeys().length;
	const asked = await publisher.publish(long.key, ADMIN_ACTOR);
	assert.ok(asked.tooLong.parts > 1);
	assert.deepEqual([asked.tooLong.canExcerpt, asked.tooLong.title], [true, 'Revue de presse']);
	assert.equal(ownKeys().length, before);
	const preview = await publisher.preview(long.key, ADMIN_ACTOR);
	assert.equal(preview.parts.length, asked.tooLong.parts);
	assert.equal(preview.long.asks, true);
	assert.deepEqual(await publisher.measure(long.key, ADMIN_ACTOR), { key: long.key, parts: asked.tooLong.parts, used: 'parts', asks: true });
	const done = await publisher.publish(long.key, ADMIN_ACTOR, { longChoice: 'excerpt' });
	const { replies } = topicsApi().created.get(topic.tid);
	assert.equal(replies.length, 1);
	assert.match(replies[0].content, /^## Article long de test\n\nParagraphe 0 /);
	assert.doesNotMatch(replies[0].content, /Paragraphe 39/);
	assert.match(replies[0].content, /…\n\n_\*\*Extrait\*\* - \[Lire l'article complet sur news\.example\.com\]\(https:\/\/news\.example\.com\/long\)_\n\n---\n\*\*Source :\*\*/);
	assert.equal(done.longNote, 'excerpt');
	assert.equal(done.contentSource, 'excerpt');
	// Several replies.
	await setup();
	const second = await memberTopic();
	const other = await withFeed({ target: 'topic', targetTid: second.tid });
	const all = await publisher.publish(other.long.key, ADMIN_ACTOR, { longChoice: 'parts' });
	const posted = topicsApi().created.get(second.tid).replies;
	assert.equal(posted.length, asked.tooLong.parts);
	assert.ok(posted.every(p => p.content.length <= MAX && p.uid === BOT));
	assert.ok(posted[0].content.startsWith(`## Article long de test (1/${posted.length})\n\n`));
	posted.slice(1).forEach((p, i) => assert.ok(p.content.startsWith(`## Article long de test (${i + 2}/${posted.length})\n\n`)));
	assert.equal(all.parts, posted.length);
	assert.equal(all.pid, posted[0].pid);
	assert.equal(all.longNote, '');
});

test('too long: settings, feed choice, schedule keeps the answer, nobody there gives the excerpt', async () => {
	const topic = await memberTopic();
	const target = { target: 'topic', targetTid: topic.tid };
	const { feed, long } = await withFeed(target);
	assert.ok((await publisher.schedule(long.key, Date.now() + 3600000, ADMIN_ACTOR, {}, { ask: true })).tooLong);
	assert.equal((await items.list({ status: 'scheduled' })).total, 0);
	const kept = await publisher.schedule(long.key, Date.now() + 3600000, ADMIN_ACTOR, { longChoice: 'parts' }, { ask: true });
	const { replies } = topicsApi().created.get(topic.tid);
	assert.equal((await runNow(kept.iid)).status, 'published');
	assert.ok(replies.length > 1, 'the answer given when scheduling is kept');
	// Automatic feed: nobody to ask.
	const run = async (fields, conf = {}) => {
		await setup({ settings: conf });
		const place = await memberTopic();
		const data = await withFeed({ ...target, targetTid: place.tid, mode: 'auto', ...fields });
		assert.equal(data.long, undefined, 'scheduled at once');
		const item = (await items.list({ status: 'scheduled' })).items.find(i => /long$/.test(i.link));
		return { item: await runNow(item.iid), replies: topicsApi().created.get(place.tid).replies.filter(r => /long de test/.test(r.content)) };
	};
	const auto = await run({});
	assert.equal(auto.item.longNote, 'excerpt');
	assert.equal(auto.replies.length, 1);
	assert.ok((await run({ longReply: 'parts' })).replies.length > 1);
	assert.ok((await run({}, { longReplyMode: 'parts' })).replies.length > 1);
	assert.equal((await run({ longReply: 'excerpt' }, { longReplyMode: 'parts' })).replies.length, 1);
	// By hand with "excerpt" or "several": no question.
	await setup({ settings: { longReplyMode: 'excerpt' } });
	const place = await memberTopic();
	const data = await withFeed({ ...target, targetTid: place.tid });
	const done = await publisher.publish(data.long.key, ADMIN_ACTOR);
	assert.equal(done.status, 'published');
	assert.equal(done.longNote, 'excerpt');
	assert.ok(feed);
});

test('a text written by hand is never replaced by the excerpt', async () => {
	const topic = await memberTopic();
	const { short } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const body = Array.from({ length: 30 }, (_, i) => `Ligne ${i} ${'écrite à la main '.repeat(12)}`).join('\n\n');
	const asked = await publisher.publish(short.key, ADMIN_ACTOR, { customTitle: '', customBody: body });
	assert.equal(asked.tooLong.canExcerpt, false);
	const scheduled = await publisher.schedule(short.key, Date.now() + 3600000, ADMIN_ACTOR, { customTitle: '', customBody: body });
	assert.equal((await runNow(scheduled.iid)).status, 'published');
	const { replies } = topicsApi().created.get(topic.tid);
	assert.equal(replies.length, asked.tooLong.parts);
	assert.match(replies[0].content, /^_\(1\/\d\)_\n\nLigne 0/);
	assert.match(replies[1].content, /^## Article \\\*court\\\* de test \(2\/\d\)\n/);
});

test('a text written for a new topic takes its title along; the editor of a reply has none apart', async () => {
	const topic = await memberTopic();
	const { short, long } = await withFeed();
	const to = { target: 'topic', targetTid: topic.tid };
	const held = await publisher.hold(short.key, ADMIN_ACTOR, { customTitle: 'Titre à moi', customBody: 'Mon texte assez long' });
	const draft = await publisher.draft(String(held.iid), ADMIN_ACTOR, to);
	assert.deepEqual([draft.title, draft.body, draft.target], ['', '## Titre à moi\n\nMon texte assez long', 'topic']);
	await publisher.publish(String(held.iid), ADMIN_ACTOR, to);
	assert.equal(topicsApi().created.get(topic.tid).replies[0].content, '## Titre à moi\n\nMon texte assez long');
	assert.match((await publisher.draft(long.key, ADMIN_ACTOR, to)).body, /^## Article long de test/);
	assert.doesNotMatch((await publisher.draft(long.key, ADMIN_ACTOR)).body, /^## Article/);
});

test('moderation: accepted reply linked, its continuation follows; refused reply failed', async () => {
	await setup({ settings: { queueNonAdminPublishers: true } });
	const topic = await memberTopic();
	const { short, long } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const queued = await publisher.publish(long.key, MOD_ACTOR, { longChoice: 'parts' });
	assert.equal(queued.status, 'moderation');
	const { replies } = topicsApi().created.get(topic.tid);
	assert.equal(replies.length, 0);
	await core['./src/api'].acceptQueued(queued.queueId);
	const accepted = await items.getStored(queued.iid);
	assert.equal(accepted.status, 'published');
	assert.equal(accepted.pid, replies[0].pid);
	assert.equal(await db.sortedSetScore(keys.replies(), replies[0].pid), queued.iid);
	assert.equal(core['./src/api'].postQueue.length, queued.parts - 1, 'the other replies wait too');
	const other = await publisher.publish(short.key, MOD_ACTOR);
	await core['./src/database'].sortedSetRemove('post:queue', other.queueId);
	assert.equal(await publisher.checkQueue(), 1);
	assert.match((await items.getStored(other.iid)).error, /error\.rejected/);
});

test('a forged marker or link token on a reply changes nothing', async () => {
	const topic = await memberTopic();
	await setup({ settings: { queueNonAdminPublishers: true } });
	const place = await memberTopic();
	assert.ok(topic);
	const { short, long } = await withFeed({ target: 'topic', targetTid: place.tid });
	const queued = await publisher.publish(short.key, MOD_ACTOR);
	const forged = { n: 'a'.repeat(48), iid: queued.iid };
	await topicsApi().reply({ tid: place.tid, uid: ADMIN, content: 'Un message', fromQueue: true, _feedPublisher: forged });
	assert.equal((await items.getStored(queued.iid)).status, 'moderation');
	const composed = await publisher.compose(long.key, ADMIN_ACTOR);
	await topicsApi().reply({ tid: place.tid, uid: ADMIN, content: 'Un message', _feedPublisherCompose: 'b'.repeat(48) });
	await topicsApi().post({ uid: ADMIN, cid: 1, title: 'Article long de test', content: 'sujet sans rapport', tags: [] });
	assert.equal((await items.getStored(composed.iid)).status, 'held', 'a reply is linked by its token only');
});

test('composer: opens a reply in the topic, linked once posted', async () => {
	const topic = await memberTopic();
	const { long } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const composed = await publisher.compose(long.key, MOD_ACTOR);
	assert.match(composed.url, new RegExp(`^/topic/${topic.tid}#feed-publisher-compose=`));
	assert.ok(composed.length > composed.max, 'the whole text, the person shortens it');
	const draft = await publisher.claimDraft(composed.url.split('=').pop(), MOD);
	assert.deepEqual([draft.tid, draft.title], [topic.tid, 'Revue de presse']);
	const posted = await topicsApi().reply({ uid: MOD, tid: topic.tid, content: 'Version courte', _feedPublisherCompose: draft.link });
	const item = await items.getStored(composed.iid);
	assert.deepEqual([item.status, item.reply, item.pid, item.tid], ['published', 1, posted.pid, topic.tid]);
});

test('purged reply: its record goes, the topic and the other replies stay', async () => {
	const topic = await memberTopic();
	const { feed, short, long } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const a = await publisher.publish(short.key, ADMIN_ACTOR);
	const b = await publisher.publish(long.key, ADMIN_ACTOR, { longChoice: 'excerpt' });
	await topicsApi().purgeReplyForTest(a.pid);
	assert.equal(await items.getStored(a.iid), null);
	assert.ok(topicsApi().created.has(topic.tid));
	assert.equal((await items.getStored(b.iid)).status, 'published');
	assert.equal((await feeds.get(feed.fid)).stats.deleted, 1);
	// Purged while the plugin was off: daily check. Then the whole topic.
	topicsApi().created.get(topic.tid).replies.length = 0;
	assert.equal(await publisher.checkReplies(), 1);
	assert.equal(await items.getStored(b.iid), null);
	assert.equal(db.store.has(keys.replies()), false);
	// With "back in the queue": the article returns, still aimed at its topic.
	await setup({ settings: { republishAfterPurge: true } });
	const other = await memberTopic();
	const next = await withFeed();
	const c = await publisher.publish(next.short.key, ADMIN_ACTOR, { target: 'topic', targetTid: other.tid });
	await topicsApi().purgeForTest([other.tid]);
	const back = await items.getStored(c.iid);
	assert.deepEqual([back.status, back.reply, back.cid, back.targetTid], ['queued', 0, 0, other.tid]);
});

test('removing a published reply from the list leaves the index clean', async () => {
	const topic = await memberTopic();
	const { short } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const done = await publisher.publish(short.key, ADMIN_ACTOR);
	await publisher.forget(String(done.iid), ADMIN_ACTOR);
	assert.equal(db.store.has(keys.replies()), false);
	assert.equal(topicsApi().created.get(topic.tid).replies.length, 1);
});

test('duplicate net: the same article twice in the same topic', async () => {
	const topic = await memberTopic();
	const { feed, short } = await withFeed({ target: 'topic', targetTid: topic.tid });
	const first = await publisher.publish(short.key, ADMIN_ACTOR);
	const copy = await feeds.duplicate(feed.fid, ADMIN);
	await feeds.fetchFeed(copy.fid, { trigger: 'manual' });
	const again = (await items.list({ status: 'new', fid: copy.fid })).items.find(i => /short$/.test(i.link));
	const asked = await publisher.publish(again.key, ADMIN_ACTOR);
	assert.deepEqual([asked.duplicate.tid, asked.duplicate.reason, asked.duplicate.url], [topic.tid, 'reply', `/post/${first.pid}`]);
	// The article cites another one: the plugin's own topic is not a duplicate of that one.
	const { feed: other } = await withFeed({ url: `${base}/other` });
	const [next] = (await items.list({ status: 'new', fid: other.fid })).items;
	const own = await publisher.publish(next.key, ADMIN_ACTOR, { allowDuplicate: true });
	topicsApi().created.get(own.tid).content = 'Texte qui cite https://news.example.com/cite';
	const duplicates = require('../lib/duplicates');
	const find = () => duplicates.find({ titles: [], link: 'https://news.example.com/cite', uid: ADMIN });
	assert.equal(await find(), null);
	const member = await memberTopic({ content: 'Vu sur https://news.example.com/cite' });
	assert.deepEqual([(await find()).tid, (await find()).reason], [member.tid, 'cited']);
});

test('bulk: "change the category" gives a new topic, except for a feed with a fixed topic', async () => {
	const topic = await memberTopic();
	const fixed = await withFeed({ target: 'topic', targetTid: topic.tid });
	const stored = await publisher.hold(fixed.long.key, ADMIN_ACTOR);
	const refused = await publisher.bulk({ action: 'category', keys: [fixed.short.key, String(stored.iid)], cid: 2 }, ADMIN_ACTOR);
	assert.deepEqual([refused.done, refused.failed, refused.memoryKeys], [0, 2, []]);
	assert.match(refused.errors[0], /error\.target-fixed/);
	await setup();
	const other = await memberTopic();
	const { short } = await withFeed();
	const held = await publisher.hold(short.key, ADMIN_ACTOR, { target: 'topic', targetTid: other.tid });
	await publisher.bulk({ action: 'category', keys: [String(held.iid)], cid: 2 }, ADMIN_ACTOR);
	const done = await publisher.publish(String(held.iid), ADMIN_ACTOR);
	assert.equal(done.reply, 0);
	assert.equal(topicsApi().created.get(done.tid).cid, 2);
});

test('an answer to "too long" goes when the destination or the text changes, not with a tag', async () => {
	const topic = await memberTopic();
	const { long } = await withFeed();
	const card = { target: 'topic', targetTid: topic.tid, textChoice: 'full' };
	const item = await publisher.schedule(long.key, Date.now() + 3600000, ADMIN_ACTOR, { ...card, longChoice: 'parts' });
	await publisher.update(String(item.iid), { ...card, tags: 'x' }, ADMIN_ACTOR);
	assert.equal((await items.getStored(item.iid)).longChoice, 'parts');
	await publisher.update(String(item.iid), { ...card, textChoice: 'excerpt' }, ADMIN_ACTOR);
	assert.equal((await items.getStored(item.iid)).longChoice, '');
});

test('topic search: readable by the person and open to the bot only, by title or address', async () => {
	await setup({ unreadable: { [MOD]: [2] }, categories: [{ cid: 1, name: 'News' }, { cid: 2, name: 'Staff' }, { cid: 3, name: 'Fermé' }], noReply: { [BOT]: [3] } });
	const open = await memberTopic({ cid: 1, title: 'Sécurité : la revue' });
	const staff = await memberTopic({ cid: 2, title: 'Sécurité du staff' });
	const noBot = await memberTopic({ cid: 3, title: 'Sécurité fermée au bot' });
	const locked = await memberTopic({ cid: 1, title: 'Sécurité verrouillée' });
	topicsApi().created.get(locked.tid).locked = 1;
	const find = async (query, uid = MOD) => {
		const { topics, problem } = await targets.search({ query, uid, botUid: BOT, checkReply: false });
		return problem || topics.map(t => t.tid);
	};
	assert.deepEqual(await find('securite'), [open.tid]);
	assert.deepEqual((await find('securite', ADMIN)).sort(), [open.tid, staff.tid]);
	assert.deepEqual(await find('revue SÉCURITÉ'), [open.tid]);
	assert.deepEqual(await find('s'), []);
	assert.deepEqual(await find(`https://forum.example/topic/${open.tid}/securite-la-revue?page=2`), [open.tid]);
	assert.deepEqual(await find(`/topic/${open.tid}`), [open.tid]);
	assert.deepEqual(await find(`https://forum.example/post/${open.mainPid}`), [open.tid]);
	assert.equal(await find(`https://autre.example/topic/${open.tid}`), 'error.topic-missing');
	assert.equal(await find(`/topic/${staff.tid}`), 'error.topic-missing', 'nothing revealed');
	assert.equal(await find(`/topic/${noBot.tid}`), 'error.topic-bot-rights');
	assert.equal(await find(`/topic/${locked.tid}`), 'error.topic-locked');
	const seen = await targets.describe([open.tid, staff.tid, locked.tid, 99], MOD);
	assert.deepEqual(seen[staff.tid], { tid: staff.tid, hidden: true, problem: '' });
	assert.equal(seen[open.tid].title, 'Sécurité : la revue');
	assert.equal(seen[locked.tid].problem, 'locked');
	assert.equal(seen[99].problem, 'missing');
});

test('reply templates: built in, language of the feed, custom one, deletion', async () => {
	const conf = await settings.get();
	const id = async feed => (await templates.forFeed(feed, conf)).id;
	assert.equal(await id({ asReply: true }), 'fr-reply');
	assert.equal(await id({ asReply: true, templateId: 'en' }), 'en-reply');
	assert.equal(await id({ replyTemplateId: 'en-reply' }), 'fr', 'not for a new topic');
	const custom = await templates.create({ ...templates.BUILTIN['fr-reply'], name: 'À moi', body: '### {titre}\n\n{extrait}' }, ADMIN);
	const topic = await memberTopic();
	const { feed, short } = await withFeed({ target: 'topic', targetTid: topic.tid, replyTemplateId: custom.id });
	assert.match((await publisher.preview(short.key, ADMIN_ACTOR)).content, /^### Article/);
	assert.deepEqual((await templates.remove(custom.id, ADMIN)).feeds, ['Exemple']);
	assert.equal((await feeds.get(feed.fid)).replyTemplateId, '');
});

test('an excerpt says it is one, in every template that shows it', () => {
	const article = { title: 'T', link: 'https://www.site.fr/a_(b)', excerpt: 'Début …' };
	const note = (body, texts, lang = 'fr') => templates.withExcerptNote({ lang, body, title: '', sourceBlock: '{lien}' }, article, texts);
	assert.equal(note('{texte}', { text: 'Début …' }).text, 'Début …\n\n_**Extrait** - [Lire l\'article complet sur site.fr](https://www.site.fr/a_%28b%29)_');
	assert.match(note('{extrait}', {}, 'en').excerpt, /_\*\*Excerpt\*\* - \[Read the full article on site\.fr\]/);
	assert.equal(note('{extrait} [suite]({lien})', {}).excerpt, 'Début …', 'the template has its own link');
	assert.equal(note('{texte}', { text: '' }).text, '');
	assert.equal(templates.escapeMarkdown('10. astuces'), '10\\. astuces', 'no list, and no backslash shown');
});

test('a new topic too long is still split without any question; wipe leaves no key', async () => {
	const { short, long } = await withFeed();
	const done = await publisher.publish(long.key, ADMIN_ACTOR);
	assert.equal(done.status, 'published');
	assert.ok(topicsApi().created.get(done.tid).replies.length > 0);
	assert.equal(done.longNote, '');
	await publisher.publish(short.key, ADMIN_ACTOR, { target: 'topic', targetTid: done.tid });
	assert.ok(db.store.has(keys.replies()));
	await lifecycle.wipe({ uid: ADMIN, ip: '' });
	assert.deepEqual(ownKeys(), []);
});
