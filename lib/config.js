'use strict';

/*
 * config.js
 * Rôle : sauvegarde de la configuration (réglages, modèles, bots, flux) dans
 * un fichier JSON, et import d'un tel fichier (0.5.7).
 * - Export : aucun article, aucune statistique, aucun journal, aucune image,
 *   aucun droit. Ce qui porte un numéro propre au forum (catégorie, sujet,
 *   bot, modèle) est accompagné de son nom.
 * - Import en deux temps : plan() compare le fichier au forum et n'écrit
 *   rien ; apply() refait le même plan, refuse si quelque chose a changé
 *   depuis l'aperçu (empreinte), puis écrit.
 * - Un modèle se reconnaît par son nom, un bot par son pseudo, un flux par
 *   son adresse (plusieurs flux à la même adresse : par leur nom).
 * Ne fait pas : ne supprime jamais rien, ne crée aucun compte ni catégorie.
 * Attention : le fichier est une donnée hostile comme une autre ; chaque
 * valeur repasse par les contrôles d'une saisie manuelle.
 */

const crypto = require('node:crypto');

const keys = require('./keys');
const settings = require('./settings');
const templates = require('./templates');
const bots = require('./bots');
const feeds = require('./feeds');
const targets = require('./targets');
const images = require('./images');
const fetcher = require('./fetcher');
const state = require('./state');
const audit = require('./audit');
const { urlKey } = require('./io');
const { decodeBasicEntities } = require('./sanitize');
const { SETTINGS_SCHEMA, FEED_SCHEMA, EVENT_TYPES } = require('./constants');
const { keyError } = require('./errors');
const { core, log, forumUrl } = require('./nodebb');
const pkg = require('../package.json');

const FORMAT = 'feed-publisher-config';
/** Version of the file format. Bump it when an older plugin could misread the file. */
const FORMAT_VERSION = 1;
/** Parts of a file, in the order they are written: each one may need the previous ones. */
const SECTIONS = Object.freeze(['templates', 'settings', 'bots', 'feeds']);
/** Entries read in each list of a file. */
const MAX_ENTRIES = Object.freeze({ templates: 500, bots: 200, feeds: 1000 });
/** Longest value shown for one change. */
const SHOWN_MAX = 120;
/** Fallback images are downloaded to be checked: no longer than this in one import. */
const IMAGES_DEADLINE_MS = 30 * 1000;
const LOCK_TTL_SEC = 300;
/** Feed fields that name something of the forum: exported and compared apart. */
const LINKED = Object.freeze(['cid', 'targetTid', 'botUid', 'templateId', 'replyTemplateId']);
const TEMPLATE_FIELDS = Object.freeze(['lang', 'title', 'body', 'sourceBlock']);

const FEED_FIELDS = new Map(FEED_SCHEMA.map(field => [field.key, field]));
const SETTING_FIELDS = new Map(SETTINGS_SCHEMA.map(field => [field.key, field]));

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const textOf = value => (typeof value === 'string' ? value : '');
const clip = (value) => {
	const chars = Array.from(String(value === undefined || value === null ? '' : value));
	return chars.length > SHOWN_MAX ? `${chars.slice(0, SHOWN_MAX - 1).join('')}…` : chars.join('');
};
/** A value shown in the preview: long texts shortened, the others as they are. */
const show = value => (typeof value === 'string' ? clip(value) : value);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/* ---------- export ---------- */

/**
 * Name of each custom template, as files use it: { name, nth }. nth is the
 * rank among the templates of the same name (nothing forbids two of them).
 */
function templateNames(list) {
	const ranks = new Map();
	return list.map((template) => {
		const name = String(template.name || '');
		const nth = (ranks.get(name) || 0) + 1;
		ranks.set(name, nth);
		return { name, nth };
	});
}

/** A template as a file names it: '' (default), 'fr' (built-in) or { name, nth }. */
function templateRef(id, custom, names) {
	const value = String(id || '');
	if (!value || own(templates.BUILTIN, value)) {
		return value;
	}
	const index = custom.findIndex(template => template.id === value);
	return index === -1 ? '' : names[index];
}

