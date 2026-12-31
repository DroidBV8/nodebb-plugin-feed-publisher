'use strict';

/*
 * lib/images.js
 * Rôle : image principale d'un article. Vérifie qu'une image
 * distante s'affichera sur le forum, choisit l'image à publier selon le mode
 * du flux (aucune, distante vérifiée, hébergée sur le forum) et applique le
 * comportement prévu quand l'image ne passe pas. L'hébergement lui-même est
 * fait par hosting.js, au moment de la publication seulement.
 * Vérification, par le téléchargement protégé des flux (SSRF, délai, ports) :
 *   1. https seulement (une image http serait bloquée sur un forum en https) ;
 *   2. lecture des 128 premiers Ko seulement : type réel d'après les octets
 *      (JPEG, PNG, GIF, WebP, AVIF), poids annoncé, dimensions (image-size),
 *      ce qui écarte pixels espions et icônes ;
 *   3. anti-hotlink : seconde lecture courte avec Referer = adresse du forum ;
 *      refusée, ou des octets différents (image de remplacement), l'image est
 *      « bloquée par sa source ».
 * Image à héberger : c'est le serveur qui la télécharge, donc http est
 * accepté et l'anti-hotlink n'est pas contrôlé.
 * Ne fait pas : aucune écriture en base, aucun fichier sur disque ; les
 * résultats vivent dans un cache mémoire borné (nombre réglable, 1 h), propre
 * à chaque process.
 * Attention : une vérification n'a lieu qu'à l'aperçu, à la planification,
 * avant une publication ou sur le bouton « Vérifier », jamais pour chaque
 * article lu ni pour chaque carte affichée.
 */

const { imageSize } = require('image-size');

const disk = require('./disk');
const fetcher = require('./fetcher');
const hosting = require('./hosting');
const settings = require('./settings');
const { keyError } = require('./errors');
const { core, log } = require('./nodebb');

const feeds = () => require('./feeds');

/** First bytes read to identify an image and its size. */
const HEAD_BYTES = 128 * 1024;
/** Bytes read again with the forum as Referer (compared with the first read). */
const REFERER_BYTES = 16 * 1024;
const TTL_MS = 60 * 60 * 1000;
const ACCEPT = 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.5';
/** image-size type -> accepted format. Everything else (svg, ico, bmp, tiff...) is refused. */
const FORMATS = Object.freeze({ jpg: 'jpeg', png: 'png', gif: 'gif', webp: 'webp', heif: 'avif' });

/**
 * Check results. "ok" is the only one that lets an image through.
 * none: no image to check; insecure: http address in remote mode.
 * Hosting only: quota (disk quota reached), too-heavy (over the forum's own
 * upload limit), host-type (the forum refuses .webp files), host-off
 * (NodeBB feature missing), host-error (file not saved), disk-low (not enough
 * free space), disk-unknown (free space unreadable).
 */
const STATES = Object.freeze(['ok', 'blocked', 'not-found', 'too-small', 'too-large', 'not-image', 'insecure', 'error',
	'quota', 'too-heavy', 'host-type', 'host-off', 'host-error', 'disk-low', 'disk-unknown']);
/** Problems of a remote image that hosting it can solve. */
const HOSTABLE = Object.freeze(['blocked', 'insecure']);

/** cacheKey -> { state, width, height, format, at }, oldest first. */
const results = new Map();
/** cacheKey -> Promise of a check running in this process. */
const running = new Map();
/** Unit tests only (local http server): never set in production. */
let httpForTests = false;

/* ---------- cache ---------- */

/** An image to host is checked by other rules: its results are kept apart. */
function cacheKey(url, hosted) {
	return `${hosted ? 'hosted ' : ''}${String(url || '').trim()}`;
}

function remember(key, result, max) {
	results.delete(key);
	results.set(key, { ...result, at: Date.now() });
	while (results.size > max) {
		results.delete(results.keys().next().value);
	}
}

/** Known result of an address (no download), or null. */
function peek(url, hosted = false) {
	const key = cacheKey(url, hosted);
	const entry = results.get(key);
	if (!entry) {
		return null;
	}
	if (Date.now() - entry.at > TTL_MS) {
		results.delete(key);
		return null;
	}
	return { state: entry.state, width: entry.width, height: entry.height, format: entry.format };
}

function clear() {
	results.clear();
}

/* ---------- check ---------- */

/** Format and dimensions read from the first bytes, or null when it is not an accepted image. */
function identify(buffer) {
	try {
		const info = imageSize(new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.length));
		const format = FORMATS[info.type];
		if (!format || !info.width || !info.height) {
			return null;
		}
		return { format, width: info.width, height: info.height };
	} catch (err) {
		return null;
	}
}

