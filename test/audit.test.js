'use strict';

/*
 * test/audit.test.js
 * Rôle : vérifie que le journal retrouve le titre des anciennes entrées qui
 * ne gardaient que le numéro du sujet (« Publié via le composer »,
 * « Accepté en modération ») : titre du sujet, sinon fiche de l'article.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');

const fake = createFakeCore();
nodebb.setOverrides(fake);
const audit = require('../lib/audit');
const keys = require('../lib/keys');

test('entries with only a topic number get a title when listed', async () => {
	const topics = fake['./src/topics'];
	const db = fake['./src/database'];
	topics.created.set(9611, { tid: 9611, title: 'Amazon l&#39;Ergo &amp; Co &lt;IA&gt;' });
	await db.setObject(keys.item(42), { title: 'Titre de la fiche' });

	await audit.add({ uid: 1, type: 'publish', action: 'composed', data: { iid: 7, tid: 9611 } });
	await audit.add({ uid: 0, type: 'publish', action: 'accepted', data: { iid: 42, tid: 9999 } });
	await audit.add({ uid: 1, type: 'publish', action: 'publish', data: { iid: 8, tid: 9611, title: 'Gardé tel quel' } });
	await audit.add({ uid: 1, type: 'purge', action: 'topic', data: { tid: 5 } });

	const { entries } = await audit.list({ page: 1 });
	const byAction = Object.fromEntries(entries.map(e => [e.action + ':' + e.data.tid, e.data]));
	// Topic title, HTML entities decoded (the ACP escapes it once).
	assert.equal(byAction['composed:9611'].title, 'Amazon l\'Ergo & Co <IA>');
	// Topic gone: the article's record.
	assert.equal(byAction['accepted:9999'].title, 'Titre de la fiche');
	// A title already there is never replaced.
	assert.equal(byAction['publish:9611'].title, 'Gardé tel quel');
	// Nothing found: the entry stays as it was.
	assert.equal(byAction['topic:5'].title, undefined);
	// Nothing was written back: the stored entry is unchanged.
	const raw = await db.getSortedSetRevRange(keys.audit(), 0, -1);
	assert.ok(raw.every(value => !JSON.parse(value).data || JSON.parse(value).data.title !== 'Titre de la fiche'));
});
