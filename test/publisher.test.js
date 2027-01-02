'use strict';

/*
 * test/publisher.test.js
 * Rôle : vérifie la file et la publication sans NodeBB réel : publication au
 * nom du bot avec le modèle et les tags, refus (bot admin, banni, absent,
 * droits de catégorie, plafonds), délai entre posts levé pour le bot,
 * modération, date de l'article, planification et goutte à goutte, mode
 * test, ignorer et remettre en file, composer, purge, mode automatique,
 * mode persistant, modèles, et « Tout effacer » sans clé restante.
 * 0.3.2 : marqueur falsifié sans effet, article complet (flux, page,
 * trop grand), découpage en réponses (direct, après modération, échec),
 * composer du forum par jeton, Ignorés, Retirer, Vider, échec planifié.
 * Aucun accès réseau extérieur : un serveur local sert flux et pages.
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
const items = require('../lib/items');
const bots = require('../lib/bots');
const templates = require('../lib/templates');
const publisher = require('../lib/publisher');
const lifecycle = require('../lib/lifecycle');
const keys = require('../lib/keys');
const content = require('../lib/content');

const RSS = fs.readFileSync(path.join(__dirname, 'fixtures', 'rss.xml'), 'utf8');
const ADMIN = 1;
const MOD = 2; // a Publisher, not an administrator
const BOT = 5;
const BOT2 = 6;
const ADMIN_ACTOR = { uid: ADMIN, level: 'admin' };
const MOD_ACTOR = { uid: MOD, level: 'publish' };

let core;
let db;
let server;
let base;

function ownKeys() {
	return [...db.store.keys()].filter(k => k.startsWith('feed-publisher:'));
}

/** Requests received by the local server, per path. */
const hits = new Map();
const LONG_PARAGRAPHS = Array.from({ length: 30 }, (_, i) => `Paragraphe ${i} de l'article complet, ${'avec du texte réel '.repeat(12).trim()}.`);

function page(paragraphs, extra = '') {
	return `<!doctype html><html><head><title>Page</title><script>alert(1)</script></head><body>
<nav><a href="/">Accueil</a> <a href="/contact">Contact</a></nav>
<aside class="sidebar"><h3>Populaires</h3><ul><li><a href="/x">Autre article</a></li></ul></aside>
<main><article><h1>Titre de la page</h1>${paragraphs.map(p => `<p>${p}</p>`).join('')}${extra}</article></main>
<section id="comments"><h3>Commentaires</h3><p>Commentaire qui ne doit pas être publié.</p></section>
<footer>Pied de page du site</footer></body></html>`;
}

/** A feed whose articles live on the local server (page extraction cases). */
function localFeed() {
	const item = (id, description, encoded) => `<item><title>Article ${id}</title><link>${base}/article/${id}</link><guid>${id}</guid>
<pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate><description><![CDATA[${description}]]></description>
${encoded ? `<content:encoded><![CDATA[${encoded}]]></content:encoded>` : ''}</item>`;
	const full = LONG_PARAGRAPHS.map(p => `<p>${p}</p>`).join('');
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
<title>Local</title><link>${base}/</link>
${item('summary', '<p>Résumé court du flux.</p>')}
${item('full', '<p>Résumé.</p>', full)}
${item('missing', '<p>Résumé d\'un article dont la page est introuvable.</p>')}
${item('huge', '<p>Résumé d\'un article énorme.</p>')}
</channel></rss>`;
}

/** A feed with one very long article in the feed itself. */
function longFeed() {
	const html = Array.from({ length: 200 }, (_, i) => `<p>Paragraphe ${i} ${'texte '.repeat(30).trim()}</p>`).join('');
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel>
<title>Long</title><link>${base}/</link><item><title>Très long article</title><link>${base}/article/full</link><guid>long-1</guid>
<pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate><content:encoded><![CDATA[${html}]]></content:encoded></item></channel></rss>`;
}

/** The page /article/missing answers with the bot check of Cloudflare. */
let botCheck = false;

