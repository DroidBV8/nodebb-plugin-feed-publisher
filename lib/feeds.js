'use strict';

/*
 * feeds.js
 * Rôle : les flux. Création, modification, suppression (avec leurs données),
 * ordre d'affichage, récupération (boucle ou bouton), santé, flux morts,
 * test à blanc d'une URL.
 * Stockage : "feed-publisher:feed:{fid}" (réglages + état dans le même hash),
 * "feed-publisher:stats:{fid}" (compteurs), "feed-publisher:feeds" (ordre),
 * "feed-publisher:feeds:due" (prochaine récupération des flux actifs).
 * Les articles lus vont dans le cache mémoire (cache.js), jamais en base.
 * Ne fait pas : aucune publication (publisher.js) ; aucun téléchargement direct
 * (fetcher.js) ; aucune lecture du XML ou du HTML du web (reader.js, dans un
 * fil séparé : un flux piégé ne bloque pas le forum).
 * Attention : une récupération peut finir après la suppression du flux ou
 * après « Tout effacer » ; on revérifie donc avant d'écrire, pour ne jamais
 * recréer une clé orpheline.
 */

const keys = require('./keys');
const settings = require('./settings');
const state = require('./state');
const audit = require('./audit');
const cache = require('./cache');
const content = require('./content');
const fetcher = require('./fetcher');
const history = require('./history');
const reader = require('./reader');
const sanitize = require('./sanitize');
const crypto = require('node:crypto');
const { readRules } = require('./strip');
const { CHANNELS, FEED_SCHEMA, HISTORY, MANUAL_FETCH_MIN_MS, NAMESPACE, PRIVILEGES } = require('./constants');
const { keyError } = require('./errors');
const { core, log, forumUrl, has } = require('./nodebb');
const pkg = require('../package.json');

const STATS_FIELDS = ['fetches', 'notModified', 'errors', 'received', 'published', 'skipped', 'failed', 'deleted'];
const INT_STATE_FIELDS = ['fid', 'createdAt', 'createdBy', 'updatedAt', 'lastFetchAt', 'lastSuccessAt', 'lastErrorAt',
	'failures', 'nextFetchAt', 'lastEntryCount', 'lastNewCount', 'lastRefusedCount', 'receivedUntil', 'receivedFrom', 'limitedTo'];
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 30;
const MAX_DUE_PER_RUN = 50;
const MAX_PARALLEL_TESTS = 2;
const PREVIEW_ENTRIES = 10;
const PREVIEW_EXCERPT_CHARS = 300;

/** Feeds being fetched by this process (a feed is never fetched twice at once). */
const inFlight = new Set();
/**
 * What this process got when it last read each feed: fid -> { etag,
 * lastModified, until, at }. The database only knows the last reading, whichever
 * process made it. Bounded: one small entry per feed.
 */
const lastRead = new Map();
const LAST_READ_MAX = 2000;
/** This process, in pubsub messages (a process ignores its own). */
const PROCESS_ID = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
let subscribed = false;
let testsInFlight = 0;

/* ---------- conversions ---------- */

/** Parses a stored feed hash into typed values. */
function fromStore(raw) {
	if (!raw) {
		return null;
	}
	const feed = {};
	for (const field of FEED_SCHEMA) {
		const value = raw[field.key];
		if (field.type === 'int') {
			feed[field.key] = parseInt(value, 10) || 0;
		} else if (field.type === 'bool') {
			feed[field.key] = value === '1' || value === 1 || value === true || value === 'true';
		} else {
			feed[field.key] = value === undefined || value === null ? '' : String(value);
		}
	}
	INT_STATE_FIELDS.forEach((key) => {
		feed[key] = parseInt(raw[key], 10) || 0;
	});
	['etag', 'lastModified', 'lastStatus', 'lastErrorCode', 'lastErrorDetail', 'disabledReason', 'feedTitle', 'siteUrl']
		.forEach((key) => {
			feed[key] = raw[key] ? String(raw[key]) : '';
		});
	return feed;
}

function toStore(values) {
	const out = {};
	for (const [key, value] of Object.entries(values)) {
		out[key] = typeof value === 'boolean' ? (value ? 1 : 0) : value;
	}
	return out;
}

function fromStats(raw) {
	const stats = {};
	STATS_FIELDS.forEach((key) => {
		stats[key] = parseInt(raw && raw[key], 10) || 0;
	});
	return stats;
}

/* ---------- validation ---------- */

/** "a, b,,a" -> "a, b" (light cleanup; NodeBB tag rules are applied at publication). */
function normaliseTags(raw) {
	const seen = new Set();
	String(raw || '').split(',').forEach((part) => {
		const tag = sanitize.stripControls(part).trim().slice(0, MAX_TAG_LENGTH);
		if (tag && seen.size < MAX_TAGS) {
			seen.add(tag);
		}
	});
	return Array.from(seen).join(', ');
}

async function checkCategory(cid) {
	if (!cid) {
		return true;
	}
	if (!has('categories')) {
		return false;
	}
	return !!(await core.categories.exists(cid));
}

/** Resolves a bot username to a uid. Administrators are refused. */
async function resolveBot(username) {
	const name = String(username || '').trim();
	if (!name) {
		return { ok: true, uid: 0 };
	}
	if (!has('user.lookup')) {
		return { ok: false, error: 'invalid' };
	}
	const uid = parseInt(await core.user.getUidByUsername(name), 10);
	if (!uid) {
		return { ok: false, error: 'not-found' };
	}
	if (await core.user.isAdministrator(uid)) {
		return { ok: false, error: 'admin' };
	}
	// Only the bots registered in the plugin can publish.
	const problem = await require('./bots').problemFor(uid, 'admin');
	if (problem === 'bot-not-registered') {
		return { ok: false, error: 'not-registered' };
	}
	return { ok: true, uid };
}

