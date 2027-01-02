'use strict';

/*
 * items.js
 * Rôle : les articles de la file, qu'ils soient encore en mémoire (non
 * décidés, mode éphémère) ou en base (fiche "feed-publisher:item:{iid}").
 * - Clé d'un article dans l'API : "m-{fid}-{hash}" en mémoire, "{iid}" en base.
 * - Une décision (mise de côté, planification, publication, composer)
 *   crée la fiche ; « ignorer » laisse une fiche légère (statut "ignored",
 *   durée et nombre bornés) et l'empreinte dans seen:{fid}.
 * - « Remettre dans Nouveaux » : la fiche passe au statut "queued", visible
 *   par tous les process et conservée même si le flux ne publie plus
 *   l'article (dans les deux modes de stockage).
 * - Liste filtrée et paginée : statut, flux, catégorie, plage de dates,
 *   recherche texte (sans accents ni casse), tri par date.
 * - Mode persistant (option) : les articles lus sont aussi stockés en base
 *   (statut "queued"), plafonnés par flux et au total.
 * - Ménage : durées de conservation des publiés, échecs, ignorés, empreintes
 *   et articles remis en file ou non décidés du mode persistant.
 * - Première décision sur un article en mémoire : réservation atomique
 *   (clé claim, commune à tous les process, 10 minutes) ; une carte restée
 *   affichée ailleurs ou un double clic reçoit « déjà traité ».
 * - « Revoir les articles retirés » : oublie les empreintes des articles qui
 *   n'ont plus de fiche (sujet purgé, retiré de la liste, ignoré expiré).
 * Ne fait pas : aucune publication (publisher.js).
 * Attention : chaque changement de statut passe par setStatus() pour que
 * fiche et index restent d'accord.
 */

const keys = require('./keys');
const settings = require('./settings');
const state = require('./state');
const cache = require('./cache');
const content = require('./content');
const history = require('./history');
const images = require('./images');
const targets = require('./targets');
const { BATCH_SIZE, PAGE_SIZE } = require('./constants');
const { keyError } = require('./errors');
const { core, log } = require('./nodebb');

const DB_STATUSES = keys.ITEM_STATUSES; // queued held scheduled moderation published failed ignored
const LIST_STATUSES = ['new', 'held', 'scheduled', 'moderation', 'published', 'failed', 'ignored'];
/** Statuses whose records can be removed from the list in one go. */
const CLEARABLE = Object.freeze(['published', 'failed', 'ignored']);
/** Excerpt kept on an ignored record (enough to recognise the article). */
const IGNORED_EXCERPT_BYTES = 600;
const MEMORY_KEY = /^m-(\d{1,15})-([0-9a-f]{64})$/;
const DB_KEY = /^\d{1,15}$/;
const REFILL_MIN_MS = 60 * 1000;
/** Lifetime of a claim: covers the time between the claim and the record (the fingerprint then takes over). */
const CLAIM_TTL_SEC = 10 * 60;
const DAY = 24 * 60 * 60 * 1000;

/** Last on-demand refill of a feed by this process (fid -> time). */
const refilled = new Map();

// Lazy requires: feeds.js loads this module too.
const feeds = () => require('./feeds');

/* ---------- keys and conversions ---------- */

function parseKey(key) {
	const text = String(key || '');
	const m = MEMORY_KEY.exec(text);
	if (m) {
		return { memory: true, fid: parseInt(m[1], 10), hash: m[2] };
	}
	if (DB_KEY.test(text) && parseInt(text, 10) > 0) {
		return { memory: false, iid: parseInt(text, 10) };
	}
	throw keyError('error.item-not-found');
}

const INT_FIELDS = ['iid', 'fid', 'date', 'cid', 'botUid', 'scheduledAt', 'tid', 'pid', 'decidedBy', 'decidedAt',
	'publishedAt', 'createdAt', 'attempts', 'queueTimestamp', 'parts', 'duplicateTid', 'targetTid', 'reply', 'dripFrom'];