before(async () => {
	server = http.createServer((req, res) => {
		hits.set(req.url, (hits.get(req.url) || 0) + 1);
		if (req.url === '/local-feed') {
			res.writeHead(200, { 'content-type': 'application/rss+xml' });
			return res.end(localFeed());
		}
		if (req.url === '/long-feed') {
			res.writeHead(200, { 'content-type': 'application/rss+xml' });
			return res.end(longFeed());
		}
		if (req.url === '/article/missing') {
			if (botCheck) {
				res.writeHead(403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' });
				return res.end('<html></html>');
			}
			res.writeHead(404, { 'content-type': 'text/html' });
			return res.end('<html><body>Introuvable</body></html>');
		}
		if (req.url === '/article/huge') {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			return res.end(page(Array.from({ length: 400 }, (_, i) => `Bloc ${i} ${'contenu volumineux '.repeat(20)}`)));
		}
		if (req.url.startsWith('/article/')) {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			return res.end(page(LONG_PARAGRAPHS));
		}
		res.writeHead(200, { 'content-type': 'application/rss+xml' });
		return res.end(RSS);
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
		usernames: { botty: BOT, robot: BOT2, boss: ADMIN, modo: MOD },
		privilegeHolders: { 'admin:feed-publisher-publish': new Set([MOD]) },
		nconf: { runJobs: false },
		...options,
	});
	nodebb.setOverrides(core);
	db = core['./src/database'];
	const hooks = core['./src/plugins'].hooks;
	hooks.register('filter:user.posts.isReady', publisher.onIsReady);
	hooks.register('filter:post.shouldQueue', publisher.onShouldQueue);
	hooks.register('filter:topic.post', publisher.onTopicPost);
	hooks.register('action:topic.post', publisher.onTopicPosted);
	hooks.register('action:topics.purge', publisher.onTopicsPurge);
	state._reset();
	settings.invalidate();
	cache.clear();
	items._refilled.clear();
	await lifecycle.start();
	content.clear();
	hits.clear();
	// "feed" and no image by default here: the fixture's articles and images
	// live on example.com, never fetched (images are tested in images.test.js).
	await settings.save({
		...(await settings.get()), allowedPorts: '1-65535', maxArticleAgeDays: 365, defaultContentMode: 'feed', defaultImageMode: 'none',
		...(options.settings || {}),
	});
}

beforeEach(() => setup());
afterEach(() => lifecycle.stop());

/** A feed fetched once: two articles in memory. */
async function feedWithArticles(extra = {}) {
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: 'Exemple', url: `${base}/feed`, cid: 1, botUsername: 'botty', tags: 'Actu, ab, Sécurité', ...extra }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const list = await items.list({ status: 'new' });
	return { feed, list };
}

test('one decision per article: stale card of another process, double click, auto mode', async () => {
	const { feed, list } = await feedWithArticles();
	const [first, second] = list.items;
	first.hash = items.parseKey(first.key).hash;
	// Another process still holds the article in memory: its copy is put back
	// after the decision made here (cache.put is what a fetch of that process does).
	const entry = cache.list(feed.fid).find(e => e.hash === first.hash);
	await publisher.publish(first.key, ADMIN_ACTOR);
	cache.put(feed.fid, [entry]);
	for (const action of [
		() => publisher.publish(first.key, ADMIN_ACTOR),
		() => publisher.hold(first.key, ADMIN_ACTOR),
		() => publisher.skip(first.key, ADMIN_ACTOR),
		() => publisher.compose(first.key, ADMIN_ACTOR),
		() => publisher.schedule(first.key, Date.now() + 3600000, ADMIN_ACTOR),
		() => publisher.draft(first.key, ADMIN_ACTOR),
		() => publisher.preview(first.key, ADMIN_ACTOR),
	]) {
		await assert.rejects(action(), err => err.message.includes('error.already-decided'));
	}
	assert.equal(core['./src/topics'].created.size, 1, 'published once');
	assert.equal(cache.has(feed.fid, first.hash), false, 'the stale copy is dropped');

	// Two clicks at the same time on the same card: one record, one topic.
	const results = await Promise.allSettled([publisher.publish(second.key, ADMIN_ACTOR), publisher.publish(second.key, MOD_ACTOR)]);
	assert.deepEqual(results.map(r => r.status).sort(), ['fulfilled', 'rejected']);
	assert.match(results.find(r => r.status === 'rejected').reason.message, /error\.already-decided/);
	assert.equal(core['./src/topics'].created.size, 2);
	const records = await db.getSortedSetRange(keys.itemsByFeed(feed.fid), 0, -1);
	assert.equal(records.length, 2, 'one record per article');

	// Claims are short lived and leave nothing behind.
	const claimKeys = ownKeys().filter(k => k.startsWith('feed-publisher:claim:'));
	assert.equal(claimKeys.length, 2);
	assert.ok(claimKeys.every(k => /^feed-publisher:claim:\d+:[0-9a-f]{64}$/.test(k)));

	assert.throws(() => keys.claim(feed.fid, 'abc'), /invalid-id/);
});

/** A topic posted on the forum without the plugin (a member, another feed...). */
async function forumTopic(fields) {
	return core['./src/topics'].post({ cid: 1, tags: [], uid: ADMIN, timestamp: Date.now(), ...fields });
}

test('duplicates: comparable links and titles', () => {
	const duplicates = require('../lib/duplicates');
	const same = 'news.example.com/a1';
	['https://news.example.com/a1', 'http://www.News.Example.com/a1/', 'https://news.example.com/a1?utm_source=x&fbclid=y#top',
		'https://news.example.com/a1?utm_medium=rss'].forEach(l => assert.equal(duplicates.canonicalLink(l), same, l));
	assert.equal(duplicates.canonicalLink('https://news.example.com/a1?id=2&b=1'), 'news.example.com/a1?b=1&id=2');
	assert.notEqual(duplicates.canonicalLink('https://news.example.com/a1?id=2'), same, 'a real parameter counts');
	['javascript:alert(1)', 'ftp://x/y', 'not a link', ''].forEach(l => assert.equal(duplicates.canonicalLink(l), '', l));
	assert.equal(duplicates.normalTitle('Sécurité : l&#x27;État   publie, enfin !'), 'securite l etat publie enfin');
	const links = duplicates.linksIn('Lire [ici](https://news.example.com/a1). Et https://autre.example.org/b, (https://x.example.net/c)');
	assert.deepEqual(Array.from(links), ['news.example.com/a1', 'autre.example.org/b', 'x.example.net/c']);
});

test('duplicates: a manual publication asks first, nothing is decided until confirmed', async () => {
	const { list } = await feedWithArticles();
	const article = list.items.find(i => i.link === 'https://news.example.com/a1');
	const member = await forumTopic({ title: 'Vu ailleurs', content: 'Source : https://www.news.example.com/a1/?utm_source=rss' });
	const before = ownKeys().length;
	const asked = await publisher.publish(article.key, MOD_ACTOR);
	assert.deepEqual(asked.duplicate, { tid: member.tid, reason: 'cited', hidden: false, title: 'Vu ailleurs', url: `/topic/${member.tid}`, category: 'News' });
	assert.equal(ownKeys().length, before, 'nothing stored');
	assert.equal((await items.list({ status: 'new' })).total, 2, 'still in Nouveaux');
	const composed = await publisher.compose(article.key, MOD_ACTOR);
	assert.ok(composed.duplicate && !composed.url, 'the composer asks too');
	assert.equal(ownKeys().length, before);
	// Confirmed: published.
	const done = await publisher.publish(article.key, MOD_ACTOR, { allowDuplicate: true });
	assert.equal(done.status, 'published');
	assert.equal(core['./src/topics'].created.size, 2);
});

test('duplicates: the whole forum, by title; deleted, too old, short titles and setting off', async () => {
	const { list } = await feedWithArticles();
	const second = list.items.find(i => i.title === 'Deuxième');
	const first = list.items.find(i => i.link === 'https://news.example.com/a1');
	// "Deuxième" is too short to compare by title (false positives).
	await forumTopic({ title: 'Deuxième', content: 'rien' });
	assert.equal((await publisher.publish(second.key, ADMIN_ACTOR)).status, 'published');
	// Same title, accents and case aside, in ANOTHER category: found.
	await forumTopic({ cid: 2, title: first.title.toUpperCase(), content: 'texte' });
	const byTitle = await publisher.publish(first.key, ADMIN_ACTOR);
	assert.equal(byTitle.duplicate.reason, 'title');
	assert.equal(byTitle.duplicate.category, 'Tech');
	// A deleted topic and one older than 30 days: not counted.
	const topicsApi = core['./src/topics'];
	topicsApi.created.get(byTitle.duplicate.tid).deleted = 1;
	await forumTopic({ cid: 2, title: first.title, content: first.link, timestamp: Date.now() - (31 * 24 * 3600 * 1000) });
	const clear = await publisher.publish(first.key, ADMIN_ACTOR);
	assert.equal(clear.status, 'published', JSON.stringify(clear.duplicate || clear.error || ''));
	// Setting off: never looked for.
	await setup();
	const again = await feedWithArticles();
	await forumTopic({ title: 'Vu ailleurs', content: 'https://news.example.com/a1' });
	await settings.save({ ...(await settings.get()), duplicateCheck: false });
	const article = again.list.items.find(i => i.link === 'https://news.example.com/a1');
	assert.equal((await publisher.publish(article.key, ADMIN_ACTOR)).status, 'published');
});

test('duplicates: a category the person cannot read gives no title, link or category', async () => {
	await setup({ unreadable: { [MOD]: [2], 0: [2] } });
	const { list } = await feedWithArticles();
	const article = list.items.find(i => i.link === 'https://news.example.com/a1');
	const staff = await forumTopic({ cid: 2, title: 'Sujet du staff', content: `Préparer ${article.link}` });
	const asked = await publisher.publish(article.key, MOD_ACTOR);
	assert.deepEqual(asked.duplicate, { tid: staff.tid, reason: 'cited', hidden: true });
	// An administrator who can read it sees everything.
	const admin = await publisher.publish(article.key, ADMIN_ACTOR);
	assert.equal(admin.duplicate.title, 'Sujet du staff');
	// Automatic: what a guest would see (here: nothing).
	const scheduled = await publisher.schedule(article.key, Date.now() + 3600000, ADMIN_ACTOR);
	await db.sortedSetAdd(keys.itemsDue(), Date.now() - 1000, scheduled.iid);
	await publisher.runDue();
	const failed = await items.getStored(scheduled.iid);
	assert.equal(failed.status, 'failed');
	assert.match(failed.error, /error\.duplicate-hidden/);
	assert.ok(!failed.error.includes('staff'));
	assert.equal(failed.duplicateTid, staff.tid);
});

test('duplicates: an article the plugin already published, whatever its title or where its link is', async () => {
	await setup({ config: { maximumPostLength: 3000 } });
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: 'Long', url: `${base}/long-feed`, cid: 1, tags: 'actu' }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const [article] = (await items.list({ status: 'new' })).items;
	const done = await publisher.publish(article.key, ADMIN_ACTOR);
	const topic = core['./src/topics'].created.get(done.tid);
	assert.ok(topic.replies.length > 1);
	assert.ok(!topic.content.includes(`${base}/article/full`), 'the link is in the last reply only');
	// Old article date: out of the 30 days of the forum scan.
	await db.sortedSetAdd('topics:tid', Date.now() - (60 * 24 * 3600 * 1000), done.tid);
	const duplicates = require('../lib/duplicates');
	const found = await duplicates.find({ titles: ['Un tout autre titre pour ce même article'], link: `${base}/article/full/?utm_source=x`, uid: ADMIN });
	assert.equal(found && found.tid, done.tid);
	assert.equal(found.reason, 'link');
	assert.equal(await duplicates.find({ titles: ['Un tout autre titre pour ce même article'], link: `${base}/article/autre`, uid: ADMIN }), null);
});

test('a news is never a question (Q&A plugin with a category in question mode)', async () => {
	await setup({ questionCids: [1] });
	const { list } = await feedWithArticles();
	const [first, second] = list.items;
	const topicsApi = core['./src/topics'];
	const done = await publisher.publish(first.key, ADMIN_ACTOR);
	const topic = topicsApi.created.get(done.tid);
	assert.equal(topic.isQuestion, undefined, 'no question mark');
	assert.equal(topic.isSolved, undefined);
	assert.equal(await db.isSortedSetMember('topics:unsolved', done.tid), false);
	// Published with the person's own account through the composer: same.
	const composed = await publisher.compose(second.key, ADMIN_ACTOR);
	const claimed = await publisher.claimDraft(composed.url.split('=').pop(), ADMIN);
	const posted = await topicsApi.post({ uid: ADMIN, cid: 1, title: 'Titre changé', content: 'contenu du sujet', tags: [], _feedPublisherCompose: claimed.link });
	assert.equal((await items.getStored(composed.iid)).status, 'published');
	assert.equal(topicsApi.created.get(posted.tid).isQuestion, undefined);
	assert.equal(await db.isSortedSetMember('topics:unsolved', posted.tid), false);
	// Accepted from the moderation queue: same.
	await setup({ questionCids: [1], settings: { queueNonAdminPublishers: true } });
	const queuedFeed = await feedWithArticles();
	const queued = await publisher.publish(queuedFeed.list.items[0].key, MOD_ACTOR);
	assert.equal(queued.status, 'moderation');
	await core['./src/api'].acceptQueued(queued.queueId);
	await new Promise(resolve => setImmediate(resolve));
	const accepted = await items.getStored(queued.iid);
	assert.equal(accepted.status, 'published');
	assert.equal(core['./src/topics'].created.get(accepted.tid).isQuestion, undefined);
	assert.equal(await db.isSortedSetMember('topics:unsolved', accepted.tid), false);
	// A member's topic keeps its question mark.
	const member = await forumTopic({ title: 'Une vraie question ?', content: 'Comment faire ?' });
	assert.equal(core['./src/topics'].created.get(member.tid).isQuestion, 1);
	assert.equal(await db.isSortedSetMember('topics:unsolved', member.tid), true);
});

