'use strict';

/*
 * test/ui.test.js
 * Rôle : vérifie les écrans sans navigateur : chaque texte appelé par un
 * modèle existe dans les deux langues, mêmes clés en FR et en EN, un seul
 * style de cadre, les quatre cadres du formulaire d'un flux, et la même
 * documentation dans les deux langues.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(ROOT, file), 'utf8');
const language = code => JSON.parse(read(`languages/${code}/feed-publisher.json`));
const FOLDER = 'templates/admin/plugins';
const templates = [`${FOLDER}/feed-publisher.tpl`]
	.concat(fs.readdirSync(path.join(ROOT, FOLDER, 'feed-publisher')).map(name => `${FOLDER}/feed-publisher/${name}`))
	.map(file => ({ file, text: read(file) }));

test('languages: same keys in French and English, every text of the templates exists', () => {
	const fr = language('fr');
	const en = language('en-GB');
	assert.deepEqual(Object.keys(fr).sort(), Object.keys(en).sort());
	for (const { file, text } of templates) {
		for (const [, key] of text.matchAll(/tx\("feed-publisher:([^"]+)"/g)) {
			assert.ok(fr[key], `${file}: ${key}`);
		}
	}
});

test('feed health: every error has its few words and its full sentence', () => {
	for (const code of ['fr', 'en-GB']) {
		const texts = language(code);
		const errors = Object.keys(texts).filter(key => key.startsWith('fetch-error.'));
		assert.ok(errors.length > 20);
		for (const key of errors) {
			const short = texts[key.replace('fetch-error.', 'fetch-error-short.')];
			assert.ok(short, `${code}: ${key}`);
			assert.ok(short.length <= 16, `${code}: "${short}" holds on one line`);
		}
	}
});

test('fixed bars: the script and the style sheet use the same condition', () => {
	const room = /const ROOM = '([^']+)'/.exec(read('public/bar.js'))[1];
	assert.ok(read('scss/admin.scss').includes(`$fp-fixed-bar: "${room}"`));
});

test('cards: one kind of title everywhere, four cards in the feed form', () => {
	for (const { file, text } of templates) {
		assert.ok(!/<(fieldset|legend)/.test(text), `${file}: a legend draws over the border of its card`);
	}
	const form = templates.find(t => t.file.endsWith('/feeds.tpl')).text;
	assert.deepEqual(Array.from(form.matchAll(/data-feed-group="(\w+)"/g), m => m[1]), ['main', 'fetch', 'publication', 'images']);
	for (const { file, text } of templates) {
		assert.equal((text.match(/<div\b/g) || []).length, (text.match(/<\/div>/g) || []).length, `${file}: every div is closed`);
	}
});

test('docs: French and English hold the same sections, tables and lists, and the README files point to their own language', () => {
	const shape = text => text.split('\n').map((line) => {
		if (/^\|/.test(line)) {
			// Keys, routes and hooks (first cells) are the same in both languages.
			return `| ${(line.split(' | ')[0].match(/`[^`]*`/g) || []).filter(code => !/[{]/.test(code)).join(' ')}`;
		}
		const mark = /^(#+|\d+\.|\s*-) /.exec(line);
		return mark ? mark[1] : line && 'text';
	});
	for (const name of ['ARCHITECTURE', 'UPGRADING']) {
		assert.deepEqual(shape(read(`docs/${name}.md`)), shape(read(`docs/${name}.fr.md`)), name);
		assert.ok(read('README.md').includes(`(docs/${name}.md)`));
		assert.ok(read('README.fr.md').includes(`(docs/${name}.fr.md)`));
	}
});

test('disabled feed: neither its row nor its menu is see-through', () => {
	// An opacity on the row (or on the cell of the actions) puts the menu under the next row.
	const script = read('public/feeds.js');
	const start = script.indexOf('<tr data-fid=');
	assert.ok(start > 0);
	assert.doesNotMatch(script.slice(start, script.indexOf('</tr>', start)), /opacity/);
	assert.match(read('scss/admin.scss'), /\.fp-feed-off > td:not\(\.fp-col-health, :last-child\) \{ opacity:/);
});
