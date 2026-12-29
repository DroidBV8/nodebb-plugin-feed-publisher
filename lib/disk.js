'use strict';

/*
 * disk.js
 * Rôle : l'espace libre du disque qui reçoit les images hébergées (0.5.2).
 * - Espace gardé libre pour le serveur (système, NodeBB, base de données...) :
 *   10 % du disque, entre 10 et 50 Go ; sur un petit disque 20 %, jamais moins
 *   de 5 Go. Le réglage diskKeepFreeGb ne peut que demander plus.
 * - Niveaux : "ok", "warning" (moins de 1,5 fois cet espace), "stopped" (en
 *   dessous : plus aucune image hébergée), "unknown" (espace illisible : plus
 *   d'hébergement non plus). Mesuré avant chaque image, reprise automatique.
 * - watch() : une notification aux administrateurs par seuil franchi.
 * Ne fait pas : ne supprime jamais rien pour faire de la place.
 * Attention : seul le disque du dossier d'upload est regardé ; une base de
 * données sur un autre disque n'est pas concernée.
 */

const fs = require('node:fs');

const keys = require('./keys');
const settings = require('./settings');
const state = require('./state');
const { DISK, NAMESPACE } = require('./constants');
const { core, log, has } = require('./nodebb');

const GB = 1024 * 1024 * 1024;
/** Order of the levels, best first. */
const LEVELS = Object.freeze(['ok', 'warning', 'stopped', 'unknown']);
/** Level -> why nothing can be hosted (images.STATES). */
const PROBLEMS = Object.freeze({ stopped: 'disk-low', unknown: 'disk-unknown' });

/** Reads { total, free } in bytes; free: what NodeBB's own account can use. */
async function readDisk(folder) {
	const { blocks, bavail, bsize } = await fs.promises.statfs(folder);
	return { total: blocks * bsize, free: bavail * bsize };
}
let read = readDisk;

/** Space kept free for the server, in bytes. */
function keepFree(total, conf) {
	const usual = Math.min(DISK.keepMaxGb * GB, Math.max(DISK.keepMinGb * GB, total * DISK.keepShare));
	const small = Math.max(DISK.keepFloorGb * GB, total * DISK.smallDiskShare);
	return Math.max(Math.min(usual, small), (conf.diskKeepFreeGb || 0) * GB);
}

/** Never blocks a publication for long, even on a network disk that hangs. */
function withTimeout(promise) {
	let timer;
	const late = new Promise((resolve, reject) => {
		timer = setTimeout(() => reject(new Error('timeout')), DISK.timeoutMs);
	});
	return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Measures the disk now.
 * @returns {Promise<{level: string, total: number, free: number, keep: number, alertAt: number}>} bytes
 */
async function measure(conf) {
	try {
		const { total, free } = await withTimeout(read(core.nconf.get('upload_path')));
		if (!(total > 0) || !(free >= 0)) {
			throw new Error('no size given');
		}
		const keep = keepFree(total, conf);
		const alertAt = keep * DISK.alertFactor;
		const level = free < keep ? 'stopped' : (free < alertAt ? 'warning' : 'ok');
		return { level, total, free, keep, alertAt };
	} catch (err) {
		log.verbose(`free disk space not read: ${err.message}`);
		return { level: 'unknown', total: 0, free: 0, keep: 0, alertAt: 0 };
	}
}

/** Why no image can be hosted because of the disk ('' when it can). */
async function problem(conf) {
	return PROBLEMS[(await measure(conf)).level] || '';
}

/** Gigabytes to show: one decimal under 10. */
function gb(bytes) {
	const value = bytes / GB;
	return value < 10 ? Math.floor(value * 10) / 10 : Math.floor(value);
}

/** Are images hosted here at all? No alert on a forum that never hosts any. */
async function inUse(conf) {
	if (!has('hosting')) {
		return false;
	}
	if (conf.defaultImageMode === 'hosted' || conf.imageFailureMode === 'host') {
		return true;
	}
	if ((await require('./hosting').usage()).files) {
		return true;
	}
	return (await require('./feeds').list()).some(feed => feed.imageMode === 'hosted');
}

/** For the ACP: figures in GB, and whether the banner is useful. */
async function describe(conf) {
	const now = await measure(conf);
	return {
		level: now.level,
		freeGb: gb(now.free),
		totalGb: gb(now.total),
		keepGb: gb(now.keep),
		banner: now.level !== 'ok' && await inUse(conf) ? now.level : '',
	};
}

async function notify(level, now) {
	if (!has('notifications')) {
		return;
	}
	const uids = await core.groups.getMembers('administrators', 0, -1);
	if (!uids.length) {
		return;
	}
	const args = level === 'unknown' ? '' : `, ${gb(now.free)}, ${gb(now.keep)}`;
	const notification = await core.notifications.create({
		bodyShort: `[[${NAMESPACE}:notif.disk-${level}${args}]]`,
		nid: `${NAMESPACE}:disk:${level}:${Date.now()}`,
		path: `/admin/plugins/${NAMESPACE}`,
		from: 0,
	});
	if (notification) {
		await core.notifications.push(notification, uids);
	}
}

/**
 * Scheduler task: tells the administrators once each time a threshold is
 * passed. The level told is stored only while it is not "ok". It goes back
 * only with some margin, so that a disk around a threshold sends nothing twice.
 */
async function watch() {
	const conf = await settings.get();
	const now = await measure(conf);
	const told = await core.db.getObjectField(keys.state(), 'diskLevel');
	const before = LEVELS.includes(told) ? told : 'ok';
	if (now.level === before || state.get().wiped) {
		return;
	}
	const worse = LEVELS.indexOf(now.level) > LEVELS.indexOf(before);
	if (worse) {
		if (!(await inUse(conf))) {
			return;
		}
		await core.db.setObjectField(keys.state(), 'diskLevel', now.level);
		log.warn(`disk of the uploads: ${now.level} (${gb(now.free)} GB free, ${gb(now.keep)} GB kept for the server)`);
		await notify(now.level, now).catch(err => log.warn(`disk notification not sent: ${err.message}`));
		return;
	}
	const passed = { warning: now.alertAt, stopped: now.keep }[before] || 0;
	if (now.free < passed * DISK.margin) {
		return;
	}
	if (now.level === 'ok') {
		await core.db.deleteObjectField(keys.state(), 'diskLevel');
	} else {
		await core.db.setObjectField(keys.state(), 'diskLevel', now.level);
	}
}

module.exports = {
	PROBLEMS: Object.freeze(Object.values(PROBLEMS)),
	keepFree,
	measure,
	problem,
	describe,
	watch,
	// exported for tests: another way to read the disk (nothing: the real one)
	_readWith: (fn) => {
		read = fn || readDisk;
	},
};