test('duplicates: an automatic publication goes to failed with the existing topic', async () => {
	const { list } = await feedWithArticles();
	const article = list.items.find(i => i.link === 'https://news.example.com/a1');
	const scheduled = await publisher.schedule(article.key, Date.now() + 3600000, ADMIN_ACTOR);
	const member = await forumTopic({ title: 'Repris par un membre', content: '[lien](https://news.example.com/a1)' });
	await db.sortedSetAdd(keys.itemsDue(), Date.now() - 1000, scheduled.iid);
	assert.deepEqual(await publisher.runDue(), { published: 0 });
	const failed = await items.getStored(scheduled.iid);
	assert.equal(failed.status, 'failed');
	assert.match(failed.error, /error\.duplicate, Repris par un membre/);
	assert.equal(failed.duplicateTid, member.tid);
	assert.equal(core['./src/topics'].created.size, 1, 'no second topic');
	// A person can still publish it, after confirming.
	assert.ok((await publisher.publish(String(scheduled.iid), ADMIN_ACTOR)).duplicate);
	const done = await publisher.publish(String(scheduled.iid), ADMIN_ACTOR, { allowDuplicate: true });
	assert.equal(done.status, 'published');
	assert.equal(done.duplicateTid, 0, 'cleared once published');
});

test('publishing an article creates the topic under the bot, with template and tags', async () => {
	const { feed, list } = await feedWithArticles();
	assert.equal(list.total, 2);
	const [first] = list.items;
	const result = await publisher.publish(first.key, ADMIN_ACTOR);
	assert.equal(result.status, 'published');
	const topic = core['./src/topics'].created.get(result.tid);
	assert.equal(topic.uid, BOT);
	assert.equal(topic.cid, 1);
	assert.equal(topic.title, first.title);
	assert.match(topic.content, /\*\*Source :\*\* \[Exemple\]\(https:\/\/news\.example\.com\/a1\) {2}\nAlice - /);
	// Image mode "none" in these tests: no lead image (images.test.js covers the image).
	assert.doesNotMatch(topic.content, /a1\.jpg/);
	assert.deepEqual(topic.tags, ['actu', 'sécurité'], 'too short tag removed, case from the forum');
	assert.equal(result.removedTags, 'ab');

	const after = await items.list({ status: 'new' });
	assert.equal(after.total, 1, 'published article left the queue');
	assert.equal(await db.isSortedSetMember(keys.seen(feed.fid), first.hash), true);
	assert.equal((await feeds.get(feed.fid)).stats.published, 1);
	assert.equal(await db.sortedSetScore(keys.topics(), result.tid), result.iid);
	await assert.rejects(publisher.publish(String(result.iid), ADMIN_ACTOR), err => err.message.includes('error.already-published'));
});

test('two publications in a row ignore the post delay, for our bot only', async () => {
	const { list } = await feedWithArticles();
	const a = await publisher.publish(list.items[0].key, ADMIN_ACTOR);
	const b = await publisher.publish(list.items[1].key, ADMIN_ACTOR);
	assert.equal(a.status, 'published');
	assert.equal(b.status, 'published');
	assert.equal(publisher._publishing.size, 0, 'no bot left marked after publishing');
	await assert.rejects(core['./src/topics'].post({ uid: BOT, cid: 1, title: 'manual', content: 'by hand content', tags: [] }),
		err => err.message.includes('too-many-posts'), 'the delay still applies outside the plugin');
});

test('refusals leave a failed item with a readable reason', async () => {
	const { list } = await feedWithArticles({ botUsername: '' });
	// No default bot? The first registered bot is the default one: remove it.
	await bots.remove(BOT, ADMIN);
	const failed = await publisher.publish(list.items[0].key, ADMIN_ACTOR);
	assert.equal(failed.status, 'failed');
	assert.match(failed.error, /error\.bot-none/);

	await bots.add('botty', 'manage', ADMIN);
	const reserved = await publisher.publish(String(failed.iid), MOD_ACTOR);
	assert.match(reserved.error, /error\.bot-reserved/);

	await assert.rejects(bots.add('boss', 'publish', ADMIN), err => err.message.includes('error.bot-admin'));
	core['./src/user'].banned.add(BOT);
	const banned = await publisher.publish(String(failed.iid), ADMIN_ACTOR);
	assert.match(banned.error, /error\.bot-banned/);
});

test('category rights, daily cap and hourly cap', async () => {
	await setup({ deniedForUsers: { [MOD]: [2] } });
	const { list } = await feedWithArticles();
	const denied = await publisher.publish(list.items[0].key, { ...MOD_ACTOR, cid: 2 }, { cid: 2 });
	assert.match(denied.error, /error\.category-rights/);

	await settings.save({ ...(await settings.get()), dailyCapPerUser: 1 });
	const ok = await publisher.publish(String(denied.iid), MOD_ACTOR, { cid: 1 });
	assert.equal(ok.status, 'published');
	await assert.rejects(publisher.publish(list.items[1].key, MOD_ACTOR), err => err.message.includes('error.daily-cap'));
	assert.equal((await publisher.publish(list.items[1].key, ADMIN_ACTOR)).status, 'published', 'no daily cap for admins');

	await setup({ settings: { maxPerHour: 1 } });
	const again = await feedWithArticles();
	await publisher.publish(again.list.items[0].key, ADMIN_ACTOR);
	await assert.rejects(publisher.publish(again.list.items[1].key, ADMIN_ACTOR), err => err.message.includes('error.hourly-cap'));
});

test('the moderation queue: forced for non-admins when asked, then accepted', async () => {
	await setup({ settings: { queueNonAdminPublishers: true } });
	const { list } = await feedWithArticles();
	const queued = await publisher.publish(list.items[0].key, MOD_ACTOR);
	assert.equal(queued.status, 'moderation');
	assert.equal(core['./src/api'].postQueue.length, 1);
	await core['./src/api'].acceptQueued(queued.queueId);
	await new Promise(resolve => setImmediate(resolve));
	const done = await items.getStored(queued.iid);
	assert.equal(done.status, 'published');
	assert.ok(done.tid);
	const direct = await publisher.publish(list.items[1].key, ADMIN_ACTOR);
	assert.equal(direct.status, 'published', 'administrators are not forced into moderation');
});

test('article date as topic date, when chosen', async () => {
	await setup({ settings: { topicDate: 'article' } });
	const { list } = await feedWithArticles();
	const result = await publisher.publish(list.items[0].key, ADMIN_ACTOR);
	assert.equal(core['./src/topics'].created.get(result.tid).timestamp, list.items[0].date);
});

test('a category that needs more tags blocks the publication', async () => {
	await setup({ categoryFields: { 1: { minTags: 3 } } });
	const { list } = await feedWithArticles();
	const result = await publisher.publish(list.items[0].key, ADMIN_ACTOR);
	assert.equal(result.status, 'failed');
	assert.match(result.error, /error\.not-enough-tags, 1/);
});

test('scheduling, drip spacing and the due loop; test mode publishes nothing', async () => {
	const { list } = await feedWithArticles();
	const result = await publisher.bulk({ action: 'publish', keys: list.items.map(i => i.key) }, ADMIN_ACTOR);
	assert.equal(result.done, 2);
	const scheduled = await items.list({ status: 'scheduled', sort: 'asc' });
	assert.equal(scheduled.total, 2);
	const gap = scheduled.items[1].scheduledAt - scheduled.items[0].scheduledAt;
	assert.equal(gap, 5 * 60 * 1000, 'one topic every 5 minutes by default');

	// Bring them due.
	for (const item of scheduled.items) {
		await db.sortedSetAdd(keys.itemsDue(), Date.now() - 1000, item.iid);
	}
	await state.set({ testMode: true });
	assert.deepEqual(await publisher.runDue(), { published: 0 });
	await state.set({ testMode: false });
	assert.deepEqual(await publisher.runDue(), { published: 2 });
	assert.equal((await items.counts()).published, 2);
});

