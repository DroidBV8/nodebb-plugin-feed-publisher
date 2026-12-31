'use strict';

/*
 * test/videos.test.js
 * Rôle : vidéos YouTube, Vimeo et Dailymotion d'un article (1.0.7) : lecteur
 * normal ou chargé au clic, bloc jamais fermé, liens vers la même vidéo.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const reader = require('../lib/reader');
const sanitize = require('../lib/sanitize');
const { toFrames, toAddresses, videoOf } = require('../lib/videos');

const ID = 'EAuo1ebPZG0';
const URL_ = `https://www.youtube.com/watch?v=${ID}`;
const LINK = `[Voir cette vidéo sur YouTube](${URL_})`;
const P = '<p>Une phrase assez longue, avec des virgules, pour que le mode lecture la garde. Et une autre, un peu plus courte, pour la suite.</p>';
const WORDS = P.replace(/<\/?p>/g, '');
const md = html => sanitize.toFullMarkdown(toAddresses(toFrames(html)), { base: 'https://site.example/a/' });
/** Player of Korben, loaded on click (page: closed; feed: never closed). */
const player = end => `<div class="youtube-container youtube-privacy" data-youtube-embed data-youtube-id="${ID}" data-youtube-source="https://www.youtube-nocookie.com/embed/${ID}">
 <button class="yt-thumb" type="button" aria-label="Charger la vidéo depuis YouTube.">
 <img class="yt-thumb-image" src="https://site.example/max.webp" alt=""><span class="yt-overlay"><span class="yt-play"><svg viewBox="0 0 68 48"><path d="M66 7"/></svg></span>
 <span class="yt-msg">Charger la vidéo depuis YouTube</span></span></button>
 <span class="yt-privacy-note">Ce clic autorise une connexion à Google : adresse IP transmise et traceurs possibles. <a href="https://site.example/cgu/">En savoir plus</a></span>${end}
<p class="youtube-source"><a href="${URL_}">Voir cette vidéo sur YouTube</a></p>`;
const SENTENCE = `<p>C'est <a href="https://github.com/x">sur GitHub</a>, bricolé par <a href="${URL_}">le youtubeur</a>. Voilà.</p>`;
const EXPECTED = `C'est [sur GitHub](https://github.com/x), bricolé par le youtubeur. Voilà.\n\n${URL_}\n\n${WORDS}`;

test('videos: a player loaded on click becomes the address of the video, closed or not', async (t) => {
	t.after(() => reader.stop());
	assert.equal(md(`${SENTENCE}${player('</div>')}${P}`), EXPECTED);
	assert.equal(md(`${SENTENCE}${player('')}<div>${P}`), EXPECTED, 'never closed: the rest of the article stays');
	assert.equal(md(`<div>${SENTENCE}${player('')}${P}</div>`), EXPECTED, 'closed by its parent');

	const page = await reader.readPage(`<html><head><title>t</title></head><body>
		<div class="sidebar"><iframe src="https://www.youtube.com/embed/${ID}"></iframe></div>
		<article>${P.repeat(3)}${SENTENCE}${player('</div>')}${P.repeat(4)}</article></body></html>`,
	{ url: 'https://site.example/a/', minChars: 200, maxBytes: 100000, maxUrlLength: 2048, remove: [] });
	assert.ok(page.text.includes(EXPECTED), page.text);
	assert.equal(page.text.split(ID).length, 2, 'once');

	const xml = `<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/"><channel><title>T</title><link>https://site.example/</link>
		<item><title>A</title><link>https://site.example/a/</link><content:encoded><![CDATA[${SENTENCE}${player('')}<div>${P}]]></content:encoded></item></channel></rss>`;
	const limits = { titleMaxLength: 255, excerptMaxBytes: 2000, remove: [] };
	const { items } = await reader.readFeed(xml, limits);
	const [full] = await reader.readTexts(items, 100000, 'fr');
	assert.equal(full.text, EXPECTED);
	assert.doesNotMatch(items[0].excerpt, /traceurs|Charger/);
	assert.ok(items[0].excerpt.includes(`[le youtubeur](${URL_})`), 'no player in the excerpt: its links stay');
	// The lines used before this version still do no harm.
	const old = await reader.readFeed(xml, { ...limits, remove: ['.yt-thumb', '.yt-privacy-note'] });
	assert.equal((await reader.readTexts(old.items, 100000, 'fr'))[0].text, EXPECTED);
});