/**
 * Validates feed input. Unknown fields are ignored.
 * @param {object} input raw values from the ACP
 * @param {{create: boolean, current?: object, uid?: number, imageChecked?: boolean}} options
 *   create: required fields and defaults apply; current: the feed being changed;
 *   uid: who saves it; imageChecked: the fallback image was checked just before
 * @returns {Promise<{values: object, errors: string[]}>} errors are field keys
 */
async function validate(input, { create, current = null, uid = 0, imageChecked = false }) {
	const data = input && typeof input === 'object' ? input : {};
	const conf = await settings.get();
	const ports = fetcher.parsePorts(conf.allowedPorts);
	const values = {};
	const errors = [];

	for (const field of FEED_SCHEMA) {
		const given = Object.prototype.hasOwnProperty.call(data, field.key) && data[field.key] !== undefined;
		if (field.key === 'botUid') {
			continue; // handled through botUsername below
		}
		if (!given) {
			if (create) {
				if (field.required) {
					errors.push(field.key);
				} else {
					values[field.key] = field.defaultFrom ? conf[field.defaultFrom] : field.default;
				}
			}
			continue;
		}
		if (field.type === 'url') {
			const raw = String(data[field.key] || '').trim();
			if (!raw && !field.required) {
				values[field.key] = '';
				continue;
			}
			try {
				values[field.key] = fetcher.validateUrl(raw, ports).href;
			} catch (err) {
				errors.push(field.key);
			}
			continue;
		}
		const result = settings.coerce(field, data[field.key]);
		if (!result.ok || (field.required && result.value === '')) {
			errors.push(field.key);
			continue;
		}
		values[field.key] = field.key === 'tags' ? normaliseTags(result.value) : result.value;
		if (field.key === 'name') {
			values.name = sanitize.stripControls(values.name);
		}
	}

	// The fallback image is shown as is: an https image that shows, checked
	// now (download, type, size, hotlink protection).
	if (values.fallbackImage && !imageChecked && !errors.includes('fallbackImage') && await require('./images').checkFallback(values.fallbackImage)) {
		errors.push('fallbackImage');
	}
	if (values.cid && !(await checkCategory(values.cid))) {
		errors.push('cid');
	}
	if (values.templateId && !(await require('./templates').get(values.templateId))) {
		errors.push('templateId');
	}
	if (values.replyTemplateId && !(await require('./templates').get(values.replyTemplateId))) {
		errors.push('replyTemplateId');
	}

	if (Object.prototype.hasOwnProperty.call(data, 'botUsername')) {
		const bot = await resolveBot(data.botUsername);
		if (bot.ok) {
			values.botUid = bot.uid;
		} else {
			errors.push({ admin: 'botAdmin', 'not-registered': 'botNotRegistered' }[bot.error] || 'botUid');
		}
	} else if (create) {
		values.botUid = 0;
	}

	const problem = await checkDestination({ ...current, ...values }, current, uid);
	if (problem) {
		errors.push(problem);
	}
	return { values, errors };
}

/**
 * "Où publier": an automatic feed has nobody to choose on the card; a topic
 * chosen in advance must be open to the person and to the bot. A topic that
 * did not change is not checked again: a feed whose topic was locked since
 * can still be edited. @returns {Promise<string>} field refused, or ''
 */
async function checkDestination(feed, current, uid) {
	if (feed.target === 'ask' && feed.mode === 'auto') {
		return 'target';
	}
	if (feed.target !== 'topic') {
		return '';
	}
	if (current && current.target === 'topic' && current.targetTid && current.targetTid === feed.targetTid) {
		return '';
	}
	try {
		const botUid = feed.botUid || await require('./bots').defaultUid();
		await require('./targets').check(feed.targetTid, { uid, checkReply: false }, botUid);
		return '';
	} catch (err) {
		if (!String(err.message).startsWith('[[')) {
			throw err;
		}
		return 'targetTid';
	}
}

/* ---------- reading ---------- */

async function exists(fid) {
	return core.db.isSortedSetMember(keys.feeds(), fid);
}

async function get(fid) {
	return fromStore(await core.db.getObject(keys.feed(fid)));
}

async function getOrFail(fid) {
	const feed = (await exists(fid)) ? await get(fid) : null;
	if (!feed) {
		throw keyError('error.feed-not-found');
	}
	return feed;
}

/** Health badge of a feed. */
function healthOf(feed) {
	if (feed.disabledReason === 'dead') {
		return 'dead';
	}
	if (!feed.enabled) {
		return 'disabled';
	}
	// Never fetched, or revived and not fetched since.
	if (!feed.lastFetchAt || !feed.lastStatus) {
		return 'pending';
	}
	if (feed.failures > 0) {
		return 'failing';
	}
	// Error of this server (reader.TEMPORARY), not counted: tried again next time.
	return feed.lastStatus === 'error' ? 'pending' : 'ok';
}

/** Adds display data (health, stats, bot name, category name, cache size). */
async function decorate(feedsList) {
	if (!feedsList.length) {
		return [];
	}
	const fids = feedsList.map(f => f.fid);
	const statsRaw = await core.db.getObjects(fids.map(fid => keys.stats(fid)));
	const botUids = Array.from(new Set(feedsList.map(f => f.botUid).filter(Boolean)));
	const cids = Array.from(new Set(feedsList.map(f => f.cid).filter(Boolean)));
	const [bots, categories] = await Promise.all([
		botUids.length ? core.user.getUsersFields(botUids, ['username']) : [],
		cids.length && has('categories') ? core.categories.getCategoriesFields(cids, ['name']) : [],
	]);
	const botNames = new Map(botUids.map((uid, i) => [uid, bots[i] && bots[i].username]));
	const catNames = new Map(cids.map((cid, i) => [cid, categories[i] && categories[i].name]));
	return feedsList.map((feed, i) => {
		const stats = fromStats(statsRaw[i]);
		return {
			...feed,
			health: healthOf(feed),
			stats,
			// Share of the received articles that became a topic. "received" only
			// counts from its creation (0.2): capped at 100 %.
			publishRate: stats.received ? Math.min(100, Math.round((stats.published / stats.received) * 100)) : null,
			botUsername: botNames.get(feed.botUid) || '',
			categoryName: catNames.get(feed.cid) || '',
			cached: cache.count(feed.fid),
		};
	});
}

