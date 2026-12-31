'use strict';

/*
 * history.js
 * Rôle : les articles plus anciens que la première page d'un flux (1.0.8).
 * WordPress ne donne que les derniers articles (10 en général), et les
 * précédents avec « ?paged=2 », « ?paged=3 »... Ce module lit ces pages
 * jusqu'à l'âge maximum réglé, pour les flux manuels.
 * - En arrière-plan, un flux et une page à la fois par process, avec une pause
 *   entre deux pages : ni la file, ni les publications n'attendent.
 * - Rarement : après la première lecture d'un flux par ce process (ajout,
 *   redémarrage), quand un réglage de lecture change, puis avant que les
 *   articles ne sortent de la mémoire (moins d'une fois par jour par défaut).
 * - Bornes : pages, nombre d'articles, place en mémoire, durée totale.
 * Ne fait pas : aucune écriture (feeds.js range les articles lus) ; rien pour
 * un flux automatique, qui publierait d'un coup d'anciens articles.
 * Attention : un site peut ignorer « paged » et redonner la même page. Une
 * page sans article nouveau, ou pas plus ancienne, arrête donc la lecture.
 */

const cache = require('./cache');
const fetcher = require('./fetcher');
const reader = require('./reader');
const { AUTO_MAX_ENTRIES, HISTORY, SETTINGS_SCHEMA } = require('./constants');
const { log } = require('./nodebb');

const DAY = 24 * 60 * 60 * 1000;
const { default: DEFAULT_MAX } = SETTINGS_SCHEMA.find(field => field.key === 'maxEntriesPerFetch');
/** Usual addresses of the feeds of WordPress (some sites hide the name of their software). */
const WORDPRESS_PATH = /\/feed(?:\/(?:rss|rss2|atom|rdf))?\/?$/;
/** Answers that mean "no such page". */
const NO_PAGE = ['400', '404', '410'];

/**
 * What this process knows of the older pages of each feed: fid -> { key, id,
 * first, nextAt }. Bounded: one entry per feed. The id stays the same as long
 * as the articles already read are still good: it changes with the way the feed
 * is read (key), or once its copy was forgotten. A reading goes on while the id
 * is the one it started with, whatever the fetches of the first page meanwhile.
 */
const notes = new Map();
/** Feeds waiting for their older pages, in order. */
const waiting = [];
/** The feed being read: { fid, id }, or null. */
let current = null;
let { pauseMs } = HISTORY;

/** How many articles a feed may give at once. */
function maxEntries(feed, conf) {
	if (feed.maxEntries) {
		return feed.maxEntries;
	}
	// Everything read is published in automatic mode: a small number by default.
	return feed.mode === 'auto' && conf.maxEntriesPerFetch === DEFAULT_MAX ? AUTO_MAX_ENTRIES : conf.maxEntriesPerFetch;
}

/** Oldest date and number of articles wanted from a feed, older pages included. */
function limitsOf(feed, conf, now = Date.now()) {
	// A decided article is forgotten after seenRetentionDays: an older one would come back as new.
	const days = Math.min(feed.maxAgeDays || conf.maxArticleAgeDays, conf.seenRetentionDays - 1);
	const max = maxEntries(feed, conf);
	return {
		oldest: now - (days * DAY),
		max: conf.storageMode === 'persistent' ? max : Math.min(max, conf.cacheMaxPerFeed),
	};
}

/** Address of page n of a WordPress feed, or '' when the feed is not one. */
function pageAddress(raw, generator, n) {
	let url;
	try {
		url = new URL(raw);
	} catch (err) {
		return '';
	}
	const feedParam = url.searchParams.get('feed');
	if (url.searchParams.has('paged') || !(WORDPRESS_PATH.test(url.pathname) || feedParam || /wordpress/i.test(generator || ''))) {
		return '';
	}
	// Added by hand: URLSearchParams would write the other parameters again.
	url.search = `${url.search ? `${url.search}&` : '?'}paged=${n}`;
	return url.href;
}

