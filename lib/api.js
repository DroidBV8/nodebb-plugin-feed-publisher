'use strict';

/*
 * api.js
 * Rôle : routes de l'API du plugin, servies sous /api/v3/plugins/feed-publisher/...
 * et appelées par l'ACP via le module client "api" (session + CSRF gérés par
 * NodeBB). Chaque route exige un niveau d'accès (access.requireLevel).
 * Ne fait pas : aucune route publique ; aucune logique métier (déléguée).
 * Attention : déclarer les routes fixes AVANT les routes à paramètre
 * (Express prend la première qui correspond).
 */

const access = require('./access');
const settings = require('./settings');
const state = require('./state');
const audit = require('./audit');
const lifecycle = require('./lifecycle');
const housekeeping = require('./housekeeping');
const feeds = require('./feeds');
const io = require('./io');
const config = require('./config');
const items = require('./items');
const publisher = require('./publisher');
const templates = require('./templates');
const bots = require('./bots');
const moderation = require('./moderation');
const content = require('./content');
const images = require('./images');
const targets = require('./targets');
const { NAMESPACE, PLUGIN_ID, EVENT_TYPES } = require('./constants');
const { core, getCompatibility, log } = require('./nodebb');
const pkg = require('../package.json');

const BASE = `/${NAMESPACE}`;

function ok(res, payload) {
	core.controllerHelpers.formatApiResponse(200, res, payload);
}

/**
 * Error in the language of the ACP (1.0.5): NodeBB would use the one the
 * person chose for the forum. Its own keys still go through it, some of them
 * decide the HTTP code.
 */
async function fail(res, code, key) {
	let message = key;
	try {
		if (key.startsWith(`[[${NAMESPACE}:`)) {
			const { acpLang } = await core.user.getSettings(res.req.uid);
			message = await core.translator.translate(key, acpLang);
		}
	} catch (err) {
		log.error('Error message not translated', err);
	}
	await core.controllerHelpers.formatApiResponse(code, res, new Error(message));
}

/** Refuses any change once the plugin data has been wiped. */
function notWiped(req, res, next) {
	if (state.get().wiped) {
		return fail(res, 400, `[[${NAMESPACE}:error.wiped]]`);
	}
	next();
}

/** Wraps an async handler so that thrown translation keys become 400 responses. */
function handle(fn) {
	return async (req, res) => {
		try {
			await fn(req, res);
		} catch (err) {
			const isKey = err && typeof err.message === 'string' && err.message.startsWith('[[');
			if (!isKey) {
				// Unexpected error: log the details, show a generic message.
				log.error('API error', err);
			}
			fail(res, 400, isKey ? err.message : '[[error:invalid-data]]');
		}
	};
}

/* ---------- handlers ---------- */

async function getStatus(req, res) {
	const level = res.locals.feedPublisherLevel;
	ok(res, {
		version: pkg.version,
		level,
		state: state.get(),
		compatibility: getCompatibility(),
		usage: access.satisfies(level, 'manage') ? await housekeeping.usage() : null,
		feeds: access.satisfies(level, 'manage') ? await feeds.summary() : null,
		items: await items.counts(),
	});
}

async function getSettings(req, res) {
	ok(res, { sections: await settings.describe() });
}

async function putSettings(req, res) {
	const input = req.body && req.body.values;
	const { values, errors } = settings.validate(input);
	if (errors.length) {
		// Field names are setting keys ([a-zA-Z]), safe inside a translation token.
		return fail(res, 400, `[[${NAMESPACE}:error.invalid-settings, ${errors.join(' ')}]]`);
	}
	const before = await settings.get();
	const changed = Object.keys(values).filter(k => values[k] !== before[k]);
	// New drip interval: what it would give for the articles already scheduled.
	// The ACP asks before anything is saved: "respace" is 'ask', then the answer
	// ('yes' or 'no'). Without it, every date is kept.
	const answer = String((req.body && req.body.respace) || '');
	const plan = changed.includes('dripIntervalMin') ? await publisher.respacePlan(values.dripIntervalMin) : null;
	if (plan && plan.moved && answer === 'ask') {
		return ok(res, { ask: plan });
	}
	const after = await settings.save(values);
	if (changed.length) {
		await audit.add({ uid: req.uid, type: 'settings', action: 'update', data: describeChanges(changed, before, after) });
	}
	const respaced = plan && answer === 'yes' ? (await publisher.respace(after.dripIntervalMin, { uid: req.uid })).count : 0;
	ok(res, { changed, settings: after, respaced, kept: !!(plan && plan.total && !respaced) });
}

