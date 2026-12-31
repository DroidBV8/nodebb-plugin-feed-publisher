'use strict';

/*
 * test/images.test.js
 * Rôle : vérifie l'image principale d'un article (0.4.0) sans réseau
 * extérieur : un serveur local sert de vraies en-têtes d'images.
 * Vérification : image correcte, pixel espion, icône trop petite, page HTML,
 * SVG, image introuvable, poids annoncé trop lourd, anti-hotlink (refus et
 * image de remplacement selon le Referer), adresse http, réseau interne,
 * cache mémoire (pas de second téléchargement, sauf « Vérifier »).
 * Publication : question avant de publier sans image, choix « sans image »
 * gardé sur la fiche, image vérifiée dans le post, aperçu, publications
 * sans personne (sans image, garder en échec, image de secours), image de
 * secours refusée à l'enregistrement du flux, mode « aucune ».
 */

const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const settings = require('../lib/settings');
const state = require('../lib/state');
const cache = require('../lib/cache');
const fetcher = require('../lib/fetcher');
const feeds = require('../lib/feeds');
const items = require('../lib/items');
const bots = require('../lib/bots');
const publisher = require('../lib/publisher');
const lifecycle = require('../lib/lifecycle');
const keys = require('../lib/keys');
const content = require('../lib/content');
const images = require('../lib/images');

const ADMIN = 1;
const BOT = 5;
const ADMIN_ACTOR = { uid: ADMIN, level: 'admin' };
const FORUM = 'https://forum.example';

/** PNG of the given size: signature, IHDR and a little filler (only the header is read). */
function png(width, height, filler = 0) {
	const chunk = (type, data) => {
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(zlib.crc32(body) >>> 0);
		return Buffer.concat([length, body, crc]);
	};
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', Buffer.alloc(filler, filler % 251)),
		chunk('IEND', Buffer.alloc(0)),
	]);
}

function gif(width, height) {
	const out = Buffer.alloc(32);
	out.write('GIF89a', 0, 'latin1');
	out.writeUInt16LE(width, 6);
	out.writeUInt16LE(height, 8);
	return out;
}

const IMAGES = {
	'/ok.png': png(400, 300, 2000),
	'/spare.png': png(640, 480, 1000),
	'/placeholder.png': png(400, 300, 1500),
	'/pixel.gif': gif(1, 1),
	'/icon.png': png(50, 50),
};

const hits = new Map();
let server;
let base;
let core;
let db;