/**
 * First page of a feed, as the start of the older ones; null when there is
 * nothing to look for (no date, age already reached, not WordPress...).
 * @param {{url: string, generator: string, items: object[], kept: object[]}} page
 */
function startOf(page, limits) {
	const { url, generator, items, kept } = page;
	if (!items.length || !items.every(item => item.date) || !pageAddress(url, generator, 2)) {
		return null;
	}
	const oldest = Math.min(...items.map(item => item.date));
	if (oldest < limits.oldest || kept.length >= limits.max) {
		return null;
	}
	return { url, generator, oldest, count: kept.length, hashes: items.map(item => item.hash) };
}

const wait = ms => new Promise((resolve) => {
	setTimeout(resolve, ms).unref();
});

/**
 * Reads the older pages one by one.
 * @param {object} first see startOf()
 * @param {object} options { limits, fetchOptions, parseLimits, pause, maxMs,
 *   alive: () => boolean, onPage: async (items) => void }
 * @returns {Promise<{reason: string, until: number, count: number, pages: number, read: number}>}
 *   reason: 'age' and 'end' (everything wanted was read), 'none' (no older page
 *   here), 'entries', 'pages', 'time' and 'full' (a limit), 'error', 'stopped';
 *   until: date of the oldest article kept; read: articles seen in the older pages
 */
async function readOlder(first, { limits, fetchOptions, parseLimits, pause, maxMs, alive = () => true, onPage }) {
	const known = new Set(first.hashes);
	const started = Date.now();
	let { oldest, count } = first;
	let until = first.oldest;
	let pages = 1;
	let read = 0;
	const result = reason => ({ reason, until, count, pages, read });
	/* eslint-disable no-await-in-loop */
	for (let n = 2; n <= HISTORY.maxPages; n += 1) {
		await wait(pause);
		if (!alive()) {
			return result('stopped');
		}
		if (Date.now() - started > maxMs) {
			return result('time');
		}
		let items;
		try {
			const answer = await fetcher.fetchUrl(pageAddress(first.url, first.generator, n), fetchOptions);
			({ items } = await reader.readFeed(fetcher.decodeBody(answer.body, answer.contentType), parseLimits));
		} catch (err) {
			const over = (err.code === 'http-status' && NO_PAGE.includes(String(err.detail))) || err.code === 'not-a-feed';
			return result(over ? (n === 2 ? 'none' : 'end') : 'error');
		}
		const added = items.filter(item => !known.has(item.hash));
		const lowest = added.length && added.every(item => item.date) ? Math.min(...added.map(item => item.date)) : 0;
		if (!lowest || lowest >= oldest) {
			return result(n === 2 ? 'none' : 'end');
		}
		added.forEach(item => known.add(item.hash));
		read += added.length;
		oldest = lowest;
		pages = n;
		const wanted = added.filter(item => item.date >= limits.oldest).sort((a, b) => b.date - a.date);
		const taken = wanted.slice(0, limits.max - count);
		if (taken.length) {
			if ((await onPage(taken)) === false) {
				return result(alive() ? 'full' : 'stopped');
			}
			count += taken.length;
			until = Math.min(until, taken[taken.length - 1].date);
		}
		if (taken.length < wanted.length || (count >= limits.max && lowest >= limits.oldest)) {
			return result('entries');
		}
		if (lowest < limits.oldest) {
			return result('age');
		}
	}
	/* eslint-enable no-await-in-loop */
	return result('pages');
}

/** Did a limit stop the reading before the age wanted? */
function isLimited(reason) {
	return ['entries', 'pages', 'time', 'full'].includes(reason);
}

/* ---------- what is due, for this process ---------- */

const keyOf = (feed, conf) => [
	feed.url, feed.maxAgeDays || conf.maxArticleAgeDays, maxEntries(feed, conf), conf.cacheMaxPerFeed,
].join(' ');