/** First and last dates of a drip, before it is started. */
async function getDrip(req, res) {
	ok(res, await publisher.dripPreview(req.query || {}));
}

/** Longest value kept in the journal for one setting (strings only). */
const JOURNAL_VALUE_MAX = 80;
/** Above this size the journal keeps only the changed keys. */
const JOURNAL_DATA_MAX = 900;

/**
 * Builds the journal payload of a settings update: for each changed key its
 * type, old value and new value, so the ACP can show "Label : 15 -> 20".
 * Long strings are shortened; if the whole payload is still too big (many
 * fields at once), only the key names are kept.
 */
function describeChanges(changed, before, after) {
	const clip = (value) => {
		const text = String(value);
		return text.length > JOURNAL_VALUE_MAX ? `${text.slice(0, JOURNAL_VALUE_MAX)}...` : value;
	};
	const changes = changed.map(key => ({
		key,
		type: settings.typeOf(key),
		from: clip(before[key]),
		to: clip(after[key]),
	}));
	return JSON.stringify(changes).length > JOURNAL_DATA_MAX ? { changed } : { changes };
}

/* ---------- configuration file (0.5.7) ---------- */

async function getConfigExport(req, res) {
	ok(res, await config.exportConfig(req.uid));
}

/** Compares a file with the forum: nothing is written. */
async function postConfigCheck(req, res) {
	const { file, options } = req.body || {};
	ok(res, await config.check(file, options, req.uid));
}

async function postConfigImport(req, res) {
	const { file, options } = req.body || {};
	ok(res, await config.apply(file, options, { uid: req.uid, ip: req.ip }));
}

const CONTROL_ACTIONS = {
	pause: { paused: true },
	resume: { paused: false },
	'test-on': { testMode: true },
	'test-off': { testMode: false },
};

async function postControl(req, res) {
	const action = req.body && req.body.action;
	const change = CONTROL_ACTIONS[action];
	if (!change) {
		return fail(res, 400, '[[error:invalid-data]]');
	}
	const newState = await state.set(change);
	await audit.add({ uid: req.uid, type: 'control', action });
	ok(res, { state: newState });
}

async function getAudit(req, res) {
	ok(res, await audit.list({
		page: req.query.page,
		type: req.query.type,
		uid: req.query.uid,
	}));
}

async function getAccess(req, res) {
	ok(res, await access.describe());
}

async function putAccess(req, res) {
	const { group, level } = req.body || {};
	const enabled = req.body && (req.body.enabled === true || req.body.enabled === 'true');
	if (typeof group !== 'string' || !group) {
		return fail(res, 400, '[[error:invalid-data]]');
	}
	const changed = await access.setGroupLevel(group, level, enabled);
	await audit.add({ uid: req.uid, type: 'access', action: enabled ? 'grant' : 'revoke', data: { group, level } });
	await audit.event(EVENT_TYPES.access, req.uid, req.ip, { group, level, enabled, privileges: changed.join(',') });
	ok(res, await access.describe());
}

async function postWipe(req, res) {
	if (!req.body || req.body.confirm !== PLUGIN_ID) {
		return fail(res, 400, `[[${NAMESPACE}:error.wipe-confirm]]`);
	}
	ok(res, await lifecycle.wipe({ uid: req.uid, ip: req.ip }));
}

/* ---------- feeds ---------- */

/** Reads :fid from the URL; refuses anything but a positive integer. */
function fidOf(req) {
	const fid = Number(req.params.fid);
	if (!Number.isSafeInteger(fid) || fid <= 0) {
		throw new Error(`[[${NAMESPACE}:error.feed-not-found]]`);
	}
	return fid;
}

/** Feeds as the ACP shows them: with the existing topic they publish in, when the person can read it. */
async function withTopics(list, uid) {
	const topics = await targets.describe(list.map(feed => (feed.target === 'topic' ? feed.targetTid : 0)), uid);
	return list.map(feed => ({ ...feed, targetTopic: (feed.target === 'topic' && topics[feed.targetTid]) || null }));
}