/** Every feed, in display order, with health and statistics. */
async function list() {
	const fids = (await core.db.getSortedSetRange(keys.feeds(), 0, -1)).map(v => parseInt(v, 10)).filter(Boolean);
	if (!fids.length) {
		return [];
	}
	const raw = await core.db.getObjects(fids.map(fid => keys.feed(fid)));
	return decorate(raw.map(fromStore).filter(Boolean));
}

/** Raw feed (typed values) or null, for publication. */
async function getRaw(fid) {
	return (await exists(fid)) ? get(fid) : null;
}

async function getDecorated(fid) {
	const [feed] = await decorate([await getOrFail(fid)]);
	return feed;
}

async function count() {
	return core.db.sortedSetCard(keys.feeds());
}

/* ---------- writing ---------- */

function nextFetchAt(intervalMin, now = Date.now()) {
	// Up to 10 % random delay so that feeds added together do not fetch together.
	return now + Math.round(intervalMin * 60 * 1000 * (1 + (Math.random() * 0.1)));
}

async function scheduleOrUnschedule(fid, enabled, at) {
	if (enabled) {
		await core.db.sortedSetAdd(keys.feedsDue(), at, fid);
	} else {
		await core.db.sortedSetRemove(keys.feedsDue(), fid);
	}
}

/**
 * Creates a feed. from: the feed it is a copy of (its topic is not checked again).
 * @returns {Promise<object>} the decorated feed
 */
async function create(input, uid, { silent = false, from = null, imageChecked = false } = {}) {
	const conf = await settings.get();
	if ((await count()) >= conf.maxFeeds) {
		throw keyError('error.max-feeds', conf.maxFeeds);
	}
	const { values, errors } = await validate(input, { create: true, uid, current: from, imageChecked });
	if (errors.length) {
		throw keyError('error.invalid-feed', errors.join(' '));
	}
	const fid = await core.db.incrObjectField(keys.counters(), 'fid');
	const now = Date.now();
	await core.db.setObject(keys.feed(fid), toStore({
		...values,
		fid,
		createdAt: now,
		createdBy: uid || 0,
		updatedAt: now,
		failures: 0,
		nextFetchAt: now,
	}));
	await core.db.sortedSetAdd(keys.feeds(), now, fid);
	// A new feed is fetched at the next loop run.
	await scheduleOrUnschedule(fid, values.enabled, now);
	if (!silent) {
		await audit.add({ uid, type: 'feed', action: 'create', data: { fid, name: values.name } });
	}
	return getDecorated(fid);
}

async function update(fid, input, uid, { silent = false, imageChecked = false } = {}) {
	const feed = await getOrFail(fid);
	const { values, errors } = await validate(input, { create: false, current: feed, uid, imageChecked });
	if (errors.length) {
		throw keyError('error.invalid-feed', errors.join(' '));
	}
	const changes = { ...values, updatedAt: Date.now() };
	if (values.url && values.url !== feed.url) {
		// Another address: forget the conditional headers and the cache.
		Object.assign(changes, { etag: '', lastModified: '', receivedUntil: 0, receivedFrom: 0, limitedTo: 0, failures: 0, lastErrorCode: '', lastErrorDetail: '', lastRefusedCount: 0, nextFetchAt: Date.now() });
		cache.clearFeed(fid);
		history.forget(fid);
		content.forgetFeed(fid);
	}
	if (values.intervalMin && values.intervalMin !== feed.intervalMin && !changes.nextFetchAt) {
		changes.nextFetchAt = nextFetchAt(values.intervalMin, feed.lastFetchAt || Date.now());
	}
	const enabled = Object.prototype.hasOwnProperty.call(values, 'enabled') ? values.enabled : feed.enabled;
	if (values.enabled === true && !feed.enabled) {
		Object.assign(changes, { disabledReason: '', failures: 0, lastStatus: '', nextFetchAt: Date.now() });
	}
	if (values.enabled === false) {
		changes.disabledReason = 'manual';
	}
	await core.db.setObject(keys.feed(fid), toStore(changes));
	await scheduleOrUnschedule(fid, enabled, changes.nextFetchAt || feed.nextFetchAt || Date.now());
	const isNew = key => values[key] !== undefined && values[key] !== feed[key];
	if (isNew('removeRules') || (enabled && (isNew('maxAgeDays') || isNew('maxEntries')))) {
		// Every process reads the articles again, cleaned in the new way or up to
		// the new age. The cards of a disabled feed could not come back: only
		// their texts go.
		forgetCopies(fid, enabled);
		core.pubsub.publish(CHANNELS.feedCache, { fid, from: PROCESS_ID, textsOnly: !enabled });
	}
	const changed = Object.keys(values).filter(key => values[key] !== feed[key]);
	if (changed.length && !silent) {
		await audit.add({ uid, type: 'feed', action: 'update', data: { fid, name: feed.name, changed } });
	}
	return getDecorated(fid);
}

async function setEnabled(fid, enabled, uid) {
	const feed = await getOrFail(fid);
	const now = Date.now();
	const changes = enabled ?
		{ enabled: 1, disabledReason: '', failures: 0, lastStatus: '', nextFetchAt: now, updatedAt: now } :
		{ enabled: 0, disabledReason: 'manual', updatedAt: now };
	await core.db.setObject(keys.feed(fid), changes);
	await scheduleOrUnschedule(fid, enabled, now);
	await audit.add({ uid, type: 'feed', action: enabled ? 'enable' : 'disable', data: { fid, name: feed.name } });
	return getDecorated(fid);
}

