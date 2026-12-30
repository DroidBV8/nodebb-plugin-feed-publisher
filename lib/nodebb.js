'use strict';

/*
 * nodebb.js
 * Rôle : SEULE porte d'entrée vers le cœur de NodeBB. Tous les modules du
 * plugin passent par ici ; aucun autre fichier ne fait require.main.require().
 * Quand une version de NodeBB renomme une fonction ou retire un hook, c'est
 * le seul fichier à corriger. Contient aussi le contrôle de compatibilité.
 * Ne fait pas : aucune logique métier.
 * Attention : chaque dépendance est listée dans CORE_DEPENDENCIES avec le
 * fichier source NodeBB correspondant (vérifié sur NodeBB 4.14 à 4.17).
 */

/*
 * Core dependencies, checked at startup.
 * required: false means the related feature is disabled (not the plugin) if missing.
 *
 *  module                 NodeBB source file             used for
 *  ---------------------  -----------------------------  --------------------------------
 *  database               src/database/*                 every read and write
 *  meta.settings          src/meta/settings.js           global settings storage
 *  translator             src/translator.js              errors in the language of the ACP
 *  user                   src/user/*                     admin check, usernames, language of the ACP
 *  groups                 src/groups/*                   access tab
 *  privileges.admin       src/privileges/admin.js        access levels
 *  events                 src/events.js                  sensitive actions log
 *  pubsub                 src/pubsub.js                  multi-process sync
 *  routes/helpers         src/routes/helpers.js          ACP page and API routes
 *  controllers/helpers    src/controllers/helpers.js     API responses
 *  cache                  src/cache.js                   settings cache invalidation
 *  categories             src/categories/index.js        feed category (exists, select list)
 *  notifications          src/notifications.js           dead feed alert
 *  api                    src/api/topics.js              topic creation (api.topics.create)
 *  topics                 src/topics/*.js                existence check, tags rules
 *  posts                  src/posts/*.js                 main post of a topic, duplicate check
 *  topics:tid             src/topics/create.js           recent topics of the forum (duplicate check)
 *  topics:unsolved/solved nodebb-plugin-question-and-answer  question mark taken back from our topics
 *  plugins                src/plugins/hooks.js           markdown preview, own hooks
 *  file                   src/file.js                    hosted images: saveFileToLocal, extensions, exists, delete
 *  user.associateUpload   src/user/uploads.js            hosted images: owner of the file (deleteUpload too)
 *  posts.uploads          src/posts/uploads.js           hosted images: isOrphan
 *  posts.getQueuedPosts   src/posts/queue.js             hosted images: texts waiting for a moderator
 *  posts.shouldQueue      src/posts/queue.js             bots card: would the forum hold back this bot?
 *  user.getModeratedCids  src/user/index.js              who may accept an article waiting for a moderator
 *  sharp                  NodeBB's own dependency        hosted images: re-encoding
 */

let overrides = null;

/** Loads a core module. Tests can inject replacements with setOverrides(). */
function load(path) {
	if (overrides && Object.prototype.hasOwnProperty.call(overrides, path)) {
		return overrides[path];
	}
	return require.main.require(path);
}

const core = {
	get db() { return load('./src/database'); },
	get meta() { return load('./src/meta'); },
	get translator() { return load('./src/translator'); },
	get user() { return load('./src/user'); },
	get groups() { return load('./src/groups'); },
	get privileges() { return load('./src/privileges'); },
	get events() { return load('./src/events'); },
	get pubsub() { return load('./src/pubsub'); },
	get routeHelpers() { return load('./src/routes/helpers'); },
	get controllerHelpers() { return load('./src/controllers/helpers'); },
	get cache() { return load('./src/cache'); },
	get categories() { return load('./src/categories'); },
	get notifications() { return load('./src/notifications'); },
	get api() { return load('./src/api'); },
	get topics() { return load('./src/topics'); },
	get posts() { return load('./src/posts'); },
	get plugins() { return load('./src/plugins'); },
	get file() { return load('./src/file'); },
	get sharp() { return load('sharp'); },
	get utils() { return load('./src/utils'); },
	get nconf() { return load('nconf'); },
	get winston() { return load('winston'); },
	get semver() { return load('semver'); },
};

/** Replaces core modules (unit tests only). Pass null to restore. */
function setOverrides(map) {
	overrides = map;
}

/* ---------- logging ---------- */

const TAG = '[feed-publisher]';

const log = {
	info: msg => core.winston.info(`${TAG} ${msg}`),
	warn: msg => core.winston.warn(`${TAG} ${msg}`),
	error: (msg, err) => core.winston.error(`${TAG} ${msg}${err && err.stack ? `\n${err.stack}` : ''}`),
	verbose: msg => core.winston.verbose(`${TAG} ${msg}`),
};

/* ---------- environment ---------- */

/** NodeBB version string, e.g. "4.16.2". */
function nodebbVersion() {
	return String(core.nconf.get('version') || '0.0.0');
}

/** True on the single process that runs scheduled jobs. */
function isJobsProcess() {
	return !!core.nconf.get('runJobs');
}

/** Public base URL of the forum, without trailing slash. */
function forumUrl() {
	return String(core.nconf.get('url') || '').replace(/\/+$/, '');
}

/* ---------- compatibility check ---------- */

