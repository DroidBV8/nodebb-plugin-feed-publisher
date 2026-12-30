'use strict';

/*
 * test/bounded.test.js
 * Rôle : aucune fonction qui lit un texte du web dans le process du forum ne
 * doit devenir lente sur un texte piégé (motif répété des milliers de fois).
 * Chaque motif est essayé avec plusieurs fins, qui obligent une expression
 * mal écrite à tout recommencer.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const sanitize = require('../lib/sanitize');
const templates = require('../lib/templates');
const duplicates = require('../lib/duplicates');
const { split } = require('../lib/split');
const ending = require('../lib/ending');
const links = require('../lib/links');

const SIZE = 100 * 1000;
/** Usual time: a few milliseconds. A slow expression takes seconds, or never ends. */
const LIMIT_MS = 1500;
const PATTERNS = ['[', '![', '![a](', '![a](x ', '[![', '[![a](x)](', '_', '*', '**a', '`', '{si texte}', '{if ', '{', '{fin}', '\n', '\n\n',
	' ', '(', ')', '&#', '&#x1', '&amp;', '#', '# ', '-', '-\n', '~~~\n', '```\n', 'http://', 'http://a.fr/', '/', '.', 'a.', '\u0300', '\\', '"', '<',
	'<a ', '-1x1', '-100x100', '_hu_aaaaaaaa', '_hu_aaaaaaaa_1', '-scaled', '@2x', '-e1234567890', '%', '\uFFFD', 'a ', 'Source : ', '[a](https://a.fr/x) ', '* * *\n\n', '_a_\n\n', '![a](https://a.fr/x)\n_a_\n\n', '[\\'];
const ENDS = ['', 'a', ')', '!', '\n'];
const LINK = 'https://example.com/a';

const READERS = {
	split: text => split(text, 32767, 'fr', { title: 'T', heading: true }),
	dropLeadImage: text => sanitize.dropLeadImage(text, `${LINK}.png`),
	ending: text => ending.tidy(text, { link: LINK, relay: LINK }, { siteUrl: LINK, url: LINK, removeRules: 'Source :*\naaa*\na a a b\n[ [ x' }, true),
	endingAfterText: text => ending.tidy(`Un texte.\n\nSource : ${text.slice(0, 3900)}`, { link: LINK }, { siteUrl: LINK }, true),
	cleanLink: text => links.cleanLink(`${LINK}?${text}`),
	textLength: text => sanitize.textLength(text),
	truncateBytes: text => sanitize.truncateBytes(text, 8192),
	decodeBasicEntities: text => sanitize.decodeBasicEntities(text),
	imageKey: text => sanitize.imageKey(`https://example.com/${text}`),
	normalTitle: text => duplicates.normalTitle(text),
	linksIn: text => duplicates.linksIn(`${LINK}${text}`),
	canonicalLink: text => duplicates.canonicalLink(`${LINK}${text}`),
	render: text => templates.render(templates.BUILTIN.fr, { title: text.slice(0, 255), link: LINK, text, excerpt: text }, { source: 'S' }),
	withExcerptNote: text => templates.withExcerptNote(templates.BUILTIN.fr, { link: LINK, excerpt: text }, { text }),
};

for (const [name, read] of Object.entries(READERS)) {
	test(`${name}: never slow, whatever the text`, () => {
		for (const pattern of PATTERNS) {
			for (const end of ENDS) {
				const text = pattern.repeat(Math.floor(SIZE / pattern.length)) + end;
				const started = Date.now();
				read(text);
				assert.ok(Date.now() - started < LIMIT_MS, `${JSON.stringify(pattern)} then ${JSON.stringify(end)}`);
			}
		}
	});
}

test('imageKey: suffixes are still recognised, alone or several in a row', () => {
	const key = 'example.com/photo';
	['photo.png', 'photo-1024x570.jpg', 'photo-scaled.jpg', 'photo@2x.webp', 'photo-e1700000000.jpg', 'photo_hu_dba5a8d2078dbcd9.webp',
		'photo_hu5f2cabcdef_12345_800x0_resize_q75_box.jpg', 'photo-e1700000000-300x200.jpg', 'photo-scaled-300x200@2x.jpg',
	].forEach(name => assert.equal(sanitize.imageKey(`https://www.example.com/${name}`), key, name));
	assert.notEqual(sanitize.imageKey('https://example.com/photo-2.jpg'), key);
});