/** Deletes a feed and every key attached to it. Published topics stay. */
async function remove(fid, uid) {
	const feed = await getOrFail(fid);
	await core.db.sortedSetRemove([keys.feeds(), keys.feedsDue()], fid);
	await require('./items').removeFeedItems(fid);
	await core.db.deleteAll([keys.feed(fid), keys.stats(fid), keys.seen(fid), keys.itemsByFeed(fid), keys.hashes(fid)]);
	cache.clearFeed(fid);
	lastRead.delete(fid);
	history.forget(fid);
	content.forgetFeed(fid);
	await audit.add({ uid, type: 'feed', action: 'delete', data: { fid, name: feed.name } });
	return { fid };
}

/** Copies the settings of a feed (not its state nor its statistics). */
async function duplicate(fid, uid, name) {
	const feed = await getOrFail(fid);
	const input = {};
	FEED_SCHEMA.forEach((field) => {
		if (field.key !== 'botUid') {
			input[field.key] = feed[field.key];
		}
	});
	input.name = String(name || `${feed.name} (2)`).slice(0, 100);
	const copy = await create(input, uid, { silent: true, from: feed });
	if (feed.botUid) {
		await core.db.setObjectField(keys.feed(copy.fid), 'botUid', feed.botUid);
	}
	await audit.add({ uid, type: 'feed', action: 'duplicate', data: { fid: copy.fid, from: fid, name: copy.name } });
	return getDecorated(copy.fid);
}

/** Saves the display order. The list must contain every feed exactly once. */
async function reorder(fids, uid, { silent = false } = {}) {
	const current = (await core.db.getSortedSetRange(keys.feeds(), 0, -1)).map(String);
	const wanted = (Array.isArray(fids) ? fids : []).map(String);
	const same = wanted.length === current.length && new Set(wanted).size === wanted.length &&
		wanted.every(fid => current.includes(fid));
	if (!same) {
		throw keyError('error.feed-order');
	}
	await core.db.sortedSetAdd(keys.feeds(), wanted.map((fid, i) => i + 1), wanted);
	if (!silent) {
		await audit.add({ uid, type: 'feed', action: 'reorder' });
	}
	return list();
}

/* ---------- fetching ---------- */

function userAgent(conf) {
	return conf.userAgent || `NodeBB-Feed-Publisher/${pkg.version} (+${forumUrl()})`;
}

function fetchOptions(conf, extra = {}) {
	return {
		timeoutMs: conf.fetchTimeoutSec * 1000,
		maxBytes: conf.fetchMaxSizeMb * 1024 * 1024,
		ports: conf.allowedPorts,
		userAgent: userAgent(conf),
		...extra,
	};
}

/** Language of the forum: words written in the articles ("Voir la vidéo"). */
function forumLang() {
	return String(core.meta.config.defaultLang || '');
}

/** remove: blocks of "Éléments à retirer" (the reader takes them out of the HTML). */
function parseLimits(conf, feed) {
	return {
		titleMaxLength: conf.titleMaxLength,
		excerptMaxBytes: conf.excerptMaxBytes,
		lang: forumLang(),
		remove: readRules(feed && feed.removeRules).blocks,
	};
}

function cacheLimits(conf) {
	return {
		maxItems: conf.cacheMaxItems,
		maxPerFeed: conf.cacheMaxPerFeed,
		maxBytes: conf.cacheMaxMb * 1024 * 1024,
		ttlMs: conf.cacheTtlHours * 60 * 60 * 1000,
	};
}

/** Applies the cache limits of the current settings (cheap, called often). */
async function configureCache() {
	const conf = await settings.get();
	cache.configure(cacheLimits(conf));
	content.configure(conf);
}

/**
 * Keeps the newest entries within the age and count limits of the feed.
 * @returns {{kept: object[], tooOld: number, overLimit: number}}
 */
function selectEntries(items, feed, conf, now = Date.now()) {
	const maxAgeDays = feed.maxAgeDays || conf.maxArticleAgeDays;
	const maxEntries = history.maxEntries(feed, conf);
	const oldest = now - (maxAgeDays * 24 * 60 * 60 * 1000);
	const dated = items.every(item => item.date);
	const ordered = dated ? items.slice().sort((a, b) => b.date - a.date) : items.slice();
	let tooOld = 0;
	const fresh = ordered.filter((item) => {
		if (item.date && item.date < oldest) {
			tooOld += 1;
			return false;
		}
		return true;
	});
	return { kept: fresh.slice(0, maxEntries), tooOld, overLimit: Math.max(0, fresh.length - maxEntries) };
}

/** Writes the result of a fetch, unless the feed or the data disappeared meanwhile. */
async function saveFetchState(fid, changes, statsIncrements) {
	if (state.get().wiped || !(await exists(fid))) {
		return false;
	}
	await core.db.setObject(keys.feed(fid), toStore(changes));
	await Promise.all(Object.entries(statsIncrements)
		.filter(([, by]) => by)
		.map(([field, by]) => core.db.incrObjectFieldBy(keys.stats(fid), field, by)));
	return true;
}

/** Users told about a dead feed: administrators and managers. */
async function alertRecipients() {
	const uids = new Set();
	const add = list => (list || []).forEach((uid) => {
		const n = parseInt(uid, 10);
		if (n > 0) {
			uids.add(n);
		}
	});
	add(await core.groups.getMembers('administrators', 0, -1));
	add(await core.groups.getMembers(`cid:0:privileges:${PRIVILEGES.manage}`, 0, -1));
	const groupNames = await core.groups.getMembers(`cid:0:privileges:groups:${PRIVILEGES.manage}`, 0, -1);
	for (const name of groupNames || []) {
		// eslint-disable-next-line no-await-in-loop
		add(await core.groups.getMembers(name, 0, 199));
	}
	return Array.from(uids).slice(0, 200);
}