/** State of a failed download. */
function stateOfError(err) {
	if (err && err.code === 'http-status') {
		const status = parseInt(err.detail, 10);
		// 401 and 403: the site refuses to serve the image.
		return [401, 403].includes(status) ? 'blocked' : 'not-found';
	}
	if (err && err.code === 'bot-check') {
		return 'blocked';
	}
	if (err && err.code === 'too-large') {
		return 'too-large';
	}
	return 'error';
}

/** Referer sent by a reader's browser: the forum's address. */
function forumReferer() {
	const url = String(core.nconf.get('url') || '');
	return url ? `${url.replace(/\/+$/, '')}/` : '';
}

/** Whole image, through the protected download (used by hosting.js). No Referer. */
async function download(url, conf, maxBytes) {
	return fetcher.fetchUrl(url, feeds().fetchOptions(conf, { anyType: true, accept: ACCEPT, maxBytes }));
}

async function runCheck(url, conf, hosted) {
	const base = feeds().fetchOptions(conf, { partial: true, anyType: true, accept: ACCEPT });
	let first;
	try {
		first = await fetcher.fetchUrl(url, { ...base, maxBytes: HEAD_BYTES });
	} catch (err) {
		return { state: stateOfError(err) };
	}
	const maxBytes = conf.imageMaxSizeMb * 1024 * 1024;
	if (first.declaredBytes > maxBytes) {
		return { state: 'too-large' };
	}
	const info = identify(first.body);
	if (!info) {
		return { state: 'not-image' };
	}
	const found = { width: info.width, height: info.height, format: info.format };
	if (info.width < conf.imageMinWidth || info.height < conf.imageMinHeight) {
		return { state: 'too-small', ...found };
	}
	if (hosted && info.width * info.height > hosting.MAX_PIXELS) {
		return { state: 'too-large', ...found };
	}
	const referer = hosted ? '' : forumReferer();
	if (referer) {
		let second;
		try {
			second = await fetcher.fetchUrl(url, { ...base, maxBytes: REFERER_BYTES, referer });
		} catch (err) {
			// Served without Referer, refused with the forum's: hotlink protection.
			const state = stateOfError(err);
			return { state: state === 'error' ? 'error' : 'blocked', ...found };
		}
		// A replacement picture ("hotlinking not allowed") has other bytes.
		const length = Math.min(second.body.length, first.body.length, REFERER_BYTES);
		if (!length || !second.body.subarray(0, length).equals(first.body.subarray(0, length))) {
			return { state: 'blocked', ...found };
		}
	}
	return { state: 'ok', ...found };
}

/**
 * Checks that an image will show on the forum (hosted: that the server can
 * take it). Never throws.
 * @param {string} url
 * @param {{force?: boolean, hosted?: boolean}} [options] force: ignore a known result
 * @returns {Promise<{state: string, width?: number, height?: number, format?: string}>}
 */
async function check(url, options = {}) {
	const address = String(url || '').trim();
	if (!address) {
		return { state: 'none' };
	}
	const hosted = !!options.hosted;
	if (!/^https:\/\//i.test(address) && !((hosted || httpForTests) && /^http:\/\//i.test(address))) {
		return { state: 'insecure' };
	}
	const key = cacheKey(address, hosted);
	if (!options.force) {
		const known = peek(address, hosted);
		if (known) {
			return known;
		}
	}
	if (running.has(key)) {
		return running.get(key);
	}
	const task = (async () => {
		try {
			const conf = await settings.get();
			const result = await runCheck(address, conf, hosted);
			remember(key, result, conf.imageCheckCacheSize);
			return result;
		} catch (err) {
			log.warn(`image check of ${address.slice(0, 200)} failed: ${err.message}`);
			return { state: 'error' };
		} finally {
			running.delete(key);
		}
	})();
	running.set(key, task);
	return task;
}

/* ---------- choice of the published image ---------- */

/**
 * Choice made on a card: 'none' (without image), 'host' (host it), 'remote'
 * (hosting is stopped: show it from its site) or '' (the feed's mode).
 */
function choiceOf(value) {
	return ['none', 'host', 'remote'].includes(value) ? value : '';
}

/**
 * Mode used for an article: "none", "remote" or "hosted". The person's
 * choice on the card ("sans image", "héberger l'image") wins over the feed.
 */
function modeFor(item, feed, conf) {
	if (item && item.imageChoice === 'none') {
		return 'none';
	}
	if (item && item.imageChoice === 'host') {
		return 'hosted';
	}
	if (item && item.imageChoice === 'remote') {
		return 'remote';
	}
	const mode = feed && feed.imageMode && feed.imageMode !== 'inherit' ? feed.imageMode : conf.defaultImageMode;
	return ['none', 'hosted'].includes(mode) ? mode : 'remote';
}

/** Can the server host this image right now? Quota and forum rules first, then the source. */
async function checkHosted(url, conf, options = {}) {
	const problem = await hosting.unavailable(conf);
	return problem ? { state: problem } : check(url, { ...options, hosted: true });
}

function checkFor(mode, url, conf, options) {
	return mode === 'hosted' ? checkHosted(url, conf, options) : check(url, options);
}