test('drip: a new interval spaces the scheduled articles again, never the dates chosen by hand', async () => {
	const MINUTE = 60000;
	const { feed, list } = await feedWithArticles();
	const make = async (n, at) => (await items.materialize({
		fid: feed.fid, hash: String(n).repeat(64).slice(0, 64), title: `A${n}`, link: `https://a.example/${n}`, excerpt: '', image: '',
	}, { status: 'scheduled', scheduledAt: at, decidedBy: ADMIN, decidedLevel: 'admin' })).iid;
	const dates = async iids => Promise.all(iids.map(async iid => (await items.getStored(iid)).scheduledAt));

	// A date chosen by hand: a whole minute, the same one or the next.
	const wanted = Date.now() + (10 * 24 * 60 * MINUTE) + 1234;
	const hand = await publisher.schedule(list.items[0].key, wanted, ADMIN_ACTOR);
	const handAt = (await dates([hand.iid]))[0];
	assert.equal(handAt % MINUTE, 0);
	assert.ok(Math.abs(handAt - wanted) < MINUTE);
	// The drip does not wait for it, and is never on a whole minute.
	await publisher.bulk({ action: 'publish', keys: [list.items[1].key] }, ADMIN_ACTOR);
	const [first] = (await items.list({ status: 'scheduled', sort: 'asc' })).items;
	assert.ok(first.scheduledAt < Date.now() + (2 * MINUTE), 'next slot of the drip, not after the 10 days');
	assert.notEqual(first.scheduledAt % MINUTE, 0);

	await publisher.skip(first.key, ADMIN_ACTOR);

	const start = Date.now() + (3 * MINUTE) + 7;
	const drip = [await make(1, start), await make(2, start + (5 * MINUTE)), await make(3, start + (10 * MINUTE))];
	const before = await dates(drip);
	const plan = await publisher.respacePlan(30);
	assert.deepEqual(await dates(drip), before, 'nothing moves by itself');
	assert.deepEqual([plan.total, plan.count, plan.moved, plan.hand, plan.later], [4, 3, 2, 1, false]);
	assert.deepEqual(plan.first, { from: start, to: start }, 'sooner than one interval: the first one keeps its date');
	assert.equal((await publisher.respace(30, ADMIN_ACTOR)).count, 2);
	const after = await dates(drip);
	assert.deepEqual([after[0], after[1] - after[0], after[2] - after[1]], [start, 30 * MINUTE, 30 * MINUTE]);
	assert.equal(after[2], plan.last.to, 'as announced');
	assert.equal((await publisher.respace(30, ADMIN_ACTOR)).count, 0, 'twice: nothing more');
	assert.equal(await db.sortedSetScore(keys.itemsDue(), drip[2]), after[2]);
	assert.equal(await db.sortedSetScore(keys.itemsByStatus('scheduled'), drip[2]), after[2]);

	// Moved, published or removed since it was read: left as it is.
	assert.equal(await items.moveDate(drip[0], 12345, Date.now()), false);
	await publisher.skip(String(drip[1]), ADMIN_ACTOR);
	assert.equal(await items.moveDate(drip[1], after[1], Date.now()), false);
	assert.equal(await db.isSortedSetMember(keys.itemsDue(), drip[1]), false);

	// One article left, far away: it comes one (shorter) interval from now.
	await publisher.skip(String(drip[0]), ADMIN_ACTOR);
	const one = await publisher.respacePlan(10);
	assert.deepEqual([one.count, one.moved], [1, 1]);
	assert.ok(Math.abs(one.first.to - (Date.now() + (10 * MINUTE))) < 5000);
	// One about to leave: not touched, and the next one follows it.
	const leaving = Date.now() + 40000;
	const soon = await make(4, leaving % MINUTE ? leaving : leaving + 1);
	const [soonAt] = await dates([soon]);
	assert.equal((await publisher.respace(300, ADMIN_ACTOR)).count, 1);
	assert.deepEqual(await dates([soon, drip[2]]), [soonAt, soonAt + (300 * MINUTE)]);
	assert.deepEqual(await dates([hand.iid]), [handAt], 'chosen by hand: never moved');
	assert.deepEqual((await items.list({ status: 'scheduled', planned: 'hand' })).items.map(i => [i.iid, i.planned]), [[hand.iid, 'hand']]);
	assert.deepEqual((await items.list({ status: 'scheduled', planned: 'drip', sort: 'asc' })).items.map(i => i.iid), [soon, drip[2]]);
	assert.equal((await items.list({ status: 'held', planned: 'drip' })).filter.planned, '', 'only for the scheduled articles');
});

test('drip from a chosen date: keeps its start, and does not hold back what starts now', async () => {
	const MINUTE = 60000;
	const { feed, list } = await feedWithArticles();
	const extra = async n => String((await items.materialize({
		fid: feed.fid, hash: String(n).repeat(64).slice(0, 64), title: `A${n}`, link: `https://a.example/${n}`, excerpt: '', image: '',
	}, { status: 'held', decidedBy: ADMIN, decidedLevel: 'admin' })).iid);
	const tomorrow = (Math.floor(Date.now() / MINUTE) + (24 * 60)) * MINUTE;
	const drip = { action: 'publish', from: tomorrow + 4321 };
	const plan = await publisher.dripPreview({ from: String(drip.from), count: '3' });
	assert.deepEqual([plan.everyMin, Math.floor(plan.first / MINUTE), plan.last - plan.first], [5, tomorrow / MINUTE, 10 * MINUTE]);
	const later = [await extra(1), await extra(2), await extra(3)];
	assert.equal((await publisher.bulk({ ...drip, keys: later }, ADMIN_ACTOR)).done, 3);
	const dates = async iids => Promise.all(iids.map(async iid => (await items.getStored(iid)).scheduledAt));
	assert.deepEqual(await dates(later), [0, 5, 10].map(n => tomorrow + 1 + (n * MINUTE)), 'as announced');
	assert.equal((await publisher.dripPreview({ from: tomorrow, count: 1 })).first, tomorrow + 1 + (15 * MINUTE), 'same start: after them');

	// Started now: not after tomorrow's series.
	await publisher.bulk({ action: 'publish', keys: list.items.map(i => i.key) }, ADMIN_ACTOR);
	const now = (await items.list({ status: 'scheduled', sort: 'asc' })).items.slice(0, 2);
	assert.ok(now[1].scheduledAt < Date.now() + (7 * MINUTE));

	// New interval: the start stays, even when its first article is gone.
	assert.equal((await publisher.respacePlan(10)).later, true);
	await publisher.respace(10, ADMIN_ACTOR);
	assert.deepEqual(await dates(later), [0, 10, 20].map(n => tomorrow + 1 + (n * MINUTE)));
	await publisher.skip(later[0], ADMIN_ACTOR);
	await publisher.respace(180, ADMIN_ACTOR);
	assert.deepEqual(await dates(later.slice(1)), [0, 180].map(n => tomorrow + 1 + (n * MINUTE)));

	// A date chosen by hand afterwards: out of the series.
	await publisher.update(later[1], { scheduledAt: tomorrow + (600 * MINUTE) }, ADMIN_ACTOR);
	assert.equal((await items.getStored(later[1])).dripFrom, 0);
	await assert.rejects(publisher.bulk({ action: 'publish', from: Date.now() - MINUTE, keys: [later[0]] }, ADMIN_ACTOR), /error\.schedule-past/);
	await assert.rejects(publisher.dripPreview({ from: 1000 }), /error\.schedule-past/);
});

test('security: whoever changes a scheduled article answers for it, never the rights of someone else', async () => {
	const { list } = await feedWithArticles();
	const recorded = async iid => (({ decidedBy, decidedLevel }) => [decidedBy, decidedLevel])(await items.getStored(iid));
	const later = Date.now() + 3600000;
	const planned = await publisher.schedule(list.items[0].key, later, ADMIN_ACTOR);
	assert.deepEqual(await recorded(planned.iid), [ADMIN, 'admin']);
	// Same date sent again with another text, card changed, category changed in bulk: all three.
	const attempts = [
		() => publisher.schedule(planned.key, later, MOD_ACTOR, { customBody: 'Un autre texte, écrit par un Publieur.' }),
		() => publisher.update(planned.key, { cid: 1 }, MOD_ACTOR),
		() => publisher.bulk({ action: 'category', keys: [planned.key], cid: 1 }, MOD_ACTOR),
	];
	for (const attempt of attempts) {
		await db.setObject(keys.item(planned.iid), { decidedBy: ADMIN, decidedLevel: 'admin' });
		await attempt();
		assert.deepEqual(await recorded(planned.iid), [MOD, 'publish']);
	}
	// A bot kept for the Managers cannot be used that way.
	await bots.add('robot', 'manage', ADMIN);
	await publisher.update(planned.key, { botUid: BOT2 }, MOD_ACTOR);
	await db.setObject(keys.item(planned.iid), { scheduledAt: Date.now() - 1000 });
	await db.sortedSetAdd(keys.itemsDue(), Date.now() - 1000, planned.iid);
	await publisher.runDue();
	const refused = await items.getStored(planned.iid);
	assert.equal(refused.status, 'failed');
	assert.match(refused.error, /error\.bot-reserved/);
	assert.equal(core['./src/topics'].created.size, 0);
});

test('test mode: checks and rendering, but no record and no topic', async () => {
	const { list } = await feedWithArticles();
	await state.set({ testMode: true });
	const result = await publisher.publish(list.items[0].key, ADMIN_ACTOR);
	assert.ok(result.test);
	assert.equal(core['./src/topics'].created.size, 0);
	assert.equal((await items.list({ status: 'new' })).total, 2, 'still in the queue');
});