async function notifyDead(feed) {
	if (!has('notifications')) {
		return;
	}
	try {
		const uids = await alertRecipients();
		if (!uids.length) {
			return;
		}
		const safeName = feed.name.replace(/[[\],%]/g, ' ');
		const notification = await core.notifications.create({
			bodyShort: `[[${NAMESPACE}:notif.feed-dead, ${safeName}]]`,
			nid: `${NAMESPACE}:feed-dead:${feed.fid}:${Date.now()}`,
			path: '/admin/plugins/feed-publisher#feeds',
			from: 0,
		});
		if (notification) {
			await core.notifications.push(notification, uids);
		}
	} catch (err) {
		log.warn(`could not send the dead feed notification: ${err.message}`);
	}
}

/** A person may fetch a feed once per MANUAL_FETCH_MIN_MS (protects the remote site). */
function checkManualFetch(feed) {
	const elapsed = Date.now() - (feed.lastFetchAt || 0);
	if (feed.lastFetchAt && elapsed < MANUAL_FETCH_MIN_MS) {
		throw keyError('error.fetch-too-soon', Math.ceil((MANUAL_FETCH_MIN_MS - elapsed) / 1000));
	}
}

/**
 * "Revoir les articles retirés" (Manager): the articles of this feed that no
 * longer have any record (topic purged, removed from a list, expired
 * ignored record) are forgotten, then the feed is downloaded in full at
 * once: those still in the feed come back to "Nouveaux" (an automatic feed
 * schedules them, as any new article). The other processes drop their copy
 * of the feed and download it again when the queue is next shown.
 */
async function reviewRemoved(fid, uid) {
	const feed = await getOrFail(fid);
	if (state.get().paused) {
		throw keyError('error.paused'); // nothing forgotten: the download could not follow
	}
	if (inFlight.has(fid)) {
		throw keyError('error.fetch-running');
	}
	checkManualFetch(feed);
	const forgotten = await require('./items').forgetRemoved(fid);
	core.pubsub.publish(CHANNELS.feedCache, { fid, from: PROCESS_ID });
	history.forget(fid);
	await audit.add({ uid, type: 'feed', action: 'review', data: { fid, name: feed.name, forgotten } });
	const result = await fetchFeed(fid, { trigger: 'manual', full: true });
	return { forgotten, result };
}

/** Forgets the texts of a feed, and its articles too (downloaded again when the queue is next shown). */
function forgetCopies(fid, articles) {
	content.forgetFeed(fid);
	if (articles) {
		cache.clearFeed(fid);
		history.forget(fid);
		require('./items').allowRefill(fid);
	}
}

/** Another process asked to drop a feed's copy ("Revoir les articles retirés"). */
function onFeedCacheMessage(message) {
	const fid = parseInt(message && message.fid, 10);
	if (!fid || (message && message.from) === PROCESS_ID) {
		return;
	}
	forgetCopies(fid, !message.textsOnly);
}

/** Listens for the messages of the other processes (once per process). */
function subscribe() {
	if (subscribed) {
		return;
	}
	core.pubsub.on(CHANNELS.feedCache, onFeedCacheMessage);
	subscribed = true;
}

function unsubscribe() {
	if (!subscribed) {
		return;
	}
	core.pubsub.removeAllListeners(CHANNELS.feedCache);
	subscribed = false;
}

/**
 * Another process received articles that this one does not know (its loop
 * read the feed since): the queue shown here would miss them.
 */
function isBehind(feed) {
	const read = lastRead.get(feed.fid);
	return !!read && feed.receivedUntil > read.until;
}

/**
 * Fetches one feed and stores its new entries in the cache.
 * @param {number} fid
 * @param {{trigger: 'loop'|'manual'|'refill', full: boolean}} options full: whole
 *   download, even when this process holds entries (no "not modified" answer)
 * @returns {Promise<object>} summary: status ('ok'|'not-modified'|'error'), counts, error code
 */
async function fetchFeed(fid, { trigger = 'loop', full = false } = {}) {
	const { paused, wiped } = state.get();
	if (wiped) {
		throw keyError('error.wiped');
	}
	if (paused) {
		throw keyError('error.paused');
	}
	if (inFlight.has(fid)) {
		throw keyError('error.fetch-running');
	}
	// Noted before anything is awaited: two calls at once give one single fetch.
	inFlight.add(fid);
	try {
		return await fetchNow(fid, trigger, full);
	} finally {
		inFlight.delete(fid);
	}
}

/** fid -> end of the last storing asked for this feed (empty when nothing is stored). */
const storing = new Map();

/**
 * Runs the storings of a feed one after the other: the first page and the older
 * ones may arrive together, and both move the dates already counted as received.
 */
async function inTurn(fid, task) {
	const run = (storing.get(fid) || Promise.resolve()).then(task);
	const end = run.catch(() => {});
	storing.set(fid, end);
	try {
		return await run;
	} finally {
		if (storing.get(fid) === end) {
			storing.delete(fid);
		}
	}
}

/**
 * Keeps the articles just read in the memory of this process: full texts in
 * their own cache, articles in the queue. The raw HTML is dropped. Call it
 * with inTurn(), up to the writing of the dates it returns.
 * @returns {Promise<object|null>} fresh: those nobody decided; added, received:
 *   counts; watermark, from: dates already counted as received. null: the feed
 *   or the data disappeared meanwhile
 */