function feedXml(imagePath) {
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
<title>Images</title><link>${base}/</link>
<item><title>Article avec image</title><link>${base}/article/1</link><guid>img-1</guid>
<pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate><description>Texte de l'article avec une image.</description>
<media:content url="${base}${imagePath}" medium="image"/></item>
</channel></rss>`;
}

const PARAGRAPHS = Array.from({ length: 12 }, (_, i) => `<p>Paragraphe ${i} de l'article, ${'avec du vrai texte '.repeat(10).trim()}.</p>`).join('');

/** Like blog.example: the feed's image is a .png, the page starts with the same image in .jpg and a cropped .webp. */
function blogPage() {
	return `<!doctype html><html><head><title>Exemple</title><meta property="og:image" content="${base}/img/n/n-1.jpg"></head><body>
<header><a href="/">Le Blog</a></header><main><article><h1>Un exemple de titre</h1>
<img src="/img/n/n-1.jpg" alt="">
<figure><img src="/img/n/n-1-800x450.webp" alt=""><figcaption>Légende de l'image</figcaption></figure>
${PARAGRAPHS}<p><img src="/img/n/n-2.jpg" alt="Capture"></p><p>Fin de l'article, ${'texte '.repeat(20)}.</p>
</article></main><footer>Pied</footer></body></html>`;
}

/** Like many sites: no image in the feed, the lead image above the title (outside the article), og:image. */
function plainPage() {
	return `<!doctype html><html><head><title>Logiciel</title>
<meta property="og:image" content="/img/plain/photo-principale.jpg"><meta name="twitter:image" content="${base}/img/plain/other.jpg"></head><body>
<nav><a href="/">Le Site</a></nav><div class="featured"><img src="/img/plain/photo-principale.jpg" alt=""></div>
<main><article><h1>Un logiciel à mettre à jour</h1>${PARAGRAPHS}
<p><img src="/img/plain/capture.jpg" alt=""></p><p>Suite de l'article, ${'texte '.repeat(20)}.</p>
</article></main><aside>Calendrier</aside></body></html>`;
}

function siteFeed(site) {
	const media = site === 'blog' ? `<media:content url="${base}/img/n/n-1.png" medium="image"/>` : '';
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
<title>${site}</title><link>${base}/</link>
<item><title>Article ${site}</title><link>${base}/page/${site}</link><guid>${site}-1</guid>
<pubDate>Wed, 02 Dec 2026 10:00:00 GMT</pubDate><description>Résumé court.</description>${media}</item>
</channel></rss>`;
}

before(async () => {
	server = http.createServer((req, res) => {
		const url = req.url.split('?')[0];
		hits.set(url, (hits.get(url) || 0) + 1);
		const withReferer = !!req.headers.referer;
		if (url.startsWith('/img/')) {
			// Any image of the simulated sites (lead images, variants).
			res.writeHead(200, { 'content-type': 'image/png' });
			return res.end(IMAGES['/ok.png']);
		}
		if (url === '/feedx/blog' || url === '/feedx/plain') {
			res.writeHead(200, { 'content-type': 'application/rss+xml' });
			return res.end(siteFeed(url.slice('/feedx/'.length)));
		}
		if (url === '/page/blog') {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			return res.end(blogPage());
		}
		if (url === '/page/plain') {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
			return res.end(plainPage());
		}
		if (url.startsWith('/feed/')) {
			res.writeHead(200, { 'content-type': 'application/rss+xml' });
			return res.end(feedXml(url.slice('/feed'.length)));
		}
		if (url === '/challenge.png') {
			res.writeHead(403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' });
			return res.end('<html></html>');
		}
		if (url === '/hotlink.png') {
			if (withReferer) {
				res.writeHead(403, { 'content-type': 'text/plain' });
				return res.end('no hotlinking');
			}
			res.writeHead(200, { 'content-type': 'image/png' });
			return res.end(IMAGES['/ok.png']);
		}
		if (url === '/swap.png') {
			res.writeHead(200, { 'content-type': 'image/png' });
			return res.end(withReferer ? IMAGES['/placeholder.png'] : IMAGES['/ok.png']);
		}
		if (url === '/big.png') {
			const head = IMAGES['/ok.png'];
			res.writeHead(200, { 'content-type': 'image/png', 'content-length': String(8 * 1024 * 1024) });
			// Announced 8 MB; the reader stops after its first bytes and hangs up.
			res.on('error', () => {});
			res.write(Buffer.concat([head, Buffer.alloc(300 * 1024)]));
			return undefined;
		}
		if (url === '/page.html') {
			res.writeHead(200, { 'content-type': 'text/html' });
			return res.end('<!doctype html><html><body>Pas une image</body></html>');
		}
		if (url === '/logo.svg') {
			res.writeHead(200, { 'content-type': 'image/svg+xml' });
			return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"></svg>');
		}
		if (IMAGES[url]) {
			// Some sites send a generic type: the bytes decide.
			res.writeHead(200, { 'content-type': url === '/spare.png' ? 'application/octet-stream' : 'image/png' });
			return res.end(IMAGES[url]);
		}
		res.writeHead(404, { 'content-type': 'text/plain' });
		return res.end('not found');
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${server.address().port}`;
	fetcher._allowAddressesForTests(['127.0.0.1']);
});

after(() => {
	fetcher._allowAddressesForTests(null);
	images._allowHttpForTests(false);
	server.close();
});

