'use strict';

/*
 * test/content.test.js
 * Rôle : vérifie le nettoyage du contenu des flux (sanitize.js) et la lecture
 * RSS / Atom (parser.js) : balises dangereuses supprimées, liens limités à
 * http(s), coupe propre, entités, images candidates, XML piégé.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sanitize = require('../lib/sanitize');
const parser = require('../lib/parser');
const fetcher = require('../lib/fetcher');

const LIMITS = { titleMaxLength: 255, excerptMaxBytes: 2048 };
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

test('sanitize: scripts, iframes, event handlers and unsafe links are removed', () => {
	const md = sanitize.toMarkdown(
		'<p onclick="x()">Hi <script>alert(1)</script><style>p{}</style><iframe src="https://e.x"></iframe>' +
		'<a href="javascript:alert(1)">bad</a> <a href="data:text/html,x">data</a> <a href="//proto.rel/x">rel</a>' +
		'<img src="https://e.x/i.png" onerror="alert(2)"><svg><script>alert(3)</script></svg></p>',
		2048
	);
	assert.ok(!/script|alert|iframe|onerror|onclick|javascript:|data:|svg|style/i.test(md), md);
	assert.ok(!md.includes('!['), 'no image in excerpts');
	assert.ok(md.includes('Hi'));
});

test('sanitize: allowed formatting survives as Markdown, links keep http(s) only', () => {
	const md = sanitize.toMarkdown('<h1>Titre</h1><p><strong>gras</strong> <em>it</em> <a href="https://a.example/x_(y) z">lien</a></p><ul><li>un</li></ul><blockquote>cit</blockquote>', 2048);
	assert.match(md, /\*\*gras\*\*/);
	assert.match(md, /_it_/);
	assert.match(md, /\[lien\]\(https:\/\/a\.example\/x_%28y%29%20z\)/);
	assert.match(md, /^- +un$/m);
	assert.match(md, /^> cit$/m);
	assert.ok(!md.startsWith('#'), 'headings become paragraphs');
});

test('sanitize: text conversion decodes entities and strips controls and bidi tricks', () => {
	assert.equal(sanitize.toText('A &amp; B &lt;i&gt; &#8211; &#x2014;'), 'A & B <i> \u2013 \u2014');
	assert.equal(sanitize.toText('Safe\u202Etxt.exe\u0007'), 'Safetxt.exe');
	assert.equal(sanitize.toText('<b>x</b>  <script>bad()</script> y'), 'x y');
	assert.equal(sanitize.toText('abcdefghij', 5), 'abcd…');
});

test('sanitize: byte cut never splits a character, a word or a link', () => {
	const text = `${'été '.repeat(100)}[un lien](https://example.com/abc)`;
	const cut = sanitize.truncateBytes(text, 300);
	assert.ok(Buffer.byteLength(cut) <= 300);
	assert.ok(!cut.includes('�'));
	assert.ok(cut.endsWith(' …'));
	const linkCut = sanitize.truncateBytes(`${'a '.repeat(40)}[lien long](https://example.com/${'x'.repeat(50)})`, 110);
	assert.ok(!/\[[^\]]*$/.test(linkCut.replace(/ …$/, '')) && !/\]\([^)]*$/.test(linkCut.replace(/ …$/, '')), linkCut);
});

test('sanitize: firstImage only returns http(s) images', () => {
	assert.equal(sanitize.firstImage('<img src="javascript:x"><img src="data:image/png;base64,AA"><img src="https://ok.example/i.png">'), 'https://ok.example/i.png');
	assert.equal(sanitize.firstImage('<p>none</p>'), '');
});

test('parser: RSS entries are normalised and cleaned', async () => {
	const feed = await parser.parse(fixture('rss.xml'), LIMITS);
	assert.equal(feed.title, 'Exemple & Co');
	assert.equal(feed.siteUrl, 'https://news.example.com/');
	assert.equal(feed.items.length, 3);
	const [first, second] = feed.items;
	assert.equal(first.title, 'Premier article \u2013 test');
	assert.equal(first.link, 'https://news.example.com/a1');
	assert.equal(first.author, 'Alice');
	assert.equal(first.image, 'https://cdn.example.com/a1.jpg');
	assert.deepEqual(first.categories, ['Sécurité']);
	assert.equal(first.date, Date.parse('2026-12-02T10:00:00Z'));
	assert.equal(first.hash, parser.hashOf('id-1'));
	assert.ok(!/script|alert|javascript|iframe|evil/i.test(first.excerpt), first.excerpt);
	assert.match(first.excerpt, /\*\*monde\*\*/);
	assert.equal(second.link, 'https://news.example.com/relatif', 'relative link resolved against the site');
	assert.equal(second.image, 'https://cdn.example.com/b-encl.png', 'enclosure before inline image');
});