async function categoryNames(cids) {
	const wanted = Array.from(new Set(cids.filter(Boolean)));
	const rows = wanted.length ? await core.categories.getCategoriesFields(wanted, ['name']) : [];
	return new Map(wanted.map((cid, i) => [cid, decodeBasicEntities(String((rows[i] && rows[i].name) || ''))]));
}

/**
 * The whole configuration, as a file.
 * @param {number} uid who exports: titles of topics this person cannot read are left out
 * @returns {Promise<{config: object, filename: string, counts: object}>}
 */
async function exportConfig(uid) {
	const [conf, allTemplates, botList, feedList] = await Promise.all([
		settings.get(), templates.list(), bots.list(), feeds.list(),
	]);
	const custom = allTemplates.filter(template => !template.builtin);
	const names = templateNames(custom);
	const categories = await categoryNames(feedList.map(feed => feed.cid));
	const topics = await targets.describe(feedList.map(feed => feed.targetTid), uid);
	const config = {
		format: FORMAT,
		formatVersion: FORMAT_VERSION,
		plugin: pkg.version,
		exportedAt: new Date().toISOString(),
		forum: forumUrl(),
		settings: { ...conf, defaultTemplate: templateRef(conf.defaultTemplate, custom, names) },
		templates: custom.map(template => ({
			name: template.name, ...Object.fromEntries(TEMPLATE_FIELDS.map(key => [key, template[key]])),
		})),
		bots: botList.filter(bot => bot.username)
			.map(({ username, level, isDefault }) => ({ username, level, isDefault })),
		feeds: feedList.map((feed) => {
			const plain = FEED_SCHEMA.filter(field => !LINKED.includes(field.key)).map(field => [field.key, feed[field.key]]);
			return {
				...Object.fromEntries(plain),
				category: feed.cid ? { cid: feed.cid, name: categories.get(feed.cid) || '' } : null,
				topic: feed.targetTid ? { tid: feed.targetTid, title: (topics[feed.targetTid] || {}).title || '' } : null,
				// An account that no longer exists: nothing is said of the bot.
				bot: feed.botUid ? feed.botUsername || undefined : '',
				template: templateRef(feed.templateId, custom, names),
				replyTemplate: templateRef(feed.replyTemplateId, custom, names),
			};
		}),
	};
	return {
		config,
		filename: `feed-publisher-config-${config.exportedAt.slice(0, 10)}.json`,
		counts: { templates: config.templates.length, bots: config.bots.length, feeds: config.feeds.length },
	};
}

/* ---------- reading a file ---------- */

/** Refuses what is not a file of this plugin, or comes from a newer format. */
function checkFile(file) {
	const version = isObject(file) && file.format === FORMAT ? file.formatVersion : 0;
	if (!Number.isSafeInteger(version) || version < 1) {
		throw keyError('error.config-not-ours');
	}
	if (version > FORMAT_VERSION) {
		throw keyError('error.config-newer', clip(textOf(file.plugin)));
	}
	const present = SECTIONS.filter(name => file[name] !== undefined);
	const broken = present.some(name => (name === 'settings' ? !isObject(file.settings) :
		!Array.isArray(file[name]) || !file[name].every(isObject)));
	if (!present.length || broken) {
		throw keyError('error.config-damaged');
	}
	present.filter(name => MAX_ENTRIES[name]).forEach((name) => {
		if (file[name].length > MAX_ENTRIES[name]) {
			throw keyError('error.config-too-many', MAX_ENTRIES[name]);
		}
	});
	return present;
}

/* ---------- plan ---------- */

/*
 * A template in a plan: { id } (exists on the forum), { create: index }
 * (added by the same import), or null when it cannot be found.
 */
const sameTemplate = (a, b) => a.id === b.id && a.create === b.create;