test('skip goes to "Ignorés"; hold, edits, and back to "Nouveaux" without losing anything', async () => {
	const { feed, list } = await feedWithArticles();
	const skipped = await publisher.skip(list.items[0].key, ADMIN_ACTOR);
	assert.equal(skipped.status, 'ignored');
	assert.equal((await feeds.get(feed.fid)).stats.skipped, 1);
	const ignored = await items.list({ status: 'ignored' });
	assert.equal(ignored.total, 1);
	assert.equal(ignored.items[0].title, list.items[0].title, 'enough kept to recognise it');
	assert.ok(Buffer.byteLength(ignored.items[0].excerpt) <= 600, 'a light record');
	assert.equal(await db.exists(keys.content(skipped.iid)), false, 'no full text kept for an ignored article');

	const held = await publisher.hold(list.items[1].key, ADMIN_ACTOR, { cid: 2, tags: 'x1, y2' });
	assert.equal(held.status, 'held');
	assert.equal(held.cid, 2);
	assert.equal(await db.exists(keys.content(held.iid)), true, 'the decision keeps the full text');
	const edited = await publisher.update(String(held.iid), { botUid: BOT }, ADMIN_ACTOR);
	assert.equal(edited.botUid, BOT);
	assert.equal((await items.list({ status: 'new' })).total, 0);

	const back = await publisher.requeue(String(held.iid), ADMIN_ACTOR);
	assert.equal(back.status, 'queued');
	assert.equal(back.key, String(held.iid), 'kept as a record: every process sees it');
	await publisher.requeue(String(skipped.iid), ADMIN_ACTOR);
	const queue = await items.list({ status: 'new' });
	assert.equal(queue.total, 2);
	assert.equal(queue.items.find(i => i.iid === held.iid).cid, 2, 'card values kept');
	assert.equal((await items.counts()).new, 2);

	// A new read of the feed does not bring a second copy.
	await db.setObject(keys.feed(feed.fid), { lastFetchAt: 0, etag: '' });
	cache.clear();
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	assert.equal((await items.list({ status: 'new' })).total, 2, 'no duplicate');
	await assert.rejects(publisher.requeue(String(held.iid), ADMIN_ACTOR), err => err.message.includes('error.requeue-impossible'));
	const published = await publisher.publish(String(held.iid), ADMIN_ACTOR);
	assert.equal(published.status, 'published', 'a requeued article publishes normally');
	assert.equal(core['./src/topics'].created.get(published.tid).cid, 2);
});

test('ignored records are capped and expire; remove and clear keep fingerprints', async () => {
	const { feed, list } = await feedWithArticles();
	await publisher.skip(list.items[0].key, ADMIN_ACTOR);
	await publisher.skip(list.items[1].key, ADMIN_ACTOR);
	assert.equal(await items.trimIgnored({ ignoredMaxTotal: 1 }), 1);
	assert.equal((await items.list({ status: 'ignored' })).total, 1);
	assert.equal(await db.isSortedSetMember(keys.seen(feed.fid), list.items[0].hash), true, 'still never shown again');

	const remaining = (await items.list({ status: 'ignored' })).items[0];
	await db.sortedSetAdd(keys.itemsByStatus('ignored'), Date.now() - (40 * 24 * 60 * 60 * 1000), remaining.iid);
	assert.equal((await items.cleanup()).ignored, 1, '30 days by default');

	await setup();
	const again = await feedWithArticles();
	const done = await publisher.publish(again.list.items[0].key, ADMIN_ACTOR);
	const held = await publisher.hold(again.list.items[1].key, ADMIN_ACTOR);
	await assert.rejects(publisher.forget(String(held.iid), ADMIN_ACTOR), err => err.message.includes('error.remove-impossible'));
	const removed = await publisher.forget(String(done.iid), ADMIN_ACTOR);
	assert.equal(removed.removed, true);
	assert.equal(await items.getStored(done.iid), null);
	assert.ok(core['./src/topics'].created.has(done.tid), 'the topic stays on the forum');
	assert.equal(await db.isSortedSetMember(keys.seen(again.feed.fid), again.list.items[0].hash), true, 'does not come back');

	await publisher.skip(String(held.iid), ADMIN_ACTOR);
	assert.deepEqual(await publisher.clear('ignored', ADMIN_ACTOR), { status: 'ignored', removed: 1 });
	await assert.rejects(publisher.clear('held', ADMIN_ACTOR), err => err.message.includes('error.invalid-status'));
	assert.equal((await items.list({ status: 'new' })).total, 0, 'cleared articles do not come back');
});

test('catch-up: only the articles shown are skipped, a new one stays in the queue', async () => {
	const { list } = await feedWithArticles();
	const [first, late] = list.items.map(i => i.key);
	assert.deepEqual(await publisher.catchup({}, ADMIN_ACTOR), { published: 0, skipped: 0, failed: 0, errors: [] });
	assert.deepEqual(await publisher.catchup({ publish: [], skip: [first] }, ADMIN_ACTOR), { published: 0, skipped: 1, failed: 0, errors: [] });
	assert.deepEqual((await items.list({ status: 'new' })).items.map(i => i.key), [late]);
	assert.deepEqual(await publisher.catchup({ publish: [late], skip: [] }, ADMIN_ACTOR), { published: 1, skipped: 0, failed: 0, errors: [] });
});

test('bulk: category changes cards only, requeue and remove', async () => {
	const { list } = await feedWithArticles();
	const held = await publisher.hold(list.items[1].key, ADMIN_ACTOR);
	const result = await publisher.bulk({ action: 'category', cid: 2, keys: [list.items[0].key, String(held.iid)] }, ADMIN_ACTOR);
	assert.equal(result.done, 2);
	assert.deepEqual(result.memoryKeys, [list.items[0].key], 'undecided articles: the ACP changes their card');
	assert.equal((await items.getStored(held.iid)).cid, 2);
	assert.equal((await items.getStored(held.iid)).status, 'held', 'the status does not change');
	assert.equal((await items.list({ status: 'new' })).total, 1, 'not set aside');
	await assert.rejects(publisher.bulk({ action: 'category', cid: 99, keys: [] }, ADMIN_ACTOR), err => err.message.includes('error.category-missing'));

	const back = await publisher.bulk({ action: 'requeue', keys: [String(held.iid)] }, ADMIN_ACTOR);
	assert.equal(back.done, 1);
	assert.equal((await items.list({ status: 'new' })).total, 2);

	const overrides = { [list.items[0].key]: { cid: 2, tags: 'perso' } };
	await publisher.bulk({ action: 'publish', keys: [list.items[0].key], overridesByKey: overrides }, ADMIN_ACTOR);
	const scheduled = (await items.list({ status: 'scheduled' })).items[0];
	assert.equal(scheduled.cid, 2, 'card values of each article are used');
	assert.equal(scheduled.tags, 'perso');
});

test('composer: one-time draft for its owner, then the posted topic is linked by its token', async () => {
	const { list } = await feedWithArticles();
	const result = await publisher.compose(list.items[0].key, ADMIN_ACTOR);
	const match = /^\/category\/1#feed-publisher-compose=([0-9a-f]{48})$/.exec(result.url);
	assert.ok(match, result.url);
	assert.ok(!ownKeys().some(k => k.includes(match[1])), 'the token itself is never stored');

	await assert.rejects(publisher.claimDraft(match[1], MOD), err => err.message.includes('error.compose-expired'), 'another account');
	await assert.rejects(publisher.claimDraft('0'.repeat(48), ADMIN), err => err.message.includes('error.compose-expired'));
	await assert.rejects(publisher.claimDraft('<script>', ADMIN), err => err.message.includes('error.compose-expired'));
	const draft = await publisher.claimDraft(match[1], ADMIN);
	assert.equal(draft.cid, 1);
	assert.equal(draft.title, list.items[0].title);
	assert.deepEqual(draft.tags, ['actu', 'sécurité']);
	assert.match(draft.body, /Bonjour \*\*monde\*\*/);
	assert.match(draft.link, /^[0-9a-f]{48}$/);
	await assert.rejects(publisher.claimDraft(match[1], ADMIN), err => err.message.includes('error.compose-expired'), 'once only');

	// A wrong proof links nothing, even with the same title.
	await core['./src/topics'].post({ uid: ADMIN, cid: 2, title: 'Autre sujet', content: 'contenu du sujet', tags: [], _feedPublisherCompose: 'f'.repeat(48) });
	assert.equal((await items.getStored(result.iid)).status, 'held');
	// The right proof links it, whatever title and category the person chose.
	await core['./src/topics'].post({ uid: ADMIN, cid: 2, title: 'Titre changé', content: 'contenu du sujet', tags: [], _feedPublisherCompose: draft.link });
	const item = await items.getStored(result.iid);
	assert.equal(item.status, 'published');
	assert.equal(item.botUid, ADMIN);
	assert.equal(item.cid, 2);
	assert.equal(item.topicTitle, 'Titre changé', 'the title typed in the composer');
	assert.equal(ownKeys().some(k => k.startsWith('feed-publisher:compose')), false, 'pending composer keys removed');
	assert.equal(await db.exists(keys.content(result.iid)), false);
});