async function setup(conf = {}) {
	core = createFakeCore({
		admins: [ADMIN],
		usernames: { botty: BOT, boss: ADMIN },
		nconf: { runJobs: false, url: FORUM },
	});
	nodebb.setOverrides(core);
	db = core['./src/database'];
	const hooks = core['./src/plugins'].hooks;
	hooks.register('filter:user.posts.isReady', publisher.onIsReady);
	hooks.register('filter:post.shouldQueue', publisher.onShouldQueue);
	hooks.register('filter:topic.post', publisher.onTopicPost);
	hooks.register('action:topic.post', publisher.onTopicPosted);
	state._reset();
	settings.invalidate();
	cache.clear();
	images.clear();
	items._refilled.clear();
	await lifecycle.start();
	content.clear();
	hits.clear();
	images._allowHttpForTests(true);
	await settings.save({
		...(await settings.get()), allowedPorts: '1-65535', maxArticleAgeDays: 365, defaultContentMode: 'feed', duplicateCheck: false, ...conf,
	});
}

beforeEach(() => setup());
afterEach(() => lifecycle.stop());

/** A feed whose only article has the given image. */
async function articleWith(imagePath, extra = {}) {
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: 'Images', url: `${base}/feed${imagePath}`, cid: 1, botUsername: 'botty', ...extra }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const list = await items.list({ status: 'new' });
	assert.equal(list.total, 1);
	return { feed, item: list.items[0] };
}

/* ---------- check ---------- */

test('check: real image, spy pixel, icon, page, svg, missing, too heavy', async () => {
	const ok = await images.check(`${base}/ok.png`);
	assert.deepEqual(ok, { state: 'ok', width: 400, height: 300, format: 'png' });
	assert.equal((await images.check(`${base}/spare.png`)).state, 'ok', 'generic content type: the bytes decide');
	assert.equal((await images.check(`${base}/pixel.gif`)).state, 'too-small');
	assert.equal((await images.check(`${base}/icon.png`)).state, 'too-small');
	assert.equal((await images.check(`${base}/page.html`)).state, 'not-image');
	assert.equal((await images.check(`${base}/logo.svg`)).state, 'not-image');
	assert.equal((await images.check(`${base}/nothing.png`)).state, 'not-found');
	assert.equal((await images.check(`${base}/big.png`)).state, 'too-large');
	assert.equal((await images.check('')).state, 'none');
});

test('check: hotlink protection (refused, or a replacement picture) with the forum as Referer', async () => {
	assert.equal((await images.check(`${base}/hotlink.png`)).state, 'blocked');
	assert.equal((await images.check(`${base}/challenge.png`)).state, 'blocked', 'bot check of the site');
	assert.equal((await images.check(`${base}/swap.png`)).state, 'blocked');
	assert.equal(hits.get('/hotlink.png'), 2, 'one plain read, one with the Referer');
});

test('check: http refused, internal network refused, results kept one hour in memory', async () => {
	images._allowHttpForTests(false);
	assert.equal((await images.check(`${base}/ok.png`)).state, 'insecure', 'http address: never downloaded');
	assert.equal(hits.get('/ok.png'), undefined);
	images._allowHttpForTests(true);
	assert.equal((await images.check('https://10.0.0.1/a.png')).state, 'error', 'internal address refused by the fetcher');

	await images.check(`${base}/ok.png`);
	await images.check(`${base}/ok.png`);
	assert.equal(hits.get('/ok.png'), 2, 'second check answered from memory');
	assert.equal(images.peek(`${base}/ok.png`).state, 'ok');
	await images.check(`${base}/ok.png`, { force: true });
	assert.equal(hits.get('/ok.png'), 4, '"Vérifier" downloads again');
	// Same address checked twice at once: one download.
	images.clear();
	hits.clear();
	await Promise.all([images.check(`${base}/ok.png`), images.check(`${base}/ok.png`)]);
	assert.equal(hits.get('/ok.png'), 2);
	assert.ok(![...db.store.keys()].some(k => k.startsWith('feed-publisher:') && !/^feed-publisher:(schema|state|counters|audit)$/.test(k)), 'checks write nothing in the database');
});

test('check: the cache keeps the configured number of addresses', async () => {
	await setup({ imageCheckCacheSize: 100 });
	for (let i = 0; i < 105; i += 1) {
		await images.check(`${base}/nothing-${i}.png`);
	}
	assert.equal(images.peek(`${base}/nothing-0.png`), null, 'oldest result dropped');
	assert.equal(images.peek(`${base}/nothing-104.png`).state, 'not-found');
});