test('parser: Atom entries are read like RSS', async () => {
	const feed = await parser.parse(fixture('atom.xml'), LIMITS);
	assert.equal(feed.title, 'Atom exemple');
	assert.equal(feed.items.length, 1);
	const [entry] = feed.items;
	assert.equal(entry.title, 'Entrée Atom');
	assert.equal(entry.link, 'https://atom.example.org/e1');
	assert.equal(entry.author, 'Bob');
	assert.ok(!entry.excerpt.includes('data:'), entry.excerpt);
	assert.match(entry.excerpt, /Résumé/);
});

test('parser: entity expansion attacks are not expanded', async () => {
	const bomb = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">' +
		'<!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;"><!ENTITY xxe SYSTEM "file:///etc/passwd">]>' +
		'<rss version="2.0"><channel><title>&lol3;</title><item><title>&xxe;</title><guid>1</guid></item></channel></rss>';
	let result;
	try {
		result = await parser.parse(bomb, LIMITS);
	} catch (err) {
		assert.ok(err instanceof parser.ParseError);
		return;
	}
	assert.ok(result.title.length < 100, 'no expansion');
	assert.ok(!JSON.stringify(result).includes('root:'), 'no external entity');
});

test('parser: an HTML page is reported as not a feed, and its announced feeds are found', async () => {
	const html = '<!doctype html><html><head><link rel="alternate" type="application/rss+xml" href="/feed.xml">' +
		'<link rel="alternate" type="application/atom+xml" href="https://site.example/atom?x=1&amp;y=2"></head><body></body></html>';
	await assert.rejects(parser.parse(html, LIMITS), err => err.code === 'not-a-feed' || err.code === 'invalid-xml');
	assert.deepEqual(parser.discoverFeeds(html, 'https://site.example/blog/'), [
		'https://site.example/feed.xml',
		'https://site.example/atom?x=1&y=2',
	]);
});

test('decodeBody: charset from header, XML declaration, BOM, UTF-8 by default', () => {
	const latin1 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><t>caf\xe9</t>', 'latin1');
	assert.match(fetcher.decodeBody(latin1, 'application/xml'), /café/);
	assert.match(fetcher.decodeBody(Buffer.from('<t>caf\xe9</t>', 'latin1'), 'text/xml; charset=windows-1252'), /café/);
	assert.match(fetcher.decodeBody(Buffer.from('\uFEFF<t>été</t>', 'utf8'), ''), /été/);
	assert.match(fetcher.decodeBody(Buffer.from('<t>ok</t>'), 'text/xml; charset=unknown-x'), /ok/);
});

/* ---------- full text (0.3.2) ---------- */

const { split } = require('../lib/split');
const templates = require('../lib/templates');