test('security: a marker forged by a member has no effect and is removed', async () => {
	const { list } = await feedWithArticles();
	const api = core['./src/api'];
	const forged = { n: 'a'.repeat(48), iid: 1, timestamp: 1000, forceQueue: true };
	// Backdating attempt through the REST body (NodeBB copies the whole body).
	const topic = await api.topics.create({ uid: MOD }, { cid: 1, title: 'Sujet membre', content: 'contenu du membre', tags: [], _feedPublisher: forged });
	assert.ok(topic.timestamp > Date.UTC(2026, 0, 1), 'date not changed');
	assert.equal(api.postQueue.length, 0, 'not sent to moderation by the forged flag');
	assert.equal(publisher._pending.size, 0);

	// A real publication waiting in moderation cannot be hijacked.
	await setup({ settings: { queueNonAdminPublishers: true } });
	const again = await feedWithArticles();
	const queued = await publisher.publish(again.list.items[0].key, MOD_ACTOR);
	assert.equal(queued.status, 'moderation');
	assert.match(queued.queueNonce, /^[0-9a-f]{64}$/, 'only the digest is kept');
	const queueApi = core['./src/api'];
	queueApi.postQueue.push({ id: 'fake-1', type: 'topic', data: { uid: MOD, cid: 1, title: 'Faux', content: 'faux contenu', tags: [], _feedPublisher: { n: 'b'.repeat(48), iid: queued.iid } } });
	await queueApi.acceptQueued('fake-1');
	assert.equal((await items.getStored(queued.iid)).status, 'moderation', 'a wrong token does not link');
	await publisher.onQueueRemoved({ data: { type: 'topic', data: { _feedPublisher: { n: 'b'.repeat(48), iid: queued.iid } } } });
	assert.equal((await items.getStored(queued.iid)).status, 'moderation', 'nor make it fail');
	await queueApi.acceptQueued(queued.queueId);
	assert.equal((await items.getStored(queued.iid)).status, 'published', 'the real token does');
	assert.equal(list.total, 2);
});

test('a long article is published whole: numbered first post, then replies by the bot', async () => {
	await setup({ config: { maximumPostLength: 3000 } });
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: 'Long', url: `${base}/long-feed`, cid: 1, tags: 'actu' }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const [article] = (await items.list({ status: 'new' })).items;
	const preview = await publisher.preview(article.key, ADMIN_ACTOR);
	assert.ok(preview.parts.length > 5, `${preview.parts.length} parts`);
	const done = await publisher.publish(article.key, ADMIN_ACTOR);
	assert.equal(done.status, 'published');
	assert.equal(done.partsError, '');
	const topic = core['./src/topics'].created.get(done.tid);
	assert.ok(topic.content.length <= 3000);
	assert.ok(topic.content.endsWith('_Suite dans le message suivant_'));
	assert.equal(topic.replies.length, preview.parts.length - 1);
	topic.replies.forEach((reply, i) => {
		assert.equal(reply.uid, BOT);
		assert.ok(reply.content.length <= 3000);
		assert.ok(reply.content.startsWith(`_(${i + 2}/${preview.parts.length})_\n\n`));
	});
	const all = [topic.content, ...topic.replies.map(r => r.content)].join('\n');
	for (let i = 0; i < 200; i += 1) {
		assert.ok(all.includes(`Paragraphe ${i} `), `paragraph ${i} published`);
	}
	assert.ok(all.includes('**Source :**'), 'the source block ends the article');
	assert.equal(publisher._publishing.size, 0);
	assert.equal(await db.exists(keys.content(done.iid)), false, 'the full text record goes once published');

	// A reply refused by the forum: the topic stays published, the problem is shown.
	await setup({ config: { maximumPostLength: 3000 }, failReplyAt: 3 });
	await bots.add('botty', 'publish', ADMIN);
	const feed2 = await feeds.create({ name: 'Long', url: `${base}/long-feed`, cid: 1 }, ADMIN);
	await feeds.fetchFeed(feed2.fid, { trigger: 'manual' });
	const broken = await publisher.publish((await items.list({ status: 'new' })).items[0].key, ADMIN_ACTOR);
	assert.equal(broken.status, 'published');
	assert.match(broken.partsError, /^3\/\d+: \[\[error:reply-failed-for-test\]\]$/);
	assert.equal((await items.getStored(broken.iid)).partsError, broken.partsError);
});

test('moderation: the continuation replies follow once the topic is accepted', async () => {
	await setup({ config: { maximumPostLength: 3000 }, settings: { queueNonAdminPublishers: true } });
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: 'Long', url: `${base}/long-feed`, cid: 1 }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const queued = await publisher.publish((await items.list({ status: 'new' })).items[0].key, MOD_ACTOR);
	assert.equal(queued.status, 'moderation');
	const api = core['./src/api'];
	assert.equal(api.postQueue.length, 1, 'only the first post waits');
	await api.acceptQueued(queued.queueId);
	const done = await items.getStored(queued.iid);
	assert.equal(done.status, 'published');
	// Forced moderation applies to the replies too.
	assert.equal(api.postQueue.length, queued.parts - 1);
	assert.ok(api.postQueue.every(q => q.type === 'reply' && q.data.uid === BOT));
	assert.equal(await db.exists(keys.content(queued.iid)), false);
});

test('full text "auto": the article page when the feed gives a summary, never the site around it', async () => {
	await setup({ settings: { defaultContentMode: 'auto' } });
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: 'Local', url: `${base}/local-feed`, cid: 1, tags: 'actu' }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const byId = id => items.list({ status: 'new', q: `Article ${id}` }).then(r => r.items[0]);

	const summary = await byId('summary');
	const fromPage = await publisher.preview(summary.key, ADMIN_ACTOR);
	assert.equal(fromPage.contentSource, 'page');
	assert.ok(fromPage.content.includes(LONG_PARAGRAPHS[29]), 'whole article');
	assert.ok(!/Commentaire|Pied de page|Populaires|Accueil|alert/.test(fromPage.content), 'no comments, menu, sidebar or script');

	const full = await byId('full');
	assert.equal((await publisher.preview(full.key, ADMIN_ACTOR)).contentSource, 'feed', 'the feed text when it is already complete');

	const missing = await byId('missing');
	const fallback = await publisher.preview(missing.key, ADMIN_ACTOR);
	assert.equal(fallback.contentSource, 'feed', 'page unreachable: the feed text');
	assert.match(fallback.contentNote, /page-error\.http-status, 404/, 'and the preview says why');
	botCheck = true;
	const blocked = await publisher.preview(missing.key, ADMIN_ACTOR);
	botCheck = false;
	assert.equal(blocked.contentSource, 'feed');
	assert.match(blocked.contentNote, /page-error\.bot-check\]\]/);

	await settings.save({ ...(await settings.get()), contentMaxKb: 64 });
	const huge = await byId('huge');
	await assert.rejects(publisher.preview(huge.key, ADMIN_ACTOR), err => err.message.includes('error.content-too-large'), 'refused, never cut');
	const failed = await publisher.publish(huge.key, ADMIN_ACTOR);
	assert.equal(failed.status, 'failed');
	assert.match(failed.error, /error\.content-too-large, \d+, 64/);

	// What the preview showed is what gets published, by any process.
	const held = await publisher.hold(summary.key, ADMIN_ACTOR);
	await publisher.preview(String(held.iid), ADMIN_ACTOR);
	assert.equal((await content.load(held.iid)).source, 'page');
	content.clear();
	hits.clear();
	const published = await publisher.publish(String(held.iid), ADMIN_ACTOR);
	assert.equal(published.contentSource, 'page');
	assert.equal(hits.get('/article/summary') || 0, 0, 'no new download');
	assert.ok(core['./src/topics'].created.get(published.tid).content.includes(LONG_PARAGRAPHS[0]));
});

test('full text: "excerpt" mode never downloads a page; "feed" mode reads the feed again after a restart', async () => {
	await setup({ settings: { defaultContentMode: 'excerpt' } });
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: 'Local', url: `${base}/local-feed`, cid: 1, tags: 'actu' }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const first = (await items.list({ status: 'new', q: 'Article summary' })).items[0];
	const preview = await publisher.preview(first.key, ADMIN_ACTOR);
	assert.equal(preview.contentSource, 'excerpt');
	assert.ok(![...hits.keys()].some(url => url.startsWith('/article/')), 'no page downloaded');

	await feeds.update(feed.fid, { contentMode: 'feed' }, ADMIN);
	const full = (await items.list({ status: 'new', q: 'Article full' })).items[0];
	const held = await publisher.hold(full.key, ADMIN_ACTOR);
	await db.delete(keys.content(held.iid));
	content.clear(); // as after a restart, on another process
	const result = await publisher.preview(String(held.iid), ADMIN_ACTOR);
	assert.equal(result.contentSource, 'feed');
	assert.ok(result.content.includes(LONG_PARAGRAPHS[29]));
	assert.equal(hits.get('/local-feed'), 2, 'the feed read again once');
});