/* ---------- publication ---------- */

test('a person is asked before publishing without image; the choice stays on the record', async () => {
	const { item } = await articleWith('/hotlink.png');
	const asked = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.deepEqual(asked.imageProblem, { state: 'blocked', url: `${base}/hotlink.png`, canHost: false, canRemote: false });
	assert.equal(asked.iid, 0, 'nothing decided');
	assert.equal((await items.list({ status: 'new' })).total, 1);
	assert.equal(core['./src/topics'].created.size, 0);

	const done = await publisher.publish(item.key, ADMIN_ACTOR, { imageChoice: 'none' });
	assert.equal(done.status, 'published');
	const topic = core['./src/topics'].created.get(done.tid);
	assert.doesNotMatch(topic.content, /hotlink\.png/, 'no image, and the copy in the text removed too');
	assert.equal((await items.getStored(done.iid)).imageChoice, 'none');
});

test('a checked image is published; preview and card show what is known', async () => {
	const { item } = await articleWith('/ok.png');
	assert.equal(item.imageMode, 'remote');
	assert.equal(item.imageCheck, null, 'listing the queue downloads nothing');
	assert.equal(hits.get('/ok.png'), undefined);

	const preview = await publisher.preview(item.key, ADMIN_ACTOR);
	assert.deepEqual(preview.image, { state: 'ok', mode: 'remote', fromPage: false, host: false, insteadOfHosting: '' });
	assert.match(preview.content, new RegExp(`!\\[\\]\\(${base.replace(/[.:/]/g, '\\$&')}/ok\\.png\\)`));
	const listed = (await items.list({ status: 'new' })).items[0];
	assert.equal(listed.imageCheck.state, 'ok');

	const checked = await publisher.checkImage(item.key);
	assert.equal(checked.image.state, 'ok');
	assert.equal(checked.image.width, 400);

	const done = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.equal(done.status, 'published');
	assert.match(core['./src/topics'].created.get(done.tid).content, /\/ok\.png\)/);
});

test('preview of a failing image: the post without it, the reason given', async () => {
	const { item } = await articleWith('/pixel.gif');
	const preview = await publisher.preview(item.key, ADMIN_ACTOR);
	assert.deepEqual(preview.image, { state: 'too-small', mode: 'remote', fromPage: false, host: false, insteadOfHosting: '' });
	assert.doesNotMatch(preview.content, /pixel\.gif/);
});

test('scheduling one card asks too; bulk actions do not (the setting applies at publication)', async () => {
	const { item } = await articleWith('/hotlink.png');
	const asked = await publisher.schedule(item.key, Date.now() + 3600000, ADMIN_ACTOR, {}, { ask: true });
	assert.equal(asked.imageProblem.state, 'blocked');
	assert.equal((await items.counts()).scheduled, 0);
	const result = await publisher.bulk({ action: 'publish', keys: [item.key] }, ADMIN_ACTOR);
	assert.equal(result.done, 1);
	assert.equal((await items.counts()).scheduled, 1);
});

async function dueWith(imagePath, conf, extra = {}) {
	await setup(conf);
	const { feed, item } = await articleWith(imagePath, extra);
	await publisher.bulk({ action: 'publish', keys: [item.key] }, ADMIN_ACTOR);
	const [scheduled] = (await items.list({ status: 'scheduled' })).items;
	await db.sortedSetAdd(keys.itemsDue(), Date.now() - 1000, scheduled.iid);
	await publisher.runDue();
	return { feed, after: await items.getStored(scheduled.iid) };
}

test('nobody there: "publish without image" (default)', async () => {
	const { after: done } = await dueWith('/hotlink.png', {});
	assert.equal(done.status, 'published');
	assert.doesNotMatch(core['./src/topics'].created.get(done.tid).content, /hotlink\.png/);
});