async function okFeed(req, res, feed) {
	ok(res, (await withTopics([feed], req.uid))[0]);
}

async function getFeeds(req, res) {
	const [list, options] = await Promise.all([feeds.list(), feeds.formOptions()]);
	ok(res, { feeds: await withTopics(list, req.uid), ...options });
}

async function postFeed(req, res) {
	await okFeed(req, res, await feeds.create(req.body || {}, req.uid));
}

async function postFeedTest(req, res) {
	const body = req.body || {};
	ok(res, await feeds.test(body.url, { maxAgeDays: body.maxAgeDays, maxEntries: body.maxEntries, mode: body.mode }));
}

async function getOpmlExport(req, res) {
	ok(res, await io.exportOpml());
}

async function postOpmlCheck(req, res) {
	ok(res, await io.check((req.body || {}).entries));
}

async function postOpmlImport(req, res) {
	ok(res, await io.importEntries((req.body || {}).entries, req.uid));
}

async function postFeedOrder(req, res) {
	ok(res, { feeds: await withTopics(await feeds.reorder((req.body || {}).fids, req.uid), req.uid) });
}

async function getFeed(req, res) {
	await okFeed(req, res, await feeds.get(fidOf(req)));
}

async function putFeed(req, res) {
	await okFeed(req, res, await feeds.update(fidOf(req), req.body || {}, req.uid));
}

async function deleteFeed(req, res) {
	ok(res, await feeds.remove(fidOf(req), req.uid));
}

async function postFeedFetch(req, res) {
	const fid = fidOf(req);
	const result = await feeds.fetchFeed(fid, { trigger: 'manual' });
	ok(res, { result, feed: (await withTopics([await feeds.get(fid)], req.uid))[0] });
}

async function postFeedReview(req, res) {
	const fid = fidOf(req);
	const result = await feeds.reviewRemoved(fid, req.uid);
	ok(res, { ...result, feed: (await withTopics([await feeds.get(fid)], req.uid))[0] });
}

async function postFeedEnable(req, res) {
	await okFeed(req, res, await feeds.setEnabled(fidOf(req), true, req.uid));
}

async function postFeedDisable(req, res) {
	await okFeed(req, res, await feeds.setEnabled(fidOf(req), false, req.uid));
}

async function postFeedDuplicate(req, res) {
	await okFeed(req, res, await feeds.duplicate(fidOf(req), req.uid, (req.body || {}).name));
}

async function getFeedEntries(req, res) {
	ok(res, { entries: await feeds.entries(fidOf(req)) });
}

/* ---------- queue ---------- */

function actorOf(req, res) {
	return { uid: req.uid, level: res.locals.feedPublisherLevel };
}

/** Card fields sent by the ACP (destination, category, bot, tags, text), only when present. */
function overridesOf(source) {
	const data = source && typeof source === 'object' ? source : {};
	const out = {};
	['cid', 'botUid', 'tags'].forEach((key) => {
		if (data[key] !== undefined && data[key] !== '') {
			out[key] = key === 'tags' ? String(data[key]).slice(0, 200) : parseInt(data[key], 10) || 0;
		}
	});
	// Title and text of the ACP editor ('' = back to the template); checked in publisher.textFields.
	['customTitle', 'customBody'].forEach((key) => {
		if (typeof data[key] === 'string') {
			out[key] = data[key];
		}
	});
	// "Publish anyway" after the probable duplicate warning (publish, compose).
	if (data.allowDuplicate === true || data.allowDuplicate === '1') {
		out.allowDuplicate = true;
	}
	// "Sans image" or "Héberger l'image" chosen on the card ('' = back to the feed's image mode).
	if (typeof data.imageChoice === 'string') {
		out.imageChoice = images.choiceOf(data.imageChoice);
	}
	// Existing topic, full text or excerpt, answer to "too long for one message".
	return Object.assign(out, targets.cardFields(data));
}