test('a scheduled article that fails for an unexpected reason goes to "En échec" with the reason', async () => {
	const { list } = await feedWithArticles();
	const scheduled = await publisher.schedule(list.items[0].key, Date.now() + 60000, ADMIN_ACTOR);
	await db.sortedSetAdd(keys.itemsDue(), Date.now() - 1000, scheduled.iid);
	const original = db.incrObjectField;
	db.incrObjectField = async (key, field) => {
		if (key.startsWith('feed-publisher:lock:')) {
			throw new Error('database unavailable');
		}
		return original.call(db, key, field);
	};
	try {
		assert.deepEqual(await publisher.runDue(), { published: 0 });
	} finally {
		db.incrObjectField = original;
	}
	const item = await items.getStored(scheduled.iid);
	assert.equal(item.status, 'failed');
	assert.equal(item.error, 'database unavailable');
	assert.equal(await db.isSortedSetMember(keys.itemsDue(), scheduled.iid), false, 'not retried every minute');
});

test('editor: opens even when the category, the bot or the tags are not ready yet', async () => {
	await setup({ categoryFields: { 1: { minTags: 5 } } });
	const { list } = await feedWithArticles({ cid: 0, tags: 'Actu, actu, ab' });
	const [first] = list.items;
	await assert.rejects(publisher.preview(first.key, ADMIN_ACTOR), err => err.message.includes('error.no-category'), 'the preview checks');
	const noCategory = await publisher.draft(first.key, ADMIN_ACTOR);
	assert.equal(noCategory.cid, 0);
	assert.deepEqual(noCategory.tags, ['Actu', 'actu', 'ab'], 'tags as asked (the forum decides on case later)');
	assert.match(noCategory.body, /Bonjour \*\*monde\*\*/);
	const tooFewTags = await publisher.draft(first.key, ADMIN_ACTOR, { cid: 1 });
	assert.equal(tooFewTags.cid, 1);
	await assert.rejects(publisher.preview(first.key, ADMIN_ACTOR, { cid: 1 }), err => err.message.includes('error.not-enough-tags'));
	await bots.remove(BOT, ADMIN);
	assert.equal((await publisher.draft(first.key, ADMIN_ACTOR, { cid: 1 })).title, first.title, 'no bot: still opens');
	assert.equal(ownKeys().some(k => k.startsWith('feed-publisher:item:')), false, 'nothing stored');
});

test('editor: hand-written title and text replace the template, kept until published', async () => {
	const { list } = await feedWithArticles();
	const [first, second] = list.items;
	const draft = await publisher.draft(first.key, ADMIN_ACTOR);
	assert.equal(draft.custom, false);
	assert.equal(draft.title, first.title, 'the title before prefix and hooks');
	assert.match(draft.body, /Bonjour \*\*monde\*\*/);
	assert.ok(draft.maxBytes > 0 && draft.maxPostLength > 0);

	// Undecided article: nothing stored before a decision, the text rides the action.
	const preview = await publisher.preview(first.key, ADMIN_ACTOR, { customTitle: '  Mon titre \u0007 ', customBody: 'Texte **écrit** à la main\r\n\r\nsecond\u0000 paragraphe' });
	assert.equal(preview.title, 'Mon titre');
	assert.equal(preview.content, 'Texte **écrit** à la main\n\nsecond paragraphe', 'line ends and control characters cleaned');
	assert.equal(preview.contentSource, 'custom');
	assert.equal(preview.custom, true);
	assert.equal(ownKeys().some(k => k.startsWith('feed-publisher:item:')), false);

	const held = await publisher.hold(first.key, ADMIN_ACTOR, { customTitle: 'Mon titre', customBody: 'Texte écrit à la main, assez long.' });
	assert.equal(held.custom, '1');
	assert.deepEqual(await content.loadCustom(held.iid), { title: 'Mon titre', body: 'Texte écrit à la main, assez long.' });
	assert.equal((await items.list({ status: 'held' })).items[0].customTitle, 'Mon titre', 'the card shows the new title');
	const again = await publisher.draft(String(held.iid), ADMIN_ACTOR);
	assert.equal(again.custom, true);
	assert.equal(again.body, 'Texte écrit à la main, assez long.');
	const reset = await publisher.draft(String(held.iid), ADMIN_ACTOR, { reset: true });
	assert.equal(reset.custom, false, 'the template version on request');
	assert.match(reset.body, /Bonjour/);
	assert.equal((await content.loadCustom(held.iid)).title, 'Mon titre', 'a reset view changes nothing stored');

	// Back to the template, then edited again through the card update.
	await publisher.update(String(held.iid), { customTitle: '', customBody: '' }, ADMIN_ACTOR);
	assert.equal((await items.getStored(held.iid)).custom, '');
	assert.equal(await content.loadCustom(held.iid), null);
	await publisher.update(String(held.iid), { customBody: 'Version finale du texte.' }, ADMIN_ACTOR);

	await settings.save({ ...(await settings.get()), titlePrefix: '[Veille] ' });
	const done = await publisher.publish(String(held.iid), ADMIN_ACTOR);
	const topic = core['./src/topics'].created.get(done.tid);
	assert.equal(topic.title, `[Veille] ${first.title}`, 'template title, with the prefix');
	assert.equal(topic.content, 'Version finale du texte.', 'no template around a hand-written text');
	assert.equal(done.contentSource, 'custom');
	assert.equal(done.topicTitle, topic.title, 'the published card shows the real topic title');
	assert.equal(await db.exists(keys.content(held.iid)), false, 'removed once published');
	await assert.rejects(publisher.update(String(held.iid), { customBody: 'x' }, ADMIN_ACTOR), err => err.message.includes('error.already-published'));
	await assert.rejects(publisher.draft(String(held.iid), ADMIN_ACTOR), err => err.message.includes('error.already-published'));

	// Too large: refused before anything is stored.
	await settings.save({ ...(await settings.get()), contentMaxKb: 64 });
	await assert.rejects(publisher.publish(second.key, ADMIN_ACTOR, { customBody: 'x'.repeat(70 * 1024) }), err => err.message.includes('error.content-too-large, 70, 64'));
	assert.equal((await items.list({ status: 'new' })).total, 1, 'still undecided');

	// The forum composer gets the hand-written version too.
	const composed = await publisher.compose(second.key, ADMIN_ACTOR, { customTitle: 'Titre perso', customBody: 'Corps perso pour le composer.' });
	const secret = /#feed-publisher-compose=([0-9a-f]{48})$/.exec(composed.url)[1];
	const claimed = await publisher.claimDraft(secret, ADMIN);
	assert.equal(claimed.title, '[Veille] Titre perso');
	assert.equal(claimed.body, 'Corps perso pour le composer.');
});

test('log: bot entries name the bot, older entries too', async () => {
	await setup();
	const audit = require('../lib/audit');
	await bots.add('botty', 'publish', ADMIN);
	await bots.update(BOT, { level: 'manage' }, ADMIN);
	await bots.remove(BOT, ADMIN);
	// An entry written by 0.3.2 and before: the uid only.
	await audit.add({ uid: ADMIN, type: 'bot', action: 'remove', data: { bot: BOT } });
	const { entries } = await audit.list({ type: 'bot' });
	assert.equal(entries.length, 4);
	entries.forEach(e => assert.equal(e.data.username, 'botty', `${e.action} names the bot`));
	const update = entries.find(e => e.action === 'update');
	assert.equal(update.data.level, 'manage');
	assert.equal(update.data[BOT], undefined, 'no raw field names in the log');
});

test('a purged topic removes the record; with the setting, the article is back in Nouveaux at once', async () => {
	const { feed, list } = await feedWithArticles();
	const [first, second] = list.items.map(i => ({ ...i, hash: items.parseKey(i.key).hash }));
	const done = await publisher.publish(first.key, ADMIN_ACTOR);
	await core['./src/topics'].purgeForTest([done.tid]);
	assert.equal(await items.getStored(done.iid), null);
	assert.equal(await db.isSortedSetMember(keys.topics(), done.tid), false);
	assert.equal(await db.isSortedSetMember(keys.seen(feed.fid), first.hash), true, 'kept: does not come back');
	assert.equal((await feeds.get(feed.fid)).stats.deleted, 1);

	await settings.save({ ...(await settings.get()), republishAfterPurge: true });
	const again = await publisher.publish(second.key, ADMIN_ACTOR);
	core['./src/topics'].created.delete(again.tid); // purged while the plugin was off
	assert.equal(await publisher.checkTopics(), 1);
	const back = await items.getStored(again.iid);
	assert.equal(back.status, 'queued', 'back in Nouveaux with its record');
	assert.equal(back.tid, 0);
	assert.equal(back.topicTitle, '');
	assert.equal(await db.isSortedSetMember(keys.itemsByStatus('published'), again.iid), false);
	assert.equal(await db.isSortedSetMember(keys.seen(feed.fid), second.hash), true, 'one record per article');
	const listed = (await items.list({ status: 'new' })).items;
	assert.deepEqual(listed.map(i => i.key), [String(again.iid)]);
	assert.equal((await feeds.get(feed.fid)).stats.deleted, 2);
	// It can be published again (the duplicate check no longer sees a topic).
	const republished = await publisher.publish(String(again.iid), ADMIN_ACTOR);
	assert.equal(republished.status, 'published');
	assert.notEqual(republished.tid, again.tid);
});