function planTemplates(file, custom) {
	const names = templateNames(custom);
	const inFile = templateNames(file.map(entry => ({ name: textOf(entry.name).trim() })));
	return file.map((entry, index) => {
		const row = { name: clip(inFile[index].name), action: 'add', changes: [], reason: '' };
		let values;
		try {
			values = templates.validate(entry);
		} catch (err) {
			if (!String(err.message).startsWith('[[')) {
				throw err;
			}
			return { row: { ...row, action: 'ignored', reason: 'invalid' }, ref: inFile[index], found: null };
		}
		const at = names.findIndex(n => n.name === inFile[index].name && n.nth === inFile[index].nth);
		if (at === -1) {
			return { row, ref: inFile[index], found: { create: index }, values };
		}
		const changes = TEMPLATE_FIELDS.filter(key => values[key] !== custom[at][key]);
		return {
			row: { ...row, action: changes.length ? 'update' : 'same', changes: changes.map(key => ({ key })) },
			ref: inFile[index], found: { id: custom[at].id }, values,
		};
	});
}

/** Finds the templates named by a file, on the forum or in the same file. */
function templateFinder(planned, custom) {
	const names = templateNames(custom);
	return (ref) => {
		if (ref === undefined || ref === null || ref === '') {
			return { id: '' };
		}
		if (typeof ref === 'string') {
			return own(templates.BUILTIN, ref) ? { id: ref } : null;
		}
		const wanted = { name: textOf(ref.name).trim(), nth: Number(ref.nth) || 1 };
		const match = n => n.name === wanted.name && n.nth === wanted.nth;
		const entry = planned.find(p => match(p.ref) && p.found);
		if (entry) {
			return entry.found;
		}
		const at = names.findIndex(match);
		return at === -1 ? null : { id: custom[at].id };
	};
}

/** Name shown for a template of a plan. */
function templateLabel(found, all, planned) {
	if (found.create !== undefined) {
		return planned[found.create].row.name;
	}
	const template = all.find(t => t.id === found.id);
	return template ? clip(template.name) : '';
}

/** Before 1.0.8, 20 articles per fetch was the default value: a backup of that time follows the new one. */
function withNewDefaults(values, version) {
	const [major, minor, patch] = String(version || '').split('.').map(n => parseInt(n, 10) || 0);
	const older = major < 1 || (major === 1 && !minor && patch < 8);
	return older && values.maxEntriesPerFetch === 20 ?
		{ ...values, maxEntriesPerFetch: SETTING_FIELDS.get('maxEntriesPerFetch').default } : values;
}

function planSettings(file, conf, ctx) {
	const out = { changes: [], ignored: [], values: {}, defaultTemplate: null };
	for (const [key, raw] of Object.entries(file)) {
		const field = SETTING_FIELDS.get(key);
		if (!field) {
			out.ignored.push({ key: clip(key), reason: 'unknown' });
		} else if (key === 'defaultTemplate') {
			const found = ctx.findTemplate(raw);
			const current = { id: String(conf.defaultTemplate || '') };
			if (!found || /-reply$/.test(found.id || '')) {
				out.ignored.push({ key, reason: 'template-missing' });
			} else if (!sameTemplate(found, current)) {
				out.defaultTemplate = found;
				out.changes.push({ key, type: 'text', from: ctx.labelTemplate(current), to: ctx.labelTemplate(found) });
			}
		} else {
			const result = settings.coerce(field, raw);
			if (!result.ok) {
				out.ignored.push({ key, reason: 'invalid' });
			} else if (result.value !== conf[key]) {
				out.values[key] = result.value;
				out.changes.push({ key, type: field.type, from: show(conf[key]), to: show(result.value) });
			}
		}
	}
	return out;
}

/** Why an account of the file cannot be a bot here ('' when it can). */
async function botProblem(uid) {
	return uid ? (await bots.accountProblem(uid)) || '' : 'bot-missing';
}

