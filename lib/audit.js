'use strict';

/*
 * audit.js
 * Rôle : journal tournant du plugin (onglet Journal) et inscription des
 * actions sensibles dans le journal d'événements de NodeBB.
 * Ne fait pas : aucune donnée personnelle au-delà de l'uid de l'auteur.
 * Attention : le journal est un sorted set (une entrée = un élément indexé),
 * et non une liste : avec Mongo, une liste NodeBB est un seul document relu
 * et réécrit en entier à chaque ajout. Le plafond (auditMaxEntries) est
 * appliqué à chaque ajout : le journal ne peut jamais grossir au-delà.
 */

const keys = require('./keys');
const settings = require('./settings');
const state = require('./state');
const { PAGE_SIZE, BATCH_SIZE } = require('./constants');
const { core, log, has } = require('./nodebb');
const { decodeBasicEntities } = require('./sanitize');

/** Entry types shown in the ACP filter. */
const TYPES = Object.freeze([
	'settings', 'control', 'access', 'feed', 'publish', 'skip', 'error', 'purge', 'config', 'bot', 'template', 'item',
]);

const MAX_DATA_LENGTH = 1000;

/** Removes the oldest entries above the cap. */
async function trim(max) {
	const count = await core.db.sortedSetCard(keys.audit());
	const excess = count - max;
	for (let removed = 0; removed < excess; removed += BATCH_SIZE) {
		const size = Math.min(BATCH_SIZE, excess - removed);
		// Always the oldest ones: rank 0 is the lowest score.
		// eslint-disable-next-line no-await-in-loop
		const oldest = await core.db.getSortedSetRange(keys.audit(), 0, size - 1);
		if (!oldest.length) {
			break;
		}
		// eslint-disable-next-line no-await-in-loop
		await core.db.sortedSetRemove(keys.audit(), oldest);
	}
}

/**
 * Adds an entry. Never throws: a logging failure must not break the action.
 * @param {{uid: number, type: string, action: string, data?: object}} entry
 */
async function add(entry) {
	if (state.get().wiped) {
		return;
	}
	try {
		const type = TYPES.includes(entry.type) ? entry.type : 'error';
		let data = entry.data || {};
		if (JSON.stringify(data).length > MAX_DATA_LENGTH) {
			data = { truncated: true };
		}
		const seq = await core.db.incrObjectField(keys.counters(), 'audit');
		const now = Date.now();
		const value = JSON.stringify({
			id: seq,
			t: now,
			uid: parseInt(entry.uid, 10) || 0,
			type,
			action: String(entry.action || '').slice(0, 64),
			data,
		});
		await core.db.sortedSetAdd(keys.audit(), now, value);
		const { auditMaxEntries } = await settings.get();
		await trim(auditMaxEntries);
	} catch (err) {
		log.error('could not write audit entry', err);
	}
}

/**
 * Writes a sensitive action to NodeBB's own event log as well.
 * @param {string} type one of EVENT_TYPES
 */
async function event(type, uid, ip, data) {
	if (!has('events.log')) {
		return;
	}
	try {
		await core.events.log({ type, uid, ip, ...data });
	} catch (err) {
		log.error('could not write NodeBB event', err);
	}
}

function parse(value) {
	try {
		return JSON.parse(value);
	} catch (err) {
		return null;
	}
}

/**
 * Reads one page of the journal, newest first, optionally filtered.
 * @returns {Promise<{entries: object[], page: number, pageCount: number, total: number}>}
 */