test('"Revoir les articles retirés": articles without a record come back, the others do not', async () => {
	const { feed, list } = await feedWithArticles();
	const [first, second] = list.items.map(i => ({ ...i, hash: items.parseKey(i.key).hash }));
	const done = await publisher.publish(first.key, ADMIN_ACTOR);
	await core['./src/topics'].purgeForTest([done.tid]);
	await publisher.skip(second.key, ADMIN_ACTOR); // an "ignored" record: stays decided
	assert.equal((await items.list({ status: 'new' })).total, 0);
	// Decisions of the last minutes are left alone (a record may be on its way).
	assert.equal(await items.forgetRemoved(feed.fid), 0);
	const old = Date.now() - (60 * 60 * 1000);
	await db.sortedSetAdd(keys.seen(feed.fid), old, first.hash);
	await db.sortedSetAdd(keys.seen(feed.fid), old, second.hash);
	await db.setObject(keys.claim(feed.fid, first.hash), { n: 1 });
	await db.setObject(keys.feed(feed.fid), { lastFetchAt: Date.now() - 1000 });
	await assert.rejects(feeds.reviewRemoved(feed.fid, ADMIN), /error\.fetch-too-soon/);
	assert.equal(await db.isSortedSetMember(keys.seen(feed.fid), first.hash), true, 'nothing forgotten when refused');
	await db.setObject(keys.feed(feed.fid), { lastFetchAt: 0 });

	// Another process is told to drop its copy; this one ignores its own message.
	let told = null;
	core['./src/pubsub'].bus.once('feed-publisher:feed-cache', (message) => { told = message; });
	const result = await feeds.reviewRemoved(feed.fid, ADMIN);
	assert.equal(result.forgotten, 1);
	assert.equal(result.result.status, 'ok');
	assert.equal(told.fid, feed.fid);
	assert.equal(cache.has(feed.fid, first.hash), true, 'still held here');
	const back = (await items.list({ status: 'new' })).items;
	assert.deepEqual(back.map(i => i.key), [first.key], 'the purged one is back, the ignored one is not');
	assert.equal(await db.exists(keys.claim(feed.fid, first.hash)), false);
	assert.equal(await db.isSortedSetMember(keys.seen(feed.fid), second.hash), true);
	const logged = (await require('../lib/audit').list({ type: 'feed' })).entries.find(e => e.action === 'review');
	assert.equal(logged.data.forgotten, 1);

	// Its own message changes nothing here; another process's drops the copy.
	feeds._onFeedCacheMessage({ fid: feed.fid, from: feeds._processId });
	assert.equal(cache.has(feed.fid, first.hash), true);
	feeds._onFeedCacheMessage({ fid: feed.fid, from: 'another-process' });
	assert.equal(cache.count(feed.fid), 0);
	await feeds.fetchFeed(feed.fid, { trigger: 'refill' });
	assert.equal(cache.has(feed.fid, first.hash), true, 'downloaded again in full');
});

test('publication rate: published over received, capped at 100 %', async () => {
	const { feed } = await feedWithArticles();
	await db.setObject(keys.stats(feed.fid), { received: 20, published: 13, skipped: 0, deleted: 13 });
	const decorated = await feeds.get(feed.fid);
	assert.equal(decorated.publishRate, 65);
	assert.equal(decorated.stats.deleted, 13);
	await db.setObject(keys.stats(feed.fid), { received: 2, published: 5 });
	assert.equal((await feeds.get(feed.fid)).publishRate, 100);
	await db.setObject(keys.stats(feed.fid), { received: 0 });
	assert.equal((await feeds.get(feed.fid)).publishRate, null);
});

test('automatic feeds schedule their new articles', async () => {
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: 'Auto', url: `${base}/feed`, cid: 1, mode: 'auto' }, ADMIN);
	const result = await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	assert.equal(result.scheduled, 2);
	assert.equal((await items.list({ status: 'new' })).total, 0);
	assert.equal((await items.list({ status: 'scheduled' })).total, 2);
});

test('persistent mode stores read articles, once, within the caps', async () => {
	await setup({ settings: { storageMode: 'persistent' } });
	const { feed, list } = await feedWithArticles();
	assert.equal(list.total, 2);
	assert.equal(list.items[0].key, String(list.items[0].iid), 'stored keys');
	await db.setObject(keys.feed(feed.fid), { lastFetchAt: 0, etag: '' });
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	assert.equal((await items.list({ status: 'new' })).total, 2, 'not stored twice');
	const done = await publisher.publish(list.items[0].key, ADMIN_ACTOR);
	assert.equal(done.status, 'published');
	assert.equal((await items.list({ status: 'new' })).total, 1);
});

test('search, filters and pagination', async () => {
	const { list } = await feedWithArticles();
	assert.equal((await items.list({ q: 'monde PREMIER' })).total, 1, 'all words, any case');
	assert.equal((await items.list({ q: 'deuxieme' })).total, 1, 'accents ignored');
	assert.equal((await items.list({ cid: 2 })).total, 0);
	assert.equal((await items.list({ from: Date.UTC(2026, 11, 2) })).total, 1);
	assert.equal((await items.list({ perPage: 5, page: 3 })).items.length, 0);
	assert.equal(list.items[0].feedName, 'Exemple');
});

test('templates: escaping, conditions, unknown variables', () => {
	const rendered = templates.render(templates.BUILTIN.fr, {
		title: 'A [lien](javascript:x) <b>', link: 'https://e.x/a b(c)', excerpt: '', image: '', author: '', date: 0,
	}, { source: 'Src *gras*', tags: [] });
	assert.equal(rendered.title, 'A [lien](javascript:x) <b>', 'titles are plain text, NodeBB escapes them');
	assert.ok(!rendered.content.includes('![]'), 'no image block without image');
	assert.match(rendered.content, /\[Src \\\*gras\\\*\]\(https:\/\/e\.x\/a%20b%28c%29\)/);
	const custom = templates.render({ ...templates.BUILTIN.en, body: '{title} {oops} {if author}by {author}{end}' }, { title: 'T [x]', author: 'Bob' }, { source: 's' });
	assert.equal(custom.content, 'T \\[x\\] {oops} by Bob');
	assert.deepEqual(custom.unknown, ['{oops}']);
	// Only the template is looked at: words between braces in an article are its own.
	const typo = templates.render({ ...templates.BUILTIN.fr, body: '{si oups}x{fin} {texte}' }, { title: 'T', text: 'a {si code} b {fin}' }, { source: 's' });
	assert.deepEqual(typo.unknown.sort(), ['{fin}', '{si oups}']);
	assert.equal(typo.content, '{si oups}x{fin} a {si code} b {fin}');
});

test('custom templates are stored, used by feeds and removed cleanly', async () => {
	const tpl = await templates.create({ name: 'Court', lang: 'fr', title: '[Veille] {titre}', body: '{lien}', sourceBlock: '' }, ADMIN);
	const { list } = await feedWithArticles({ templateId: tpl.id });
	const done = await publisher.publish(list.items[0].key, ADMIN_ACTOR);
	const topic = core['./src/topics'].created.get(done.tid);
	assert.match(topic.title, /^\[Veille\] /);
	assert.equal(topic.content, 'https://news.example.com/a1');
	await assert.rejects(templates.update('fr', { name: 'x', title: 'y' }, ADMIN), err => err.message.includes('template-builtin'));
	assert.deepEqual((await templates.usage())[tpl.id].map(f => f.name), ['Exemple']);
	const removed = await templates.remove(tpl.id, ADMIN);
	assert.deepEqual(removed.feeds, ['Exemple'], 'the confirmation can name them');
	assert.equal(await templates.get(tpl.id), null);
	const feedAfter = await db.getObject(keys.feed(list.items[0].fid));
	assert.equal(feedAfter.templateId, '', 'the feed goes back to the default template');
});

test('deleting a feed removes its records; erase all leaves zero keys', async () => {
	const { feed, list } = await feedWithArticles();
	await publisher.publish(list.items[0].key, MOD_ACTOR);
	await publisher.compose(list.items[1].key, ADMIN_ACTOR);
	await templates.create({ name: 'T', lang: 'en', title: '{title}', body: '{excerpt}', sourceBlock: '' }, ADMIN);
	assert.ok(ownKeys().some(k => k.startsWith('feed-publisher:daily:')));
	assert.ok(ownKeys().some(k => k.startsWith('feed-publisher:compose-draft:')));
	assert.ok(ownKeys().some(k => k.startsWith('feed-publisher:content:')));
	await feeds.remove(feed.fid, ADMIN);
	assert.equal(ownKeys().filter(k => k.startsWith('feed-publisher:item:')).length, 0);
	const result = await lifecycle.wipe({ uid: ADMIN, ip: '127.0.0.1' });
	assert.equal(result.remainingKeys, 0);
	assert.deepEqual(ownKeys(), []);
});