async function planBots(file, current, mayAdd) {
	const out = [];
	const seen = new Set();
	for (const entry of file) {
		const username = textOf(entry.username).trim().slice(0, 100);
		const row = { name: clip(username), action: 'add', changes: [], reason: '' };
		// eslint-disable-next-line no-await-in-loop
		const uid = username ? parseInt(await core.user.getUidByUsername(username), 10) || 0 : 0;
		const known = current.find(bot => bot.uid === uid);
		const level = entry.level === 'manage' ? 'manage' : 'publish';
		// eslint-disable-next-line no-await-in-loop
		const refused = seen.has(uid) && uid ? 'repeated' : await botProblem(uid);
		const problem = refused || (known || mayAdd ? '' : 'bot-admin-only');
		if (problem) {
			out.push({ row: { ...row, action: 'ignored', reason: problem }, uid: 0 });
			continue;
		}
		seen.add(uid);
		const makeDefault = entry.isDefault === true && !(known && known.isDefault) && !out.some(bot => bot.makeDefault);
		if (!known || known.level !== level) {
			row.changes.push({ key: 'level', type: 'level', from: known ? known.level : '', to: level });
		}
		if (makeDefault) {
			row.changes.push({ key: 'default', type: 'bool', from: false, to: true });
		}
		row.action = known ? (row.changes.length ? 'update' : 'same') : 'add';
		out.push({ row, uid, username, level, makeDefault });
	}
	return out;
}

/** Pairs the feeds of a file with those of the forum: same address, same name first. */
function pairFeeds(file, current) {
	const free = new Set(current);
	const pairs = new Map();
	const take = (index, test) => {
		const found = [...free].find(test);
		if (found) {
			free.delete(found);
			pairs.set(index, found);
		}
	};
	const addresses = file.map(entry => urlKey(textOf(entry.url)));
	file.forEach((entry, i) => {
		const name = textOf(entry.name).trim();
		take(i, feed => urlKey(feed.url) === addresses[i] && feed.name === name);
	});
	file.forEach((entry, i) => {
		if (!pairs.has(i)) {
			take(i, feed => urlKey(feed.url) === addresses[i]);
		}
	});
	return pairs;
}

/**
 * Order of the feeds once the file is imported: the one of the file, then the
 * feeds it does not hold, as they are now.
 * @param {object[]} planned entries of the file, with their feed here when it exists
 * @param {number[]} current fids, in display order
 * @returns {{changes: boolean, slots: (number|string)[]}} slots: a fid, or
 *   "new:position in the file" for a feed to add
 */
function planOrder(planned, current) {
	const slots = planned.map(({ fid, add }, i) => fid || (add ? `new:${i}` : 0)).filter(Boolean);
	const wanted = slots.concat(current.filter(fid => !slots.includes(fid)));
	// Without this, the feeds to add come last.
	const usual = current.concat(slots.filter(slot => !current.includes(slot)));
	return { changes: wanted.some((slot, i) => slot !== usual[i]), slots };
}

/** Category of the file on this forum: same number on the same forum, else same name. 0: not found. */
function findCategory(wanted, ctx) {
	const cid = parseInt(wanted.cid, 10) || 0;
	const name = textOf(wanted.name).trim();
	const byNumber = ctx.categories.find(c => c.cid === cid);
	if (byNumber && (ctx.sameForum || (name && same(byNumber.name, name)))) {
		return cid;
	}
	const named = name ? ctx.categories.filter(c => same(c.name, name)) : [];
	return named.length === 1 ? named[0].cid : 0;
}

/** Topic of the file on this forum, open to the person and to the bot. 0: not found or closed. */
async function findTopic(wanted, botUid, ctx) {
	const tid = parseInt(wanted.tid, 10) || 0;
	const title = textOf(wanted.title).trim();
	try {
		const topic = await targets.check(tid, { uid: ctx.uid, checkReply: false }, botUid);
		return ctx.sameForum || (title && same(topic.title, title)) ? { tid, title: topic.title } : null;
	} catch (err) {
		if (!String(err.message).startsWith('[[')) {
			throw err;
		}
		return null;
	}
}

/**
 * What one feed of the file becomes. Something missing on this forum: the
 * value of the forum stays (known feed), or the field is left empty and the
 * feed waits, disabled (new feed).
 */
