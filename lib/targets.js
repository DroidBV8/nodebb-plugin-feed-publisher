'use strict';

/*
 * targets.js
 * Rôle : où va un article (0.5.3) : un nouveau sujet dans une catégorie, ou
 * une réponse du bot dans un sujet existant.
 * - Choix du flux : "category" (nouveau sujet), "topic" (sujet fixé
 *   d'avance : la carte ne peut pas en changer, 0.5.4), "ask" (à choisir sur
 *   la carte). Pour les deux autres choix, la carte passe avant le flux.
 * - Contrôle d'un sujet au moment de publier : il existe, la personne peut le
 *   lire, il n'est ni supprimé, ni programmé, ni verrouillé, et le bot peut y
 *   répondre. Sinon l'article est refusé avec la raison ; jamais de sujet
 *   créé ailleurs à la place.
 * - Recherche d'un sujet par son titre ou par son adresse : seulement ceux
 *   que la personne peut lire ET où le bot peut répondre. Lectures bornées :
 *   le moteur de recherche du forum s'il y en a un, puis les 2 000 sujets les
 *   plus récemment actifs.
 * - Texte d'une réponse : article complet ou extrait, et modèle « Réponse »
 *   (voir shape(), qui donne au reste du plugin la vue du flux à utiliser).
 * Confidentialité : un sujet que la personne ne peut pas lire est donné sans
 * titre, ni lien, ni catégorie.
 * Ne fait pas : aucune écriture, aucune publication (publisher.js).
 */

const content = require('./content');
const { decodeBasicEntities } = require('./sanitize');
const { keyError } = require('./errors');
const { core, log, forumUrl } = require('./nodebb');

const KINDS = Object.freeze(['category', 'topic']);
const TEXT_CHOICES = Object.freeze(['full', 'excerpt']);
const LONG_CHOICES = Object.freeze(['excerpt', 'parts']);

const TOPIC_FIELDS = ['tid', 'cid', 'title', 'slug', 'deleted', 'locked', 'scheduled', 'postcount'];
const SCAN_TOPICS = 2000;
const SCAN_BATCH = 500;
const MAX_RESULTS = 10;
const MIN_QUERY = 2;
const MAX_QUERY = 500;
/** Topics described in one call (a page of cards, or the feeds). */
const MAX_DESCRIBED = 1000;

const oneOf = (list, value) => (list.includes(value) ? value : '');
/** Flag of a topic: 1, "1" or true. */
const isOn = value => value === true || parseInt(value, 10) > 0;
const idOf = value => Math.max(0, parseInt(value, 10) || 0);

/** Card fields about the destination that were sent, checked ('' = the feed's choice). */
function cardFields(values) {
	const out = {};
	if (values.target !== undefined) {
		out.target = oneOf(KINDS, values.target);
	}
	if (values.targetTid !== undefined) {
		out.targetTid = idOf(values.targetTid);
	}
	if (values.textChoice !== undefined) {
		out.textChoice = oneOf(TEXT_CHOICES, values.textChoice);
	}
	if (values.longChoice !== undefined) {
		out.longChoice = oneOf(LONG_CHOICES, values.longChoice);
	}
	return out;
}

/**
 * Destination asked for an article: the fixed topic of its feed, else card,
 * then record, then feed.
 * @returns {{kind: 'category'|'topic'|'ask', tid: number}}
 */
function wanted(item, feed, overrides = {}) {
	if (feed && feed.target === 'topic') {
		return { kind: 'topic', tid: idOf(feed.targetTid) };
	}
	const own = { ...item, ...cardFields(overrides) };
	const kind = oneOf(KINDS, own.target) || (feed && feed.target === 'ask' ? 'ask' : 'category');
	return { kind, tid: kind === 'topic' ? idOf(own.targetTid) : 0 };
}

/** Values sent for an article ask for another place than the fixed topic of its feed. */
function leavesFixedTopic(feed, overrides) {
	if (!feed || feed.target !== 'topic') {
		return false;
	}
	const { target, targetTid } = cardFields(overrides || {});
	return target === 'category' || (!!targetTid && targetTid !== idOf(feed.targetTid));
}

/**
 * The feed as the rest of the plugin must see it for this article: unchanged
 * for a new topic; for a reply, with the reply template (asReply) and the
 * text chosen on the card. excerptOnly: the excerpt, even for {contenu}.
 */
function shape(item, feed, conf, overrides = {}) {
	if (wanted(item, feed, overrides).kind !== 'topic') {
		return feed;
	}
	const { textChoice } = { ...item, ...cardFields(overrides) };
	const out = { ...(feed || {}), asReply: true };
	if (textChoice === 'excerpt') {
		return excerptOnly(out);
	}
	if (textChoice === 'full' && content.modeOf(feed, conf) === 'excerpt') {
		out.contentMode = 'auto';
	}
	return out;
}