test('nobody there: "do not publish" keeps the article in "En échec" with the reason', async () => {
	const { after: failed } = await dueWith('/hotlink.png', { imageFailureMode: 'hold' });
	assert.equal(failed.status, 'failed');
	assert.match(failed.error, /error\.image-hold-blocked/);
	assert.equal(core['./src/topics'].created.size, 0);
});

test('nobody there: the feed fallback image, checked when the feed is saved', async () => {
	await assert.rejects(
		feeds.create({ name: 'X', url: `${base}/feed/ok.png`, fallbackImage: `${base}/pixel.gif` }, ADMIN),
		err => err.message.includes('error.invalid-feed') && err.message.includes('fallbackImage'),
	);
	const { after: done } = await dueWith('/hotlink.png', { imageFailureMode: 'fallback' }, { fallbackImage: `${base}/spare.png` });
	assert.equal(done.status, 'published');
	const posted = core['./src/topics'].created.get(done.tid).content;
	assert.match(posted, /\/spare\.png\)/);
	assert.doesNotMatch(posted, /hotlink\.png/);
});

test('image mode "none" (feed or settings): nothing downloaded, nothing shown', async () => {
	const { item } = await articleWith('/ok.png', { imageMode: 'none' });
	assert.equal(item.imageMode, 'none');
	const done = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.equal(done.status, 'published');
	assert.doesNotMatch(core['./src/topics'].created.get(done.tid).content, /ok\.png/);
	assert.equal(hits.get('/ok.png'), undefined);
});

test('a text written in the editor loses the article image when it is not shown', async () => {
	const { item } = await articleWith('/hotlink.png');
	const body = `![](${base}/hotlink.png)\n\nMon texte à moi.\n\n![autre](${base}/ok.png)`;
	const done = await publisher.publish(item.key, ADMIN_ACTOR, { imageChoice: 'none', customBody: body });
	assert.equal(done.status, 'published');
	const posted = core['./src/topics'].created.get(done.tid).content;
	assert.doesNotMatch(posted, /hotlink\.png/);
	assert.match(posted, /^Mon texte à moi\./);
	assert.match(posted, /!\[autre\]\(.*\/ok\.png\)/, 'other images written by hand stay');
});

/* ---------- lead image of the page (0.4.1) ---------- */

async function siteArticle(site, conf = {}, extra = {}) {
	await setup({ defaultContentMode: 'auto', ...conf });
	await bots.add('botty', 'publish', ADMIN);
	const feed = await feeds.create({ name: site, url: `${base}/feedx/${site}`, cid: 1, botUsername: 'botty', ...extra }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	return (await items.list({ status: 'new' })).items[0];
}

test('blog.example case: the lead image is shown once, its copies in the page text go, other images stay', async () => {
	const item = await siteArticle('blog');
	const preview = await publisher.preview(item.key, ADMIN_ACTOR);
	assert.equal(preview.contentSource, 'page');
	assert.equal(preview.image.fromPage, false, 'the feed has an image');
	const leads = preview.content.match(/\/img\/n\/n-1[^)]*\)/g) || [];
	assert.deepEqual(leads, [`/img/n/n-1.png)`], 'one lead image: the template one');
	assert.match(preview.content, /Légende de l'image/, 'the caption stays');
	assert.match(preview.content, /\/img\/n\/n-2\.jpg\)/, 'another image of the article stays');
	const done = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.equal((core['./src/topics'].created.get(done.tid).content.match(/n-1/g) || []).length, 1);
});

test('no image in the feed, the page og:image becomes the lead image', async () => {
	const item = await siteArticle('plain');
	assert.equal(item.image, '');
	const preview = await publisher.preview(item.key, ADMIN_ACTOR);
	assert.deepEqual(preview.image, { state: 'ok', mode: 'remote', fromPage: true, host: false, insteadOfHosting: '' });
	assert.ok(preview.content.startsWith(`![](${base}/img/plain/photo-principale.jpg)`), preview.content.slice(0, 120));
	assert.match(preview.content, /capture\.jpg/, 'the image inside the article stays');
	assert.equal(hits.get('/page/plain'), 1, 'one page download for text and image');

	const done = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.equal(done.status, 'published');
	const posted = core['./src/topics'].created.get(done.tid).content;
	assert.equal((posted.match(/photo-principale\.jpg/g) || []).length, 1);
	assert.equal(hits.get('/page/plain'), 1, 'publication reuses the page read for the preview');
});

