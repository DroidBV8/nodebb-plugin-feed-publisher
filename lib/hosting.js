'use strict';

/*
 * lib/hosting.js
 * Rôle : images hébergées sur le forum (0.4.3).
 * - store() : au moment d'une publication seulement, télécharge l'image par
 *   le téléchargement protégé (sans Referer), contrôle son type réel, ses
 *   dimensions et son nombre de pixels, la ré-encode en WebP avec le sharp de
 *   NodeBB (EXIF retiré, largeur maximum, première image d'un GIF animé),
 *   puis l'enregistre avec le système d'upload natif : dossier uploads/files/,
 *   nom horodaté, propriétaire = auteur du post. NodeBB suit donc le fichier
 *   comme un upload normal (posts qui le citent, ACP > Uploads, suppression
 *   à la purge).
 * - Registre feed-publisher:uploads : un champ par fichier, { tid, uid, size,
 *   at } ; total en octets dans feed-publisher:counters (uploadBytes).
 * - Quota facultatif (0 = pas de limite), réservé de façon atomique avant
 *   toute écriture ; espace libre du disque contrôlé avant chaque image
 *   (disk.js).
 * - release() : supprime un fichier du registre, sauf si un post l'utilise.
 * - releaseFrom() : même chose pour les images citées dans un texte qui vient
 *   de disparaître (post modifié ou purgé, d'un membre aussi), sans lire tout
 *   le registre.
 * - reconcile() : contrôle quotidien (fichiers disparus, images d'un composer
 *   abandonné, total recalculé).
 * Ne fait pas : ne touche jamais à un fichier absent du registre ; ne décide
 * pas si une image doit être hébergée (images.js) ; pas de vignette, NodeBB
 * prend déjà les images hébergées comme vignettes des sujets.
 * Attention : depuis NodeBB 4.17, un upload n'est supprimé avec son post que
 * si son propriétaire enregistré est l'auteur du post : store() doit recevoir
 * l'uid qui publiera (bot, ou la personne pour le composer).
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const disk = require('./disk');
const keys = require('./keys');
const settings = require('./settings');
const { core, log, has } = require('./nodebb');

const EXTENSION = '.webp';
const QUALITY = 82;
/** Decompression bombs: 40 million pixels at most (8000 x 5000). */
const MAX_PIXELS = 40 * 1000 * 1000;
/** WebP cannot be taller than 16383 pixels. */
const MAX_HEIGHT = 16000;
const ENCODE_TIMEOUT_SEC = 20;
/** Formats sharp may decode here (its own detection, after ours). */
const DECODED = Object.freeze(['jpeg', 'png', 'gif', 'webp', 'heif']);
/** File names made by store(), without extension: the only ones accepted from the registry. */
const NAME = /^\d{13}-fp-[0-9a-f]{12}(?:-\d{1,3})?$/;
/** Hosted images shown by a text. */
const IN_TEXT = /\/assets\/uploads\/files\/(\d{13}-fp-[0-9a-f]{12}(?:-\d{1,3})?)\.webp/g;
/** Removals in progress: name -> promise. */
const releasing = new Map();
/** A file no post uses is kept this long (composer still open, publication running). */
const UNUSED_KEPT_MS = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;
const PARALLEL = 20;

/** Hosting failed. "state" is one of images.STATES (text image.state.<state>). */
class HostError extends Error {
	constructor(state, detail) {
		super(`hosting failed: ${state}${detail ? ` (${detail})` : ''}`);
		this.state = state;
	}
}

/* ---------- registry ---------- */

const relativePath = name => `/files/${name}${EXTENSION}`;
const diskPath = name => path.join(core.nconf.get('upload_path'), 'files', `${name}${EXTENSION}`);

function parseEntry(raw) {
	try {
		const entry = JSON.parse(raw);
		return {
			tid: parseInt(entry.tid, 10) || 0,
			uid: parseInt(entry.uid, 10) || 0,
			size: Math.max(0, parseInt(entry.size, 10) || 0),
			at: parseInt(entry.at, 10) || 0,
		};
	} catch (err) {
		return null;
	}
}

/** The whole registry: [name, entry] pairs (unreadable entries left out). */
async function entries() {
	const all = await core.db.getObject(keys.uploads());
	return Object.entries(all || {})
		.map(([name, raw]) => [name, NAME.test(name) ? parseEntry(raw) : null])
		.filter(([, entry]) => entry);
}

async function entryOf(name) {
	return NAME.test(String(name || '')) ? parseEntry(await core.db.getObjectField(keys.uploads(), name)) : null;
}

async function usedBytes() {
	return Math.max(0, parseInt(await core.db.getObjectField(keys.counters(), 'uploadBytes'), 10) || 0);
}

/** Files and bytes hosted, for the dashboard. */
async function usage() {
	const [list, bytes] = await Promise.all([entries(), usedBytes()]);
	return { files: list.length, bytes };
}