/** Categories the person may target, with a "federated" flag. */
async function categoriesFor(actor) {
	const conf = await settings.get();
	const list = await core.categories.buildForSelectAll(['disabled', 'link']);
	const usable = list.filter(c => c && !c.link && !c.disabled);
	const restrict = conf.enforceCategoryRights && !['admin', 'system'].includes(actor.level);
	const federation = !!parseInt(core.meta.config.activitypubEnabled, 10);
	const checks = await Promise.all(usable.map(async c => ({
		cid: c.cid,
		name: c.name,
		depth: c.depth || 0,
		allowed: restrict ? await core.privileges.categories.can('topics:create', c.cid, actor.uid) : true,
		federated: federation ? await core.privileges.categories.can('topics:read', c.cid, -2) : false,
	})));
	const allowed = checks.filter(c => c.allowed);
	// Tag rules of each category, for the tag field of the cards (the server
	// applies them again at publication).
	const cids = allowed.map(c => c.cid);
	const [whitelists, limits] = await Promise.all([
		typeof core.categories.getTagWhitelist === 'function' ? core.categories.getTagWhitelist(cids) : cids.map(() => []),
		core.categories.getCategoriesFields(cids, ['minTags', 'maxTags']),
	]);
	return allowed.map((c, i) => ({
		...c,
		tagWhitelist: (whitelists[i] || []).slice(0, 500),
		minTags: parseInt(limits[i] && limits[i].minTags, 10) || 0,
		maxTags: parseInt(limits[i] && limits[i].maxTags, 10) || 0,
	}));
}

async function getQueueOptions(req, res) {
	const actor = actorOf(req, res);
	const conf = await settings.get();
	const [feedList, categories, usableBots, defaultBot] = await Promise.all([
		feeds.list(), categoriesFor(actor), bots.usableBy(actor.level), bots.defaultUid(),
	]);
	ok(res, {
		feeds: feedList.map(f => ({ fid: f.fid, name: f.name, cid: f.cid, botUid: f.botUid, tags: f.tags, mode: f.mode })),
		categories,
		bots: usableBots.map(b => ({ uid: b.uid, username: b.username })),
		defaultBot,
		storageMode: conf.storageMode,
		maxArticleAgeDays: conf.maxArticleAgeDays,
		dripIntervalMin: conf.dripIntervalMin,
		topicDate: conf.topicDate,
		retention: {
			published: conf.publishedRetentionDays,
			failed: conf.failedRetentionDays,
			ignored: conf.ignoredRetentionDays,
			queued: conf.persistentRetentionDays,
		},
		level: actor.level,
	});
}

async function postItemsClear(req, res) {
	ok(res, await publisher.clear((req.body || {}).status, actorOf(req, res)));
}

/** The forum script claims a composer draft (see publisher.claimDraft). */
async function postComposeClaim(req, res) {
	ok(res, await publisher.claimDraft((req.body || {}).token, parseInt(req.uid, 10)));
}

async function getItems(req, res) {
	const result = await items.list(req.query || {});
	// Existing topics named by these cards, as this person may see them.
	const tids = result.items.flatMap(item => [item.targetTid, item.feedTargetTid, item.reply ? item.tid : 0]);
	const [topics] = await Promise.all([
		targets.describe(tids, req.uid),
		moderation.markAccepted(result.items, req.uid),
	]);
	ok(res, { ...result, topics });
}

/** Existing topics an article may go to: by title, or a pasted address. */
async function getTopicSearch(req, res) {
	const actor = actorOf(req, res);
	const conf = await settings.get();
	const query = req.query || {};
	ok(res, await targets.search({
		query: query.q,
		uid: actor.uid,
		botUid: parseInt(query.botUid, 10) || await bots.defaultUid(),
		checkReply: conf.enforceCategoryRights && actor.level !== 'admin',
	}));
}

/** Titles of topics chosen on cards this page already holds (kept by the browser tab). */
async function getTopicInfo(req, res) {
	const tids = String((req.query || {}).tids || '').slice(0, 2000).split(',').slice(0, 100);
	ok(res, { topics: await targets.describe(tids, req.uid) });
}

/** Number of messages an article would take in its topic (see publisher.measure). */
async function getItemLength(req, res) {
	ok(res, await publisher.measure(req.params.key, actorOf(req, res), overridesOf(req.query)));
}

/** The same for the text being written in the editor, too long for a query string. */
async function postItemLength(req, res) {
	ok(res, await publisher.measure(req.params.key, actorOf(req, res), overridesOf(req.body)));
}