async function planFeed(entry, current, ctx) {
	const row = {
		name: clip(textOf(entry.name).trim() || textOf(entry.url)),
		action: current ? 'update' : 'add',
		changes: [], notices: [], reason: '', enabled: false,
	};
	const refused = reason => ({ row: { ...row, action: 'ignored', reason } });
	const values = {};
	const linked = {};
	const labels = {};
	let incomplete = false;
	const missing = (key, name) => {
		row.notices.push({ key, reason: current ? 'kept' : 'missing', name: clip(name) });
		incomplete = true;
	};
	for (const field of FEED_SCHEMA) {
		if (LINKED.includes(field.key) || !own(entry, field.key)) {
			continue;
		}
		const raw = entry[field.key];
		const result = field.type === 'url' ? readUrl(raw, ctx.ports) : settings.coerce(field, raw);
		if (result.ok && !(field.required && result.value === '')) {
			values[field.key] = field.key === 'tags' ? feeds.normaliseTags(result.value) : result.value;
		} else if (field.required) {
			return refused(`invalid-${field.key}`);
		} else {
			row.notices.push({ key: field.key, reason: current ? 'kept' : 'default', name: '' });
		}
	}
	if (!values.name || !values.url) {
		return refused(values.name ? 'invalid-url' : 'invalid-name');
	}
	if (!current && ctx.room <= 0) {
		return refused('max-feeds');
	}

	// The bot first: the topic must be open to it.
	const botName = textOf(entry.bot).trim();
	if (entry.bot !== undefined) {
		const uid = botName ? ctx.botUids.get(botName.toLowerCase()) : 0;
		if (uid === undefined) {
			missing('botUsername', botName);
		} else {
			linked.botUid = uid;
			labels.botUid = botName;
		}
	}
	if (entry.category !== undefined) {
		const cid = isObject(entry.category) ? findCategory(entry.category, ctx) : 0;
		if (isObject(entry.category) && !cid) {
			missing('cid', textOf(entry.category.name));
		} else {
			linked.cid = cid;
		}
	}
	for (const [key, name] of [['templateId', 'template'], ['replyTemplateId', 'replyTemplate']]) {
		if (entry[name] !== undefined) {
			const found = ctx.findTemplate(entry[name]);
			if (found) {
				linked[key] = found;
			} else {
				row.notices.push({ key, reason: current ? 'kept' : 'default', name: clip(textOf(entry[name].name)) });
			}
		}
	}
	await planDestination(entry, current, { values, linked, labels, missing, ctx });

	// Nothing starts publishing unless it was asked for.
	const wantsOn = values.enabled !== false;
	if (!current) {
		values.enabled = wantsOn && ctx.activate && !incomplete;
		row.enabled = values.enabled;
		return { row, values, linked, fid: 0 };
	}
	if (values.enabled && !current.enabled && !ctx.activate) {
		delete values.enabled;
		row.notices.push({ key: 'enabled', reason: 'stays-off', name: '' });
	}
	if (urlKey(values.url) === urlKey(current.url)) {
		delete values.url;
	}
	Object.keys(values).filter(key => values[key] === current[key]).forEach(key => delete values[key]);
	dropSameLinks(linked, current);
	row.changes = Object.keys(values).map(key => ({
		key, type: FEED_FIELDS.get(key).type, from: show(current[key]), to: show(values[key]),
	})).concat(Object.keys(linked).map(key => ({ key, type: 'text', ...ctx.showLink(key, current, linked, labels) })));
	row.enabled = values.enabled === undefined ? current.enabled : values.enabled;
	row.action = row.changes.length ? 'update' : 'same';
	return { row, values, linked, fid: current.fid };
}

function dropSameLinks(linked, current) {
	Object.keys(linked).forEach((key) => {
		const value = linked[key];
		if (isObject(value) ? value.id === String(current[key] || '') : value === current[key]) {
			delete linked[key];
		}
	});
}

function readUrl(raw, ports) {
	const text = textOf(raw).trim();
	if (!text) {
		return { ok: true, value: '' };
	}
	try {
		return { ok: true, value: fetcher.validateUrl(text, ports).href };
	} catch (err) {
		return { ok: false };
	}
}

/**
 * "Où publier". A topic not found (or closed): a known feed keeps its own
 * destination; a new one asks on each card, so in manual mode.
 */