async function forget(name, entry) {
	await core.db.deleteObjectField(keys.uploads(), name);
	await core.db.incrObjectFieldBy(keys.counters(), 'uploadBytes', -entry.size);
}

/* ---------- storage ---------- */

/** Does the forum accept .webp files (ACP > Settings > Uploads)? */
function extensionAccepted() {
	const allowed = core.file.allowedExtensions();
	const blocked = typeof core.file.blockedExtensions === 'function' ? core.file.blockedExtensions() : [];
	return (!allowed.length || allowed.includes(EXTENSION)) && !blocked.includes(EXTENSION);
}

/** Why nothing can be hosted right now ('' when it can). No download. */
async function unavailable(conf) {
	if (!has('hosting')) {
		return 'host-off';
	}
	if (!extensionAccepted()) {
		return 'host-type';
	}
	if (conf.imageQuotaMb && await usedBytes() >= conf.imageQuotaMb * MB) {
		return 'quota';
	}
	return disk.problem(conf);
}

/** Downloads the source (no Referer) and checks what it really is. */
async function download(url, conf) {
	const images = require('./images'); // lazy: images.js loads this module
	let body;
	try {
		({ body } = await images.download(url, conf, conf.imageMaxSizeMb * MB));
	} catch (err) {
		throw new HostError(images.stateOfError(err, true), err.message);
	}
	const info = images.identify(body);
	if (!info) {
		throw new HostError('not-image');
	}
	if (info.width * info.height > MAX_PIXELS) {
		throw new HostError('too-large', `${info.width} x ${info.height}`);
	}
	if (info.width < conf.imageMinWidth || info.height < conf.imageMinHeight) {
		throw new HostError('too-small');
	}
	return body;
}

/** Re-encodes to WebP: nothing of the source file is kept but its pixels. */
async function encode(body, conf) {
	try {
		const options = { failOn: 'error', limitInputPixels: MAX_PIXELS };
		const { format } = await core.sharp(body, options).metadata();
		if (!DECODED.includes(format)) {
			throw new Error(`format ${format}`);
		}
		// Only the first frame of an animation is read (sharp's default).
		return await core.sharp(body, options)
			.rotate() // orientation of the EXIF data, which is then dropped
			.resize({ width: conf.hostedMaxWidth, height: MAX_HEIGHT, fit: 'inside', withoutEnlargement: true })
			.webp({ quality: QUALITY })
			.timeout({ seconds: ENCODE_TIMEOUT_SEC })
			.toBuffer();
	} catch (err) {
		throw new HostError('not-image', err.message);
	}
}

/** Writes the file through NodeBB's upload system and records it. The quota is already reserved. */
async function save(buffer, uid) {
	const wanted = `${Date.now()}-fp-${crypto.randomBytes(6).toString('hex')}${EXTENSION}`;
	const temp = path.join(os.tmpdir(), `feed-publisher-${crypto.randomBytes(12).toString('hex')}${EXTENSION}`);
	let saved = null;
	let name = '';
	try {
		// Default mode: NodeBB copies it, and a web server may serve the copy itself.
		await fs.promises.writeFile(temp, buffer, { flag: 'wx' });
		saved = await core.file.saveFileToLocal(wanted, 'files', temp, { unique: true });
		name = path.basename(saved.path, EXTENSION);
		if (!NAME.test(name)) {
			throw new Error(`unexpected file name ${name}`);
		}
		const entry = { tid: 0, uid, size: buffer.length, at: Date.now() };
		await core.db.setObjectField(keys.uploads(), name, JSON.stringify(entry));
		await core.user.associateUpload(uid, relativePath(name));
		return { name, url: `${core.nconf.get('relative_path') || ''}${saved.url}`, size: buffer.length };
	} catch (err) {
		if (name) {
			await core.db.deleteObjectField(keys.uploads(), name).catch(() => {});
		}
		if (saved) {
			await core.file.delete(saved.path);
		}
		throw err;
	} finally {
		await fs.promises.rm(temp, { force: true }).catch(err => log.warn(`temporary file ${temp} not removed: ${err.message}`));
	}
}

/** One image at a time per process: bounds the memory used by the decoder. */
let queue = Promise.resolve();

function oneAtATime(task) {
	const run = queue.then(task);
	queue = run.catch(() => {});
	return run;
}

/**
 * Downloads, re-encodes and stores an image. Throws a HostError; nothing is
 * left on disk or in the database then.
 * @param {string} url source of the image
 * @param {number} uid author of the post that will show it (owner of the file)
 * @returns {Promise<{name: string, url: string, size: number}>}
 */