/**
 * Hosting is stopped because of the disk (and only then): the same image
 * shown from its own site, when that works. Null otherwise.
 */
async function remoteInstead(state, url) {
	if (!disk.PROBLEMS.includes(state) || !url || (await check(url)).state !== 'ok') {
		return null;
	}
	return { url, mode: 'remote', state: 'ok', fallback: false, host: false, insteadOfHosting: state };
}

/**
 * Nobody to ask and the image will not show: the setting "Quand l'image ne
 * peut pas s'afficher" applies. "hold" throws, so the article goes to "En
 * échec" with the reason. Also used when the hosting itself fails.
 */
async function withoutPerson(state, mode, feed, conf, url) {
	// Hosting stopped because of the disk: the remote image first, if it shows.
	const remote = await remoteInstead(state, url);
	if (remote) {
		return remote;
	}
	if (conf.imageFailureMode === 'hold') {
		throw keyError(`error.image-hold-${state}`);
	}
	if (conf.imageFailureMode === 'fallback' && feed && feed.fallbackImage) {
		const spare = await check(feed.fallbackImage);
		if (spare.state === 'ok') {
			return { url: feed.fallbackImage, mode, state, fallback: true, host: false };
		}
	}
	return { url: '', mode, state, fallback: false, host: false };
}

/**
 * Image published with an article. Nothing is hosted here: "host" says that
 * the image at "url" must be hosted by the publication (publisher.js).
 * policy "person": someone decided (asked beforehand when the image fails):
 *   a failing image is left out.
 * policy "preview": same, for the preview and the test mode.
 * policy "unattended" (scheduled, drip, automatic feed): see withoutPerson.
 * @returns {Promise<{url: string, mode: string, state: string, fallback: boolean, host: boolean}>}
 */
async function resolve(item, feed, conf, policy) {
	const mode = modeFor(item, feed, conf);
	if (mode === 'none' || !item.image) {
		return { url: '', mode, state: mode === 'none' ? 'off' : 'none', fallback: false, host: false };
	}
	const result = await checkFor(mode, item.image, conf);
	if (result.state === 'ok') {
		return { url: item.image, mode, state: 'ok', fallback: false, host: mode === 'hosted' };
	}
	if (policy === 'preview') {
		// What will be offered (or done, with nobody there) instead of hosting.
		const remote = await remoteInstead(result.state, item.image);
		if (remote) {
			return remote;
		}
	}
	if (policy !== 'unattended') {
		return { url: '', mode, state: result.state, fallback: false, host: false };
	}
	if (conf.imageFailureMode === 'host' && mode === 'remote' && HOSTABLE.includes(result.state) &&
		(await checkHosted(item.image, conf)).state === 'ok') {
		return { url: item.image, mode: 'hosted', state: 'ok', fallback: false, host: true };
	}
	return withoutPerson(result.state, mode, feed, conf, item.image);
}

/**
 * Image of the template in the ACP editor, without downloading anything:
 * left out when the mode is "none" or when the image is known to fail.
 */
function draftImage(item, feed, conf) {
	const mode = modeFor(item, feed, conf);
	const address = mode === 'hosted' ? /^https?:\/\//i : /^https:\/\//i;
	if (mode === 'none' || !address.test(item.image || '')) {
		return '';
	}
	const known = peek(item.image, mode === 'hosted');
	return known && known.state !== 'ok' ? '' : item.image;
}

/**
 * Before a decision taken by a person: the image will not show, ask first.
 * Returns the problem ({state, url, canHost, canRemote}) or null. canHost:
 * the same image would show if the forum hosted it; canRemote: hosting is
 * stopped because of the disk, but the image shows from its own site.
 */
async function problemFor(item, feed, conf) {
	const mode = modeFor(item, feed, conf);
	if (mode === 'none' || !item.image) {
		return null;
	}
	const { state } = await checkFor(mode, item.image, conf);
	if (state === 'ok') {
		return null;
	}
	const canHost = mode === 'remote' && HOSTABLE.includes(state) && (await checkHosted(item.image, conf)).state === 'ok';
	const canRemote = mode === 'hosted' && !!await remoteInstead(state, item.image);
	return { state, url: item.image, canHost, canRemote };
}

/**
 * Fallback image of a feed, checked when the feed is saved: an https image
 * that shows. Returns the refusal state, or '' when it is fine.
 */
async function checkFallback(url) {
	if (!url) {
		return '';
	}
	const result = await check(url, { force: true });
	return result.state === 'ok' ? '' : result.state;
}

module.exports = {
	STATES,
	check,
	peek,
	clear,
	download,
	identify,
	stateOfError,
	choiceOf,
	modeFor,
	checkFor,
	withoutPerson,
	resolve,
	draftImage,
	problemFor,
	checkFallback,
	// exported for tests
	_identify: identify,
	_allowHttpForTests: (on) => {
		httpForTests = !!on;
	},
};