test('full text: headings, images and embeds kept safely; hostile parts removed', () => {
	const md = sanitize.toFullMarkdown(
		'<h1>Titre</h1><p onclick="x">Intro <a href="javascript:alert(1)">piège</a></p>' +
		'<img src="https://e.x/lead.jpg"><figure><img src="https://e.x/i.png" alt="a ](x) [b]" onerror="alert(2)">' +
		'<figcaption>Légende</figcaption></figure><img src="data:image/png;base64,AA"><img src="javascript:alert(3)">' +
		'<iframe src="https://www.youtube.com/embed/abc"></iframe><iframe src="javascript:alert(4)"></iframe>' +
		'<script>alert(5)</script><svg><script>alert(6)</script></svg><h5>Petit</h5><hr><p style="x">fin</p>',
		{ skipImage: 'https://e.x/lead.jpg' }
	);
	assert.ok(!/script|alert|onerror|onclick|javascript:|data:|svg|style=/i.test(md), md);
	assert.match(md, /^### Titre/m, 'big headings become small ones');
	assert.match(md, /^#### Petit/m);
	assert.match(md, /!\[a \(x\) b\]\(https:\/\/e\.x\/i\.png\)/, 'alt text cannot break the image syntax');
	assert.ok(!md.includes('lead.jpg'), 'the lead image shown by the template is not repeated');
	assert.match(md, /\[https:\/\/www\.youtube\.com\/embed\/abc\]\(https:\/\/www\.youtube\.com\/embed\/abc\)/, 'a video becomes a link');
	assert.match(md, /Légende/);
});

test('relative links are resolved against the article address, or dropped', () => {
	const html = '<p><a href="/rel">r</a> <a href="#a">ancre</a> <a href="p2">p2</a> <img src="i.png" alt="x"></p>';
	const resolved = sanitize.toFullMarkdown(html, { base: 'https://site.example/blog/post' });
	assert.match(resolved, /\[r\]\(https:\/\/site\.example\/rel\)/);
	assert.match(resolved, /\[p2\]\(https:\/\/site\.example\/blog\/p2\)/);
	assert.match(resolved, /!\[x\]\(https:\/\/site\.example\/blog\/i\.png\)/);
	assert.ok(!resolved.includes('(#a)'), 'anchors alone are dropped');
	const dropped = sanitize.toFullMarkdown(html, {});
	assert.ok(!/\]\(/.test(dropped), 'without an address nothing points to the forum itself');
	assert.match(sanitize.toMarkdown(html, 2048, 'https://site.example/blog/post'), /\[r\]\(https:\/\/site\.example\/rel\)/, 'excerpts too');
});

test('split: parts within the limit, nothing lost, code blocks closed, balanced', () => {
	const paragraphs = Array.from({ length: 40 }, (_, i) => `Paragraphe ${i} ${'mot '.repeat(50).trim()}`);
	const code = `\`\`\`js\n${Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\n')}\n\`\`\``;
	const text = `${paragraphs.slice(0, 20).join('\n\n')}\n\n${code}\n\n${paragraphs.slice(20).join('\n\n')}`;
	const parts = split(text, 2000, 'fr');
	assert.ok(parts.length > 3);
	parts.forEach((part, i) => {
		assert.ok(part.length <= 2000, `part ${i + 1} fits`);
		assert.equal((part.match(/^```/gm) || []).length % 2, 0, `part ${i + 1} has no open code block`);
		if (i > 0) {
			assert.ok(part.startsWith(`_(${i + 1}/${parts.length})_`));
		}
	});
	assert.ok(parts[0].endsWith('_Suite dans le message suivant_'));
	assert.ok(parts[0].startsWith(`_(1/${parts.length})_`));
	const titled = split(`## Mon titre\n\n${text}`, 2000, 'fr', { title: 'Mon titre', heading: true });
	assert.ok(titled[0].startsWith(`## Mon titre (1/${titled.length})\n\n`));
	assert.ok(titled[1].startsWith(`## Mon titre (2/${titled.length})\n\n`));
	const deeper = split(`### Mon titre\n\n${text}`, 2000, 'fr', { title: 'Mon titre', heading: true });
	assert.ok(deeper[1].startsWith(`### Mon titre (2/${deeper.length})\n\n`), 'same level as the first message');
	assert.ok(titled.every(part => part.length <= 2000));
	const words = t => t.replace(/_\(\d+\/\d+\)_|_Suite dans le message suivant_|```(js)?/g, '').split(/\s+/).filter(Boolean).join(' ');
	assert.equal(words(parts.join('\n\n')), words(text), 'every word, in order');
	const sizes = parts.map(p => p.length);
	assert.ok(Math.min(...sizes) > Math.max(...sizes) / 3, `balanced: ${sizes}`);
	assert.deepEqual(split('court', 2000, 'en'), ['court'], 'short posts are left alone');
	const english = split('word '.repeat(1000), 1000, 'en');
	assert.ok(english[1].startsWith('_(2/'), english[1].slice(0, 20));
	const giant = split(`https://e.x/${'a'.repeat(5000)}`, 1000, 'en');
	assert.ok(giant.every(p => p.length <= 1000), 'a word longer than the limit is cut as a last resort');
	const emoji = split('😀'.repeat(3000), 1000, 'en');
	assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji.join('|')), 'no surrogate pair broken');
});

test('templates: {texte} follows the feed, {contenu} is the whole article, needs() tells which', () => {
	assert.deepEqual(templates.needs(templates.BUILTIN.fr), { text: true, content: false });
	assert.deepEqual(templates.needs({ title: '{titre}', body: '{extrait}', sourceBlock: '' }), { text: false, content: false });
	assert.deepEqual(templates.needs({ title: '', body: '{si contenu}x{fin}', sourceBlock: '' }), { text: false, content: true });
	const rendered = templates.render(
		{ ...templates.BUILTIN.fr, body: '{extrait}|{texte}|{contenu}' },
		{ title: 't', excerpt: 'E', text: 'T', content: 'C' },
		{ source: 's', tags: [] }
	);
	assert.equal(rendered.content, 'E|T|C');
	const fallback = templates.render({ ...templates.BUILTIN.en, body: '{text}' }, { title: 't', excerpt: 'only excerpt' }, { source: 's' });
	assert.equal(fallback.content, 'only excerpt', 'without a full text, the excerpt');
});

test('page extraction: one at a time per process, extra calls refused', async () => {
	const content = require('../lib/content');
	let running = 0;
	let most = 0;
	const task = () => content._exclusive(async () => {
		running += 1;
		most = Math.max(most, running);
		await new Promise(resolve => setTimeout(resolve, 5));
		running -= 1;
		return 'ok';
	});
	const results = await Promise.allSettled(Array.from({ length: 15 }, task));
	assert.equal(most, 1, 'never two at once');
	assert.equal(results.filter(r => r.status === 'fulfilled').length, 11, 'one running and ten waiting');
	assert.ok(results.filter(r => r.status === 'rejected').every(r => r.reason.message.includes('error.content-busy')));
	assert.equal(await task(), 'ok', 'free again afterwards');
});