async function store(url, uid) {
	return oneAtATime(async () => {
		const conf = await settings.get();
		const problem = await unavailable(conf);
		if (problem) {
			throw new HostError(problem);
		}
		const buffer = await encode(await download(url, conf), conf);
		const forumMax = (parseInt(core.meta.config.maximumFileSize, 10) || 0) * 1024;
		if (forumMax && buffer.length > forumMax) {
			throw new HostError('too-heavy', `${buffer.length} > ${forumMax}`);
		}
		// Reserved first, in one atomic step shared by every process.
		const total = await core.db.incrObjectFieldBy(keys.counters(), 'uploadBytes', buffer.length);
		try {
			if (conf.imageQuotaMb && total > conf.imageQuotaMb * MB) {
				throw new HostError('quota');
			}
			return await save(buffer, uid);
		} catch (err) {
			await core.db.incrObjectFieldBy(keys.counters(), 'uploadBytes', -buffer.length);
			if (err instanceof HostError) {
				throw err;
			}
			log.error('hosted image not saved', err);
			throw new HostError('host-error', err.message);
		}
	});
}

/* ---------- life of a file ---------- */

/** The topic that shows the file is known. */
async function attach(name, tid) {
	const entry = await entryOf(name);
	if (entry) {
		await core.db.setObjectField(keys.uploads(), name, JSON.stringify({ ...entry, tid: parseInt(tid, 10) || 0 }));
	}
}

/**
 * Deletes a hosted file that no post uses, with NodeBB's own function (its
 * upload records go too). Used by a post: kept, still in the registry.
 * Already gone (purged with its post by NodeBB): the entry goes.
 * A topic purge asks twice at once (its posts, then its record): one single
 * removal, or the total would be lowered twice.
 * Never throws. @returns {Promise<boolean>} true when the entry is gone
 */
function release(name) {
	if (!releasing.has(name)) {
		releasing.set(name, removeUnused(name).finally(() => releasing.delete(name)));
	}
	return releasing.get(name);
}

async function removeUnused(name) {
	try {
		const entry = await entryOf(name);
		if (!entry) {
			return false;
		}
		if (await core.file.exists(diskPath(name))) {
			if (!(await core.posts.uploads.isOrphan(relativePath(name)))) {
				return false;
			}
			await core.user.deleteUpload(entry.uid, entry.uid, [relativePath(name)]);
		}
		await forget(name, entry);
		return true;
	} catch (err) {
		log.warn(`hosted image ${name} not removed: ${err.message}`);
		return false;
	}
}

/** Names of the hosted images shown by a text (no read). */
function namesIn(text) {
	return Array.from(new Set(Array.from(String(text || '').matchAll(IN_TEXT), match => match[1])));
}

/**
 * A text is gone (post edited or purged): its hosted images go too, unless
 * another post shows them. NodeBB has already updated what each post uses.
 * @returns {Promise<string[]>} names removed
 */
async function releaseFrom(text, keptText = '') {
	const kept = namesIn(keptText);
	const removed = [];
	for (const name of namesIn(text).filter(n => !kept.includes(n))) {
		// eslint-disable-next-line no-await-in-loop
		if (await release(name)) {
			removed.push(name);
		}
	}
	return removed;
}

/** Text of every topic and reply waiting for a moderator: their images have no post yet. */
async function waitingText() {
	const waiting = await core.posts.getQueuedPosts({}, { metadata: false });
	return waiting.map(entry => String((entry && entry.data && entry.data.content) || '')).join('\n');
}

/** Runs a task on every entry, a few at a time. */
async function each(list, task) {
	for (let i = 0; i < list.length; i += PARALLEL) {
		// eslint-disable-next-line no-await-in-loop
		await Promise.all(list.slice(i, i + PARALLEL).map(([name, entry]) => task(name, entry)));
	}
}

/**
 * Removes the files no post uses and nobody waits for.
 * @param {number} keptMs age under which an unused file is left alone
 */
async function releaseUnused(keptMs) {
	if (!has('hosting')) {
		return 0;
	}
	const old = (await entries()).filter(([, entry]) => entry.at <= Date.now() - keptMs);
	if (!old.length) {
		return 0;
	}
	const waiting = await waitingText();
	let removed = 0;
	await each(old.filter(([name]) => !waiting.includes(name)), async (name) => {
		removed += await release(name) ? 1 : 0;
	});
	return removed;
}

/** Daily check: files gone from the disk, unused files, total recounted. */
async function reconcile() {
	if (!has('hosting')) {
		return 0;
	}
	let removed = await releaseUnused(UNUSED_KEPT_MS);
	await each(await entries(), async (name, entry) => {
		if (!(await core.file.exists(diskPath(name)))) {
			await forget(name, entry);
			removed += 1;
		}
	});
	const [list, counted] = await Promise.all([entries(), core.db.getObjectField(keys.counters(), 'uploadBytes')]);
	const total = list.reduce((sum, [, entry]) => sum + entry.size, 0);
	const drift = total - (parseInt(counted, 10) || 0);
	if (drift) {
		// An increment, not a new value: a publication may be reserving its size right now.
		await core.db.incrObjectFieldBy(keys.counters(), 'uploadBytes', drift);
	}
	return removed;
}

module.exports = {
	HostError,
	unavailable,
	store,
	attach,
	release,
	releaseFrom,
	releaseUnused,
	reconcile,
	usage,
	MAX_PIXELS,
	// exported for tests
	_entries: entries,
};
