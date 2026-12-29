'use strict';

/*
 * duplicates.js
 * Rôle : le filet anti-doublon. Avant une publication, cherche sur TOUT le
 * forum un sujet qui parle déjà du même article :
 * - même lien (adresses comparées sans protocole, sans "www.", sans "/"
 *   final, sans ancre ni paramètres de suivi du type utm_*) ;
 * - ou même titre (sans accents, sans majuscules ni ponctuation ; titres
 *   d'au moins 12 caractères, pour éviter les faux positifs).
 * Trois lectures bornées, dans cet ordre, rien n'est stocké :
 * 1. les fiches « publié » du plugin (90 jours par défaut, 2 000 au plus) :
 *    leur lien est connu, même quand le sujet est découpé en suites ou
 *    porte la date de l'article ;
 * 2. les titres des 500 derniers sujets du forum, sur 30 jours ;
 * 3. les premiers messages de ces sujets, par paquets de 25, pour le lien ;
 *    pas ceux des sujets du plugin : il sait de quel article ils viennent, un
 *    lien qu'ils citent n'est pas un doublon (0.5.4).
 * Utile même sans le plugin : article repris par deux flux, nouvelle déjà
 * postée par un membre, plugin réinstallé ou « Tout effacer ».
 * Confidentialité : un sujet d'une catégorie que la personne ne peut pas
 * lire est signalé sans titre, ni lien, ni catégorie (pour une publication
 * automatique : ce que peut lire un invité).
 * Ne fait pas : aucune décision ; publisher.js demande confirmation (à la
 * main) ou met l'article en échec (publication automatique).
 * Attention : un sujet supprimé (corbeille) ne compte pas ; un sujet en file
 * de modération n'est pas encore créé et n'est donc pas vu.
 */

const { decodeBasicEntities } = require('./sanitize');
const keys = require('./keys');
const { core, log } = require('./nodebb');