async function planDestination(entry, current, { values, linked, labels, missing, ctx }) {
	const target = values.target || (current ? current.target : 'category');
	if (target === 'topic' && isObject(entry.topic)) {
		const botUid = linked.botUid || (linked.botUid === undefined && current ? current.botUid : 0) || ctx.defaultBot;
		const tid = parseInt(entry.topic.tid, 10) || 0;
		// The topic a feed already has is not checked again, like in its form.
		const known = current && current.target === 'topic' && current.targetTid === tid && ctx.sameForum;
		const topic = known ? { tid, title: textOf(entry.topic.title) } : await findTopic(entry.topic, botUid, ctx);
		if (topic) {
			linked.targetTid = topic.tid;
			labels.targetTid = topic.title;
			return;
		}
	} else if (target !== 'topic') {
		if (values.target === 'ask' && (values.mode || (current && current.mode)) === 'auto') {
			values.mode = 'manual'; // nobody to choose on the card: refused by the feed form too
		}
		return;
	}
	if (current && values.target === undefined) {
		return; // the file says nothing of the destination
	}
	missing('targetTid', isObject(entry.topic) ? textOf(entry.topic.title) : '');
	if (current) {
		delete values.target;
		if (current.target === 'ask') {
			delete values.mode;
		}
	} else {
		values.target = 'ask';
		values.mode = 'manual';
	}
}

/** "Before -> after" of a category, a topic, a bot or a template. */
function linkShower(ctx, allTemplates, planned, topics) {
	const category = cid => (ctx.categories.find(c => c.cid === cid) || { name: '' }).name;
	return (key, current, linked, labels) => {
		if (key === 'cid') {
			return { from: clip(category(current.cid)), to: clip(category(linked.cid)) };
		}
		if (key === 'botUid') {
			return { from: clip(current.botUsername), to: clip(labels.botUid) };
		}
		if (key === 'targetTid') {
			const before = topics[current.targetTid];
			return {
				from: clip((before && before.title) || (current.targetTid ? `#${current.targetTid}` : '')),
				to: clip(labels.targetTid || `#${linked.targetTid}`),
			};
		}
		return { from: ctx.labelTemplate({ id: String(current[key] || '') }), to: templateLabel(linked[key], allTemplates, planned) };
	};
}

/**
 * Compares a file with the forum. Nothing is written, nothing is downloaded.
 * @param {object} file content of the file
 * @param {{sections?: string[], activate?: boolean}} options sections: parts to
 *   import (all by default); activate: new feeds start at once
 * @param {number} uid who imports
 * @returns {Promise<{view: object, steps: object}>} view: shown to the person;
 *   steps: what apply() writes
 */