async function list({ page = 1, type = '', uid = 0 } = {}) {
	page = Math.max(1, parseInt(page, 10) || 1);
	uid = parseInt(uid, 10) || 0;
	const filtering = (type && TYPES.includes(type)) || uid > 0;
	const start = (page - 1) * PAGE_SIZE;
	let entries = [];
	let total;

	if (!filtering) {
		total = await core.db.sortedSetCard(keys.audit());
		const raw = await core.db.getSortedSetRevRange(keys.audit(), start, start + PAGE_SIZE - 1);
		entries = raw.map(parse).filter(Boolean);
	} else {
		// Bounded by the journal cap; read in batches to keep memory flat.
		const card = await core.db.sortedSetCard(keys.audit());
		let matched = 0;
		for (let offset = 0; offset < card; offset += BATCH_SIZE) {
			// eslint-disable-next-line no-await-in-loop
			const raw = await core.db.getSortedSetRevRange(keys.audit(), offset, offset + BATCH_SIZE - 1);
			for (const value of raw) {
				const e = parse(value);
				if (e && (!type || e.type === type) && (!uid || e.uid === uid)) {
					if (matched >= start && entries.length < PAGE_SIZE) {
						entries.push(e);
					}
					matched += 1;
				}
			}
		}
		total = matched;
	}

	// Older bot entries kept only the bot's uid: its name is looked up too.
	const botUids = entries.filter(e => e.type === 'bot' && e.data && !e.data.username && parseInt(e.data.bot, 10) > 0)
		.map(e => parseInt(e.data.bot, 10));
	const uids = [...new Set(entries.map(e => e.uid).filter(Boolean).concat(botUids))];
	const users = uids.length ? await core.user.getUsersFields(uids, ['username']) : [];
	const byUid = new Map(users.filter(Boolean).map(u => [parseInt(u.uid, 10), u.username]));
	entries.forEach((e) => {
		if (e.type === 'bot' && e.data && !e.data.username && byUid.has(parseInt(e.data.bot, 10))) {
			e.data = { ...e.data, username: byUid.get(parseInt(e.data.bot, 10)) };
		}
	});
	await addMissingTitles(entries);
	entries = entries.map(e => ({
		id: e.id,
		date: new Date(e.t).toISOString(),
		uid: e.uid,
		username: byUid.get(e.uid) || '',
		type: e.type,
		action: e.action,
		data: e.data || {},
	}));

	return {
		entries,
		page,
		pageCount: Math.max(1, Math.ceil((total || 0) / PAGE_SIZE)),
		total: total || 0,
	};
}

/**
 * Entries written before 0.3.8 ("Publié via le composer", "Accepté en
 * modération") kept only the topic number: the title is looked up for the
 * page shown (one read for the topics, one for the article records; at most
 * one page of ids). A purged topic falls back to the article's record.
 */
async function addMissingTitles(entries) {
	const untitled = entries.filter(e => ['publish', 'purge'].includes(e.type) && e.data &&
		!e.data.title && !e.data.name && parseInt(e.data.tid, 10) > 0);
	if (!untitled.length) {
		return;
	}
	try {
		const tids = [...new Set(untitled.map(e => parseInt(e.data.tid, 10)))];
		const iids = [...new Set(untitled.map(e => parseInt(e.data.iid, 10)).filter(iid => iid > 0))];
		const [topics, records] = await Promise.all([
			core.topics.getTopicsFields(tids, ['title']),
			iids.length ? core.db.getObjectsFields(iids.map(iid => keys.item(iid)), ['title']) : [],
		]);
		const byTid = new Map(tids.map((tid, i) => [tid, topics[i] && topics[i].title]));
		const byIid = new Map(iids.map((iid, i) => [iid, records[i] && records[i].title]));
		untitled.forEach((e) => {
			const title = byTid.get(parseInt(e.data.tid, 10)) || byIid.get(parseInt(e.data.iid, 10));
			if (title) {
				e.data = { ...e.data, title: decodeBasicEntities(String(title)).slice(0, 255) };
			}
		});
	} catch (err) {
		// A missing title must never hide the journal.
		log.warn(`journal titles: ${err.message}`);
	}
}

/** Number of entries (for the usage panel). */
async function count() {
	return (await core.db.sortedSetCard(keys.audit())) || 0;
}

module.exports = {
	TYPES,
	add,
	event,
	list,
	count,
	trim,
};