function excerptOnly(feed) {
	return { ...feed, contentMode: 'excerpt', excerptOnly: true };
}

/** What to do with a reply longer than one message: card, then feed, then setting. */
function longRule(item, feed, conf, overrides = {}) {
	const { longChoice } = { ...item, ...cardFields(overrides) };
	const own = feed && feed.longReply && feed.longReply !== 'inherit' ? feed.longReply : '';
	return longChoice || own || conf.longReplyMode || 'ask';
}

/* ---------- topics ---------- */

/** Topics as stored (a copy of the field list: NodeBB may add to it). */
async function topicsOf(tids) {
	const list = await core.topics.getTopicsFields(tids, TOPIC_FIELDS.slice());
	return list.map((topic, i) => {
		const tid = idOf(topic && topic.tid);
		return tid ? { ...topic, tid } : { tid: idOf(tids[i]), missing: true };
	});
}

/** Why nothing can be posted in a topic, whoever posts ('' when fine). */
function closedReason(topic) {
	if (topic.missing) {
		return 'missing';
	}
	if (isOn(topic.deleted) || isOn(topic.scheduled)) {
		return 'deleted';
	}
	return isOn(topic.locked) ? 'locked' : '';
}

const can = (privilege, cid, uid) => core.privileges.categories.can(privilege, cid, idOf(uid));

/**
 * The topic a reply goes to, with every check. Throws a translated error.
 * @param {number} tid
 * @param {{uid: number, checkReply: boolean}} person uid 0: nobody (automatic);
 *   checkReply: the person must be allowed to reply too (setting)
 * @param {number} botUid 0: the bot is not checked
 */
async function check(tid, person, botUid) {
	if (!tid) {
		throw keyError('error.no-topic');
	}
	const [topic] = await topicsOf([tid]);
	const closed = closedReason(topic);
	// A topic the person cannot read is said missing: nothing is revealed.
	if (closed === 'missing' || (person.uid > 0 && !(await can('topics:read', topic.cid, person.uid)))) {
		throw keyError('error.topic-missing');
	}
	if (closed) {
		throw keyError(`error.topic-${closed}`);
	}
	if (person.checkReply && person.uid > 0 && !(await can('topics:reply', topic.cid, person.uid))) {
		throw keyError('error.topic-rights');
	}
	if (botUid && !(await can('topics:read', topic.cid, botUid) && await can('topics:reply', topic.cid, botUid))) {
		throw keyError('error.topic-bot-rights');
	}
	return { tid: topic.tid, cid: idOf(topic.cid), title: titleOf(topic) };
}

function titleOf(topic) {
	return decodeBasicEntities(String(topic.title || '')).slice(0, 255);
}

/** One right on many categories, asked once per category. */
function rightsOn(privilege, uid) {
	const known = new Map();
	return (cid) => {
		if (!known.has(cid)) {
			known.set(cid, can(privilege, cid, uid));
		}
		return known.get(cid);
	};
}

/** Display data of topics (title, address, category). */
async function present(topics) {
	const cids = Array.from(new Set(topics.map(t => t.cid)));
	const rows = cids.length ? await core.categories.getCategoriesFields(cids, ['name']) : [];
	const names = new Map(cids.map((cid, i) => [cid, decodeBasicEntities(String((rows[i] && rows[i].name) || ''))]));
	return topics.map(topic => ({
		tid: topic.tid,
		title: titleOf(topic),
		url: `${core.nconf.get('relative_path') || ''}/topic/${encodeURI(String(topic.slug || topic.tid))}`,
		category: names.get(topic.cid) || '',
		posts: idOf(topic.postcount),
		problem: closedReason(topic),
	}));
}

/**
 * Topics named by the cards and the feeds, for this person.
 * @returns {Promise<object>} tid -> { tid, title, url, category, posts, problem },
 *   { tid, hidden: true } when unreadable, or { tid, problem: 'missing' }
 */
async function describe(tids, uid) {
	const list = Array.from(new Set(tids.map(idOf).filter(Boolean))).slice(0, MAX_DESCRIBED);
	const out = {};
	if (!list.length) {
		return out;
	}
	const readable = rightsOn('topics:read', uid);
	const shown = [];
	for (const topic of await topicsOf(list)) {
		if (topic.missing) {
			out[topic.tid] = { tid: topic.tid, problem: 'missing' };
		// eslint-disable-next-line no-await-in-loop
		} else if (await readable(topic.cid)) {
			shown.push(topic);
		} else {
			out[topic.tid] = { tid: topic.tid, hidden: true, problem: '' };
		}
	}
	(await present(shown)).forEach((topic) => {
		out[topic.tid] = topic;
	});
	return out;
}

/* ---------- search ---------- */

