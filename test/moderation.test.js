'use strict';

/*
 * test/moderation.test.js
 * Rôle : ce que le plugin dit de la file de modération du forum : qui voit le
 * lien d'un article en attente, et quels bots seraient retenus.
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const moderation = require('../lib/moderation');

const ADMIN = 1;
const GLOBAL_MOD = 2;
const CATEGORY_MOD = 3;
const MANAGER = 4;

let core;
let asked;

test.beforeEach(() => {
	core = createFakeCore({ admins: [ADMIN], globalMods: [GLOBAL_MOD], moderated: { [CATEGORY_MOD]: [7] } });
	asked = [];
	core['./src/topics'].getTopicsFields = async (tids) => {
		asked.push(tids);
		return tids.map(tid => (tid === 99 ? null : { tid, cid: tid === 70 ? 7 : 8 }));
	};
	nodebb.setOverrides(core);
});

test.after(() => nodebb.setOverrides(null));

const waiting = () => [
	{ iid: 1, status: 'moderation', cid: 7 },
	{ iid: 2, status: 'moderation', cid: 8 },
	{ iid: 3, status: 'moderation', cid: 0, feedCid: 7 },
	{ iid: 4, status: 'moderation', target: 'topic', targetTid: 70, cid: 8 },
	{ iid: 5, status: 'moderation', feedTarget: 'topic', feedTargetTid: 80, cid: 7 },
	{ iid: 6, status: 'moderation', target: 'category', feedTarget: 'topic', feedTargetTid: 80, cid: 7 },
	{ iid: 7, status: 'moderation', target: 'topic', targetTid: 99 },
	{ iid: 8, status: 'published', cid: 7 },
];

async function acceptedBy(uid) {
	return (await moderation.markAccepted(waiting(), uid)).filter(item => item.canAccept).map(item => item.iid);
}

test('waiting articles: the link is for those who can accept them, like NodeBB', async () => {
	assert.deepEqual(await acceptedBy(ADMIN), [1, 2, 3, 4, 5, 6, 7]);
	assert.deepEqual(await acceptedBy(GLOBAL_MOD), [1, 2, 3, 4, 5, 6, 7]);
	// A reply follows the category of its topic, a new topic its own.
	assert.deepEqual(await acceptedBy(CATEGORY_MOD), [1, 3, 4, 6]);
	for (const uid of [MANAGER, 0, -1, undefined]) {
		assert.deepEqual(await acceptedBy(uid), [], `uid ${uid}`);
	}
});

test('waiting articles: nothing is read for the other statuses, a failure keeps the list', async () => {
	asked = [];
	const list = [{ iid: 8, status: 'published', cid: 7 }];
	assert.equal(await moderation.markAccepted(list, CATEGORY_MOD), list);
	assert.ok(!('canAccept' in list[0]));
	assert.equal(asked.length, 0);
	core['./src/user'].getModeratedCids = async () => {
		throw new Error('database down');
	};
	assert.equal((await moderation.markAccepted(waiting(), MANAGER)).length, 8);
});

test('bots: NodeBB says which ones would be held back, a failure warns of nothing', async () => {
	const seen = [];
	core['./src/posts'].shouldQueue = async (uid, data) => {
		seen.push(uid);
		assert.equal(data.cid, 0);
		assert.match(data.content, /https:\/\//);
		if (uid === 12) {
			throw new Error('other plugin');
		}
		return uid === 10;
	};
	const list = [{ uid: 10, problem: null }, { uid: 11, problem: null }, { uid: 12, problem: null }, { uid: 13, problem: 'bot-banned' }];
	const out = await moderation.withQueueState(list);
	assert.deepEqual(out.map(bot => bot.queued), [true, false, false, false]);
	assert.deepEqual(seen, [10, 11, 12], 'a bot that cannot publish is not asked about');
	assert.ok(!('queued' in list[0]), 'the list itself is left as it is');
});