/** Each check returns true when the feature is available. */
const CORE_DEPENDENCIES = [
	{ name: 'db.scan', required: true, test: () => typeof core.db.scan === 'function' },
	{
		name: 'db.sortedSets',
		required: true,
		test: () => ['sortedSetAdd', 'sortedSetRemove', 'sortedSetCard', 'getSortedSetRange', 'getSortedSetRevRange',
			'getSortedSetRangeByScore', 'isSortedSetMember', 'isSortedSetMembers', 'getObjects', 'incrObjectFieldBy']
			.every(fn => typeof core.db[fn] === 'function'),
	},
	{ name: 'meta.settings', required: true, test: () => typeof core.meta.settings.get === 'function' && typeof core.meta.settings.set === 'function' },
	{ name: 'privileges.admin', required: true, test: () => typeof core.privileges.admin.can === 'function' && typeof core.privileges.admin.give === 'function' && typeof core.privileges.admin.rescind === 'function' },
	{ name: 'groups', required: true, test: () => typeof core.groups.getNonPrivilegeGroups === 'function' && typeof core.groups.destroy === 'function' },
	{ name: 'pubsub', required: true, test: () => typeof core.pubsub.on === 'function' && typeof core.pubsub.publish === 'function' && typeof core.pubsub.removeAllListeners === 'function' },
	{ name: 'events.log', required: false, test: () => typeof core.events.log === 'function' },
	{ name: 'categories', required: false, test: () => typeof core.categories.exists === 'function' && typeof core.categories.buildForSelectAll === 'function' && typeof core.categories.getCategoriesFields === 'function' },
	{ name: 'notifications', required: false, test: () => typeof core.notifications.create === 'function' && typeof core.notifications.push === 'function' },
	{ name: 'user.lookup', required: false, test: () => typeof core.user.getUidByUsername === 'function' },
	{
		name: 'duplicates',
		required: false,
		test: () => typeof core.db.getSortedSetRevRangeByScore === 'function' && typeof core.posts.getPostsFields === 'function',
	},
	{
		name: 'topics.fields',
		required: false,
		test: () => typeof core.topics.getTopicFields === 'function' && typeof core.topics.deleteTopicFields === 'function',
	},
	{
		name: 'hosting',
		required: false,
		test: () => ['saveFileToLocal', 'allowedExtensions', 'exists', 'delete'].every(fn => typeof core.file[fn] === 'function') &&
			typeof core.user.associateUpload === 'function' && typeof core.user.deleteUpload === 'function' &&
			typeof core.posts.uploads.isOrphan === 'function' && typeof core.posts.getQueuedPosts === 'function' &&
			typeof core.sharp === 'function',
	},
	{
		name: 'moderation',
		required: false,
		test: () => typeof core.posts.shouldQueue === 'function' && typeof core.user.isGlobalModerator === 'function' &&
			typeof core.user.getModeratedCids === 'function',
	},
	{ name: 'api.topics.create', required: true, test: () => typeof core.api.topics.create === 'function' },
	{ name: 'topics', required: true, test: () => ['exists', 'getTopicsFields', 'filterTags'].every(fn => typeof core.topics[fn] === 'function') },
	{
		name: 'replies',
		required: false,
		test: () => typeof core.api.topics.reply === 'function' && typeof core.posts.exists === 'function' &&
			typeof core.posts.getPostsFields === 'function',
	},
	{ name: 'plugins.hooks', required: true, test: () => typeof core.plugins.hooks.fire === 'function' },
	{ name: 'privileges.categories', required: true, test: () => typeof core.privileges.categories.can === 'function' },
	{ name: 'db.expire', required: true, test: () => typeof core.db.expire === 'function' },
	{ name: 'routeHelpers', required: true, test: () => typeof core.routeHelpers.setupApiRoute === 'function' && typeof core.routeHelpers.setupAdminPageRoute === 'function' },
];

let compatReport = null;

/**
 * Checks the running NodeBB against what the plugin needs.
 * @returns {{version: string, tested: boolean, missingRequired: string[], missingOptional: string[]}}
 */
function checkCompatibility(testedRange) {
	const version = nodebbVersion();
	let tested;
	try {
		tested = core.semver.satisfies(core.semver.coerce(version), testedRange);
	} catch (err) {
		tested = false;
	}
	const missingRequired = [];
	const missingOptional = [];
	for (const dep of CORE_DEPENDENCIES) {
		let ok;
		try {
			ok = !!dep.test();
		} catch (err) {
			ok = false;
		}
		if (!ok) {
			(dep.required ? missingRequired : missingOptional).push(dep.name);
		}
	}
	compatReport = { version, tested, missingRequired, missingOptional };
	if (!tested) {
		log.warn(`NodeBB ${version} is outside the tested range (${testedRange}).`);
	}
	missingRequired.forEach(name => log.error(`required NodeBB feature missing: ${name}`));
	missingOptional.forEach(name => log.warn(`optional NodeBB feature missing: ${name}`));
	return compatReport;
}

function getCompatibility() {
	return compatReport;
}

/** True when an optional feature is available. */
function has(featureName) {
	return !!compatReport && !compatReport.missingOptional.includes(featureName) &&
		!compatReport.missingRequired.includes(featureName);
}

module.exports = {
	core,
	log,
	setOverrides,
	nodebbVersion,
	isJobsProcess,
	forumUrl,
	checkCompatibility,
	getCompatibility,
	has,
};
