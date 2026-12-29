'use strict';

/*
 * test/reader.test.js
 * Rôle : vérifie la protection contre les pages et les flux piégés (0.5.0) :
 * contrôle d'entrée (guard.js), lecture dans un fil séparé (reader.js), arrêt
 * au bout du délai ou de la mémoire, article piégé écarté seul, le process
 * principal jamais bloqué, et fonctions Markdown en temps borné.
 */

const { test, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const guard = require('../lib/guard');
const reader = require('../lib/reader');
const sanitize = require('../lib/sanitize');

const LIMITS = { titleMaxLength: 255, excerptMaxBytes: 2048 };
const PAGE = { url: 'https://site.example/blog/post', minChars: 200, maxBytes: 1024 * 1024, maxUrlLength: 2048 };
const TEXT = `<p>${'Un texte normal, assez long, avec des virgules. '.repeat(12)}</p>`;
const page = body => `<html><head><title>t</title><meta property="og:image" content="/i.png"></head><body><article>${body}</article></body></html>`;
const entry = (i, html) => `<item><title>A${i}</title><link>https://x.example/${i}</link><guid>${i}</guid><description><![CDATA[${html}]]></description></item>`;
const rss = list => `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><link>https://x.example</link>${list.join('')}</channel></rss>`;

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-reader-'));
/** A replacement thread, to provoke failures at will. */
function threadFile(name, code) {
	const file = path.join(folder, `${name}.js`);
	fs.writeFileSync(file, `const { parentPort } = require('node:worker_threads');\n${code}\nparentPort.postMessage({ ready: true });\n`);
	return file;
}

/** Longest time the main process stayed blocked while fn ran. */
async function longestFreeze(fn) {
	let last = performance.now();
	let longest = 0;
	const timer = setInterval(() => {
		const now = performance.now();
		longest = Math.max(longest, now - last - 5);
		last = now;
	}, 5);
	try {
		await fn();
	} finally {
		clearInterval(timer);
	}
	return longest;
}

afterEach(() => reader._configure());
after(() => {
	reader.stop();
	fs.rmSync(folder, { recursive: true, force: true });
});

test('guard: ordinary HTML passes, void and unclosed tags do not add up', () => {
	assert.deepEqual(guard.check('plain text'), { depth: 0, tags: 0 });
	assert.deepEqual(guard.check('<div><p>a</p><p>b<br><img src="x"></p></div>'), { depth: 3, tags: 5 });
	assert.ok(guard.check(`<ul>${'<li>x'.repeat(5000)}</ul>`).depth < 5, 'unclosed list items are siblings');
	assert.ok(guard.check('<p>x'.repeat(5000)).depth < 5, 'unclosed paragraphs too');
	assert.equal(guard.check('<br>'.repeat(3000)).depth, 1);
});

test('guard: too deep or too many tags is refused at once', () => {
	assert.equal(guard.check('<div>'.repeat(200)).depth, 200, 'the limit itself passes');
	assert.throws(() => guard.check('<div>'.repeat(201)), err => err.code === 'too-complex' && err.detail === 'depth');
	assert.throws(() => guard.check('<i>a</i>'.repeat(50001)), err => err.code === 'too-complex' && err.detail === 'tags');
	const started = performance.now();
	assert.throws(() => guard.check('<div>'.repeat(400000)));
	assert.ok(performance.now() - started < 1000);
});

test('page: text and image are read, relative addresses resolved', async () => {
	const result = await reader.readPage(page(`${TEXT.repeat(3)}<p><a href="/rel">lien</a></p>`), PAGE);
	assert.match(result.text, /Un texte normal/);
	assert.match(result.text, /\[lien\]\(https:\/\/site\.example\/rel\)/);
	assert.equal(result.image, 'https://site.example/i.png');
	const heavy = await reader.readPage(page(TEXT.repeat(30)), { ...PAGE, maxBytes: 1000 });
	assert.ok(heavy.tooLarge > 1000 && heavy.text === undefined);
	await assert.rejects(reader.readPage(page('<p>court</p>'), PAGE), { code: 'page-unreadable' });
});

test('page: traps are refused and the main process stays free', async () => {
	const traps = {
		'very deep': '<div>'.repeat(180000) + TEXT,
		'nested lists': '<ul><li>'.repeat(5000) + TEXT,
		'very wide': TEXT + '<div>a</div>'.repeat(120000),
	};
	for (const [name, body] of Object.entries(traps)) {
		const freeze = await longestFreeze(() => assert.rejects(reader.readPage(page(body), PAGE), { code: 'too-complex' }, name));
		assert.ok(freeze < 250, `${name}: main process blocked ${Math.round(freeze)} ms`);
	}
});

test('page: just under the limits, the timer stops the thread and the next page is read', async () => {
	reader._configure({ stepTimeoutMs: 400 });
	const slow = page((`${'<div>'.repeat(190)}du texte, ici, encore${'</div>'.repeat(190)}`).repeat(250) + TEXT);
	guard.check(slow); // passes the first control
	const started = performance.now();
	const freeze = await longestFreeze(() => assert.rejects(reader.readPage(slow, PAGE), { code: 'too-slow' }));
	assert.ok(performance.now() - started < 1500);
	assert.ok(freeze < 250, `main process blocked ${Math.round(freeze)} ms`);
	reader._configure();
	assert.match((await reader.readPage(page(TEXT), PAGE)).text, /Un texte normal/);
});

test('feed: a trapped article is set aside, the others are read', async () => {
	for (const trap of ['<ul><li>'.repeat(1000), '<div>'.repeat(100000), '<b>a</b>'.repeat(60000)]) {
		const feed = await reader.readFeed(rss([entry(1, '<p>un</p>'), entry(2, trap), entry(3, '<p>trois</p>')]), LIMITS);
		assert.deepEqual(feed.items.map(i => i.title), ['A1', 'A3']);
		assert.equal(feed.refused, 1);
		assert.equal(feed.title, 'F');
	}
	const title = `${'&lt;b&gt;'.repeat(3000)}x`;
	const inTitle = await reader.readFeed(rss([entry(1, 'a'), `<item><title>${title}</title><guid>9</guid></item>`]), LIMITS);
	assert.deepEqual([inTitle.items.length, inTitle.refused], [1, 1], 'a trap in a title too');
});

test('feed: the article that stops the thread is found and left out', async () => {
	reader._configure({ stepTimeoutMs: 300, file: threadFile('stuck', `
		parentPort.on('message', ({ id, job }) => {
			for (let i = 0; i < 4; i += 1) {
				if (job.skip.includes(i)) { continue; }
				parentPort.postMessage({ id, step: i });
				if (i === 1) { for (;;) { /* stuck */ } }
				if (i === 2) { throw new Error('broken'); }
			}
			parentPort.postMessage({ id, result: { skip: job.skip } });
		});`) });
	assert.deepEqual((await reader.readFeed('<x/>', LIMITS)).skip, [1, 2], 'one too slow, one that kills the thread');
	reader._configure({ stepTimeoutMs: 200, maxRestarts: 1, file: threadFile('stuck2', `
		parentPort.on('message', ({ id, job }) => { parentPort.postMessage({ id, step: job.skip.length }); for (;;) { /* stuck */ } });`) });
	await assert.rejects(reader.readFeed('<x/>', LIMITS), { code: 'too-slow' }, 'never tried for ever');
});

test('feed: full texts keep their order, a refused one is null', async () => {
	const texts = await reader.readTexts([
		{ html: '<p>un <a href="/a">a</a></p>', link: 'https://x.example/1' },
		{ html: '<ul><li>'.repeat(2000), link: '' },
		{ html: `<p>${'x'.repeat(500)}</p>`, link: '' },
	], 300);
	assert.deepEqual(texts, [{ text: 'un [a](https://x.example/a)' }, null, { tooLarge: 500 }]);
	assert.deepEqual(await reader.readTexts([], 300), []);
});

test('feed: a web page gives the feeds it announces', async () => {
	const html = '<!doctype html><html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml"></head><body></body></html>';
	await assert.rejects(reader.readFeed(html, LIMITS, 'https://site.example/blog/'),
		err => ['not-a-feed', 'invalid-xml'].includes(err.code) && err.suggestions[0] === 'https://site.example/feed.xml');
});

test('memory: a thread that takes too much is stopped alone', async () => {
	// Also when the forum runs with --max-old-space-size, which cancels Node's own limit.
	reader._configure({ memoryMb: 32, file: threadFile('hungry', `
		parentPort.on('message', () => { const all = []; for (;;) { all.push(new Array(10000).fill({}).map(() => ({ a: 1 }))); } });`) });
	await assert.rejects(reader.readPage('x', PAGE), { code: 'too-complex' });
	reader._configure();
	assert.ok((await reader.readPage(page(TEXT), PAGE)).text);
});

test('a thread that cannot start: temporary error, nothing read in the main process', async () => {
	reader._configure({ file: path.join(folder, 'missing.js') });
	await assert.rejects(reader.readPage(page(TEXT), PAGE), { code: 'reader-unavailable' });
	await assert.rejects(reader.readFeed(rss([entry(1, 'a')]), LIMITS), { code: 'reader-unavailable' });
	assert.ok(reader.TEMPORARY.includes('reader-unavailable'));
});

test('one reading at a time, bounded queue, thread closed when idle or stopped', async () => {
	reader._configure({ maxWaiting: 3, idleMs: 50 });
	const calls = await Promise.allSettled(Array.from({ length: 6 }, () => reader.readPage(page(TEXT), PAGE)));
	assert.equal(calls.filter(c => c.status === 'fulfilled').length, 4, 'one running, three waiting');
	assert.ok(calls.filter(c => c.status === 'rejected').every(c => c.reason.code === 'reader-busy'));
	assert.ok(reader._isOpen());
	await new Promise(resolve => setTimeout(resolve, 150));
	assert.ok(!reader._isOpen(), 'closed after a while without work');
	const pending = Promise.allSettled([reader.readPage(page(TEXT), PAGE), reader.readPage(page(TEXT), PAGE)]);
	reader.stop();
	assert.ok((await pending).every(c => c.reason && c.reason.code === 'reader-unavailable'));
	assert.ok(!reader._isOpen());
});

test('Markdown functions keep the same result and never get slow', () => {
	const before = text => text.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
		.replace(/[#*_>`-]/g, '').replace(/\s+/g, ' ').trim().length;
	const parts = ['[', ']', '(', ')', '![', '](', 'a', ' ', '\\[', '\n', '[a](b)', '![x](y)'];
	let seed = 7;
	const next = () => {
		seed = (seed * 16807) % 2147483647;
		return seed;
	};
	for (let i = 0; i < 20000; i += 1) {
		const text = Array.from({ length: next() % 14 }, () => parts[next() % parts.length]).join('');
		assert.equal(sanitize.textLength(text), before(text), JSON.stringify(text));
	}
	const lead = 'https://x.example/a.png';
	for (const piece of ['[', '![', '[](', '![](', '[![', '![a](b', '![a](b "', '![a]( ', ' ', '\n']) {
		const text = piece.repeat(Math.floor(1000000 / piece.length));
		const started = performance.now();
		sanitize.textLength(text);
		sanitize.dropLeadImage(text, lead);
		const spent = performance.now() - started;
		assert.ok(spent < 1500, `${JSON.stringify(piece)}: ${Math.round(spent)} ms`);
	}
});

test('videos and sounds: a link, never their fallback text', async () => {
	const read = async (html, lang = 'fr') => {
		const { text } = await reader.readPage(page(`${TEXT}${TEXT}${html}${TEXT}`), { ...PAGE, lang });
		return text.replace(/Un texte normal[^\n]*/g, 'T').replace(/^T\n\nT\n\n|\n\nT$/g, '');
	};
	const inCode = 'Votre navigateur ne supporte pas la lecture de vidéos HTML5. Voici un\n&lt;a href=&quot;/v/a-1.mp4&quot;&gt;lien vers la vidéo&lt;/a&gt;.';
	const link = '[Voir la vidéo](https://site.example/v/a-1.mp4)';
	assert.equal(await read(`<video controls>\n<source src="/v/a-1.mp4" type="video/mp4">\n<pre><code>${inCode}</code></pre>\n</video>`), link, 'the case seen on a real site');
	assert.equal(await read('<video src="/v/a-1.mp4">Votre navigateur <a href="/v/a-1.mp4">lien</a></video>'), link);
	assert.equal(await read(`<pre><code>${inCode}</code></pre>`), link, 'fallback text out of its tag');
	assert.equal(await read(`<video src="/v/a-1.mp4"></video><pre>${inCode}</pre>`), link, 'said once');
	assert.equal(await read('<audio controls><source src="https://cdn.example/s.mp3">No audio</audio>', 'en-GB'), '[Listen to the audio](https://cdn.example/s.mp3)');
	for (const src of ['', 'javascript:alert(1)', 'blob:https://x/1', 'data:video/mp4;base64,AA']) {
		assert.equal(await read(`<video src="${src}">Votre navigateur ne supporte pas</video>`), 'T', src);
	}
	// A code example stays an example.
	assert.match(await read('<pre><code>&lt;video&gt;Your browser: &lt;a href="a.mp4"&gt;x&lt;/a&gt;&lt;/video&gt;</code></pre>'), /```\n<video>/);
	assert.match(await read('<pre><code>npm install</code></pre>'), /```\nnpm install\n```/);
	// In a feed: excerpt and full text. Never closed: the article is not lost.
	const { items } = await reader.readFeed(rss([entry(1, '<p>Avant</p><video src="/m.webm">Secours</video><p>Après</p>')]), { ...LIMITS, lang: 'fr' });
	assert.equal(items[0].excerpt, 'Avant\n\n[Voir la vidéo](https://x.example/m.webm)\n\nAprès');
	const [full] = await reader.readTexts([{ html: '<p>Avant</p><video src="/m.mp4"><p>Après</p>', link: 'https://x.example/2' }], 1e6, 'fr');
	assert.match(full.text, /^Avant\n\n\[Voir la vidéo\]\(https:\/\/x\.example\/m\.mp4\)\n\nAprès$/);
	// A trap stays fast.
	const start = performance.now();
	await reader.readTexts([{ html: `<video src="/a.mp4">${'<pre>navigateur <a href='.repeat(20000)}`, link: 'https://x.example/3' }], 1e7, 'fr');
	assert.ok(performance.now() - start < 5000);
});
