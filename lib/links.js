'use strict';

/*
 * links.js
 * Rôle : tout ce qui se décide sur une adresse, sans la télécharger (1.0.5).
 * - cleanLink : retire les paramètres de suivi (utm_..., fbclid...) d'une
 *   adresse à publier, sans toucher au reste.
 * - canonicalLink : forme servant à comparer deux adresses (jamais publiée).
 * - sameSite : deux adresses du même site, sous-domaines compris.
 * - relayOf : flux qui relaie les articles d'autres sites (Journal du
 *   hacker...) : nom et page du relais, pour la ligne de source.
 * Ne fait pas : aucune requête, aucune vérification de sécurité (fetcher.js).
 * Attention : une adresse nettoyée est publiée. Seuls des paramètres connus
 * pour ne servir qu'aux statistiques partent ; « ref » reste, car des sites
 * s'en servent pour de vrai.
 */

/** Longer addresses are not looked at (a post may hold one on purpose). */
const MAX_LENGTH = 2048;
/** Parameters that only measure the visit. */
const STATISTICS = /^(utm_[a-z0-9_]+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|xtor|at_medium|at_campaign|igshid)$/i;
/** Also ignored when two addresses are compared. */
const IGNORED = /^(ref|ref_src)$/i;
/** Same, after "#" (French newspapers: "#xtor=RSS-1"). */
const STATISTICS_HASH = /^#(?:utm_[a-z0-9_]+|xtor|at_medium|at_campaign)=/i;
/** Second level of a country domain: "exemple.co.uk" is a site, "co.uk" is not. */
const SECOND_LEVEL = /^(?:co|com|net|org|gov|gouv|edu|ac|asso|or|ne)$/;

function parse(raw) {
	if (typeof raw !== 'string' || !raw || raw.length > MAX_LENGTH) {
		return null;
	}
	try {
		const url = new URL(raw.trim());
		return ['http:', 'https:'].includes(url.protocol) ? url : null;
	} catch (err) {
		return null;
	}
}

/** The same address without its tracking parameters. Anything else is given back as it is. */
function cleanLink(raw) {
	const url = parse(raw);
	if (!url) {
		return raw || '';
	}
	const params = url.search.slice(1).split('&');
	const kept = params.filter(param => !STATISTICS.test(param.split('=')[0]));
	const badHash = STATISTICS_HASH.test(url.hash);
	if (kept.length === params.length && !badHash) {
		return raw;
	}
	if (kept.length !== params.length) {
		// Joined by hand: URLSearchParams would write the other parameters again.
		url.search = kept.length ? `?${kept.join('&')}` : '';
	}
	if (badHash) {
		url.hash = '';
	}
	return url.href;
}

/**
 * Comparable form of an address: host without "www.", path without the
 * final "/", no tracking parameter. Empty when not http(s).
 */
function canonicalLink(raw) {
	const url = parse(String(raw || '').replace(/&amp;/g, '&'));
	if (!url) {
		return '';
	}
	const params = Array.from(url.searchParams).filter(([name]) => !STATISTICS.test(name) && !IGNORED.test(name))
		.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
	const query = params.length ? `?${new URLSearchParams(params).toString()}` : '';
	const path = url.pathname.replace(/\/+$/, '');
	return `${hostOf(url)}${url.port ? `:${url.port}` : ''}${path}${query}`;
}

function hostOf(url) {
	return url.hostname.toLowerCase().replace(/^www\./, '');
}

/** "blog.exemple.fr" -> "exemple.fr"; an IP address stays whole. */
function siteOf(raw) {
	const url = parse(raw);
	if (!url) {
		return '';
	}
	const host = hostOf(url);
	const labels = host.split('.');
	if (/^[\d.]+$|:/.test(host) || labels.length < 3) {
		return host;
	}
	const long = labels[labels.length - 1].length === 2 && SECOND_LEVEL.test(labels[labels.length - 2]);
	return labels.slice(long ? -3 : -2).join('.');
}

function sameSite(a, b) {
	const site = siteOf(a);
	return !!site && site === siteOf(b);
}

/** The front page of a site. */
function isHome(raw) {
	const url = parse(raw);
	return !!url && url.pathname === '/' && !url.search;
}

/**
 * Page of the article on the site of the feed, when the feed relays the
 * article of another site: its guid, else its page of comments. '' otherwise.
 * @param {string} link address of the article
 * @param {string} siteUrl site of the feed
 * @param {string[]} candidates
 */
function relayPage(link, siteUrl, candidates) {
	if (!parse(link) || !parse(siteUrl) || sameSite(link, siteUrl)) {
		return '';
	}
	return candidates.find(url => sameSite(url, siteUrl) && !isHome(url)) || '';
}

/**
 * Who relays the article, or null when it is on the feed's own site (or when
 * the feed does not say which site it belongs to).
 * @returns {{name: string, url: string}|null}
 */
function relayOf(item, feed) {
	if (!feed || !parse(feed.siteUrl) || !parse(item.link) ||
		sameSite(item.link, feed.siteUrl) || sameSite(item.link, feed.url)) {
		return null;
	}
	return { name: feed.name || siteOf(feed.siteUrl), url: item.relay || feed.siteUrl };
}

module.exports = { cleanLink, canonicalLink, sameSite, isHome, relayPage, relayOf };
