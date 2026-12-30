'use strict';

/*
 * test/cleanup.test.js
 * Rôle : articles propres sans retouche (1.0.5) : encadré d'auteur, bouton
 * Google, liens sans suivi, légendes, tableaux, sources de fin d'article,
 * flux qui relaie d'autres sites, réglage « Éléments à retirer ».
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const ending = require('../lib/ending');
const links = require('../lib/links');
const parser = require('../lib/parser');
const reader = require('../lib/reader');
const sanitize = require('../lib/sanitize');
const settings = require('../lib/settings');
const templates = require('../lib/templates');
const { strip, readRules } = require('../lib/strip');
const { FEED_SCHEMA } = require('../lib/constants');

const BASE = 'https://www.site.example/article/';
const DATE = Date.UTC(2026, 11, 29, 12);
const LIMITS = { titleMaxLength: 255, excerptMaxBytes: 2000, remove: [] };
const full = html => sanitize.toFullMarkdown(html, { base: BASE });
const WORDS = 'Une phrase assez longue, avec des virgules, pour que le mode lecture la garde. ';
const BODY = `<p>${WORDS.repeat(5)}</p>`.repeat(4);

const PREFERRED = `<div class="ic-source-preferee"><a aria-label="x" href="https://google.com/preferences/source?q=site.example">
	<svg viewBox="0 0 48 48"><path d="M24"></path></svg><span>Ajouter ce site à mes<br>sources préférées</span></a></div>`;
const AUTHOR = `<div class="aioseo-author-bio-compact"><div class="aioseo-author-bio-compact-left"><img class="lazyloaded" src="/avatar.jpg" alt="author avatar"></div>
	<div class="aioseo-author-bio-compact-right"><span class="author-name">Alice</span><div>Alice écrit ici depuis quinze ans.
	<a href="/author/alice/">Voir la bio complète</a></div></div></div>`;

function publish(text, item, feed, template = templates.BUILTIN.fr) {
	const article = { title: 'T', date: DATE, ...item };
	const { texts, relay } = templates.finish(template, article, feed, { text });
	return templates.render(template, { ...article, ...texts }, { source: feed.name, relay }).content;
}

test('page: the author box and the "preferred sources" button of Google go, the article stays', async (t) => {
	t.after(() => reader.stop());
	const html = `<html><head><title>t</title></head><body><article><div>${BODY}${PREFERRED}${AUTHOR}</div></article></body></html>`;
	const page = await reader.readPage(html, { url: BASE, minChars: 200, maxBytes: 100000, maxUrlLength: 2048, remove: [] });
	assert.ok(page.text.startsWith('Une phrase'));
	assert.ok(page.text.endsWith('la garde.'), page.text.slice(-200));
	const asked = html.replace(AUTHOR, `<div class="promo box">Abonnez-vous à notre lettre, elle est gratuite.</div>`);
	const options = { url: BASE, minChars: 200, maxBytes: 100000, maxUrlLength: 2048 };
	assert.match((await reader.readPage(asked, options)).text, /Abonnez-vous/);
	assert.doesNotMatch((await reader.readPage(asked, { ...options, remove: ['.promo'] })).text, /Abonnez-vous/);
});

test('strip: only whole and closed blocks go', () => {
	const cases = [
		['<body class="author-box"><p>a</p></body>', 'the page itself'],
		[`<div class="author-bio">${'mot '.repeat(500)}</div>`, 'too long for an author box'],
		['<div class="author-box"><p>jamais fermé</p>', 'never closed'],
		['<p class="has-author-box-color">texte</p>', 'another name'],
		['<p><a href="https://google.com/preferences/source?q=autre.example">Le réglage de Google</a></p>', 'another site'],
	];
	cases.forEach(([html, why]) => assert.equal(strip(html, { base: BASE }), html, why));
	assert.equal(strip('<p>a</p><p>Ajoutez-nous à <strong><a href="https://www.google.com/preferences/source?q=https://site.example/">vos sources</a></strong> !</p><p>b</p>', { base: BASE }), '<p>a</p><p>b</p>');
	assert.equal(strip('<p>a</p><div id="pub"><div class="x">b</div></div><p>c</p>', { blocks: ['#pub', '.x'] }), '<p>a</p><p>c</p>');
});

test('links: tracking parameters go, the others stay as written', () => {
	const cases = {
		'https://korben.info/a.html?utm_source=rss&utm_medium=feed&utm_campaign=flux-complet': 'https://korben.info/a.html',
		'https://x.example/?a=1&utm_source=rss&b=%C3%A9+c#suite': 'https://x.example/?a=1&b=%C3%A9+c#suite',
		'https://x.example/a#xtor=RSS-1': 'https://x.example/a',
		'https://x.example/a?ref=main': 'https://x.example/a?ref=main',
		'https://X.example': 'https://X.example',
		'pas une adresse': 'pas une adresse',
	};
	Object.entries(cases).forEach(([from, to]) => assert.equal(links.cleanLink(from), to));
	assert.equal(full('<p><a href="/b?utm_source=rss">b</a></p>'), '[b](https://www.site.example/b)');
	assert.ok(links.sameSite('https://blog.exemple.fr/a', 'https://www.exemple.fr/'));
	assert.ok(!links.sameSite('https://un.co.uk/', 'https://deux.co.uk/'));
	assert.ok(!links.sameSite('http://10.0.0.1/', 'http://10.1.0.1/'));
});

test('captions: in italics, on the line under the image', () => {
	const image = '<img src="/a.png" alt="Alt">';
	const wanted = '![Alt](https://www.site.example/a.png)\n_Une légende (capture : x, CC BY 4.0)_\n\nSuite';
	const words = 'Une légende (capture : x, CC BY 4.0)';
	[
		`<figure>${image}<figcaption>${words}</figcaption></figure><p>Suite</p>`,
		`<figure><figcaption>${words}</figcaption>${image}</figure><p>Suite</p>`,
		`<figure>${image}<figcaption><em>${words}</em></figcaption></figure><p>Suite</p>`,
		`<p>${image}</p><p><em>${words}</em></p><p>Suite</p>`,
		`<p>${image}<em>${words}</em></p><p>Suite</p>`,
		`<p> ${image} <em>${words}</em></p> <p>Suite</p>`,
		`<p> ${image}</p> <p> <em>${words}</em> </p> <p>Suite</p>`,
	].forEach(html => assert.equal(full(html), wanted, html));
	const old = strip(`<div class="wp-caption">${image}<p class="wp-caption-text">${words}</p></div><p>Suite</p>`);
	assert.equal(full(old), wanted);
	assert.equal(full(`<p>${image}</p><p><em>Un</em> texte <em>ordinaire</em></p>`), '![Alt](https://www.site.example/a.png)\n\n_Un_ texte _ordinaire_');
	assert.equal(full('<figure><img src="/a.png"><figcaption>Voir <a href="/x_y_z">ici</a></figcaption></figure>'), '![](https://www.site.example/a.png)\n_Voir [ici](https://www.site.example/x_y_z)_');
	assert.equal(full('<pre><code>![a](b)\n\n_c_</code></pre>'), '```\n![a](b)\n\n_c_\n```');
	assert.equal(full('<p>a\uE000b</p>'), 'ab');
});

test('captions: the one of the lead image follows it into the template, and is never lost', () => {
	const lead = `${BASE}une.png`;
	const text = full(`<figure><img src="${lead}"><figcaption>Photo : Bob</figcaption></figure><p>Début</p>`);
	const taken = sanitize.takeLeadImage(text, lead);
	assert.deepEqual(taken, { text: 'Début', caption: '_Photo : Bob_' });
	const article = { title: 'T', link: BASE, date: DATE, ...taken };
	const show = image => templates.render(templates.BUILTIN.fr, { ...article, image }, { source: 'S' }).content;
	assert.ok(show('https://forum.example/h.webp').startsWith('![](https://forum.example/h.webp)\n_Photo : Bob_\n\nDébut\n\n---'));
	assert.ok(show('').startsWith('_Photo : Bob_\n\nDébut\n\n---'));
});

test('tables: Markdown tables, wide and high cells, list when too heavy, layout tables as text', () => {
	assert.equal(full('<p>a</p><table><thead><tr><th>Nom</th><th>Prix</th></tr></thead><tbody><tr><td>A|B</td><td><strong>10</strong></td></tr><tr><td></td><td><a href="/p">20</a></td></tr></tbody></table><p>b</p>'),
		'a\n\n| Nom | Prix |\n| --- | --- |\n| A\\|B | **10** |\n|  | [20](https://www.site.example/p) |\n\nb');
	assert.equal(full('<figure><table><tr><td><strong>N</strong></td><td><strong>P</strong></td></tr><tr><td>1</td><td><p>x</p><p>y</p></td></tr></table><figcaption>Prix</figcaption></figure>'),
		'| N | P |\n| --- | --- |\n| 1 | x y |\n\n_Prix_');
	assert.equal(full('<table><tr><td>clé</td><td>1</td></tr><tr><td>autre</td><td>2</td></tr></table>'),
		'|  |  |\n| --- | --- |\n| clé | 1 |\n| autre | 2 |');
	assert.equal(full('<table><tr><th>A</th><th>B</th><th>C</th></tr><tr><td rowspan="2">x</td><td colspan="2">y</td></tr><tr><td>1</td><td>2</td></tr></table>'),
		'| A | B | C |\n| --- | --- | --- |\n| x | y |  |\n| x | 1 | 2 |');
	const long = 'mot '.repeat(100).trim();
	assert.equal(full(`<table><tr><th>Nom</th><th>Détail</th></tr><tr><td>A</td><td>${long}</td></tr></table>`), `- **Nom** A - **Détail** ${long}`);
	assert.equal(full('<table><tr><th colspan="2">Les prix</th></tr><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>'), 'Les prix\n\n| A | B |\n| --- | --- |\n| 1 | 2 |');
	assert.equal(full('<table><tr><td><h2>Titre</h2><p>Texte</p></td><td><p>Côté</p></td></tr></table>'), '### Titre\n\nTexte\n\nCôté');
	assert.equal(full('<table><tr><td>a<table><tr><td>b</td></tr></table></td></tr></table>'), 'a\n\nb');
	assert.ok(full(`<table>${'<tr><td colspan="999999" rowspan="999999">x</td><td>y</td></tr>'.repeat(300)}</table>`).length < 100000);
	assert.match(sanitize.toMarkdown('<table><tr><th>Nom</th><th>Prix</th></tr></table>', 500, BASE), /^Nom\n\nPrix$/);
});

const KORBEN = { name: 'Korben', url: 'https://korben.info/feed', siteUrl: 'https://korben.info/' };
const KORBEN_LINK = 'https://korben.info/iphone-bund-diensthandy.html';
const GOLEM = 'https://www.golem.de/news/a-2612-216804.html';

test('sources: Korben, the original source joins the source line, the signature goes', () => {
	const text = full(`<p>Fin de l'article.</p><p>Source : <a href="${GOLEM}">Golem</a></p>
		<p class="source-korben">Korben (Manuel Dorne) · <a href="${KORBEN_LINK}" rel="nofollow">iPhone - Les réglages (ou pas)</a></p>`);
	const item = { link: `${KORBEN_LINK}?utm_source=rss&utm_medium=feed`, author: 'Korben' };
	assert.equal(publish(text, item, KORBEN),
		`Fin de l'article.\n\n---\n**Sources :** [Golem](${GOLEM}) - [Korben](${KORBEN_LINK})  \nKorben - 29 décembre 2026`);
	// A template without the new variable keeps the line in the text.
	const own = { ...templates.BUILTIN.fr, sourceBlock: '---\n**Source :** [{source}]({lien})' };
	assert.equal(publish(text, item, KORBEN, own),
		`Fin de l'article.\n\nSource : [Golem](${GOLEM})\n\n---\n**Source :** [Korben](${KORBEN_LINK})`);
	assert.match(publish('Texte.', item, KORBEN), /\*\*Source :\*\* \[Korben\]/);
	assert.match(publish(text, item, KORBEN, templates.BUILTIN.en), /\*\*Sources:\*\* \[Golem\]/);
});

test('sources: only a line that holds nothing but links is taken', () => {
	const item = { link: KORBEN_LINK };
	const read = text => ending.tidy(text, item, KORBEN, true);
	const two = read(`a\n\n**Sources :** [Un](https://un.example/a) et [Deux](https://deux.example/), [Un](https://www.un.example/a/)\n\n* * *`);
	assert.deepEqual(two, { text: 'a', origins: [{ label: 'Un', url: 'https://un.example/a' }, { label: 'Deux', url: 'https://deux.example/' }] });
	[
		'a\n\nSource : [Un](https://un.example/) et une enquête de terrain',
		'a\n\nSource : le ministère',
		'a\n\nSource ouverte [Un](https://un.example/)',
		'a\n\n## Source : [Un](https://un.example/)',
		'a\n\nSource : [Un](https://un.example/)\n\nEncore du texte',
		'a\n\n```\n\nSource : [Un](https://un.example/)\n```',
	].forEach(text => assert.deepEqual(read(text), { text, origins: [] }));
});

test('signature: short last paragraph that only leads to the article or the site', () => {
	const item = { link: KORBEN_LINK };
	const read = text => ending.tidy(text, item, KORBEN, true).text;
	assert.equal(read(`a\n\nLe post [T](${KORBEN_LINK}?utm_source=rss) a été publié sur [Korben](https://korben.info).`), 'a');
	[
		`a\n\nVoir [la démo](${KORBEN_LINK}#demo)`,
		`a\n\nLire [T](${KORBEN_LINK}) puis [l'outil](https://outil.example/x)`,
		'a\n\nTout sur [le site](https://korben.info/)',
		`a\n\n${'mot '.repeat(80)}[T](${KORBEN_LINK})`,
	].forEach(text => assert.equal(read(text), text));
});

test('relay: Journal du hacker, the real site is named and the feed comes after "via"', async () => {
	const rss = (link, guid) => `<rss version="2.0"><channel><title>JDH</title><link>https://www.journalduhacker.net/</link><item><title>Clé GPG</title>
		<link>${link}</link><guid isPermaLink="false">${guid}</guid><author>maelgangloff</author><comments>https://www.journalduhacker.net/s/7rphef/cl_gpg</comments>
		<description>&lt;p&gt;&lt;a href="https://www.journalduhacker.net/s/7rphef/cl_gpg"&gt;Comments&lt;/a&gt;&lt;/p&gt;</description></item></channel></rss>`;
	const link = 'https://maelgangloff.fr/blog/fr/rotation/';
	const feed = { name: 'Journal du hacker', url: 'https://www.journalduhacker.net/rss', siteUrl: 'https://www.journalduhacker.net/' };
	const read = async (...args) => (await parser.parse(rss(...args), LIMITS)).items[0];
	const item = await read(link, 'https://www.journalduhacker.net/s/7rphef');
	assert.equal(item.relay, 'https://www.journalduhacker.net/s/7rphef');
	assert.equal((await read(link, '7rphef')).relay, 'https://www.journalduhacker.net/s/7rphef/cl_gpg');
	assert.equal((await read('https://www.journalduhacker.net/s/x', 'x')).relay, '');
	assert.equal(publish('Texte.', { ...item, date: DATE }, feed),
		`Texte.\n\n---\n**Source :** [maelgangloff.fr](${link})  \n29 décembre 2026 - via [Journal du hacker](https://www.journalduhacker.net/s/7rphef)`);
	// Another article of the same feed: nothing is written once and for all.
	assert.match(publish('T.', { link: 'https://ostraca.fr/b', relay: 'https://www.journalduhacker.net/s/sk0svv', author: 'PetitOurs' }, feed),
		/\[ostraca\.fr\]\(https:\/\/ostraca\.fr\/b\) {2}\n29 décembre 2026 - via \[Journal du hacker\]\(https:\/\/www\.journalduhacker\.net\/s\/sk0svv\)$/);
	// A template that does not know the relay is rendered as before.
	const own = { ...templates.BUILTIN.fr, sourceBlock: '[{source}]({lien}) - {auteur}' };
	assert.match(publish('T.', item, feed, own), /\[Journal du hacker\]\(https:\/\/maelgangloff\.fr\/[^)]*\) - maelgangloff$/);
	assert.equal(links.relayOf({ link }, { ...feed, siteUrl: '' }), null);
	assert.equal(links.relayOf({ link: 'https://blog.journalduhacker.net/a' }, feed), null);
});

test('fingerprint: an article known by its address keeps it when the tracking parameters go', async () => {
	const link = 'https://x.example/a?utm_source=rss';
	const xml = `<rss version="2.0"><channel><link>https://x.example/</link><item><title>T</title><link>${link}</link></item></channel></rss>`;
	const [item] = (await parser.parse(xml, LIMITS)).items;
	assert.equal(item.link, 'https://x.example/a');
	assert.equal(item.hash, parser.hashOf(link));
});

test('"Éléments à retirer": lines and blocks, checked and bounded', () => {
	const field = FEED_SCHEMA.find(f => f.key === 'removeRules');
	const read = value => settings.coerce(field, value);
	assert.deepEqual(read(' Source : \r\n.bloc\n\n.bloc\n#pub '), { ok: true, value: 'Source :\n.bloc\n#pub' });
	assert.deepEqual(read(''), { ok: true, value: '' });
	['ab', 'ab*', '*', '.a .b', '#', 'x'.repeat(101), Array.from({ length: 21 }, (_, i) => `ligne ${i}`).join('\n')]
		.forEach(value => assert.equal(read(value).ok, false, value));
	assert.deepEqual(readRules('Source :\n.bloc\n#pub'), { blocks: ['.bloc', '#pub'], starts: [], phrases: ['Source :'] });
	const feed = { ...KORBEN, removeRules: 'Source :*\nL\'article *' };
	const tidy = text => ending.tidy(text, { link: KORBEN_LINK }, feed, true).text;
	assert.equal(tidy('a\n\n**Source** : [x](https://x.example/)\n\nb\n\nL’article vous a plu ?'), 'a\n\nb');
	const far = `Source : au début\n\n${'x\n\n'.repeat(8)}fin`;
	assert.equal(tidy(far), `${'x\n\n'.repeat(8)}fin`);
	assert.equal(tidy('## Source : titre\n\n- a\n- **Source** : b\n- c\n\n```\nSource : code\n```\n\nUne Source : au milieu'), '- a\n- c\n\n```\nSource : code\n```\n\nUne Source : au milieu');
});

test('"Éléments à retirer": a sentence goes wherever it is, alone; addresses, words and code stay', () => {
	const read = (rule, text) => ending.tidy(text, { link: KORBEN_LINK }, { ...KORBEN, removeRules: rule }, true).text;
	const rule = 'Réveillon compliqué chez Google cette année !';
	assert.equal(read(rule, `${rule} Les 24 et 25 décembre derniers.\n\n${'x\n\n'.repeat(9)}fin`), `Les 24 et 25 décembre derniers.\n\n${'x\n\n'.repeat(9)}fin`);
	assert.equal(read(rule, 'Avant. Réveillon **compliqué** chez Google\u00a0cette année\u202f! Après.'), 'Avant. Après.');
	assert.equal(read(rule, `a\n\n**${rule}**\n\nb`), 'a\n\nb');
	assert.equal(read(rule, `**Titre. ${rule}** Suite`), '**Titre.** Suite');
	assert.equal(read('Lire la suite', 'a\n\n[Lire la suite](https://x.example/)\n\n- b\n- Lire la suite\n- c'), 'a\n\n- b\n- c');
	assert.equal(read('Suivez-nous sur X', 'a\n\nSuivez-nous sur [X](https://x.example/)'), 'a');
	assert.equal(read('L\'info & co. (pub)', 'L’info &amp; co. (pub) oui'), 'oui');
	assert.equal(read('pub', 'La publication, pub [pub](https://x.example/pub) et https://x.example/pub'), 'La publication, et https://x.example/pub');
	assert.equal(read('Lire la suite', 'a\n\nLire la suite 2026.'), 'a\n\n2026.');
	const code = 'a\n\n```\nLire la suite\n```';
	assert.equal(read('Lire la suite', code), code);
	assert.equal(ending.dropAsked(`${rule} Les 24`, { removeRules: rule }), 'Les 24');
	assert.equal(ending.dropAsked('x', null), 'x');
	assert.equal(ending.dropAsked('ASUS vient de lister 239 modèles.\n\nSuite', { removeRules: 'ASUS vient *' }), 'Suite');
});

test('source line: nothing is left alone when the article has no author or no date', () => {
	const show = (article, relay) => templates.render(templates.BUILTIN.en, { title: 'T', link: KORBEN_LINK, ...article }, { source: 'S', relay }).content;
	const line = `---\n**Source:** [S](${KORBEN_LINK})`;
	assert.equal(show({ author: 'Bob', date: DATE }), `${line}  \nBob - 29 December 2026`);
	assert.equal(show({ date: DATE }), `${line}  \n29 December 2026`);
	assert.equal(show({ author: 'Bob' }), `${line}  \nBob`);
	assert.equal(show({}), line);
	assert.match(show({}, { name: 'R', url: 'https://r.example/1' }), /\)  \nvia \[R\]\(https:\/\/r\.example\/1\)$/);
});