/**
 * Topic meant by an address of this forum (/topic/12/..., /post/34) or by a
 * number alone. null: not an address; 0: an address, but of no topic here.
 */
async function tidOfAddress(text) {
	if (/^#?\d{1,15}$/.test(text)) {
		return idOf(text.replace('#', ''));
	}
	if (!/^(https?:\/\/|\/)/i.test(text)) {
		return null;
	}
	const home = new URL(`${forumUrl() || 'http://localhost'}/`);
	let url;
	try {
		url = new URL(text, home);
	} catch (err) {
		return 0;
	}
	const root = home.pathname.replace(/\/+$/, '');
	const named = host => host.toLowerCase().replace(/^www\./, '');
	if (named(url.host) !== named(home.host) || !url.pathname.startsWith(`${root}/`)) {
		return 0;
	}
	const m = /^\/(topic|post)\/(\d{1,15})(?:\/|$)/.exec(url.pathname.slice(root.length));
	if (!m) {
		return 0;
	}
	if (m[1] === 'topic') {
		return idOf(m[2]);
	}
	const [post] = await core.posts.getPostsFields([m[2]], ['tid']);
	return idOf(post && post.tid);
}

/** Lowercase, accents removed. */
function fold(text) {
	return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/** Topics found by the forum's search plugin, when there is one. */
async function fromSearchPlugin(text) {
	const { hooks } = core.plugins;
	if (typeof hooks.hasListeners !== 'function' || !hooks.hasListeners('filter:search.query')) {
		return [];
	}
	try {
		const result = await hooks.fire('filter:search.query', {
			index: 'topic', content: text, matchWords: 'all', cid: [], uid: [], searchData: {}, ids: [],
		});
		return ((result && result.ids) || []).map(idOf).filter(Boolean).slice(0, SCAN_BATCH);
	} catch (err) {
		log.verbose(`topic search by the search plugin failed: ${err.message}`);
		return [];
	}
}

/**
 * Topics where this person may send an article: readable by the person,
 * open, and where the bot can reply.
 * @returns {Promise<{topics: object[], problem: string}>} problem: why the
 *   topic of a pasted address is refused (error key), '' otherwise
 */
async function search({ query, uid, botUid, checkReply }) {
	const text = String(query || '').slice(0, MAX_QUERY).trim();
	const person = { uid: idOf(uid), checkReply };
	const tid = await tidOfAddress(text);
	if (tid !== null) {
		try {
			const { tid: found } = await check(tid || -1, person, botUid);
			return { topics: await present(await topicsOf([found])), problem: '' };
		} catch (err) {
			const key = /:(error\.[a-z-]+)\]\]$/.exec(err.message);
			if (!key) {
				throw err;
			}
			return { topics: [], problem: key[1] };
		}
	}
	const terms = fold(text).split(/\s+/).filter(Boolean).slice(0, 10);
	if (fold(text).length < MIN_QUERY || !terms.length) {
		return { topics: [], problem: '' };
	}
	const rights = [rightsOn('topics:read', person.uid)];
	if (checkReply) {
		rights.push(rightsOn('topics:reply', person.uid));
	}
	if (botUid) {
		rights.push(rightsOn('topics:read', botUid), rightsOn('topics:reply', botUid));
	}
	const kept = new Map();
	const keep = async (tids) => {
		for (const topic of tids.length ? await topicsOf(tids) : []) {
			if (kept.size >= MAX_RESULTS) {
				return;
			}
			const title = closedReason(topic) || kept.has(topic.tid) ? '' : fold(titleOf(topic));
			if (!title || !terms.every(term => title.includes(term))) {
				continue;
			}
			// eslint-disable-next-line no-await-in-loop
			const allowed = await Promise.all(rights.map(right => right(topic.cid)));
			if (allowed.every(Boolean)) {
				kept.set(topic.tid, topic);
			}
		}
	};
	// Active topics first: the ones people mean most of the time.
	for (let start = 0; start < SCAN_TOPICS && kept.size < MAX_RESULTS; start += SCAN_BATCH) {
		// eslint-disable-next-line no-await-in-loop
		const tids = await core.db.getSortedSetRevRange('topics:recent', start, start + SCAN_BATCH - 1);
		// eslint-disable-next-line no-await-in-loop
		await keep(tids);
		if (tids.length < SCAN_BATCH) {
			break;
		}
	}
	if (kept.size < MAX_RESULTS) {
		await keep(await fromSearchPlugin(text));
	}
	return { topics: await present(Array.from(kept.values())), problem: '' };
}

module.exports = {
	LONG_CHOICES,
	cardFields,
	wanted,
	leavesFixedTopic,
	shape,
	excerptOnly,
	longRule,
	check,
	describe,
	search,
	SCAN_TOPICS,
};
