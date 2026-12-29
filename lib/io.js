'use strict';

/*
 * io.js
 * Rôle : listes de flux au format OPML (le format d'échange des lecteurs RSS).
 * - Export : un fichier OPML 2.0 avec le nom, l'adresse et le site de chaque flux.
 * - Import : le navigateur lit le fichier et envoie la liste par paquets ;
 *   le serveur classe chaque entrée (nouvelle, doublon, invalide), puis crée
 *   les flux choisis avec les réglages par défaut.
 * Ne fait pas : pas d'export des réglages complets (voir config.js).
 * Attention : le serveur ne lit jamais de XML OPML lui-même (pas de parseur
 * XML exposé à un fichier envoyé) ; chaque entrée reçue est revalidée comme
 * une saisie manuelle (feeds.create).
 */

const feeds = require('./feeds');
const settings = require('./settings');
const audit = require('./audit');
const fetcher = require('./fetcher');
const sanitize = require('./sanitize');
const { NAMESPACE } = require('./constants');
const { forumUrl } = require('./nodebb');

/** Entries accepted per call (the browser sends bigger files in several calls). */
const MAX_ENTRIES_PER_CALL = 100;
const MAX_NAME = 100;

function escapeXml(value) {
	return String(value === undefined || value === null ? '' : value)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

/** Same address written differently (host case, trailing slash) = same feed. */
function urlKey(url) {
	try {
		const u = new URL(url);
		return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
	} catch (err) {
		return String(url || '').trim().toLowerCase();
	}
}

/** Builds the OPML document of every feed. */
async function exportOpml() {
	const list = await feeds.list();
	const lines = list.map(feed => `    <outline type="rss" text="${escapeXml(feed.name)}" title="${escapeXml(feed.name)}" xmlUrl="${escapeXml(feed.url)}"${feed.siteUrl ? ` htmlUrl="${escapeXml(feed.siteUrl)}"` : ''}/>`);
	const xml = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<opml version="2.0">',
		'  <head>',
		`    <title>${escapeXml(`Feed Publisher - ${forumUrl()}`)}</title>`,
		`    <dateCreated>${new Date().toUTCString()}</dateCreated>`,
		'  </head>',
		'  <body>',
		...lines,
		'  </body>',
		'</opml>',
		'',
	].join('\n');
	return { opml: xml, count: list.length, filename: `feed-publisher-${new Date().toISOString().slice(0, 10)}.opml` };
}

function cleanEntries(entries) {
	if (!Array.isArray(entries) || entries.length > MAX_ENTRIES_PER_CALL) {
		throw new Error(`[[${NAMESPACE}:error.opml-batch, ${MAX_ENTRIES_PER_CALL}]]`);
	}
	return entries.map(entry => ({
		name: sanitize.toText(String((entry && entry.name) || ''), MAX_NAME),
		url: String((entry && entry.url) || '').trim(),
	}));
}

/**
 * Classifies entries read from an OPML file.
 * @param {Array<{name: string, url: string}>} entries
 * @returns {Promise<{entries: Array<{name, url, status}>, remaining: number}>}
 *   status: new | duplicate | invalid
 */
async function check(entries) {
	const list = cleanEntries(entries);
	const conf = await settings.get();
	const ports = fetcher.parsePorts(conf.allowedPorts);
	const existing = new Set((await feeds.list()).map(feed => urlKey(feed.url)));
	const result = list.map((entry) => {
		let url;
		try {
			url = fetcher.validateUrl(entry.url, ports).href;
		} catch (err) {
			return { ...entry, status: 'invalid', code: err.code || 'invalid-url' };
		}
		const key = urlKey(url);
		if (existing.has(key)) {
			return { ...entry, url, status: 'duplicate' };
		}
		existing.add(key);
		return { ...entry, url, name: entry.name || new URL(url).hostname, status: 'new' };
	});
	return { entries: result, remaining: Math.max(0, conf.maxFeeds - (await feeds.count())) };
}

/**
 * Creates the chosen feeds with the default settings. Duplicates and
 * invalid entries are skipped again (the list may have changed meanwhile).
 */
async function importEntries(entries, uid) {
	const checked = await check(entries);
	let created = 0;
	let skipped = 0;
	let limitReached = false;
	for (const entry of checked.entries) {
		if (entry.status !== 'new') {
			skipped += 1;
			continue;
		}
		try {
			// eslint-disable-next-line no-await-in-loop
			await feeds.create({ name: entry.name, url: entry.url }, uid, { silent: true });
			created += 1;
		} catch (err) {
			if (String(err.message).includes('error.max-feeds')) {
				limitReached = true;
				break;
			}
			skipped += 1;
		}
	}
	if (created) {
		await audit.add({ uid, type: 'feed', action: 'import', data: { created, skipped } });
	}
	return { created, skipped, limitReached };
}

module.exports = {
	exportOpml,
	check,
	importEntries,
	urlKey,
	MAX_ENTRIES_PER_CALL,
	// exported for tests
	_urlKey: urlKey,
};