async function storeInMemory(feed, conf, kept) {
	const { fid } = feed;
	// Already decided entries are never shown again.
	const seenFlags = kept.length ? await core.db.isSortedSetMembers(keys.seen(fid), kept.map(i => i.hash)) : [];
	const fresh = kept.filter((item, i) => !seenFlags[i]);
	content.configure(conf);
	if (content.modeOf(feed, conf) !== 'excerpt') {
		await content.remember(fid, fresh, conf).catch((err) => {
			// The articles keep their excerpt; the text is asked again when needed.
			log.verbose(`feed ${fid}: full texts not read: ${err.message}`);
		});
	}
	kept.forEach((item) => {
		delete item.html;
	});
	// Read again: the dates may have moved since the start of the fetch.
	const latest = await get(fid);
	if (state.get().wiped || !latest) {
		return null;
	}
	// "Received" counts each article once: dated entries out of the period
	// already counted (survives restarts), undated ones new to the cache.
	const { receivedUntil, receivedFrom } = latest;
	const received = fresh.filter(item => (item.date ?
		item.date > receivedUntil || (receivedFrom && item.date < receivedFrom) :
		!cache.has(fid, item.hash))).length;
	const dates = fresh.map(item => item.date).filter(Boolean);
	const from = Math.min(receivedFrom || Infinity, ...dates);
	return {
		fresh,
		added: cache.put(fid, fresh),
		received,
		watermark: Math.max(receivedUntil, ...dates),
		from: from === Infinity ? 0 : from,
	};
}

/** Reads the older pages of a feed; returns why the reading ended (history.js). */
async function readOlderPages(feed, conf, first, isCurrent) {
	const { fid } = feed;
	const alive = () => isCurrent() && !state.get().paused && !state.get().wiped;
	const result = await history.readOlder(first, {
		...olderOptions(feed, conf),
		pause: history.pause(),
		maxMs: HISTORY.maxMs,
		alive,
		onPage: items => inTurn(fid, async () => {
			const latest = history.hasRoom() ? await get(fid) : null;
			// Another process may have changed the address, or made the feed automatic.
			const same = !!latest && latest.url === feed.url && latest.mode === feed.mode;
			const stored = same && alive() ? await storeInMemory(latest, conf, items) : null;
			if (!stored) {
				return false;
			}
			await saveFetchState(fid, { receivedFrom: stored.from }, { received: stored.received });
			if (conf.storageMode === 'persistent') {
				await require('./items').storeQueued(fid, stored.fresh, conf);
			}
			return true;
		}),
	});
	if (alive() && !['error', 'stopped'].includes(result.reason)) {
		await saveFetchState(fid, { limitedTo: history.isLimited(result.reason) ? result.until : 0 }, {});
	}
	log.verbose(`feed ${fid}: ${result.pages} page(s), ${result.count} article(s), ${result.reason}`);
	return result.reason;
}

/** Older pages of a manual feed, up to the age wanted: in the background, when they are due. */
async function requestOlder({ fid }, conf) {
	try {
		const feed = await get(fid);
		if (feed) {
			history.request(feed, conf, (first, isCurrent) => readOlderPages(feed, conf, first, isCurrent));
		}
	} catch (err) {
		log.verbose(`feed ${fid}: older pages not asked: ${err.message}`);
	}
}

function olderOptions(feed, conf) {
	return {
		limits: history.limitsOf(feed, conf),
		fetchOptions: fetchOptions(conf),
		parseLimits: parseLimits(conf, feed),
	};
}

/**
 * An article that left the first page of its feed, found again in the older
 * ones (its text left the memory). Undefined when it is not there.
 */
async function findOlder(item, feed, conf, parsed, url) {
	const options = olderOptions(feed, conf);
	const page = { url, generator: parsed.generator, items: parsed.items, kept: [] };
	const first = item.date ? history.startOf(page, options.limits) : null;
	let found;
	if (first && item.date <= first.oldest) {
		await history.readOlder(first, {
			...options,
			limits: { oldest: item.date, max: Infinity },
			pause: 0,
			maxMs: HISTORY.testMaxMs,
			onPage: async (items) => {
				found = items.find(e => e.hash === item.hash);
				return !found;
			},
		});
	}
	return found;
}