async function plan(file, options, uid) {
	const present = checkFile(file);
	const asked = isObject(options) && Array.isArray(options.sections) ? options.sections : present;
	const chosen = present.filter(name => asked.includes(name));
	const activate = isObject(options) && options.activate === true;
	const [conf, allTemplates, botList, feedList] = await Promise.all([
		settings.get(), templates.list(), bots.list(), feeds.list(),
	]);
	const part = (name, empty) => (chosen.includes(name) ? file[name] : empty);
	const custom = allTemplates.filter(template => !template.builtin);

	const plannedTemplates = planTemplates(part('templates', []), custom);
	const ctx = { uid, activate, sameForum: !!file.forum && textOf(file.forum).replace(/\/+$/, '') === forumUrl() };
	ctx.findTemplate = templateFinder(plannedTemplates, custom);
	ctx.labelTemplate = found => templateLabel(found, allTemplates, plannedTemplates);
	const plannedSettings = planSettings(withNewDefaults(part('settings', {}), file.plugin), conf, ctx);
	const nextConf = { ...conf, ...plannedSettings.values };
	const plannedBots = await planBots(part('bots', []), botList, await bots.mayAdd(uid));

	// Bots as they will be once the file is imported.
	ctx.botUids = new Map(botList.filter(bot => bot.username).map(bot => [bot.username.toLowerCase(), bot.uid]));
	plannedBots.filter(bot => bot.uid).forEach(bot => ctx.botUids.set(bot.username.toLowerCase(), bot.uid));
	const nextDefault = plannedBots.find(bot => bot.makeDefault) || botList.find(bot => bot.isDefault) ||
		plannedBots.find(bot => bot.uid);
	ctx.defaultBot = nextDefault ? nextDefault.uid : 0;

	const entries = part('feeds', []);
	const plannedFeeds = [];
	const order = [];
	if (entries.length) {
		ctx.ports = fetcher.parsePorts(nextConf.allowedPorts);
		ctx.room = nextConf.maxFeeds - feedList.length;
		ctx.categories = (await core.categories.buildForSelectAll(['disabled', 'link']))
			.filter(c => c && !c.link)
			.map(c => ({ cid: parseInt(c.cid, 10), name: decodeBasicEntities(String(c.name || '')).trim() }));
		const topics = await targets.describe(feedList.map(feed => feed.targetTid), uid);
		ctx.showLink = linkShower(ctx, allTemplates, plannedTemplates, topics);
		const pairs = pairFeeds(entries, feedList);
		for (let i = 0; i < entries.length; i += 1) {
			// eslint-disable-next-line no-await-in-loop
			const planned = await planFeed(entries[i], pairs.get(i), ctx);
			plannedFeeds.push(planned);
			const here = pairs.get(i);
			order.push({ fid: here ? here.fid : 0, add: planned.row.action === 'add' });
			if (planned.row.action === 'add') {
				ctx.room -= 1;
			}
		}
	}

	const plannedOrder = planOrder(order, feedList.map(feed => feed.fid));
	const view = {
		plugin: clip(textOf(file.plugin)),
		exportedAt: Date.parse(textOf(file.exportedAt)) || 0,
		forum: clip(textOf(file.forum)),
		sameForum: ctx.sameForum,
		present,
		chosen,
		activate,
		settings: { changes: plannedSettings.changes, ignored: plannedSettings.ignored },
		templates: plannedTemplates.map(p => p.row),
		bots: plannedBots.map(p => p.row),
		feeds: plannedFeeds.map(p => p.row),
		order: plannedOrder.changes, // of the feeds
	};
	view.total = plannedSettings.changes.length + (view.order ? 1 : 0) +
		[view.templates, view.bots, view.feeds].flat().filter(row => ['add', 'update'].includes(row.action)).length;
	const steps = {
		templates: plannedTemplates, settings: plannedSettings, bots: plannedBots, feeds: plannedFeeds, order: plannedOrder,
	};
	// Everything that would be written: two equal digests give the same result.
	view.digest = crypto.createHash('sha256').update(JSON.stringify([view, steps])).digest('hex');
	return { view, steps };
}

/** What the ACP shows before anything is written. */
async function check(file, options, uid) {
	return (await plan(file, options, uid)).view;
}

/* ---------- import ---------- */

/** One import at a time, on every process. */
async function lock() {
	const key = keys.configLock();
	const n = await core.db.incrObjectField(key, 'n');
	await core.db.expire(key, LOCK_TTL_SEC);
	if (n > 1) {
		throw keyError('error.config-running');
	}
	return () => core.db.delete(key);
}

/** Checks fallback images, each address once, within the deadline. */
function imageChecker() {
	const known = new Map();
	const end = Date.now() + IMAGES_DEADLINE_MS;
	return async (url) => {
		if (!known.has(url)) {
			known.set(url, Date.now() > end || !!(await images.checkFallback(url)));
		}
		return !known.get(url);
	};
}

/** "Tout effacer" during an import: nothing more is written. */
function checkAlive() {
	if (state.get().wiped) {
		throw keyError('error.wiped');
	}
}

async function writeTemplates(steps, uid) {
	const ids = new Map(); // index in the file -> template id
	for (const [index, step] of steps.entries()) {
		checkAlive();
		if (step.row.action === 'add') {
			// eslint-disable-next-line no-await-in-loop
			ids.set(index, (await templates.create(step.values, uid, { silent: true })).id);
		} else if (step.row.action === 'update') {
			// eslint-disable-next-line no-await-in-loop
			await templates.update(step.found.id, step.values, uid, { silent: true });
		}
	}
	return found => (found.create === undefined ? found.id : ids.get(found.create) || '');
}

async function writeBots(steps, uid) {
	for (const step of steps) {
		checkAlive();
		if (step.row.action === 'add') {
			// eslint-disable-next-line no-await-in-loop
			await bots.add(step.username, step.level, uid, { silent: true });
		}
		if (step.makeDefault || step.row.action === 'update') {
			// eslint-disable-next-line no-await-in-loop
			await bots.update(step.uid, { level: step.level, isDefault: step.makeDefault }, uid, { silent: true });
		}
	}
}