async function postItemsBulk(req, res) {
	ok(res, await publisher.bulk(req.body || {}, actorOf(req, res)));
}

async function postItemsCatchup(req, res) {
	ok(res, await publisher.catchup(req.body || {}, actorOf(req, res)));
}

async function getItemPreview(req, res) {
	ok(res, await publisher.preview(req.params.key, actorOf(req, res), overridesOf(req.query)));
}

/** Preview with the editor's text, which is too long for a query string. */
async function postItemPreview(req, res) {
	ok(res, await publisher.preview(req.params.key, actorOf(req, res), overridesOf(req.body)));
}

async function getItemDraft(req, res) {
	const query = req.query || {};
	ok(res, await publisher.draft(req.params.key, actorOf(req, res), { ...overridesOf(query), reset: query.reset === '1' }));
}

/** Image of the article page, for the card of an article whose feed gives none. */
async function getItemImage(req, res) {
	ok(res, await publisher.cardImage(req.params.key));
}

async function postImageCheck(req, res) {
	ok(res, await publisher.checkImage(req.params.key, overridesOf(req.body)));
}

async function putItem(req, res) {
	const changes = { ...overridesOf(req.body), scheduledAt: (req.body || {}).scheduledAt };
	ok(res, await publisher.update(req.params.key, changes, actorOf(req, res)));
}

function itemAction(name) {
	return async (req, res) => {
		const actor = actorOf(req, res);
		const body = req.body || {};
		const { key } = req.params;
		switch (name) {
			case 'publish': return ok(res, await publisher.publish(key, actor, overridesOf(body)));
			case 'schedule': return ok(res, await publisher.schedule(key, body.at, actor, overridesOf(body), { ask: true }));
			case 'hold': return ok(res, await publisher.hold(key, actor, overridesOf(body)));
			case 'skip': return ok(res, await publisher.skip(key, actor));
			case 'requeue': return ok(res, await publisher.requeue(key, actor));
			case 'remove': return ok(res, await publisher.forget(key, actor));
			default: return ok(res, await publisher.compose(key, actor, overridesOf(body)));
		}
	};
}

/* ---------- templates and bots ---------- */

async function getTemplates(req, res) {
	const conf = await settings.get();
	const [list, used] = await Promise.all([templates.list(), templates.usage()]);
	ok(res, {
		templates: list.map(t => ({ ...t, usedBy: (used[t.id] || []).map(feed => feed.name) })),
		defaultId: templates.defaultId(conf),
	});
}

async function postTemplate(req, res) {
	ok(res, await templates.create(req.body || {}, req.uid));
}

async function putTemplate(req, res) {
	ok(res, await templates.update(req.params.tplid, req.body || {}, req.uid));
}

async function deleteTemplate(req, res) {
	ok(res, await templates.remove(req.params.tplid, req.uid));
}

/** Preview of an unsaved template, on a real article of a feed when one is in memory. */
async function postTemplatePreview(req, res) {
	const body = req.body || {};
	const template = {
		lang: body.lang === 'en' ? 'en' : 'fr',
		title: String(body.title || '').slice(0, templates.LIMITS.title),
		body: String(body.body || '').slice(0, templates.LIMITS.body),
		sourceBlock: String(body.sourceBlock || '').slice(0, templates.LIMITS.sourceBlock),
	};
	const conf = await settings.get();
	const wants = templates.needs(template);
	let article = { ...templates.SAMPLE };
	if (content.modeOf(null, conf) !== 'excerpt') {
		article.text = article.content;
	}
	let source = 'Exemple';
	let feed = null;
	let contentSource = '';
	let contentError = '';
	const fid = parseInt(body.fid, 10);
	if (fid > 0) {
		feed = await feeds.getRaw(fid);
		if (feed) {
			source = feed.name;
			await feeds.configureCache();
			const entry = require('./cache').list(fid)[0];
			if (entry) {
				article = { ...entry, fid };
				if (wants.text || wants.content) {
					try {
						const texts = await content.resolve(article, feed, conf, wants);
						article = { ...article, text: texts.text, content: texts.content, caption: texts.caption };
						contentSource = texts.source;
					} catch (err) {
						contentError = err.message;
					}
				}
			}
		}
	}
	const finished = templates.finish(template, article, feed, article);
	article = { ...article, ...finished.texts };
	if (content.modeOf(feed, conf) === 'excerpt') {
		article = { ...article, ...templates.withExcerptNote(template, article, { text: article.excerpt }) };
	}
	const result = await templates.preview(template, article, { source, tags: ['exemple'], relay: finished.relay });
	ok(res, { ...result, contentSource, contentError });
}