async function fetchNow(fid, trigger, full) {
	const feed = await getOrFail(fid);
	if (trigger === 'manual') {
		checkManualFetch(feed);
	}
	const started = Date.now();
	const conf = await settings.get();
	cache.configure(cacheLimits(conf));
	try {
		// Conditional headers only when this process still holds the entries:
		// after a restart (empty cache) a 304 would leave nothing to show. Same
		// when another process read the feed since: its ETag is not ours, and a
		// 304 would hide the new articles from this process. And not when its
		// copy is about to expire: the older pages (history.js) stay longer.
		const read = lastRead.get(fid);
		const conditional = !full && cache.count(fid) > 0 && !!read && !history.changed(feed, conf) &&
			Date.now() - read.at < conf.cacheTtlHours * 60 * 60 * 1000 * 0.8 &&
			read.etag === feed.etag && read.lastModified === feed.lastModified;
		const options = fetchOptions(conf, conditional ? { etag: feed.etag, lastModified: feed.lastModified } : {});
		const result = await fetcher.fetchUrl(feed.url, options);
		const next = nextFetchAt(feed.intervalMin, Date.now());
		if (result.notModified) {
			await saveFetchState(fid, {
				lastFetchAt: Date.now(), lastSuccessAt: Date.now(), lastStatus: 'not-modified', failures: 0,
				lastErrorCode: '', lastErrorDetail: '', lastNewCount: 0, nextFetchAt: next,
			}, { fetches: 1, notModified: 1 });
			await core.db.sortedSetAdd(keys.feedsDue(), next, fid).catch(() => {});
			await requestOlder(feed, conf);
			return { status: 'not-modified', durationMs: Date.now() - started };
		}

		const text = fetcher.decodeBody(result.body, result.contentType);
		const parsed = await reader.readFeed(text, parseLimits(conf, feed));
		const { kept, tooOld, overLimit } = selectEntries(parsed.items, feed, conf);

		const lastKept = kept.length ? kept[kept.length - 1].date || 0 : 0;
		const stored = await inTurn(fid, async () => {
			const done = await storeInMemory(feed, conf, kept);
			if (!done) {
				return null;
			}
			history.note(feed, conf, {
				url: String(result.finalUrl), generator: parsed.generator, items: parsed.items, kept,
			});
			lastRead.delete(fid);
			lastRead.set(fid, {
				etag: result.etag, lastModified: result.lastModified, until: done.watermark, at: Date.now(),
			});
			if (lastRead.size > LAST_READ_MAX) {
				lastRead.delete(lastRead.keys().next().value); // feeds deleted by another process
			}

			// A limit that hides articles is told in the list. Unknown yet when older pages follow.
			const limited = history.applies(feed) ? {} : { limitedTo: overLimit && feed.mode !== 'auto' ? lastKept : 0 };
			await saveFetchState(fid, {
				...limited,
				lastFetchAt: Date.now(),
				lastSuccessAt: Date.now(),
				lastStatus: 'ok',
				failures: 0,
				lastErrorCode: '',
				lastErrorDetail: '',
				etag: result.etag,
				lastModified: result.lastModified,
				lastEntryCount: parsed.items.length,
				lastNewCount: done.added,
				lastRefusedCount: parsed.refused,
				receivedUntil: done.watermark,
				receivedFrom: done.from,
				feedTitle: parsed.title,
				siteUrl: parsed.siteUrl,
				nextFetchAt: next,
			}, { fetches: 1, received: done.received });
			return done;
		});
		parsed.items.forEach((item) => {
			delete item.html;
		});
		if (!stored) {
			return { status: 'cancelled' };
		}
		const { fresh, added, received } = stored;
		if (feed.enabled && (await exists(fid))) {
			await core.db.sortedSetAdd(keys.feedsDue(), next, fid);
		}
		// Automatic feeds schedule their new articles (not on an ACP
		// refill, to keep one decision per article); the persistent mode
		// stores the others in the database.
		let scheduled = 0;
		if (feed.mode === 'auto' && trigger !== 'refill') {
			scheduled = await require('./publisher').scheduleAuto(feed, fresh);
		} else if (conf.storageMode === 'persistent') {
			await require('./items').storeQueued(fid, fresh, conf);
		}
		await requestOlder(feed, conf);
		return {
			scheduled,
			status: 'ok',
			entries: parsed.items.length,
			kept: fresh.length,
			added, // to the memory of this process: all of them after a restart
			received, // never seen before, as in the "Received" column
			// What the queue of this process holds, and whether older articles are on their way.
			inMemory: cache.count(fid),
			olderPending: history.isPending(fid),
			tooOld,
			overLimit,
			alreadyDecided: kept.length - fresh.length,
			invalid: parsed.invalid,
			refused: parsed.refused,
			bytes: result.bytes,
			durationMs: Date.now() - started,
		};
	} catch (err) {
		if (!err.code) {
			if (String(err.message).startsWith('[[')) {
				throw err;
			}
			log.error(`unexpected error while fetching feed ${fid}`, err);
		}
		const code = err.code || 'unknown';
		// The server itself was short of something: not the feed's fault, tried again next time.
		const failures = feed.failures + (reader.TEMPORARY.includes(code) ? 0 : 1);
		const next = nextFetchAt(feed.intervalMin, Date.now());
		const dead = feed.enabled && failures >= conf.deadFeedThreshold;
		const changes = {
			lastFetchAt: Date.now(),
			lastStatus: 'error',
			lastErrorCode: code,
			lastErrorDetail: err.detail || '',
			lastErrorAt: Date.now(),
			failures,
			nextFetchAt: next,
		};
		if (dead) {
			Object.assign(changes, { enabled: 0, disabledReason: 'dead' });
		}
		const saved = await saveFetchState(fid, changes, { fetches: 1, errors: 1 });
		if (saved) {
			if (dead) {
				await core.db.sortedSetRemove(keys.feedsDue(), fid);
				await audit.add({ uid: 0, type: 'feed', action: 'dead', data: { fid, name: feed.name, code, failures } });
				await notifyDead(feed);
			} else {
				if (feed.enabled) {
					await core.db.sortedSetAdd(keys.feedsDue(), next, fid);
				}
				// Only the first failure of a series is logged (no flood).
				if (failures === 1 && feed.failures === 0) {
					await audit.add({ uid: 0, type: 'feed', action: 'error', data: { fid, name: feed.name, code } });
				}
			}
		}
		return { status: 'error', code, detail: err.detail || '', failures, dead, durationMs: Date.now() - started };
	}
}

/** Runs async jobs with a concurrency limit. */
async function pool(items, size, worker) {
	const queue = items.slice();
	const runners = Array.from({ length: Math.min(size, queue.length) }, async () => {
		while (queue.length) {
			const item = queue.shift();
			// eslint-disable-next-line no-await-in-loop
			await worker(item);
		}
	});
	await Promise.all(runners);
}

/** Scheduler task: fetches every feed whose time has come. */
async function runDue() {
	const { paused, wiped } = state.get();
	if (paused || wiped) {
		return { fetched: 0 };
	}
	const conf = await settings.get();
	cache.configure(cacheLimits(conf));
	cache.purgeExpired();
	const due = (await core.db.getSortedSetRangeByScore(keys.feedsDue(), 0, MAX_DUE_PER_RUN, '-inf', Date.now()))
		.map(v => parseInt(v, 10))
		.filter(fid => fid && !inFlight.has(fid));
	let fetched = 0;
	await pool(due, conf.parallelFetches, async (fid) => {
		if (state.get().paused || state.get().wiped) {
			return;
		}
		try {
			await fetchFeed(fid, { trigger: 'loop' });
			fetched += 1;
		} catch (err) {
			// Feed deleted meanwhile, or paused: drop it from the due list if it is gone.
			if (!(await exists(fid).catch(() => true))) {
				await core.db.sortedSetRemove(keys.feedsDue(), fid).catch(() => {});
			}
		}
	});
	return { fetched };
}