/**
 * Writes one feed. A fallback image that does not show is left out.
 * @returns {Promise<{left: string, fid: number}>} left: the field left out, or ''
 */
async function writeFeed(step, idOf, imageShows, uid) {
	const input = { ...step.values };
	Object.entries(step.linked).forEach(([key, value]) => {
		if (key !== 'botUid') {
			input[key] = isObject(value) ? idOf(value) : value;
		}
	});
	if (step.linked.botUid !== undefined) {
		input.botUsername = step.linked.botUid ? step.botUsername : '';
	}
	let left = '';
	if (input.fallbackImage && !(await imageShows(input.fallbackImage))) {
		delete input.fallbackImage;
		left = 'fallbackImage';
	}
	const options = { silent: true, imageChecked: true };
	if (step.fid) {
		await feeds.update(step.fid, input, uid, options);
		return { left, fid: step.fid };
	}
	return { left, fid: (await feeds.create(input, uid, options)).fid };
}

/** Puts the feeds in the order of the file; a feed that could not be added is skipped. */
async function writeOrder(slots, added, uid) {
	const here = (await feeds.list()).map(feed => feed.fid);
	const wanted = slots.map(slot => (typeof slot === 'number' ? slot : added.get(slot))).filter(fid => here.includes(fid));
	await feeds.reorder(wanted.concat(here.filter(fid => !wanted.includes(fid))), uid, { silent: true });
}

/**
 * Imports a file already shown to the person.
 * @param {object} file
 * @param {{sections, activate, digest}} options digest: the one of the preview
 * @param {{uid: number, ip: string}} actor
 * @returns {Promise<{counts: object, problems: {name, key?, error?}[]}>}
 */
async function apply(file, options, actor) {
	checkFile(file);
	const release = await lock();
	try {
		const { view, steps } = await plan(file, options, actor.uid);
		if (!options || options.digest !== view.digest) {
			throw keyError('error.config-changed');
		}
		const problems = [];
		const counts = { settings: view.settings.changes.length, added: 0, updated: 0, order: view.order };
		const count = (rows) => {
			counts.added += rows.filter(row => row.action === 'add').length;
			counts.updated += rows.filter(row => row.action === 'update').length;
		};
		const idOf = await writeTemplates(steps.templates, actor.uid);
		const { values, defaultTemplate } = steps.settings;
		checkAlive();
		if (counts.settings) {
			await settings.save(defaultTemplate ? { ...values, defaultTemplate: idOf(defaultTemplate) } : values);
		}
		await writeBots(steps.bots, actor.uid);
		count(view.templates);
		count(view.bots);
		const usernames = new Map((await bots.list()).map(bot => [bot.uid, bot.username]));
		const imageShows = imageChecker();
		const added = new Map();
		for (const [i, step] of steps.feeds.entries()) {
			if (!['add', 'update'].includes(step.row.action)) {
				continue;
			}
			checkAlive();
			try {
				// eslint-disable-next-line no-await-in-loop
				const { left, fid } = await writeFeed(
					{ ...step, botUsername: usernames.get(step.linked.botUid) }, idOf, imageShows, actor.uid
				);
				added.set(`new:${i}`, fid);
				if (left) {
					problems.push({ name: step.row.name, key: left });
				}
				count([step.row]);
			} catch (err) {
				const known = String(err.message).startsWith('[[');
				if (!known) {
					log.error('feed not imported', err);
				}
				problems.push({ name: step.row.name, error: known ? err.message : '[[error:invalid-data]]' });
			}
		}
		if (view.order) {
			checkAlive();
			await writeOrder(steps.order.slots, added, actor.uid);
		}
		const data = { ...counts, sections: view.chosen, problems: problems.length };
		await audit.add({ uid: actor.uid, type: 'config', action: 'config-import', data });
		await audit.event(EVENT_TYPES.configImport, actor.uid, actor.ip, { ...counts, sections: view.chosen.join(',') });
		return { counts, problems };
	} finally {
		await release();
	}
}

module.exports = { exportConfig, check, apply, FORMAT_VERSION };