test('page image: kept with the decided article for another process; never read when the page is not', async () => {
	const item = await siteArticle('plain');
	await publisher.bulk({ action: 'publish', keys: [item.key] }, ADMIN_ACTOR);
	const [scheduled] = (await items.list({ status: 'scheduled' })).items;
	// First publication attempt reads the page and stores its text and image...
	await publisher.preview(String(scheduled.iid), ADMIN_ACTOR);
	assert.equal((await content.load(scheduled.iid)).image, `${base}/img/plain/photo-principale.jpg`);
	// ...another process (empty memory) publishes without reading the page again.
	content.clear();
	hits.clear();
	await db.sortedSetAdd(keys.itemsDue(), Date.now() - 1000, scheduled.iid);
	await publisher.runDue();
	const done = await items.getStored(scheduled.iid);
	assert.equal(done.status, 'published');
	assert.match(core['./src/topics'].created.get(done.tid).content, /^!\[\]\(.*photo-principale\.jpg\)/);
	assert.equal(hits.get('/page/plain'), undefined);

	// Feed text only: the page is never downloaded, so no page image.
	const other = await siteArticle('plain', { defaultContentMode: 'feed' });
	hits.clear();
	const preview = await publisher.preview(other.key, ADMIN_ACTOR).catch(err => err);
	assert.ok(!(preview instanceof Error) || /content-unavailable/.test(preview.message));
	assert.equal(hits.get('/page/plain'), undefined);
});

test('same image whatever its variant; other images and texts untouched; safe to run twice', () => {
	const sanitize = require('../lib/sanitize');
	const key = sanitize.imageKey('https://blog.example/a/a-1.png');
	['https://www.blog.example/a/a-1.jpg', 'https://blog.example/a/a-1-1024x570.webp?w=800#x', 'https://blog.example/a/A-1@2x.PNG',
		'https://i0.wp.com/blog.example/a/a-1-scaled.jpg'].forEach(url => assert.equal(sanitize.imageKey(url), key, url));
	['https://blog.example/a/a-2.png', 'https://other.info/a/a-1.png', 'javascript:alert(1)', ''].forEach(url => assert.notEqual(sanitize.imageKey(url), key, url));
	const md = '# Titre\n\n[![](https://blog.example/a/a-1.jpg)](https://blog.example/a/a-1.jpg)\n\n![](https://blog.example/a/a-1-800x450.webp)\nLégende\n\nTexte.\n\n![](https://blog.example/a/a-2.jpg)';
	const once = sanitize.dropLeadImage(md, 'https://blog.example/a/a-1.png');
	assert.equal(once, '# Titre\n\nLégende\n\nTexte.\n\n![](https://blog.example/a/a-2.jpg)');
	assert.equal(sanitize.dropLeadImage(once, 'https://blog.example/a/a-1.png'), once);
	assert.equal(sanitize.dropLeadImage('Texte sans image.', 'https://blog.example/a/a-1.png'), 'Texte sans image.');
});