/** Time between two readings: before the articles leave the memory, never too often. */
function everyMs(conf) {
	return Math.max(HISTORY.minEveryMs, conf.cacheTtlHours * 60 * 60 * 1000 * 0.8);
}

/** The first page was just read. */
function note(feed, conf, page) {
	const before = notes.get(feed.fid);
	const key = keyOf(feed, conf);
	const same = !!before && before.key === key;
	notes.set(feed.fid, {
		key,
		id: same ? before.id : Symbol(key),
		first: startOf(page, limitsOf(feed, conf)),
		nextAt: same ? before.nextAt : 0,
	});
}

/** The way this feed is read changed since this process read it (or it never did). */
function changed(feed, conf) {
	const known = notes.get(feed.fid);
	return feed.mode !== 'auto' && (!known || known.key !== keyOf(feed, conf));
}

/** Has this feed older pages to read, now or later? */
function applies(feed) {
	const known = notes.get(feed.fid);
	return feed.mode !== 'auto' && !!known && !!known.first;
}

function isDue(feed) {
	return applies(feed) && Date.now() >= notes.get(feed.fid).nextAt && !isPending(feed.fid);
}

/** Should the queue ask for this feed again? */
function overdue(feed, conf) {
	return notes.has(feed.fid) && (changed(feed, conf) || isDue(feed));
}

async function work() {
	while (waiting.length) {
		const { fid, run } = waiting.shift();
		const known = notes.get(fid);
		if (!known || !known.first) {
			continue;
		}
		const isCurrent = () => !!notes.get(fid) && notes.get(fid).id === known.id;
		current = { fid, id: known.id };
		let reason = 'error';
		try {
			// eslint-disable-next-line no-await-in-loop
			reason = await run(known.first, isCurrent);
		} catch (err) {
			log.verbose(`older pages of feed ${fid} not read: ${err.message}`);
		}
		current = null;
		if (isCurrent()) {
			// Stopped by a pause: the rest follows the first fetch after it.
			const delays = { none: HISTORY.noneMs, error: HISTORY.retryMs, stopped: 0 };
			notes.get(fid).nextAt = Date.now() + (delays[reason] ?? run.everyMs);
		}
	}
}

/**
 * Reads the older pages of a feed in the background, when they are due.
 * @param {Function} run async (first, alive) => reason
 */
function request(feed, conf, run) {
	Object.assign(run, { everyMs: everyMs(conf) });
	const job = waiting.find(other => other.fid === feed.fid);
	if (job) {
		job.run = run; // the settings may have changed since
		return true;
	}
	if (!isDue(feed)) {
		return false;
	}
	waiting.push({ fid: feed.fid, run });
	if (waiting.length === 1 && !current) {
		work().catch(err => log.error('older pages', err));
	}
	return true;
}

/** Room left in memory: older articles never push out the recent ones of the other feeds. */
function hasRoom() {
	const { items, bytes, maxItems, maxBytes } = cache.stats();
	return items < maxItems * HISTORY.memoryShare && bytes < maxBytes * HISTORY.memoryShare;
}

/** Older pages waiting or being read: their articles are not in the queue yet. */
function isPending(fid) {
	// A reading whose id is over is about to stop: it does not count.
	const known = notes.get(fid);
	return waiting.some(job => job.fid === fid) ||
		(!!current && current.fid === fid && !!known && current.id === known.id);
}

function forget(fid) {
	notes.delete(fid);
}

function clear() {
	notes.clear();
	waiting.length = 0;
}

module.exports = {
	maxEntries,
	limitsOf,
	pageAddress,
	startOf,
	readOlder,
	isLimited,
	note,
	changed,
	applies,
	overdue,
	request,
	everyMs,
	hasRoom,
	isPending,
	forget,
	clear,
	pause: () => pauseMs,
	// for the tests
	_setPause: (ms) => {
		pauseMs = ms;
	},
	_idle: () => !current && !waiting.length,
	_notes: notes,
};