test('videos: ordinary and lazy players, YouTube, Vimeo and Dailymotion', () => {
	const cases = [
		[`<iframe src="https://www.youtube.com/embed/${ID}?rel=0&amp;feature=oembed" allowfullscreen></iframe>`, URL_],
		[`<iframe src="//www.youtube-nocookie.com/embed/${ID}?start=90"></iframe>`, `${URL_}&t=90s`],
		[`<iframe data-src="https://www.youtube.com/embed/${ID}" src="about:blank"></iframe><noscript><iframe src="https://www.youtube.com/embed/${ID}"></iframe></noscript>`, URL_],
		[`<noscript><iframe src="https://www.youtube.com/embed/${ID}"></iframe></noscript>`, URL_],
		[`<div class="rll-youtube-player" data-src="https://www.youtube.com/embed/${ID}" data-id="${ID}"></div>`, URL_],
		[`<lite-youtube videoid="${ID}" style="background:url()"><button class="lty-playbtn"><span>Play Video: x</span></button></lite-youtube>`, URL_],
		[`<object data="https://www.youtube.com/v/${ID}"><embed src="https://www.youtube.com/v/${ID}"></object>`, URL_],
		[`<figure class="wp-block-embed"><div class="wp-block-embed__wrapper">\n${URL_}\n</div></figure>`, URL_],
		[`<p>https://youtu.be/${ID}?t=1m30s</p>`, `${URL_}&t=90s`],
		[`<p><a href="https://youtu.be/${ID}">https://youtu.be/${ID}</a></p>`, URL_],
		['<iframe src="https://www.youtube.com/embed/_a_b-c_d_e_"></iframe>', 'https://www.youtube.com/watch?v=_a_b-c_d_e_'],
		['<iframe src="https://player.vimeo.com/video/76979871?h=8272103f6e&amp;color=fff"></iframe>', 'https://vimeo.com/76979871/8272103f6e'],
		['<iframe src="https://www.dailymotion.com/embed/video/x7tgad0"></iframe>', 'https://www.dailymotion.com/video/x7tgad0'],
		['<iframe src="https://geo.dailymotion.com/player/x1.html?video=x7tgad0"></iframe>', 'https://www.dailymotion.com/video/x7tgad0'],
	];
	for (const [html, url] of cases) {
		assert.equal(md(`${P}${html}${P}`), `${WORDS}\n\n${url}\n\n${WORDS}`, html);
	}
	const caption = `<figure><iframe src="https://www.youtube.com/embed/${ID}"></iframe><figcaption>La légende</figcaption></figure>`;
	assert.equal(md(caption), `${URL_}\n\n_La légende_`);
	assert.equal(md(`<p>Avant <iframe src="https://www.youtube.com/embed/${ID}"></iframe> après</p>`).replace(/ +$/gm, ''), `Avant\n\n${URL_}\n\naprès`);
});

test('videos: what is not a shown video stays as it was', () => {
	const other = 'https://www.youtube.com/watch?v=AAAAAAAAAAA';
	assert.equal(md(`<p>Voir <a href="${other}">cette vidéo</a> aussi.</p>`), `Voir [cette vidéo](${other}) aussi.`);
	assert.equal(md(`<p><a href="${URL_}">Voir cette vidéo sur YouTube</a></p>`), LINK, 'no player: the link stays');
	assert.match(md(`<iframe src="https://www.youtube.com/embed/${ID}"></iframe><p><a href="${other}">une autre</a></p>`), /\[une autre\]/);
	assert.match(md(`<iframe src="https://www.youtube.com/embed/${ID}"></iframe><p><a href="${URL_}">La bande-annonce dévoile Vice City</a></p>`), /\n\nLa bande-annonce dévoile Vice City$/);
	assert.match(md('<iframe src="https://peertube.example/videos/embed/1"></iframe>'), /^\[https:\/\/peertube/);
	['https://www.youtube.com/@korben', 'https://www.youtube.com/channel/UC0fDG3byEcMtbOqPMymDNbw', 'https://www.youtube.com/embed/videoseries?list=PL1',
		'https://youtube.com.evil.example/embed/EAuo1ebPZG0', 'javascript:youtube', `https://evil.example/?u=https://www.youtube.com/embed/${ID}`, '', null,
	].forEach(url => assert.equal(videoOf(url), null, String(url)));
	const share = `<div class="share" data-url="${URL_}"><p>Partagez cet article avec vos amis</p></div>`;
	assert.equal(md(share), 'Partagez cet article avec vos amis');
	// An element that names a video but holds an article loses nothing.
	const wrapper = `<section data-video="https://www.youtube.com/embed/${ID}">${P}<p>Dans cette vidéo, il explique tout.</p>${P}</section>`;
	assert.equal(md(wrapper), `${URL_}\n\n${WORDS}\n\nDans cette vidéo, il explique tout.\n\n${WORDS}`);
	assert.equal(md(`<div data-youtube-id="${ID}"><p>Dans cette vidéo, il explique tout.</p></div>`), `${URL_}\n\nDans cette vidéo, il explique tout.`);
	assert.match(md(`<iframe src="https://www.youtube.com/embed/${ID}">${P}`), new RegExp(`${ID}[^]*Une phrase`), 'iframe never closed');
	assert.match(md(`<div><img src="https://site.example/i.png"><p>${URL_}</p></div>`), /i\.png/, 'the image next to an address stays');
});

test('videos: a trapped page takes a bounded time', () => {
	const start = Date.now();
	const n = 20000;
	[`<div data-youtube-id="${ID}">`.repeat(150) + '<span>x</span>'.repeat(n), `<a href="${URL_}">x</a>`.repeat(n) + `<iframe src="https://www.youtube.com/embed/${ID}"></iframe>`,
		`<iframe src="https://www.youtube.com/embed/${ID}"></iframe>`.repeat(n), `<p>${'youtube '.repeat(n)}</p>`,
	].forEach(html => toAddresses(toFrames(html)));
	assert.ok(Date.now() - start < 5000, `${Date.now() - start} ms`);
});