test('long addresses: Hugo resized copy at the top goes; variants named after the lead only at the top', () => {
	const sanitize = require('../lib/sanitize');
	const dir = 'https://blog.example/un-exemple-de-titre-assez-long-pour-une-adresse/un-exemple-de-titre-assez-long-pour-une-adresse';
	const lead = `${dir}-1.png`;
	const md = `![Image illustrant l'article : Un exemple de titre](${dir}-1_hu_dba5a8d2078dbcd9.webp)\n\nLégende de l'image\n\nCe qu'il faut retenir.\n\n![](${dir}-2_hu_0123456789abcdef.webp)`;
	assert.equal(sanitize.dropLeadImage(md, lead), `Légende de l'image\n\nCe qu'il faut retenir.\n\n![](${dir}-2_hu_0123456789abcdef.webp)`);
	// Older Hugo names carry the hash, the size and the options.
	assert.equal(sanitize.imageKey('https://site.org/i/photo_hu5f2c3e1a2b3c4d5e6f_123456_800x0_resize_q75_box.jpg'), 'site.org/i/photo');
	// At the top: a variant named after the lead goes ("-thumb", "_large"), "-10" stays.
	const top = '![](https://a.fr/p/photo-1-thumb.jpg)\n\n![](https://a.fr/p/photo-10.jpg)\n\nTexte.';
	assert.equal(sanitize.dropLeadImage(top, 'https://a.fr/p/photo-1.jpg'), '![](https://a.fr/p/photo-10.jpg)\n\nTexte.');
	// Further down: only the exact same image (variants of the lead stay there).
	const lower = 'Texte.\n\n![](https://a.fr/p/photo-1_large.jpg)';
	assert.equal(sanitize.dropLeadImage(lower, 'https://a.fr/p/photo-1.jpg'), lower);
});

/* ---------- image of the page on the card (0.4.4) ---------- */

test('card of a feed without images: the list reads no page, the card asks for it once', async () => {
	const item = await siteArticle('plain');
	assert.deepEqual([item.image, item.imageWanted], ['', true]);
	assert.equal(hits.get('/page/plain'), undefined, 'listing the queue reads no page');

	const found = await publisher.cardImage(item.key);
	assert.equal(found.image, `${base}/img/plain/photo-principale.jpg`);
	assert.equal(hits.get('/img/plain/photo-principale.jpg'), undefined, 'the server does not download the picture');
	const listed = (await items.list({ status: 'new' })).items[0];
	assert.deepEqual([listed.image, listed.imageWanted], [found.image, false]);

	assert.equal((await publisher.checkImage(item.key)).image.state, 'ok', '"Vérifier" works on the page image');
	assert.equal((await items.list({ status: 'new' })).items[0].imageCheck.state, 'ok');
	await publisher.preview(item.key, ADMIN_ACTOR);
	assert.equal(hits.get('/page/plain'), 1, 'one page read for the card, the check and the preview');
	assert.equal((await core['./src/database'].scan({ match: 'feed-publisher:content:*' })).length, 0, 'nothing stored');
});

test('page image: never asked for when the page is not used (mode, template, no image, pause)', async () => {
	const item = await siteArticle('plain');
	const wanted = async () => (await items.list({ status: 'new' })).items[0].imageWanted;
	const change = async changes => settings.save({ ...(await settings.get()), ...changes });
	const before = await settings.get();
	await change({ defaultContentMode: 'excerpt' });
	assert.ok(!(await wanted()));
	await change({ defaultContentMode: before.defaultContentMode, defaultImageMode: 'none' });
	assert.ok(!(await wanted()));
	assert.equal((await publisher.cardImage(item.key)).image, '');
	await change({ defaultImageMode: 'remote' });
	await state.set({ paused: true });
	assert.ok(!(await wanted()));
	assert.equal((await publisher.cardImage(item.key)).image, '');
	await state.set({ paused: false });
	assert.equal(hits.get('/page/plain'), undefined);
});

test('page image: a page that cannot be read is not read again at every list; bounded memory', async () => {
	const conf = await settings.get();
	const feed = { contentMode: 'auto' };
	const article = { image: '', link: `${base}/nowhere`, iid: 0 };
	assert.equal(content.knownPageImage(article.link), null);
	assert.equal(await content.pageImage(article, feed, conf), '');
	assert.equal(content.knownPageImage(article.link), '');
	for (let i = 0; i <= content._PAGE_IMAGES_MAX; i += 1) {
		content._rememberPageImage(`https://site.example/${i}`, 'x', 1000);
	}
	assert.equal(content.knownPageImage('https://site.example/0'), null);
	assert.equal(content.knownPageImage(`https://site.example/${content._PAGE_IMAGES_MAX}`), 'x');
	content._rememberPageImage('https://site.example/old', 'x', -1);
	assert.equal(content.knownPageImage('https://site.example/old'), null, 'expired');
	content.clear();
	assert.equal(content.knownPageImage('https://site.example/5'), null);
});