function fromStore(raw) {
	if (!raw || !raw.iid) {
		return null;
	}
	const item = {};
	INT_FIELDS.forEach((field) => {
		item[field] = parseInt(raw[field], 10) || 0;
	});
	['hash', 'status', 'title', 'link', 'excerpt', 'image', 'author', 'tags', 'queueId', 'error', 'decidedLevel',
		'removedTags', 'useArticleDate', 'composeTitle', 'contentSource', 'contentNote', 'partsError', 'queueNonce', 'custom', 'topicTitle',
		'imageChoice', 'imageNote', 'hostedFile', 'target', 'textChoice', 'longChoice', 'longNote', 'relay'].forEach((field) => {
		item[field] = raw[field] === undefined || raw[field] === null ? '' : String(raw[field]);
	});
	try {
		item.categories = JSON.parse(raw.categories || '[]');
	} catch (err) {
		item.categories = [];
	}
	item.key = String(item.iid);
	return item;
}

function toStore(item) {
	const out = {};
	Object.entries(item).forEach(([key, value]) => {
		if (value === undefined || key === 'key') {
			return;
		}
		out[key] = key === 'categories' ? JSON.stringify(value || []) : value;
	});
	return out;
}

/** View of a memory entry, shaped like a stored item. */
function fromMemory(fid, entry) {
	return {
		key: `m-${fid}-${entry.hash}`,
		iid: 0,
		fid,
		hash: entry.hash,
		status: 'new',
		title: entry.title,
		link: entry.link,
		excerpt: entry.excerpt,
		image: entry.image,
		date: entry.date || 0,
		author: entry.author,
		categories: entry.categories || [],
		relay: entry.relay || '',
		cid: 0,
		botUid: 0,
		tags: '',
	};
}

/**
 * A date chosen by hand falls on a whole minute (the window has no seconds,
 * and the publisher rounds the others); a slot of the drip never does. The
 * time alone tells them apart: nothing more is stored, and the articles
 * scheduled by an earlier version are recognised too.
 */
const isHandDated = at => at % (60 * 1000) === 0;

/** How a scheduled article got its date: 'hand', 'drip' ('' in another status). */
function plannedAs(item) {
	return item.status === 'scheduled' ? (isHandDated(item.scheduledAt) ? 'hand' : 'drip') : '';
}

/* ---------- reading ---------- */

async function getStored(iid) {
	return fromStore(await core.db.getObject(keys.item(iid)));
}

/** Finds an item by its API key. Memory items must still be in this process's cache. */
async function get(key) {
	const parsed = parseKey(key);
	if (parsed.memory) {
		// Decided elsewhere (another process, another tab, another person):
		// the memory copy of this process may still be there; the fingerprint
		// in the database is what counts.
		if (await core.db.isSortedSetMember(keys.seen(parsed.fid), parsed.hash)) {
			cache.remove(parsed.fid, parsed.hash);
			throw keyError('error.already-decided');
		}
		const entry = cache.list(parsed.fid).find(e => e.hash === parsed.hash);
		if (!entry) {
			throw keyError('error.item-gone');
		}
		return fromMemory(parsed.fid, entry);
	}
	const item = await getStored(parsed.iid);
	if (!item) {
		throw keyError('error.item-not-found');
	}
	return item;
}