/* ---------- test (dry run) ---------- */

function previewOf(item) {
	return {
		title: item.title,
		link: item.link,
		date: item.date,
		author: item.author,
		image: item.image,
		excerpt: sanitize.truncateBytes(item.excerpt, PREVIEW_EXCERPT_CHARS),
		categories: item.categories,
	};
}

/**
 * Runs the whole chain (download, parse, selection) on a URL without writing
 * anything. Allowed while paused: it is a diagnostic.
 */
async function test(rawUrl, feedOverrides = {}) {
	if (testsInFlight >= MAX_PARALLEL_TESTS) {
		throw keyError('error.test-busy');
	}
	testsInFlight += 1;
	const started = Date.now();
	try {
		const conf = await settings.get();
		let result;
		try {
			result = await fetcher.fetchUrl(String(rawUrl || ''), fetchOptions(conf));
		} catch (err) {
			return { ok: false, code: err.code || 'unknown', detail: err.detail || '', durationMs: Date.now() - started };
		}
		const text = fetcher.decodeBody(result.body, result.contentType);
		let parsed;
		try {
			parsed = await reader.readFeed(text, parseLimits(conf), String(result.finalUrl));
		} catch (err) {
			const suggestions = err.suggestions || [];
			return {
				ok: false,
				code: suggestions.length ? 'site-not-feed' : (err.code || 'invalid-xml'),
				detail: err.detail || '',
				suggestions,
				durationMs: Date.now() - started,
			};
		}
		const feed = {
			maxAgeDays: parseInt(feedOverrides.maxAgeDays, 10) || 0,
			maxEntries: parseInt(feedOverrides.maxEntries, 10) || 0,
			mode: feedOverrides.mode === 'auto' ? 'auto' : 'manual',
		};
		const { kept, tooOld, overLimit } = selectEntries(parsed.items, feed, conf);
		// The older pages too: what is shown is what the queue will get.
		const options = olderOptions(feed, conf);
		const page = { url: String(result.finalUrl), generator: parsed.generator, items: parsed.items, kept };
		const first = feed.mode === 'auto' ? null : history.startOf(page, options.limits);
		let older = null;
		if (first) {
			older = await history.readOlder(first, {
				...options,
				pause: Math.min(history.pause(), HISTORY.testPauseMs),
				maxMs: HISTORY.testMaxMs,
				onPage: async (items) => {
					kept.push(...items);
				},
			});
		}
		const lastKept = kept.length ? kept[kept.length - 1].date || 0 : 0;
		return {
			ok: true,
			title: parsed.title,
			siteUrl: parsed.siteUrl,
			finalUrl: result.finalUrl,
			bytes: result.bytes,
			entries: parsed.items.length + (older ? older.read : 0),
			kept: kept.length,
			tooOld: tooOld + (older ? older.read - (kept.length - first.count) : 0),
			overLimit,
			invalid: parsed.invalid,
			refused: parsed.refused,
			pages: older ? older.pages : 1,
			limitedTo: feed.mode !== 'auto' && (overLimit || (older && history.isLimited(older.reason))) ? lastKept : 0,
			withImage: kept.filter(i => i.image).length,
			preview: kept.slice(0, PREVIEW_ENTRIES).map(previewOf),
			durationMs: Date.now() - started,
		};
	} finally {
		testsInFlight -= 1;
	}
}

/** Entries of a feed currently held in this process's cache. */
async function entries(fid) {
	await getOrFail(fid);
	await configureCache();
	return cache.list(fid).slice(0, 50).map(previewOf);
}

/** Data needed by the feed form: categories and default values. */
async function formOptions() {
	const conf = await settings.get();
	let categories = [];
	if (has('categories')) {
		const list = await core.categories.buildForSelectAll(['disabled', 'link']);
		categories = list
			.filter(c => c && !c.link)
			.map(c => ({ cid: c.cid, name: c.name, depth: c.depth || 0, disabled: !!c.disabled }));
	}
	const [botList, templateList] = await Promise.all([
		require('./bots').list(),
		require('./templates').list(),
	]);
	return {
		categories,
		bots: botList.filter(b => !b.problem).map(b => ({ uid: b.uid, username: b.username, isDefault: b.isDefault })),
		// reply: a built-in template made for replies only (a custom one serves both).
		templates: templateList.map(t => ({ id: t.id, name: t.name, builtin: t.builtin, reply: !!t.reply })),
		defaults: {
			intervalMin: conf.defaultIntervalMin,
			mode: conf.defaultFeedMode,
			maxEntries: conf.maxEntriesPerFetch,
			maxAgeDays: conf.maxArticleAgeDays,
		},
		maxFeeds: conf.maxFeeds,
	};
}

/** Counts used by the dashboard. */
async function summary() {
	const all = await list();
	const byHealth = { ok: 0, pending: 0, failing: 0, dead: 0, disabled: 0 };
	all.forEach((feed) => {
		byHealth[feed.health] += 1;
	});
	return { total: all.length, ...byHealth };
}

module.exports = {
	FetchError: fetcher.FetchError,
	validate,
	list,
	get: getDecorated,
	getRaw,
	count,
	create,
	update,
	setEnabled,
	remove,
	duplicate,
	reorder,
	fetchFeed,
	findOlder,
	reviewRemoved,
	subscribe,
	unsubscribe,
	runDue,
	test,
	entries,
	formOptions,
	summary,
	configureCache,
	fetchOptions,
	parseLimits,
	forumLang,
	normaliseTags,
	isBehind,
	// exported for tests
	_selectEntries: selectEntries,
	_healthOf: healthOf,
	_inFlight: inFlight,
	_onFeedCacheMessage: onFeedCacheMessage,
	_processId: PROCESS_ID,
};