const SCAN_TOPICS = 500;
const SCAN_DAYS = 30;
const POSTS_BATCH = 25;
/** Plugin's own published records looked at (newest first). */
const OWN_RECORDS = 2000;
const MIN_TITLE_CHARS = 12;
const MAX_LINKS_PER_POST = 200;
/** Longer addresses are not compared (a post may hold one on purpose). */
const MAX_LINK_LENGTH = 2048;
const DAY = 24 * 60 * 60 * 1000;
/** Query parameters that only track the visit: ignored when comparing links. */
const TRACKING = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|xtor|at_medium|at_campaign|ref|ref_src|igshid)$/i;
/** Addresses in a Markdown or plain text post (stops at spaces, quotes, brackets). */
const LINKS = /https?:\/\/[^\s<>"'`()[\]{}|\\^]+/gi;

/**
 * Comparable form of an address: host without "www.", path without the
 * final "/", no tracking parameter. Empty when not http(s).
 */
function canonicalLink(raw) {
	if (String(raw || '').length > MAX_LINK_LENGTH) {
		return '';
	}
	let url;
	try {
		url = new URL(String(raw || '').trim().replace(/&amp;/g, '&'));
	} catch (err) {
		return '';
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		return '';
	}
	const host = url.hostname.toLowerCase().replace(/^www\./, '');
	const params = Array.from(url.searchParams).filter(([name]) => !TRACKING.test(name))
		.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
	const query = params.length ? `?${new URLSearchParams(params).toString()}` : '';
	const path = url.pathname.replace(/\/+$/, '');
	return `${host}${url.port ? `:${url.port}` : ''}${path}${query}`;
}

/** Comparable form of a title: entities decoded, no accents, lowercase, letters and digits only. */
function normalTitle(raw) {
	return decodeBasicEntities(String(raw || ''))
		.normalize('NFD').replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim();
}

/** Canonical addresses found in a post (bounded). */
function linksIn(text) {
	const out = new Set();
	const found = (String(text || '').match(LINKS) || []).filter(raw => raw.length <= MAX_LINK_LENGTH);
	for (const raw of found.slice(0, MAX_LINKS_PER_POST)) {
		const link = canonicalLink(raw.replace(/[.,;:!?]+$/, ''));
		if (link) {
			out.add(link);
		}
	}
	return out;
}

/** True when the NodeBB functions this needs are there (otherwise the check is skipped). */
function available() {
	return typeof core.db.getSortedSetRevRangeByScore === 'function' &&
		typeof core.topics.getTopicsFields === 'function' &&
		typeof core.posts.getPostsFields === 'function';
}

const TOPIC_FIELDS = ['tid', 'cid', 'title', 'slug', 'mainPid', 'deleted'];

/** Usable topic (exists, not in the trash). */
function live(topic) {
	return !!(topic && parseInt(topic.tid, 10) > 0 && !parseInt(topic.deleted, 10));
}

/** 1. The plugin's own published records with this link: { topic, pid } (pid: published as a reply). */
async function fromOwnRecords(link) {
	const iids = await core.db.getSortedSetRevRange(keys.itemsByStatus('published'), 0, OWN_RECORDS - 1);
	if (!iids.length) {
		return null;
	}
	const records = await core.db.getObjectsFields(iids.map(iid => keys.item(iid)), ['link', 'tid', 'pid', 'reply']);
	const same = records.filter(r => r && parseInt(r.tid, 10) > 0 && canonicalLink(r.link) === link).slice(0, 20);
	if (!same.length) {
		return null;
	}
	const [topics, posts] = await Promise.all([
		core.topics.getTopicsFields(same.map(r => r.tid), TOPIC_FIELDS.slice()),
		core.posts.getPostsFields(same.map(r => r.pid), ['pid', 'deleted']),
	]);
	const isReply = r => parseInt(r.reply, 10) > 0;
	// A reply counts while its own message is there.
	const shown = post => !!(post && parseInt(post.pid, 10) > 0 && !parseInt(post.deleted, 10));
	const index = same.findIndex((r, i) => live(topics[i]) && (!isReply(r) || shown(posts[i])));
	if (index === -1) {
		return null;
	}
	return { topic: topics[index], pid: isReply(same[index]) ? parseInt(same[index].pid, 10) : 0 };
}

/** Topics created in the last days, on the whole forum, newest first. */
async function recentTopics() {
	const since = Date.now() - (SCAN_DAYS * DAY);
	const tids = await core.db.getSortedSetRevRangeByScore('topics:tid', 0, SCAN_TOPICS, '+inf', since);
	if (!tids.length) {
		return [];
	}
	return (await core.topics.getTopicsFields(tids, TOPIC_FIELDS)).filter(live);
}

/** 3. A recent topic, not one of the plugin's, whose first post holds the link. */
async function fromFirstPosts(topics, link) {
	const own = topics.length ? await core.db.sortedSetScores(keys.topics(), topics.map(t => t.tid)) : [];
	const withPost = topics.filter((t, i) => !own[i] && parseInt(t.mainPid, 10) > 0);
	for (let start = 0; start < withPost.length; start += POSTS_BATCH) {
		const batch = withPost.slice(start, start + POSTS_BATCH);
		// eslint-disable-next-line no-await-in-loop
		const posts = await core.posts.getPostsFields(batch.map(t => t.mainPid), ['content']);
		const index = posts.findIndex(post => post && linksIn(post.content).has(link));
		if (index !== -1) {
			return batch[index];
		}
	}
	return null;
}

/**
 * What may be shown about the topic found: everything when the person (or,
 * for an automatic publication, a guest) can read its category; otherwise
 * only that a duplicate exists.
 */
async function describe(topic, reason, uid, pid = 0) {
	const tid = parseInt(topic.tid, 10);
	const cid = parseInt(topic.cid, 10);
	const viewer = parseInt(uid, 10) > 0 ? parseInt(uid, 10) : 0;
	const visible = cid > 0 && await core.privileges.categories.can('topics:read', cid, viewer);
	if (!visible) {
		return { tid, reason, hidden: true };
	}
	const [category] = await core.categories.getCategoriesFields([cid], ['name']);
	const slug = String(topic.slug || tid);
	return {
		tid,
		reason,
		hidden: false,
		title: decodeBasicEntities(String(topic.title || '')).slice(0, 255),
		url: `${core.nconf.get('relative_path') || ''}${pid ? `/post/${pid}` : `/topic/${encodeURI(slug)}`}`,
		category: decodeBasicEntities(String((category && category.name) || '')).slice(0, 255),
	};
}

/**
 * Looks on the whole forum for a topic that already carries this article.
 * @param {{titles: string[], link: string, uid: number}} wanted uid: the
 *   person publishing (0 for an automatic publication)
 * @returns {Promise<{tid, reason, hidden, title?, url?, category?}|null>}
 *   reason: "link" (topic made from this article), "reply" (already published
 *   in this topic, url is the message), "title" or "cited" (a member's topic
 *   whose first post links to the article)
 */
async function find(wanted) {
	if (!available()) {
		log.verbose('duplicate check skipped: this NodeBB lacks a needed function');
		return null;
	}
	const link = canonicalLink(wanted && wanted.link);
	const titles = new Set(((wanted && wanted.titles) || []).map(normalTitle).filter(t => t.length >= MIN_TITLE_CHARS));
	if (!link && !titles.size) {
		return null;
	}
	const { uid } = wanted;
	if (link) {
		const own = await fromOwnRecords(link);
		if (own) {
			return describe(own.topic, own.pid ? 'reply' : 'link', uid, own.pid);
		}
	}
	const topics = await recentTopics();
	// Titles first: no post to read.
	const byTitle = topics.find(t => titles.has(normalTitle(t.title)));
	if (byTitle) {
		return describe(byTitle, 'title', uid);
	}
	const byLink = link ? await fromFirstPosts(topics, link) : null;
	return byLink ? describe(byLink, 'cited', uid) : null;
}

module.exports = {
	find,
	canonicalLink,
	normalTitle,
	linksIn,
	SCAN_TOPICS,
	SCAN_DAYS,
};