/** Lowercase, accents removed: "Été" -> "ete". */
function fold(text) {
	return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function matches(item, filter, feedById) {
	if (filter.fid && item.fid !== filter.fid) {
		return false;
	}
	if (filter.cid) {
		const feed = feedById.get(item.fid);
		const cid = item.cid || (feed && feed.cid) || 0;
		if (cid !== filter.cid) {
			return false;
		}
	}
	if (filter.planned && plannedAs(item) !== filter.planned) {
		return false;
	}
	const date = item.date || item.createdAt || 0;
	if (filter.from && date < filter.from) {
		return false;
	}
	if (filter.to && date > filter.to) {
		return false;
	}
	if (filter.terms.length) {
		const text = fold(`${item.title} ${item.excerpt}`);
		if (!filter.terms.every(term => text.includes(term))) {
			return false;
		}
	}
	return true;
}

/** Normalises list parameters coming from the ACP. */
function readFilter(query) {
	const q = query && typeof query === 'object' ? query : {};
	const int = v => (Number.isSafeInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
	const status = LIST_STATUSES.includes(q.status) ? q.status : 'new';
	return {
		status,
		fid: int(q.fid),
		cid: int(q.cid),
		from: int(q.from),
		to: int(q.to),
		terms: fold(String(q.q || '').slice(0, 200)).split(/\s+/).filter(Boolean).slice(0, 10),
		planned: q.status === 'scheduled' && ['drip', 'hand'].includes(q.planned) ? q.planned : '',
		sort: q.sort === 'asc' ? 'asc' : 'desc',
		page: Math.max(1, Math.min(int(q.page) || 1, 100000)),
		perPage: Math.max(5, Math.min(int(q.perPage) || PAGE_SIZE, 100)),
	};
}

/**
 * Ephemeral mode: a process whose cache holds nothing for a feed fetches it
 * once (the ACP may be served by another process than the loop), and again
 * when another process received newer articles, or when the older pages are due
 * (history.js: read after this, in the background). At most one refill per feed
 * and per minute in this process.
 */
async function refill(feedList) {
	const { paused, wiped } = state.get();
	if (paused || wiped) {
		return;
	}
	const conf = await settings.get();
	const now = Date.now();
	const lacks = feed => !cache.count(feed.fid) || feeds().isBehind(feed) || history.overdue(feed, conf);
	const todo = feedList.filter(feed => feed.enabled && feed.lastFetchAt && lacks(feed) &&
		now - (refilled.get(feed.fid) || 0) > REFILL_MIN_MS);
	const queue = todo.slice();
	const runners = Array.from({ length: Math.min(conf.parallelFetches, queue.length) }, async () => {
		while (queue.length) {
			const feed = queue.shift();
			refilled.set(feed.fid, Date.now());
			try {
				// eslint-disable-next-line no-await-in-loop
				await feeds().fetchFeed(feed.fid, { trigger: 'refill' });
			} catch (err) {
				log.verbose(`refill of feed ${feed.fid} skipped: ${err.message}`);
			}
		}
	});
	await Promise.all(runners);
}

/** Memory entries of every feed (newest first), already decided ones excluded. */
async function memoryItems(feedList) {
	const out = [];
	for (const feed of feedList) {
		const entries = cache.list(feed.fid);
		if (!entries.length) {
			continue;
		}
		// eslint-disable-next-line no-await-in-loop
		const seen = await core.db.isSortedSetMembers(keys.seen(feed.fid), entries.map(e => e.hash));
		entries.forEach((entry, i) => {
			if (!seen[i]) {
				out.push(fromMemory(feed.fid, entry));
			} else {
				// Decided by another process: this copy is of no use any more.
				cache.remove(feed.fid, entry.hash);
			}
		});
	}
	return out;
}

/** Stored items of one status, scanned in batches (bounded by the caps). */
async function storedItems(status) {
	const out = [];
	const total = await core.db.sortedSetCard(keys.itemsByStatus(status));
	for (let start = 0; start < total; start += BATCH_SIZE) {
		// eslint-disable-next-line no-await-in-loop
		const iids = await core.db.getSortedSetRevRange(keys.itemsByStatus(status), start, start + BATCH_SIZE - 1);
		// eslint-disable-next-line no-await-in-loop
		const raw = await core.db.getObjects(iids.map(iid => keys.item(iid)));
		raw.map(fromStore).filter(Boolean).forEach(item => out.push(item));
	}
	return out;
}

/** Number of items per status, for the tab badges and the dashboard. */
async function counts() {
	const conf = await settings.get();
	const result = {};
	await Promise.all(DB_STATUSES.map(async (status) => {
		result[status] = await core.db.sortedSetCard(keys.itemsByStatus(status));
	}));
	if (conf.storageMode === 'persistent') {
		result.new = result.queued;
	} else {
		const list = await feeds().list();
		result.new = (await memoryItems(list)).length + result.queued;
	}
	const now = Date.now();
	const since = days => core.db.sortedSetCount(keys.itemsByStatus('published'), now - (days * DAY), '+inf');
	[result.publishedToday, result.publishedWeek] = await Promise.all([since(1), since(7)]);
	return result;
}

/** Statuses whose cards show and change the image of the article. */
const WITH_IMAGE_LINE = Object.freeze(['new', 'queued', 'held', 'scheduled', 'failed']);

/**
 * Tells whether the articles of a feed get their page read for a
 * publication (content mode "auto", template using the text): only then is
 * the page's image used (see publisher.withLeadImage). One template lookup
 * per feed for a whole list.
 */
function pageReaders(conf) {
	const templates = require('./templates');
	const known = new Map();
	return (feed) => {
		// Same feed, but a reply has its own template and text (targets.shape).
		const key = feed ? [feed.fid, feed.asReply, feed.contentMode, feed.excerptOnly].join(':') : '';
		if (!known.has(key)) {
			known.set(key, (async () => {
				if (content.modeOf(feed, conf) !== 'auto') {
					return false;
				}
				const wants = templates.needs(await templates.forFeed(feed, conf));
				return wants.text || wants.content;
			})());
		}
		return known.get(key);
	};
}

/**
 * The queue, filtered and paginated.
 * @returns {Promise<{items, total, page, pageCount, filter, counts, oldest}>}
 */
async function list(query) {
	const filter = readFilter(query);
	const conf = await settings.get();
	const feedList = await feeds().list();
	const feedById = new Map(feedList.map(feed => [feed.fid, feed]));
	let all;
	if (filter.status === 'new') {
		if (conf.storageMode === 'persistent') {
			all = await storedItems('queued');
		} else {
			// Memory entries, plus the articles put back in the queue (stored).
			await refill(filter.fid ? feedList.filter(f => f.fid === filter.fid) : feedList);
			all = (await memoryItems(feedList)).concat(await storedItems('queued'));
		}
	} else {
		all = await storedItems(filter.status);
	}
	const kept = all.filter(item => matches(item, filter, feedById));
	const sortValue = item => (filter.status === 'scheduled' ? item.scheduledAt :
		(filter.status === 'published' ? item.publishedAt : (item.date || item.createdAt)));
	kept.sort((a, b) => (filter.sort === 'asc' ? sortValue(a) - sortValue(b) : sortValue(b) - sortValue(a)));
	const start = (filter.page - 1) * filter.perPage;
	const usesPage = pageReaders(conf);
	const page = await Promise.all(kept.slice(start, start + filter.perPage).map(async (item) => {
		const view = decorate(item, feedById);
		view.planned = plannedAs(item);
		view.excerpt = require('./ending').dropAsked(item.excerpt, feedById.get(item.fid));
		const feed = targets.shape(item, feedById.get(item.fid), conf);
		// What the card proposes for a reply: the feed's choice of text.
		view.feedText = content.modeOf(feedById.get(item.fid), conf) === 'excerpt' ? 'excerpt' : 'full';
		// Hand-edited articles show their new title (one read per edited article of the page only).
		const custom = item.custom === '1' && item.iid ? await content.loadCustom(item.iid) : null;
		if (custom && custom.title) {
			view.customTitle = custom.title;
		}
		// No image in the feed: the one of the article page, when it was read.
		// Never read here: imageWanted tells the page of the ACP to ask for it.
		// A hand-written text counts only when it shows that image.
		const body = custom ? custom.body : '';
		if (!item.image && item.link && (!body || body.includes('![')) && await usesPage(feed)) {
			const read = content.knownPageImage(item.link);
			const shown = !body || [read, require('./templates').escapeUrl(read)].some(url => url && body.includes(url));
			const known = read && !shown ? '' : read;
			view.image = known || '';
			view.imageWanted = known === null && WITH_IMAGE_LINE.includes(item.status) &&
				images.modeFor(item, feed, conf) !== 'none' && !state.get().paused;
		}
		// Image mode of the card and what this process already knows of the
		// image (nothing is downloaded to list the queue).
		view.imageMode = images.modeFor(item, feed, conf);
		view.imageCheck = view.image ? images.peek(view.image, view.imageMode === 'hosted') : null;
		// Same, if the person asks to host the image (choice kept by the page).
		view.imageCheckHosted = view.image ? images.peek(view.image, true) : null;
		return view;
	}));
	const dates = kept.map(item => item.date).filter(Boolean);
	return {
		items: page,
		total: kept.length,
		page: filter.page,
		pageCount: Math.max(1, Math.ceil(kept.length / filter.perPage)),
		filter: { ...filter, q: String((query && query.q) || '') },
		oldest: dates.length ? Math.min(...dates) : 0,
		counts: await counts(),
		// Why "Héberger l'image" cannot be chosen now ('' when it can).
		hostingProblem: await require('./hosting').unavailable(conf),
	};
}

/** All matching keys of a filter (for "select everything in the filter"). */
async function keysOf(query, max) {
	const result = await list({ ...query, page: 1, perPage: 100 });
	const pages = Math.min(result.pageCount, Math.ceil(max / 100));
	let out = result.items.map(item => item.key);
	for (let page = 2; page <= pages; page += 1) {
		// eslint-disable-next-line no-await-in-loop
		const next = await list({ ...query, page, perPage: 100 });
		out = out.concat(next.items.map(item => item.key));
	}
	return out.slice(0, max);
}

/** Adds what the card needs: feed name and defaults. */
function decorate(item, feedById) {
	const feed = feedById.get(item.fid);
	return {
		...item,
		feedName: feed ? feed.name : '',
		feedCid: feed ? feed.cid : 0,
		feedBotUid: feed ? feed.botUid : 0,
		feedTags: feed ? feed.tags : '',
		feedMode: feed ? feed.mode : '',
		feedTarget: feed ? feed.target : 'category',
		feedTargetTid: feed ? feed.targetTid : 0,
	};
}

/* ---------- writing ---------- */

/** Score used in the index of a status. */
function scoreFor(item) {
	if (item.status === 'scheduled') {
		return item.scheduledAt || Date.now();
	}
	if (item.status === 'published') {
		return item.publishedAt || Date.now();
	}
	return item.decidedAt || item.createdAt || Date.now();
}

/**
 * Reserves the first decision on an article that has no record yet. Atomic
 * in Redis and MongoDB (incrObjectField), so with several processes, two
 * people or a double click, only one wins; the others get "already decided".
 */
async function claim(fid, hash) {
	const key = keys.claim(fid, hash);
	const n = await core.db.incrObjectField(key, 'n');
	await core.db.expire(key, CLAIM_TTL_SEC); // every time: never a claim without an end
	if (n > 1) {
		throw keyError('error.already-decided');
	}
}

/**
 * Creates the stored record of an item (from memory or from an article read
 * by the persistent mode). The fingerprint goes to seen:{fid}. A decision
 * (any status but "queued") is claimed first: one record per article.
 */
async function materialize(source, fields) {
	if (fields.status !== 'queued') {
		await claim(source.fid, source.hash);
	}
	const iid = await core.db.incrObjectField(keys.counters(), 'iid');
	const now = Date.now();
	const item = {
		iid,
		fid: source.fid,
		hash: source.hash,
		title: source.title,
		link: source.link,
		excerpt: source.excerpt,
		image: source.image,
		date: source.date || 0,
		author: source.author || '',
		categories: source.categories || [],
		relay: source.relay || '',
		cid: source.cid || 0,
		botUid: source.botUid || 0,
		tags: source.tags || '',
		createdAt: now,
		attempts: 0,
		...fields,
	};
	await core.db.setObject(keys.item(iid), toStore(item));
	await core.db.sortedSetAdd(keys.itemsByStatus(item.status), scoreFor(item), iid);
	await core.db.sortedSetAdd(keys.itemsByFeed(item.fid), now, iid);
	await core.db.sortedSetAdd(keys.itemsAll(), now, iid);
	if (item.status === 'scheduled') {
		await core.db.sortedSetAdd(keys.itemsDue(), item.scheduledAt, iid);
	}
	if (item.status !== 'queued') {
		await core.db.sortedSetAdd(keys.seen(item.fid), now, item.hash);
		cache.remove(item.fid, item.hash);
		await core.db.deleteObjectField(keys.hashes(item.fid), item.hash).catch(() => {});
	}
	if (item.status !== 'queued' && item.status !== 'ignored') {
		// A decision: keep the full text this process holds for the publication.
		await content.capture(item);
	}
	return fromStore(toStore(item));
}

/** Changes the status of a stored item and keeps every index in step. */
async function setStatus(item, status, fields = {}) {
	if (status !== 'failed' && item.duplicateTid) {
		// The "probable duplicate" link belongs to that failure only.
		fields = { ...fields, duplicateTid: 0 };
	}
	const next = { ...item, ...fields, status };
	await core.db.sortedSetRemove(keys.itemsByStatus(item.status), item.iid);
	await core.db.setObject(keys.item(item.iid), toStore({ ...fields, status }));
	await core.db.sortedSetAdd(keys.itemsByStatus(status), scoreFor(next), item.iid);
	if (status === 'scheduled') {
		await core.db.sortedSetAdd(keys.itemsDue(), next.scheduledAt, item.iid);
	} else {
		await core.db.sortedSetRemove(keys.itemsDue(), item.iid);
	}
	if (item.status === 'queued' && status !== 'queued') {
		await core.db.sortedSetAdd(keys.seen(item.fid), Date.now(), item.hash);
		await core.db.deleteObjectField(keys.hashes(item.fid), item.hash);
		if (status !== 'ignored' && !(await content.load(item.iid))) {
			await content.capture(item);
		}
	}
	if (status === 'queued' && item.status !== 'queued') {
		// Back in the queue: the fingerprint is refreshed so that the memory
		// copy of the article stays hidden as long as this record lives, and
		// the persistent mode knows the article already has a record.
		await core.db.sortedSetAdd(keys.seen(item.fid), Date.now(), item.hash);
		await core.db.setObjectField(keys.hashes(item.fid), item.hash, item.iid);
	}
	if (status === 'ignored') {
		await content.remove(item.iid);
	}
	return { ...next, key: String(item.iid) };
}

/**
 * New date of a scheduled item, only if it is still scheduled at the date the
 * caller saw (moved, published or removed meanwhile: left as it is).
 */
async function moveDate(iid, from, to) {
	const item = await getStored(iid);
	if (!item || item.status !== 'scheduled' || item.scheduledAt !== from) {
		return false;
	}
	await core.db.setObjectField(keys.item(iid), 'scheduledAt', to);
	await core.db.sortedSetAdd(keys.itemsByStatus('scheduled'), to, iid);
	await core.db.sortedSetAdd(keys.itemsDue(), to, iid);
	const after = await getStored(iid);
	if (!after || after.status !== 'scheduled') {
		// Decided by someone between the two: no entry left behind.
		await core.db.sortedSetRemove([keys.itemsByStatus('scheduled'), keys.itemsDue()], iid);
		if (!after) {
			await core.db.delete(keys.item(iid));
		}
		return false;
	}
	return true;
}

/** Deletes a stored item and every index entry pointing to it. */
async function destroy(item) {
	await core.db.sortedSetRemove(
		DB_STATUSES.map(s => keys.itemsByStatus(s)).concat([keys.itemsDue(), keys.itemsAll(), keys.itemsByFeed(item.fid)]),
		item.iid
	);
	if (item.reply && item.pid) {
		await core.db.sortedSetRemove(keys.replies(), item.pid);
	} else if (item.tid) {
		await core.db.sortedSetRemove(keys.topics(), item.tid);
	}
	if (item.hash) {
		await core.db.deleteObjectField(keys.hashes(item.fid), item.hash).catch(() => {});
	}
	await core.db.deleteAll([keys.item(item.iid), keys.content(item.iid)]);
}

/** Light record of an ignored memory article (no full text, short excerpt). */
async function ignoreMemory(item, decidedBy) {
	return materialize({ ...item, excerpt: require('./sanitize').truncateBytes(item.excerpt || '', IGNORED_EXCERPT_BYTES) }, {
		status: 'ignored', decidedBy: decidedBy || 0, decidedAt: Date.now(),
	});
}

/** Keeps the number of ignored records under the cap (oldest out; the fingerprint stays). */
async function trimIgnored(conf) {
	const total = await core.db.sortedSetCard(keys.itemsByStatus('ignored'));
	if (total <= conf.ignoredMaxTotal) {
		return 0;
	}
	const iids = await core.db.getSortedSetRange(keys.itemsByStatus('ignored'), 0, total - conf.ignoredMaxTotal - 1);
	const raw = await core.db.getObjects(iids.map(iid => keys.item(iid)));
	for (const [i, data] of raw.entries()) {
		// eslint-disable-next-line no-await-in-loop
		await destroy(fromStore(data) || { iid: parseInt(iids[i], 10), fid: 0, hash: '', tid: 0 });
	}
	return iids.length;
}

/**
 * Removes every record of a status ("Vider l'onglet"). Fingerprints stay:
 * the articles do not come back in the queue. Topics stay on the forum.
 */
async function clearStatus(status) {
	if (!CLEARABLE.includes(status)) {
		throw keyError('error.invalid-status');
	}
	let removed = 0;
	for (;;) {
		// eslint-disable-next-line no-await-in-loop
		const iids = await core.db.getSortedSetRange(keys.itemsByStatus(status), 0, BATCH_SIZE - 1);
		if (!iids.length) {
			return removed;
		}
		// eslint-disable-next-line no-await-in-loop
		const raw = await core.db.getObjects(iids.map(iid => keys.item(iid)));
		for (const [i, data] of raw.entries()) {
			// eslint-disable-next-line no-await-in-loop
			await destroy(fromStore(data) || { iid: parseInt(iids[i], 10), fid: 0, hash: '', tid: 0 });
			removed += 1;
		}
		// eslint-disable-next-line no-await-in-loop
		await core.db.sortedSetRemove(keys.itemsByStatus(status), iids);
	}
}

/** Records a fingerprint as decided (skip). Memory entry removed. */
async function markSeen(fid, hash) {
	await core.db.sortedSetAdd(keys.seen(fid), Date.now(), hash);
	cache.remove(fid, hash);
}

const FINGERPRINT = /^[0-9a-f]{64}$/;
const REVIEW_BATCH = 500;

/**
 * "Revoir les articles retirés": forgets the fingerprints of a feed whose
 * article has no record any more (topic purged, removed from a list,
 * expired ignored record), so that the feed can bring them back. Decisions
 * of the last minutes (claim lifetime) are left alone: a record may be on
 * its way. Reads in batches; nothing is written but the removals.
 * @returns {Promise<number>} fingerprints forgotten
 */
async function forgetRemoved(fid) {
	const until = Date.now() - (CLAIM_TTL_SEC * 1000);
	const seen = (await core.db.getSortedSetRangeByScore(keys.seen(fid), 0, -1, '-inf', until)).filter(h => FINGERPRINT.test(h));
	if (!seen.length) {
		return 0;
	}
	const recorded = new Set();
	const iids = await core.db.getSortedSetRange(keys.itemsByFeed(fid), 0, -1);
	for (let start = 0; start < iids.length; start += REVIEW_BATCH) {
		// eslint-disable-next-line no-await-in-loop
		const rows = await core.db.getObjectsFields(iids.slice(start, start + REVIEW_BATCH).map(iid => keys.item(iid)), ['hash']);
		rows.forEach(row => row && row.hash && recorded.add(row.hash));
	}
	const gone = seen.filter(hash => !recorded.has(hash));
	for (let start = 0; start < gone.length; start += REVIEW_BATCH) {
		const batch = gone.slice(start, start + REVIEW_BATCH);
		// eslint-disable-next-line no-await-in-loop
		await core.db.sortedSetRemove(keys.seen(fid), batch);
		// eslint-disable-next-line no-await-in-loop
		await core.db.deleteAll(batch.map(hash => keys.claim(fid, hash)));
	}
	return gone.length;
}

/** The next listing may download this feed again at once (its copy was dropped). */
function allowRefill(fid) {
	refilled.delete(parseInt(fid, 10));
}

/** Changes the card fields of a stored item (destination, category, tags, bot, image, text). */
async function edit(item, changes) {
	const fields = {};
	if (changes.cid !== undefined) {
		fields.cid = Math.max(0, parseInt(changes.cid, 10) || 0);
	}
	if (changes.botUid !== undefined) {
		fields.botUid = Math.max(0, parseInt(changes.botUid, 10) || 0);
	}
	if (changes.tags !== undefined) {
		fields.tags = String(changes.tags || '').slice(0, 200);
	}
	if (changes.imageChoice !== undefined) {
		fields.imageChoice = images.choiceOf(changes.imageChoice);
	}
	Object.assign(fields, targets.cardFields(changes));
	// "Too long" was answered for another text: asked again.
	const differs = ['target', 'targetTid', 'textChoice'].some(key => key in fields && String(fields[key] || '') !== String(item[key] || ''));
	if (differs && !fields.longChoice) {
		fields.longChoice = '';
	}
	if (Object.keys(fields).length) {
		await core.db.setObject(keys.item(item.iid), fields);
	}
	return { ...item, ...fields };
}

/** Every stored item of a feed is removed with the feed (topics stay on the forum). */
async function removeFeedItems(fid) {
	let removed = 0;
	for (;;) {
		// eslint-disable-next-line no-await-in-loop
		const iids = await core.db.getSortedSetRange(keys.itemsByFeed(fid), 0, BATCH_SIZE - 1);
		if (!iids.length) {
			break;
		}
		// eslint-disable-next-line no-await-in-loop
		const raw = await core.db.getObjects(iids.map(iid => keys.item(iid)));
		for (const [i, data] of raw.entries()) {
			const item = fromStore(data) || { iid: parseInt(iids[i], 10), fid, hash: '', tid: 0 };
			// eslint-disable-next-line no-await-in-loop
			await destroy(item);
			removed += 1;
		}
		// eslint-disable-next-line no-await-in-loop
		await core.db.sortedSetRemove(keys.itemsByFeed(fid), iids);
	}
	await core.db.deleteAll([keys.hashes(fid), keys.itemsByFeed(fid)]);
	return removed;
}

/* ---------- persistent mode ---------- */

/**
 * Persistent mode: stores the articles read by a fetch as "queued" records,
 * once each, within the per-feed and total caps (oldest queued out first).
 */
async function storeQueued(fid, entries, conf) {
	if (!entries.length) {
		return 0;
	}
	const known = await core.db.getObjectFields(keys.hashes(fid), entries.map(e => e.hash));
	let stored = 0;
	for (const entry of entries) {
		if (known && known[entry.hash]) {
			continue;
		}
		// eslint-disable-next-line no-await-in-loop
		const item = await materialize({ ...entry, fid }, { status: 'queued' });
		// eslint-disable-next-line no-await-in-loop
		await core.db.setObjectField(keys.hashes(fid), entry.hash, item.iid);
		stored += 1;
	}
	await trimQueued(fid, conf);
	return stored;
}

async function trimQueued(fid, conf) {
	const evict = async (iids) => {
		const raw = await core.db.getObjects(iids.map(iid => keys.item(iid)));
		for (const data of raw) {
			const item = fromStore(data);
			if (item && item.status === 'queued') {
				// eslint-disable-next-line no-await-in-loop
				await destroy(item);
			}
		}
	};
	// Per feed: queued items of this feed beyond the cap.
	const feedIids = await core.db.getSortedSetRange(keys.itemsByFeed(fid), 0, -1);
	if (feedIids.length > conf.persistentMaxPerFeed) {
		const flags = await core.db.isSortedSetMembers(keys.itemsByStatus('queued'), feedIids);
		const queued = feedIids.filter((iid, i) => flags[i]);
		if (queued.length > conf.persistentMaxPerFeed) {
			await evict(queued.slice(0, queued.length - conf.persistentMaxPerFeed));
		}
	}
	const total = await core.db.sortedSetCard(keys.itemsByStatus('queued'));
	if (total > conf.persistentMaxTotal) {
		await evict(await core.db.getSortedSetRange(keys.itemsByStatus('queued'), 0, total - conf.persistentMaxTotal - 1));
	}
}

/* ---------- housekeeping ---------- */

async function purgeOlderThan(status, ms) {
	let removed = 0;
	for (;;) {
		// eslint-disable-next-line no-await-in-loop
		const iids = await core.db.getSortedSetRangeByScore(keys.itemsByStatus(status), 0, BATCH_SIZE, '-inf', Date.now() - ms);
		if (!iids.length) {
			return removed;
		}
		// eslint-disable-next-line no-await-in-loop
		const raw = await core.db.getObjects(iids.map(iid => keys.item(iid)));
		for (const [i, data] of raw.entries()) {
			// eslint-disable-next-line no-await-in-loop
			await destroy(fromStore(data) || { iid: parseInt(iids[i], 10), fid: 0, hash: '', tid: 0 }).catch(() => {});
			removed += 1;
		}
		// eslint-disable-next-line no-await-in-loop
		await core.db.sortedSetRemove(keys.itemsByStatus(status), iids);
	}
}

/** Daily cleanup: retention of published, failed, queued records and fingerprints. */
async function cleanup() {
	const conf = await settings.get();
	const removed = {
		published: await purgeOlderThan('published', conf.publishedRetentionDays * DAY),
		failed: await purgeOlderThan('failed', conf.failedRetentionDays * DAY),
		ignored: await purgeOlderThan('ignored', conf.ignoredRetentionDays * DAY),
		queued: await purgeOlderThan('queued', conf.persistentRetentionDays * DAY),
	};
	const fids = await core.db.getSortedSetRange(keys.feeds(), 0, -1);
	if (fids.length) {
		await core.db.sortedSetsRemoveRangeByScore(fids.map(fid => keys.seen(fid)), '-inf', Date.now() - (conf.seenRetentionDays * DAY));
	}
	return removed;
}

module.exports = {
	LIST_STATUSES,
	CLEARABLE,
	forgetRemoved,
	allowRefill,
	parseKey,
	get,
	getStored,
	list,
	keysOf,
	counts,
	materialize,
	setStatus,
	moveDate,
	isHandDated,
	destroy,
	edit,
	markSeen,
	removeFeedItems,
	ignoreMemory,
	trimIgnored,
	clearStatus,
	storeQueued,
	cleanup,
	fromStore,
	// exported for tests
	_fold: fold,
	_refilled: refilled,
};
