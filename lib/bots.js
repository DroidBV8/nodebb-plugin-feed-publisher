'use strict';

/*
 * bots.js
 * Rôle : les comptes de publication (bots) autorisés par le plugin.
 * Stockage : "feed-publisher:bots" (hash) : champ "<uid>" = niveau requis
 * pour s'en servir ("publish" = tout Publieur, "manage" = Gestionnaires et
 * admins seulement), champ "default" = uid du bot par défaut.
 * Règles : un bot existe, n'est jamais administrateur, n'est pas banni et
 * n'a lui-même aucun niveau d'accès au plugin. Aucun repli sur l'uid 1.
 * Seul un administrateur ajoute un bot : ce compte publiera sous son nom.
 * Ne fait pas : aucune publication (publisher.js).
 */

const keys = require('./keys');
const access = require('./access');
const audit = require('./audit');
const { keyError } = require('./errors');
const { core } = require('./nodebb');

const LEVELS = ['publish', 'manage'];
const DEFAULT_FIELD = 'default';

async function raw() {
	return (await core.db.getObject(keys.bots())) || {};
}

/**
 * Checks that an account can serve as a bot at all.
 * @returns {Promise<string|null>} error key, or null when fine
 */
async function accountProblem(uid) {
	const n = parseInt(uid, 10);
	if (!n || n <= 0) {
		return 'bot-missing';
	}
	const [exists, isAdmin, isBanned, level] = await Promise.all([
		core.user.exists(n),
		core.user.isAdministrator(n),
		core.user.bans.isBanned(n),
		access.getLevel(n),
	]);
	if (!exists) {
		return 'bot-missing';
	}
	if (isAdmin) {
		return 'bot-admin';
	}
	if (isBanned) {
		return 'bot-banned';
	}
	if (level) {
		return 'bot-has-access';
	}
	return null;
}

/** Registered bots with their names and state, default first. */
async function list() {
	const data = await raw();
	const uids = Object.keys(data).filter(k => k !== DEFAULT_FIELD).map(k => parseInt(k, 10)).filter(Boolean);
	if (!uids.length) {
		return [];
	}
	const users = await core.user.getUsersFields(uids, ['uid', 'username', 'userslug', 'reputation', 'postcount', 'picture']);
	const problems = await Promise.all(uids.map(accountProblem));
	const def = parseInt(data[DEFAULT_FIELD], 10) || 0;
	return uids.map((uid, i) => ({
		uid,
		username: (users[i] && users[i].username) || '',
		userslug: (users[i] && users[i].userslug) || '',
		reputation: (users[i] && parseInt(users[i].reputation, 10)) || 0,
		postcount: (users[i] && parseInt(users[i].postcount, 10)) || 0,
		// Avatar of the profile; without one, NodeBB shows a letter on a colour.
		picture: (users[i] && users[i].picture) || '',
		'icon:text': (users[i] && users[i]['icon:text']) || '',
		'icon:bgColor': (users[i] && users[i]['icon:bgColor']) || '',
		level: LEVELS.includes(data[uid]) ? data[uid] : 'publish',
		isDefault: uid === def,
		problem: problems[i],
	})).sort((a, b) => (b.isDefault - a.isDefault) || a.username.localeCompare(b.username));
}

/**
 * Only an administrator adds a bot: the plugin then posts under the name of
 * that member. Checked here, so for the API and for an import alike.
 */
async function mayAdd(actorUid) {
	return access.satisfies(await access.getLevel(actorUid), 'admin');
}

/** Adds a bot by username. silent: no journal entry (import of a configuration, which has its own). */
async function add(username, level, actorUid, { silent = false } = {}) {
	if (!await mayAdd(actorUid)) {
		throw keyError('error.bot-admin-only');
	}
	const uid = parseInt(await core.user.getUidByUsername(String(username || '').trim()), 10);
	if (!uid) {
		throw keyError('error.bot-not-found');
	}
	const problem = await accountProblem(uid);
	if (problem) {
		throw keyError(`error.${problem}`);
	}
	const lvl = LEVELS.includes(level) ? level : 'publish';
	const data = await raw();
	const changes = { [uid]: lvl };
	if (!parseInt(data[DEFAULT_FIELD], 10)) {
		changes[DEFAULT_FIELD] = uid; // the first bot becomes the default one
	}
	await core.db.setObject(keys.bots(), changes);
	if (!silent) {
		await audit.add({ uid: actorUid, type: 'bot', action: 'add', data: { bot: uid, username, level: lvl } });
	}
	return list();
}

async function update(uid, { level, isDefault }, actorUid, { silent = false } = {}) {
	const n = parseInt(uid, 10);
	const data = await raw();
	if (!n || !data[n]) {
		throw keyError('error.bot-not-registered');
	}
	const changes = {};
	if (LEVELS.includes(level)) {
		changes[n] = level;
	}
	if (isDefault === true) {
		changes[DEFAULT_FIELD] = n;
	}
	if (Object.keys(changes).length) {
		await core.db.setObject(keys.bots(), changes);
		if (silent) {
			return list();
		}
		const username = await usernameOf(n);
		const data = { bot: n, username: String(username || '') };
		if (changes[n]) {
			data.level = changes[n];
		}
		if (changes[DEFAULT_FIELD]) {
			data.isDefault = true;
		}
		await audit.add({ uid: actorUid, type: 'bot', action: 'update', data });
	}
	return list();
}

/** Name of an account, for the log ('' when it no longer exists). */
async function usernameOf(uid) {
	const [data] = await core.user.getUsersFields([uid], ['username']);
	return data && data.username ? data.username : '';
}

async function remove(uid, actorUid) {
	const n = parseInt(uid, 10);
	const data = await raw();
	if (!n || !data[n]) {
		throw keyError('error.bot-not-registered');
	}
	const fields = [String(n)];
	if (parseInt(data[DEFAULT_FIELD], 10) === n) {
		fields.push(DEFAULT_FIELD);
	}
	await core.db.deleteObjectFields(keys.bots(), fields);
	const username = await usernameOf(n);
	await audit.add({ uid: actorUid, type: 'bot', action: 'remove', data: { bot: n, username: String(username || '') } });
	return list();
}

async function defaultUid() {
	return parseInt((await raw())[DEFAULT_FIELD], 10) || 0;
}

/**
 * Checks that a bot may publish for someone of the given level.
 * @param {number} uid bot uid
 * @param {string} actorLevel 'publish' | 'manage' | 'admin' | 'system'
 * @returns {Promise<string|null>} error key or null
 */
async function problemFor(uid, actorLevel) {
	const n = parseInt(uid, 10);
	if (!n) {
		return 'bot-none';
	}
	const data = await raw();
	if (!data[n]) {
		return 'bot-not-registered';
	}
	if (data[n] === 'manage' && !['manage', 'admin', 'system'].includes(actorLevel)) {
		return 'bot-reserved';
	}
	return accountProblem(n);
}

/** Bots a person of this level may pick (for the ACP selects). */
async function usableBy(actorLevel) {
	const all = await list();
	return all.filter(bot => !bot.problem && (bot.level === 'publish' || ['manage', 'admin'].includes(actorLevel)));
}

module.exports = {
	list,
	mayAdd,
	add,
	update,
	remove,
	defaultUid,
	problemFor,
	usableBy,
	accountProblem,
};
