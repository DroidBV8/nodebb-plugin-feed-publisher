'use strict';

/*
 * test/hosting.test.js
 * Rôle : vérifie l'hébergement des images (0.4.3) avec le vrai sharp,
 * un vrai dossier temporaire et un serveur d'images local.
 * Fichier : WebP, largeur, EXIF, GIF animé, fausse image, bombe de pixels,
 * limite du forum, extension refusée, quota (aussi en parallèle), disque
 * plein, aucun fichier temporaire oublié.
 * Publication : anti-hotlink contourné par le téléchargement du serveur,
 * bouton « Héberger », http, échec du sujet, modération (acceptée, refusée),
 * composer, texte de l'éditeur, publications sans personne, aperçu et mode
 * test sans fichier, purge, contrôle quotidien, « Tout effacer ».
 */

const { test, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');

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
const housekeeping = require('../lib/housekeeping');
const keys = require('../lib/keys');
const content = require('../lib/content');
const images = require('../lib/images');
const hosting = require('../lib/hosting');
const disk = require('../lib/disk');

const ADMIN = 1;
const BOT = 5;
const ADMIN_ACTOR = { uid: ADMIN, level: 'admin' };
const SYSTEM = { uid: 0, level: 'system' };
const HOSTED = /!\[\]\((\/assets\/uploads\/files\/(\d{13}-fp-[0-9a-f]{12})\.webp)\)/;

const files = {};
const referers = [];
let server;
let base;
let core;
let db;
let folder;

function feedXml(image) {
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel>
<title>Images</title><link>${base}/</link>
<item><title>Article ${image.slice(1)}</title><link>${base}/article${image}</link><guid>${image}</guid>
<pubDate>${new Date(Date.now() - 3600000).toUTCString()}</pubDate><description>Texte de l'article avec une image.</description>
<media:content url="${base}${image}" medium="image"/></item></channel></rss>`;
}

before(async () => {
	const pixels = (width, height, channels = 3) => ({ create: { width, height, channels, background: '#3366cc' } });
	// Orientation 6: a 2000 x 1000 file shown as 1000 x 2000.
	files['/photo.jpg'] = await sharp(pixels(2000, 1000)).withExif({ IFD0: { Make: 'SECRETCAM' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
	assert.equal((await sharp(files['/photo.jpg']).metadata()).orientation, 6);
	assert.ok(files['/photo.jpg'].includes('SECRETCAM'));
	files['/wide.png'] = await sharp(pixels(3000, 600)).png().toBuffer();
	files['/small.png'] = await sharp(pixels(400, 300)).png().toBuffer();
	files['/hotlink.png'] = files['/small.png'];
	files['/bomb.png'] = await sharp(pixels(9000, 9000)).png().toBuffer();
	files['/tiny.png'] = await sharp(pixels(20, 20)).png().toBuffer();
	files['/page.jpg'] = Buffer.from('<!doctype html><html><body>no</body></html>');
	files['/cut.png'] = files['/wide.png'].subarray(0, 400);
	files['/logo.svg'] = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"/>');
	const noise = Buffer.from(Array.from({ length: 600 * 600 * 3 }, (_, i) => (i * 7919 * ((i % 13) + 1)) % 256));
	files['/noise.png'] = await sharp(noise, { raw: { width: 600, height: 600, channels: 3 } }).png().toBuffer();
	const frame = color => sharp({ create: { width: 300, height: 200, channels: 3, background: color } }).raw().toBuffer();
	files['/anim.gif'] = await sharp(Buffer.concat([await frame('#ff0000'), await frame('#0000ff')]), {
		raw: { width: 300, height: 400, channels: 3, pageHeight: 200 },
	}).gif({ delay: [100, 100], loop: 0 }).toBuffer();

	server = http.createServer((req, res) => {
		const url = req.url.split('?')[0];
		if (url.startsWith('/feed/')) {
			res.writeHead(200, { 'content-type': 'application/rss+xml' });
			return res.end(feedXml(url.slice('/feed'.length)));
		}
		if (url.startsWith('/plain/')) {
			const name = url.slice('/plain/'.length);
			res.writeHead(200, { 'content-type': 'application/rss+xml' });
			return res.end(`<?xml version="1.0"?><rss version="2.0"><channel><title>${name}</title><link>${base}/</link><item><title>Page ${name}</title>
<link>${base}/page/${name}</link><guid>${name}</guid><pubDate>${new Date(Date.now() - 3600000).toUTCString()}</pubDate><description>Court.</description></item></channel></rss>`);
		}
		if (url.startsWith('/page/')) {
			res.writeHead(200, { 'content-type': 'text/html' });
			return res.end(files[url]);
		}
		if (files[url]) {
			referers.push([url, req.headers.referer || '']);
			if (url === '/hotlink.png' && req.headers.referer) {
				res.writeHead(403);
				return res.end();
			}
			res.writeHead(200, { 'content-type': 'image/png' });
			return res.end(files[url]);
		}
		res.writeHead(404);
		return res.end();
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

async function setup(conf = {}, options = {}) {
	folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-uploads-'));
	core = createFakeCore({
		admins: [ADMIN], usernames: { botty: BOT, boss: ADMIN }, uploads: folder,
		nconf: { runJobs: false, url: 'https://forum.example', upload_path: folder, relative_path: '' },
		...options,
	});
	nodebb.setOverrides(core);
	db = core['./src/database'];
	const { hooks } = core['./src/plugins'];
	hooks.register('filter:user.posts.isReady', publisher.onIsReady);
	hooks.register('filter:post.shouldQueue', publisher.onShouldQueue);
	hooks.register('filter:topic.post', publisher.onTopicPost);
	hooks.register('action:topic.post', publisher.onTopicPosted);
	hooks.register('action:post-queue:removeFromQueue', publisher.onQueueRemoved);
	hooks.register('action:topics.purge', publisher.onTopicsPurge);
	hooks.register('action:post.edit', publisher.onPostEdit);
	hooks.register('action:posts.purge', publisher.onPostsPurge);
	state._reset();
	settings.invalidate();
	cache.clear();
	images.clear();
	items._refilled.clear();
	await lifecycle.start();
	content.clear();
	referers.length = 0;
	images._allowHttpForTests(true);
	await settings.save({
		...(await settings.get()), allowedPorts: '1-65535', defaultContentMode: 'feed', duplicateCheck: false, defaultImageMode: 'hosted', ...conf,
	});
	await bots.add('botty', 'publish', ADMIN);
}

async function restart(conf, options) {
	lifecycle.stop();
	fs.rmSync(folder, { recursive: true, force: true });
	await setup(conf, options);
}

const GB = 1024 * 1024 * 1024;
/** Free space of a 200 GB disk (20 GB kept free, alert under 30). */
const freeSpace = free => disk._readWith(async () => ({ total: 200 * GB, free: free * GB }));

beforeEach(() => {
	freeSpace(100);
	return setup();
});
after(() => disk._readWith());
afterEach(() => {
	lifecycle.stop();
	fs.rmSync(folder, { recursive: true, force: true });
});

const conf = changes => settings.get().then(now => settings.save({ ...now, ...changes }));
const onDisk = () => (fs.existsSync(path.join(folder, 'files')) ? fs.readdirSync(path.join(folder, 'files')) : []);
const counter = async () => parseInt(await db.getObjectField(keys.counters(), 'uploadBytes'), 10) || 0;
const topicOf = tid => core['./src/topics'].created.get(tid);
const tempFiles = () => fs.readdirSync(os.tmpdir()).filter(f => f.startsWith('feed-publisher-'));

/** Nothing left anywhere: disk, registry, total, temporary folder. */
async function assertNothingHosted() {
	assert.deepEqual(onDisk(), []);
	assert.deepEqual(await hosting._entries(), []);
	assert.equal(await counter(), 0);
	assert.deepEqual(tempFiles(), []);
}

async function article(image, extra = {}) {
	const feed = await feeds.create({ name: `Images ${image.slice(1)}`, url: `${base}/feed${image}`, cid: 1, botUsername: 'botty', ...extra }, ADMIN);
	await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
	const list = await items.list({ status: 'new', fid: feed.fid });
	assert.equal(list.total, 1);
	return list.items[0];
}

const refused = (url, wanted) => assert.rejects(hosting.store(`${base}${url}`, BOT), err => err instanceof hosting.HostError && err.state === wanted, `${url}: ${wanted}`);

/* ---------- file ---------- */

test('store: WebP, turned upright, resized, no EXIF; registry, owner and total', async () => {
	const { name, url, size } = await hosting.store(`${base}/photo.jpg`, BOT);
	assert.equal(url, `/assets/uploads/files/${name}.webp`);
	const file = fs.readFileSync(path.join(folder, 'files', `${name}.webp`));
	const meta = await sharp(file).metadata();
	assert.deepEqual([meta.format, meta.width, meta.height, meta.exif], ['webp', 1000, 2000, undefined]);
	assert.ok(!file.includes('SECRETCAM'));
	assert.equal(size, file.length);
	assert.equal(await counter(), file.length);
	const [[entryName, entry]] = await hosting._entries();
	assert.equal(entryName, name);
	assert.deepEqual([entry.tid, entry.uid, entry.size], [0, BOT, file.length]);
	assert.equal(core.uploads.owners.get(`/files/${name}.webp`), BOT);
	assert.deepEqual(referers, [['/photo.jpg', '']], 'one download, no Referer');
	assert.deepEqual(tempFiles(), []);

	const wide = await hosting.store(`${base}/wide.png`, BOT);
	const wideMeta = await sharp(path.join(folder, 'files', `${wide.name}.webp`)).metadata();
	assert.deepEqual([wideMeta.width, wideMeta.height], [1280, 256]);
});

test('store: an animated GIF keeps its first frame', async () => {
	const { name } = await hosting.store(`${base}/anim.gif`, BOT);
	const file = path.join(folder, 'files', `${name}.webp`);
	const meta = await sharp(file).metadata();
	assert.deepEqual([meta.width, meta.height, meta.pages || 1], [300, 200, 1]);
	const { data } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
	assert.ok(data[0] > 200 && data[2] < 60, 'the red one');
});

test('store: false images, broken file, pixel bomb, tiny, missing: refused, nothing left', async () => {
	await refused('/page.jpg', 'not-image');
	await refused('/logo.svg', 'not-image');
	await refused('/cut.png', 'not-image');
	await refused('/bomb.png', 'too-large');
	assert.equal((await images.check(`${base}/bomb.png`, { hosted: true })).state, 'too-large', 'known before the publication');
	await refused('/tiny.png', 'too-small');
	await refused('/missing.png', 'not-found');
	await assertNothingHosted();
});

test('store: source size, forum file size and forum extensions', async () => {
	core['./src/meta'].config.maximumFileSize = 1; // KB, applied to the final file
	await refused('/noise.png', 'too-heavy');
	delete core['./src/meta'].config.maximumFileSize;
	core['./src/meta'].config.allowedForTest = ['.png', '.jpg'];
	await refused('/small.png', 'host-type');
	core['./src/meta'].config.allowedForTest = ['.png', '.webp'];
	await hosting.store(`${base}/small.png`, BOT);
});

test('quota: checked before writing, also with simultaneous publications', async () => {
	await conf({ imageQuotaMb: 50 });
	const { size } = await hosting.store(`${base}/small.png`, BOT);
	// Room for exactly one more.
	await db.setObjectField(keys.counters(), 'uploadBytes', (50 * 1024 * 1024) - size);
	const results = await Promise.allSettled([1, 2, 3].map(() => hosting.store(`${base}/small.png`, BOT)));
	assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected', 'rejected']);
	assert.equal(results[1].reason.state, 'quota');
	assert.equal(onDisk().length, 2);
	assert.equal(await counter(), 50 * 1024 * 1024);
});

test('disk error: the quota is given back, no file, no entry', async () => {
	core.uploads.failForTest = true;
	await refused('/small.png', 'host-error');
	await assertNothingHosted();
});

/* ---------- publication ---------- */

test('hosted mode: the topic shows the forum copy; preview, test mode and lists write nothing', async () => {
	const item = await article('/hotlink.png');
	assert.equal(item.imageMode, 'hosted');
	const preview = await publisher.preview(item.key, ADMIN_ACTOR);
	assert.deepEqual(preview.image, { state: 'ok', mode: 'hosted', fromPage: false, host: true, insteadOfHosting: '' });
	await state.set({ testMode: true });
	await publisher.publish(item.key, ADMIN_ACTOR);
	await state.set({ testMode: false });
	await assertNothingHosted();

	const done = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.equal(done.status, 'published', done.error);
	const [, , name] = HOSTED.exec(topicOf(done.tid).content);
	assert.doesNotMatch(topicOf(done.tid).content, /\/hotlink\.png\)\n/, 'the original address is not in the image');
	assert.deepEqual(onDisk(), [`${name}.webp`]);
	const stored = await items.getStored(done.iid);
	assert.equal(stored.hostedFile, name);
	assert.equal(stored.imageNote, '');
	assert.equal((await hosting._entries())[0][1].tid, done.tid);
	assert.ok(referers.every(([, referer]) => !referer), 'the source never learns the forum address');
	const usage = await housekeeping.usage();
	assert.equal(usage.images.files, 1);
	assert.equal(usage.images.quotaMb, 0);
});

test('remote mode, image blocked by its site: "Héberger" is offered, and works', async () => {
	await conf({ defaultImageMode: 'remote' });
	const item = await article('/hotlink.png');
	const asked = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.deepEqual(asked.imageProblem, { state: 'blocked', url: `${base}/hotlink.png`, canHost: true, canRemote: false });
	await assertNothingHosted();
	assert.equal((await publisher.checkImage(item.key, { imageChoice: 'host' })).image.state, 'ok');
	const done = await publisher.publish(item.key, ADMIN_ACTOR, { imageChoice: 'host' });
	assert.match(topicOf(done.tid).content, HOSTED);
	assert.equal((await items.getStored(done.iid)).imageChoice, 'host');
});

test('an http image: refused as remote, fine when hosted', async () => {
	images._allowHttpForTests(false);
	await conf({ defaultImageMode: 'remote' });
	const item = await article('/small.png');
	const asked = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.deepEqual([asked.imageProblem.state, asked.imageProblem.canHost], ['insecure', true]);
	const done = await publisher.publish(item.key, ADMIN_ACTOR, { imageChoice: 'host' });
	assert.match(topicOf(done.tid).content, HOSTED);
});

test('full quota: the person is asked, "Héberger" is not offered', async () => {
	await conf({ imageQuotaMb: 50 });
	const item = await article('/small.png');
	await db.setObjectField(keys.counters(), 'uploadBytes', 50 * 1024 * 1024);
	const asked = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.deepEqual([asked.imageProblem.state, asked.imageProblem.canHost], ['quota', false]);
	const done = await publisher.publish(item.key, ADMIN_ACTOR, { imageChoice: 'none' });
	assert.equal(done.status, 'published');
	assert.deepEqual(onDisk(), []);
});

test('hosting fails at the last moment: a person gets the reason, nothing is published', async () => {
	const item = await article('/small.png');
	core.uploads.failForTest = true;
	const done = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.equal(done.status, 'failed');
	assert.match(done.error, /error\.image-host-host-error/);
	assert.equal(core['./src/topics'].created.size, 0);
	await assertNothingHosted();
	core.uploads.failForTest = false;
	assert.equal((await publisher.publish(String(done.iid), ADMIN_ACTOR)).status, 'published');
});

test('the topic is refused by the forum: the file goes', async () => {
	await restart({}, { deniedCids: [1] });
	const item = await article('/small.png');
	const done = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.equal(done.status, 'failed');
	assert.match(done.error, /no-privileges/);
	await assertNothingHosted();
});

test('nobody there: "host" setting for a blocked image; other settings when hosting fails', async () => {
	await conf({ defaultImageMode: 'remote', imageFailureMode: 'host' });
	const blocked = await publisher.schedule((await article('/hotlink.png')).key, 0, ADMIN_ACTOR);
	const done = await publisher.publishStored(await items.getStored(blocked.iid), SYSTEM);
	assert.match(topicOf(done.tid).content, HOSTED);

	// A hosted image that cannot be saved: published without it, and the record says why.
	core.uploads.failForTest = true;
	const second = await publisher.schedule((await article('/small.png', { imageMode: 'hosted' })).key, 0, ADMIN_ACTOR);
	const without = await publisher.publishStored(await items.getStored(second.iid), SYSTEM);
	assert.equal(without.status, 'published');
	assert.doesNotMatch(topicOf(without.tid).content, /!\[/);
	assert.equal((await items.getStored(second.iid)).imageNote, 'host-error');

	await conf({ imageFailureMode: 'hold' });
	const third = await publisher.schedule((await article('/wide.png', { imageMode: 'hosted' })).key, 0, ADMIN_ACTOR);
	const held = await publisher.publishStored(await items.getStored(third.iid), SYSTEM);
	assert.equal(held.status, 'failed');
	assert.match(held.error, /error\.image-hold-host-error/);
});

test('moderation: the file waits with the topic; accepted, it belongs to it; refused, it goes', async () => {
	await restart({}, { postQueue: true });
	const queued = await publisher.publish((await article('/small.png')).key, ADMIN_ACTOR);
	assert.equal(queued.status, 'moderation');
	assert.equal(onDisk().length, 1);
	assert.equal(await hosting.releaseUnused(0), 0, 'a file waiting for a moderator is not "unused"');
	await core['./src/api'].acceptQueued(queued.queueId);
	const accepted = await items.getStored(queued.iid);
	assert.equal(accepted.status, 'published');
	assert.equal((await hosting._entries())[0][1].tid, accepted.tid);

	const other = await publisher.publish((await article('/wide.png')).key, ADMIN_ACTOR);
	assert.equal(onDisk().length, 2);
	const realTimeout = global.setTimeout;
	const waits = [];
	global.setTimeout = (fn) => { waits.push(fn); return { unref() {} }; };
	try {
		await core['./src/api'].rejectQueued(other.queueId);
	} finally {
		global.setTimeout = realTimeout;
	}
	await waits[0]();
	assert.equal((await items.getStored(other.iid)).status, 'failed');
	assert.equal(onDisk().length, 1);

	// Refused while the plugin was off: the daily check finds it.
	const missed = await publisher.publish((await article('/anim.gif')).key, ADMIN_ACTOR);
	assert.equal(await publisher.checkQueue(), 0);
	await db.sortedSetRemove('post:queue', missed.queueId);
	assert.equal(await publisher.checkQueue(), 1);
	assert.equal((await items.getStored(missed.iid)).status, 'failed');
	assert.equal(onDisk().length, 1);
});

test('text of the editor: its image points to the hosted copy; without the image, nothing is hosted', async () => {
	const item = await article('/small.png');
	const draft = await publisher.draft(item.key, ADMIN_ACTOR);
	assert.match(draft.body, /small\.png/);
	const edited = `Mon introduction.\n\n![photo](${base}/small.png "Titre")\n\nLa suite du texte.`;
	const done = await publisher.publish(item.key, ADMIN_ACTOR, { customTitle: 'Titre à moi', customBody: edited });
	assert.match(topicOf(done.tid).content, /!\[photo\]\(\/assets\/uploads\/files\/\S+\.webp "Titre"\)/);
	assert.doesNotMatch(topicOf(done.tid).content, /small\.png/);

	const plain = await publisher.publish((await article('/wide.png')).key, ADMIN_ACTOR, { customBody: 'Un texte sans aucune image.' });
	assert.equal(plain.status, 'published');
	assert.equal(onDisk().length, 1);
});

test('composer: hosted for the person; linked when posted, removed when unused', async () => {
	const post = async (image, change) => {
		const item = await article(image);
		const opened = await publisher.compose(item.key, ADMIN_ACTOR);
		const claimed = await publisher.claimDraft(opened.url.split('=')[1], ADMIN);
		assert.match(claimed.body, HOSTED);
		const topic = await core['./src/api'].topics.create({ uid: ADMIN }, {
			cid: claimed.cid, title: claimed.title, content: change(claimed.body), tags: [], [publisher.COMPOSE_MARKER]: claimed.link,
		});
		return { topic, stored: await items.getStored(opened.iid) };
	};
	const kept = await post('/small.png', body => body);
	assert.equal(kept.stored.status, 'published');
	const [[, entry]] = await hosting._entries();
	assert.deepEqual([entry.uid, entry.tid], [ADMIN, kept.topic.tid]);

	const removed = await post('/wide.png', () => 'Texte réécrit sans image.');
	assert.equal(removed.stored.status, 'published');
	assert.equal(removed.stored.hostedFile, '');
	assert.equal(onDisk().length, 1);
});

test('image of the article page: hosted too, also in a text of the editor; asked when it is gone', async () => {
	files['/art-photo.png'] = files['/small.png'];
	const paragraphs = '<p>Un vrai paragraphe de la page de cet article, assez long.</p>'.repeat(12);
	const page = image => Buffer.from(`<!doctype html><html><head>${image}</head><body><article>${paragraphs}</article></body></html>`);
	const plain = async (name) => {
		files[`/page/${name}`] = page(`<meta property="og:image" content="${base}/art-photo.png">`);
		const feed = await feeds.create({ name, url: `${base}/plain/${name}`, cid: 1, botUsername: 'botty', contentMode: 'auto' }, ADMIN);
		await feeds.fetchFeed(feed.fid, { trigger: 'manual' });
		return (await items.list({ status: 'new', fid: feed.fid })).items[0];
	};
	await conf({ defaultImageMode: 'remote' });
	const first = await publisher.publish((await plain('un')).key, ADMIN_ACTOR, { imageChoice: 'host' });
	assert.match(topicOf(first.tid).content, HOSTED);

	const item = await plain('deux');
	const draft = await publisher.draft(item.key, ADMIN_ACTOR, { imageChoice: 'host' });
	assert.deepEqual(draft.image, { url: `${base}/art-photo.png`, host: true, fixed: false, problem: '' });
	assert.equal((await publisher.draft(item.key, ADMIN_ACTOR)).image.host, false);
	await conf({ defaultImageMode: 'hosted' });
	assert.deepEqual((await publisher.draft(item.key, ADMIN_ACTOR)).image, { url: `${base}/art-photo.png`, host: true, fixed: true, problem: '' });
	await conf({ defaultImageMode: 'none' });
	assert.equal((await publisher.draft(item.key, ADMIN_ACTOR)).image, null);
	await conf({ defaultImageMode: 'remote' });
	const edited = await publisher.publish(item.key, ADMIN_ACTOR, { imageChoice: 'host', customBody: `Introduction.\n\n${draft.body}` });
	assert.match(topicOf(edited.tid).content, HOSTED);
	assert.doesNotMatch(topicOf(edited.tid).content, /art-photo/);

	const gone = await plain('trois');
	files['/page/trois'] = page('');
	const asked = await publisher.publish(gone.key, ADMIN_ACTOR, { imageChoice: 'host' });
	assert.equal(asked.imageProblem.state, 'not-found');
	const without = await publisher.publish(gone.key, ADMIN_ACTOR, { imageChoice: 'none' });
	assert.equal(without.status, 'published');
});

/* ---------- life of the files ---------- */

test('purged topic: file, entry and total go; a file another post shows stays', async () => {
	const done = await publisher.publish((await article('/small.png')).key, ADMIN_ACTOR);
	await core['./src/topics'].purgeForTest([done.tid]);
	await assertNothingHosted();

	const second = await publisher.publish((await article('/wide.png')).key, ADMIN_ACTOR);
	const [, url] = HOSTED.exec(topicOf(second.tid).content);
	await core['./src/api'].topics.create({ uid: ADMIN }, { cid: 1, title: 'Un membre', content: `Repris : ![](${url})`, tags: [] });
	await core['./src/topics'].purgeForTest([second.tid]);
	assert.equal(onDisk().length, 1);
	assert.equal((await hosting._entries()).length, 1);
});

test('edited post: an image taken out goes at once; still shown, moved or quoted elsewhere, it stays', async () => {
	const topics = core['./src/topics'];
	const done = await publisher.publish((await article('/small.png')).key, ADMIN_ACTOR);
	const [, url] = HOSTED.exec(topicOf(done.tid).content);
	await topics.editForTest(done.tid, `Un texte ajouté.\n\n![](${url})`);
	assert.equal(onDisk().length, 1);
	const { tid } = await core['./src/api'].topics.create({ uid: ADMIN }, { cid: 1, title: 'Un membre', content: `Repris : ![](${url})`, tags: [] });
	await topics.editForTest(done.tid, 'Plus aucune image ici.');
	assert.equal(onDisk().length, 1, 'the other topic still shows it');
	await topics.editForTest(tid, 'Plus rien non plus.');
	await assertNothingHosted();

	const other = await publisher.publish((await article('/wide.png')).key, ADMIN_ACTOR);
	await topics.editForTest(other.tid, 'Image retirée.');
	await assertNothingHosted();
	assert.equal((await items.getStored(other.iid)).hostedFile, '');
	await topics.editForTest(other.tid, 'Un ![](/assets/uploads/files/1764755000000-membre.webp) et ![](/assets/uploads/files/1764755000000-fp-aaaaaaaaaaaa.webp)');
	await topics.editForTest(other.tid, 'Des noms inconnus du registre : rien ne se passe.');
});

test('expired record: topic and image stay on the forum; the purge then removes the image at once', async () => {
	const done = await publisher.publish((await article('/small.png')).key, ADMIN_ACTOR);
	await db.sortedSetAdd(keys.itemsByStatus('published'), Date.now() - (120 * 24 * 3600 * 1000), done.iid);
	const [[name, entry]] = await hosting._entries();
	await db.setObjectField(keys.uploads(), name, JSON.stringify({ ...entry, at: Date.now() - (120 * 24 * 3600 * 1000) }));
	await housekeeping.run();
	assert.equal(await items.getStored(done.iid).catch(() => null), null, 'the record is gone');
	assert.match(topicOf(done.tid).content, HOSTED);
	assert.deepEqual(onDisk(), [`${name}.webp`], 'the image stays');
	assert.equal((await hosting._entries()).length, 1);
	await core['./src/topics'].purgeForTest([done.tid]);
	await assertNothingHosted();
});

test('two removals of the same image at once: the total goes down once', async () => {
	const first = await publisher.publish((await article('/small.png')).key, ADMIN_ACTOR);
	const second = await publisher.publish((await article('/wide.png')).key, ADMIN_ACTOR);
	const kept = (await items.getStored(second.iid)).hostedFile;
	const { size } = Object.fromEntries(await hosting._entries())[kept];
	const { hostedFile } = await items.getStored(first.iid);
	core['./src/topics'].editForTest(first.tid, 'Retirée.');
	await Promise.all([hosting.release(hostedFile), hosting.release(hostedFile)]);
	assert.deepEqual(await hosting.usage(), { files: 1, bytes: size });
	await core['./src/topics'].purgeForTest([first.tid, second.tid]);
	await assertNothingHosted();
});

test('daily check: abandoned composer, file gone from the disk, wrong total', async () => {
	await hosting.store(`${base}/small.png`, ADMIN); // never posted
	await hosting.reconcile();
	assert.equal(onDisk().length, 1, 'kept one day: the composer may still be open');
	const [[name, entry]] = await hosting._entries();
	await db.setObjectField(keys.uploads(), name, JSON.stringify({ ...entry, at: Date.now() - (25 * 3600 * 1000) }));
	await hosting.reconcile();
	await assertNothingHosted();

	const done = await publisher.publish((await article('/small.png')).key, ADMIN_ACTOR);
	const { size } = (await hosting._entries())[0][1];
	await db.setObjectField(keys.counters(), 'uploadBytes', 123456);
	await hosting.reconcile();
	assert.equal(await counter(), size);
	fs.rmSync(path.join(folder, 'files', `${done.hostedFile}.webp`));
	await hosting.reconcile();
	await assertNothingHosted();
});

test('registry: a name the plugin did not make is never touched', async () => {
	fs.mkdirSync(path.join(folder, 'files'), { recursive: true });
	fs.writeFileSync(path.join(folder, 'files', 'member.webp'), 'x');
	const entry = JSON.stringify({ tid: 0, uid: 1, size: 1, at: 1 });
	await db.setObject(keys.uploads(), { member: entry, '../../config': entry });
	assert.equal(await hosting.release('member'), false);
	assert.equal(await hosting.release('../../config'), false);
	await hosting.reconcile();
	assert.deepEqual(onDisk(), ['member.webp']);
});

test('erase all: zero keys, unused files gone, images of the topics kept', async () => {
	const done = await publisher.publish((await article('/small.png')).key, ADMIN_ACTOR);
	await hosting.store(`${base}/wide.png`, ADMIN);
	assert.equal(onDisk().length, 2);
	const result = await lifecycle.wipe({ uid: ADMIN });
	assert.equal(result.remainingKeys, 0);
	assert.deepEqual(onDisk(), [`${done.hostedFile}.webp`]);
});

test('NodeBB without its upload functions: hosting is off, the rest works', async () => {
	await restart({}, { uploads: null });
	assert.ok(nodebb.getCompatibility().missingOptional.includes('hosting'));
	const item = await article('/small.png');
	const asked = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.equal(asked.imageProblem.state, 'host-off');
	assert.equal((await publisher.publish(item.key, ADMIN_ACTOR, { imageChoice: 'none' })).status, 'published');
});

/* ---------- free space of the disk (0.5.2) ---------- */

test('no quota by default: nothing is refused whatever the total', async () => {
	await db.setObjectField(keys.counters(), 'uploadBytes', 900 * GB);
	assert.ok((await hosting.store(`${base}/small.png`, BOT)).name);
});

test('disk almost full: nothing hosted, nothing removed, then it starts again by itself', async () => {
	await hosting.store(`${base}/small.png`, BOT);
	freeSpace(19.9);
	await refused('/small.png', 'disk-low');
	assert.equal(onDisk().length, 1, 'the images already there stay');
	assert.equal((await items.list({ status: 'new' })).hostingProblem, 'disk-low');
	const usage = await housekeeping.usage();
	assert.deepEqual([usage.disk.level, usage.disk.keepGb, usage.disk.banner], ['stopped', 20, 'stopped']);
	disk._readWith(async () => {
		throw new Error('EACCES');
	});
	await refused('/small.png', 'disk-unknown');
	freeSpace(20.1);
	assert.ok((await hosting.store(`${base}/small.png`, BOT)).name);
	assert.equal((await items.list({ status: 'new' })).hostingProblem, '');
});

test('disk almost full, a person publishes: remote image offered, chosen, kept', async () => {
	const item = await article('/small.png');
	freeSpace(5);
	const asked = await publisher.publish(item.key, ADMIN_ACTOR);
	assert.deepEqual(asked.imageProblem, { state: 'disk-low', url: `${base}/small.png`, canHost: false, canRemote: true });
	const preview = await publisher.preview(item.key, ADMIN_ACTOR);
	assert.deepEqual([preview.image.insteadOfHosting, preview.image.mode, preview.image.host], ['disk-low', 'remote', false]);
	const done = await publisher.publish(item.key, ADMIN_ACTOR, { imageChoice: 'remote' });
	assert.equal(done.status, 'published', done.error);
	assert.ok(topicOf(done.tid).content.includes(`![](${base}/small.png)`));
	await assertNothingHosted();
	// An image its own site refuses to the forum cannot be offered.
	const blocked = await publisher.publish((await article('/hotlink.png')).key, ADMIN_ACTOR);
	assert.deepEqual([blocked.imageProblem.state, blocked.imageProblem.canRemote], ['disk-low', false]);
});

test('disk almost full, nobody there: remote image if it shows, else the setting; never for a full quota', async () => {
	const publish = async (image) => {
		const item = await article(image);
		const planned = await items.materialize({ ...item, fid: item.fid }, { status: 'scheduled', scheduledAt: Date.now() - 1000, decidedBy: 0, decidedLevel: 'system', decidedAt: Date.now() });
		return publisher._publishStored ? publisher._publishStored(planned, SYSTEM) : planned;
	};
	freeSpace(5);
	await publish('/small.png');
	await publish('/hotlink.png');
	await publisher.runDue();
	let done = (await items.list({ status: 'published' })).items;
	const note = name => done.find(i => i.title.includes(name)).imageNote;
	assert.equal(done.length, 2);
	assert.equal(note('small'), 'remote-disk-low');
	assert.equal(note('hotlink'), 'disk-low');
	const topics = Array.from(core['./src/topics'].created.values()).map(t => t.content);
	assert.ok(topics.some(t => t.includes(`![](${base}/small.png)`)));
	assert.ok(!topics.some(t => t.includes('![](') && t.includes('/hotlink.png)\n\n')), 'the other one goes without image');
	freeSpace(100);
	await conf({ imageQuotaMb: 50 });
	await db.setObjectField(keys.counters(), 'uploadBytes', 50 * 1024 * 1024);
	await publish('/wide.png');
	await publisher.runDue();
	done = (await items.list({ status: 'published' })).items;
	assert.equal(note('wide'), 'quota', 'a full quota never falls back to the remote image');
});
