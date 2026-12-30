'use strict';

/*
 * test/markdown.test.js
 * Rôle : barre de boutons Markdown de la fenêtre « Éditer » (1.0.6), sans
 * navigateur. Les textes d'essai marquent la sélection : « [[ » et « ]] »,
 * ou « ^ » pour un simple curseur.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const WORDS = { text: 'text', heading: 'Heading', code: 'code', column: 'Column', cell: 'Text' };
let Markdown;
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/markdown.js'), 'utf8'), {
	define: (name, deps, factory) => {
		Markdown = factory({});
	},
});

function press(kind, marked) {
	let text = marked;
	let start = text.indexOf('^');
	let end = start;
	if (start === -1) {
		start = text.indexOf('[[');
		end = text.indexOf(']]') - 2;
		text = text.replace('[[', '').replace(']]', '');
	} else {
		text = text.replace('^', '');
	}
	const change = Markdown.edit(kind, text, start, end, WORDS);
	if (!change) {
		return null;
	}
	const out = text.slice(0, change.from) + change.insert + text.slice(change.to);
	assert.ok(change.start >= 0 && change.start <= change.end && change.end <= out.length, `${kind}: ${marked}`);
	return change.start === change.end ? `${out.slice(0, change.start)}^${out.slice(change.start)}` :
		`${out.slice(0, change.start)}[[${out.slice(change.start, change.end)}]]${out.slice(change.end)}`;
}
const check = (kind, cases) => cases.forEach(([before, after]) => assert.equal(press(kind, before), after, `${kind}: ${before}`));
/** Second click: back to the text before. */
const both = (kind, cases) => cases.forEach(([off, on]) => check(kind, [[off, on], [on, off]]));

test('editor bar: bold and italic, on then off', () => {
	both('bold', [
		['a [[word]] here', 'a **[[word]]** here'],
		['[[one\n\ntwo]]', '[[**one**\n\n**two**]]'],
		['_[[x]]_', '_**[[x]]**_'],
		['*[[x]]*', '***[[x]]***'],
	]);
	both('italic', [
		['a [[word]] here', 'a _[[word]]_ here'],
		['re[[mark]]able', 're*[[mark]]*able'],
		['**[[x]]**', '**_[[x]]_**'],
		['é[[t]]é', 'é*[[t]]*é'],
	]);
	check('bold', [
		['a [[word ]]here', 'a **[[word]]** here'],
		['a ^ b', 'a **[[text]]** b'],
		['a [[**word**]] b', 'a [[word]] b'],
		['[[**a** and **b**]]', '**[[a and b]]**'],
		['[[`2**3` **b**]]', '**[[`2**3` b]]**'],
		['[[- one\n> two\n### three\n1. four]]', '- [[**one**\n> **two**\n### **three**\n1. **four**]]'],
		['**[[one**\n\ntwo]]', '[[**one**\n\n**two**]]'],
		['[[one\n\n**two**]]', '[[**one**\n\n**two**]]'],
	]);
	check('italic', [
		['[[_a_ b]]', '*[[_a_ b]]*'],
		['[[***x***]]', '**[[x]]**'],
	]);
	assert.equal(press('bold', '[[| a | b |]]'), null);
	assert.equal(press('bold', '[[---]]'), null);
});

test('editor bar: heading, list and quote act on whole lines', () => {
	both('heading', [['Ti^tle', '### Ti^tle']]);
	both('list', [['[[one\ntwo]]', '[[- one\n- two]]'], ['[[one\n\ntwo]]', '[[- one\n\n- two]]']]);
	both('quote', [['[[one\n\ntwo]]', '[[> one\n> \n> two]]']]);
	check('heading', [
		['## Ti^tle', '### Ti^tle'],
		['before\nTi^tle\nafter', 'before\n\n### Ti^tle\n\nafter'],
		['^', '### [[Heading]]'],
	]);
	check('list', [
		['[[1. one\n2. two]]', '[[- one\n- two]]'],
		['- a\nb^\n- c', '- a\n- b^\n- c'],
		['before\n[[one\ntwo\n]]after', 'before\n\n[[- one\n- two]]\n\nafter'],
		['a\n^', 'a\n\n- [[text]]'],
	]);
	check('quote', [['one^\ntwo', '> one^\n\ntwo']]);
});

test('editor bar: link and image tell a text from an address', () => {
	check('link', [
		['a [[word]] b', 'a [word]([[https://]]) b'],
		['a ^', 'a [text]([[https://]])'],
		['[[https://e.x/a_(b)]]', '[[[text]]](https://e.x/a_%28b%29)'],
		['[[one\ntwo]]', '[one two]([[https://]])'],
	]);
	const known = '[word](https://e.x)';
	assert.equal(Markdown.edit('link', known, 0, known.length, WORDS).insert, 'word');
	check('image', [
		['^', '![]([[https://]])'],
		['[[A cat]]', '![A cat]([[https://]])'],
		['[[https://e.x/i.png]]', '![^](https://e.x/i.png)'],
	]);
	const image = '![](https://e.x/i.png)';
	assert.equal(Markdown.edit('image', image, 0, image.length, WORDS), null);
});

test('editor bar: code and table', () => {
	both('code', [
		['run [[npm]] now', 'run `[[npm]]` now'],
		['[[a\nb]]', '[[```\na\nb\n```]]'],
	]);
	check('code', [
		['^', '`[[code]]`'],
		['[[a`b]]', '`` [[a`b]] ``'],
		['x\n[[a\n```\nb]]\ny', 'x\n\n[[````\na\n```\nb\n````]]\n\ny'],
	]);
	const table = '| [[Column 1]] | Column 2 |\n| --- | --- |\n| Text | Text |\n| Text | Text |';
	check('table', [
		['^', table],
		['keep [[this]] text\nafter', `keep this text\n\n${table}\n\nafter`],
		['a\n\n^\n\nb', `a\n\n${table}\n\nb`],
	]);
});