/** Every answer of the bots card: the bots, and whether the forum would hold back their posts. */
async function sendBots(res, list) {
	ok(res, { bots: await moderation.withQueueState(list) });
}

async function getBots(req, res) {
	await sendBots(res, await bots.list());
}

async function postBot(req, res) {
	const body = req.body || {};
	await sendBots(res, await bots.add(body.username, body.level, req.uid));
}

async function putBot(req, res) {
	const body = req.body || {};
	const changes = { level: body.level, isDefault: body.isDefault === true };
	await sendBots(res, await bots.update(req.params.uid, changes, req.uid));
}

async function deleteBot(req, res) {
	await sendBots(res, await bots.remove(req.params.uid, req.uid));
}

/* ---------- registration ---------- */

/** static:api.routes */
function register({ router, middleware }) {
	const { setupApiRoute } = core.routeHelpers;
	const base = [middleware.ensureLoggedIn];
	const publish = [...base, access.requireLevel('publish')];
	const manage = [...base, access.requireLevel('manage')];
	// Like NodeBB's own admin API: the password is asked again when the ACP session is too old.
	const admin = [...base, access.requireLevel('admin'), middleware.admin.checkPrivileges];

	setupApiRoute(router, 'get', `${BASE}/status`, publish, handle(getStatus));
	setupApiRoute(router, 'get', `${BASE}/audit`, publish, handle(getAudit));

	setupApiRoute(router, 'get', `${BASE}/settings`, manage, handle(getSettings));
	setupApiRoute(router, 'put', `${BASE}/settings`, [...manage, notWiped], handle(putSettings));
	setupApiRoute(router, 'get', `${BASE}/config/export`, [...manage, notWiped], handle(getConfigExport));
	setupApiRoute(router, 'post', `${BASE}/config/check`, [...manage, notWiped], handle(postConfigCheck));
	setupApiRoute(router, 'post', `${BASE}/config/import`, [...manage, notWiped], handle(postConfigImport));
	setupApiRoute(router, 'post', `${BASE}/control`, [...manage, notWiped], handle(postControl));

	// Feeds: fixed paths first, then the ones with :fid.
	setupApiRoute(router, 'get', `${BASE}/feeds`, manage, handle(getFeeds));
	setupApiRoute(router, 'post', `${BASE}/feeds`, [...manage, notWiped], handle(postFeed));
	setupApiRoute(router, 'post', `${BASE}/feeds/test`, manage, handle(postFeedTest));
	setupApiRoute(router, 'get', `${BASE}/feeds/opml/export`, manage, handle(getOpmlExport));
	setupApiRoute(router, 'post', `${BASE}/feeds/opml/check`, [...manage, notWiped], handle(postOpmlCheck));
	setupApiRoute(router, 'post', `${BASE}/feeds/opml/import`, [...manage, notWiped], handle(postOpmlImport));
	setupApiRoute(router, 'put', `${BASE}/feeds/order`, [...manage, notWiped], handle(postFeedOrder));
	setupApiRoute(router, 'get', `${BASE}/feeds/:fid`, manage, handle(getFeed));
	setupApiRoute(router, 'put', `${BASE}/feeds/:fid`, [...manage, notWiped], handle(putFeed));
	setupApiRoute(router, 'delete', `${BASE}/feeds/:fid`, [...manage, notWiped], handle(deleteFeed));
	setupApiRoute(router, 'post', `${BASE}/feeds/:fid/fetch`, [...manage, notWiped], handle(postFeedFetch));
	setupApiRoute(router, 'post', `${BASE}/feeds/:fid/review`, [...manage, notWiped], handle(postFeedReview));
	setupApiRoute(router, 'post', `${BASE}/feeds/:fid/enable`, [...manage, notWiped], handle(postFeedEnable));
	setupApiRoute(router, 'post', `${BASE}/feeds/:fid/disable`, [...manage, notWiped], handle(postFeedDisable));
	setupApiRoute(router, 'post', `${BASE}/feeds/:fid/duplicate`, [...manage, notWiped], handle(postFeedDuplicate));
	setupApiRoute(router, 'get', `${BASE}/feeds/:fid/entries`, manage, handle(getFeedEntries));

	// Queue and publication (Publisher level). Fixed paths before :key.
	setupApiRoute(router, 'get', `${BASE}/queue/options`, publish, handle(getQueueOptions));
	setupApiRoute(router, 'get', `${BASE}/topics/search`, publish, handle(getTopicSearch));
	setupApiRoute(router, 'get', `${BASE}/topics/info`, publish, handle(getTopicInfo));
	setupApiRoute(router, 'get', `${BASE}/items`, publish, handle(getItems));
	setupApiRoute(router, 'get', `${BASE}/items/drip`, publish, handle(getDrip));
	setupApiRoute(router, 'post', `${BASE}/items/bulk`, [...publish, notWiped], handle(postItemsBulk));
	setupApiRoute(router, 'post', `${BASE}/items/catchup`, [...publish, notWiped], handle(postItemsCatchup));
	setupApiRoute(router, 'post', `${BASE}/items/clear`, [...manage, notWiped], handle(postItemsClear));
	setupApiRoute(router, 'post', `${BASE}/compose/claim`, [...publish, notWiped], handle(postComposeClaim));
	setupApiRoute(router, 'get', `${BASE}/items/:key/preview`, publish, handle(getItemPreview));
	setupApiRoute(router, 'get', `${BASE}/items/:key/image`, [...publish, notWiped], handle(getItemImage));
	setupApiRoute(router, 'get', `${BASE}/items/:key/length`, [...publish, notWiped], handle(getItemLength));
	setupApiRoute(router, 'post', `${BASE}/items/:key/length`, [...publish, notWiped], handle(postItemLength));
	setupApiRoute(router, 'post', `${BASE}/items/:key/image-check`, [...publish, notWiped], handle(postImageCheck));
	setupApiRoute(router, 'post', `${BASE}/items/:key/preview`, [...publish, notWiped], handle(postItemPreview));
	setupApiRoute(router, 'get', `${BASE}/items/:key/draft`, publish, handle(getItemDraft));
	setupApiRoute(router, 'put', `${BASE}/items/:key`, [...publish, notWiped], handle(putItem));
	['publish', 'schedule', 'hold', 'skip', 'requeue', 'remove', 'compose'].forEach((name) => {
		setupApiRoute(router, 'post', `${BASE}/items/:key/${name}`, [...publish, notWiped], handle(itemAction(name)));
	});

	// Templates and bots (Manager level; only an administrator adds a bot).
	setupApiRoute(router, 'get', `${BASE}/templates`, manage, handle(getTemplates));
	setupApiRoute(router, 'post', `${BASE}/templates`, [...manage, notWiped], handle(postTemplate));
	setupApiRoute(router, 'post', `${BASE}/templates/preview`, manage, handle(postTemplatePreview));
	setupApiRoute(router, 'put', `${BASE}/templates/:tplid`, [...manage, notWiped], handle(putTemplate));
	setupApiRoute(router, 'delete', `${BASE}/templates/:tplid`, [...manage, notWiped], handle(deleteTemplate));
	setupApiRoute(router, 'get', `${BASE}/bots`, manage, handle(getBots));
	setupApiRoute(router, 'post', `${BASE}/bots`, [...base, access.requireLevel('admin'), notWiped], handle(postBot));
	setupApiRoute(router, 'put', `${BASE}/bots/:uid`, [...manage, notWiped], handle(putBot));
	setupApiRoute(router, 'delete', `${BASE}/bots/:uid`, [...manage, notWiped], handle(deleteBot));

	setupApiRoute(router, 'get', `${BASE}/access`, admin, handle(getAccess));
	setupApiRoute(router, 'put', `${BASE}/access`, [...admin, notWiped], handle(putAccess));
	setupApiRoute(router, 'post', `${BASE}/danger/wipe`, [...admin, notWiped], handle(postWipe));
}

module.exports = {
	register,
	// exported for tests
	_describeChanges: describeChanges,
	_overridesOf: overridesOf,
};
