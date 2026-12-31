'use strict';

/*
 * constants.js
 * Rôle : toutes les valeurs fixes du plugin (identifiant, préfixe de clés,
 * privilèges, schéma des réglages avec valeurs par défaut et bornes).
 * Ne fait pas : aucune lecture ni écriture en base.
 * Attention : changer un nom de clé ou de privilège ici demande une migration
 * (tableau "upgrades" de plugin.json).
 */

const PLUGIN_ID = 'nodebb-plugin-feed-publisher';
const NAMESPACE = 'feed-publisher';

/** Version of the stored data format. Bump it together with an upgrade script. */
const SCHEMA_VERSION = 1;

/** NodeBB versions this release was tested against (semver range). */
const TESTED_NODEBB_RANGE = '>=4.14.0 <4.18.0';

/** Admin privileges declared by the plugin (see lib/access.js). */
const PRIVILEGES = Object.freeze({
	publish: 'admin:feed-publisher-publish',
	manage: 'admin:feed-publisher-manage',
});

/** Access levels, ordered from lowest to highest. */
const LEVELS = Object.freeze(['publish', 'manage', 'admin']);

/** Groups that can never receive a plugin access level. */
const FORBIDDEN_ACCESS_GROUPS = Object.freeze([
	'guests',
	'spiders',
	'fediverse',
	'registered-users',
	'verified-users',
	'unverified-users',
	'banned-users',
]);

/** Event types written to NodeBB's own event log (ACP > Advanced > Events). */
const EVENT_TYPES = Object.freeze({
	access: 'feed-publisher-access',
	wipe: 'feed-publisher-wipe',
	configImport: 'feed-publisher-config-import',
});

/** pubsub channels used to keep every NodeBB process in sync. */
const CHANNELS = Object.freeze({
	state: `${NAMESPACE}:state-changed`,
	wiped: `${NAMESPACE}:wiped`,
	// "Revoir les articles retirés": the other processes drop their copy of a feed.
	feedCache: `${NAMESPACE}:feed-cache`,
	settings: `action:settings.set.${NAMESPACE}`, // published by meta.settings.set
});

/** Main loop period. */
const LOOP_INTERVAL_MS = 60 * 1000;

/** Housekeeping period (daily). */
const HOUSEKEEPING_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Batch size used whenever many keys or ids are processed. */
const BATCH_SIZE = 500;

/**
 * Reading of the web's HTML and XML (guard.js, reader.js). Fixed on purpose:
 * a setting could only weaken the protection. Measured on 130 varied real
 * pages: 38 levels, 9,888 tags and 0.3 s at most.
 */
const READER = Object.freeze({
	maxDepth: 200,
	maxTags: 50000,
	/** A page, or one article of a feed, never takes longer. */
	stepTimeoutMs: 10 * 1000,
	/** A whole feed, articles set aside included. */
	totalTimeoutMs: 60 * 1000,
	/** Articles of one feed set aside because they stopped the thread. */
	maxRestarts: 3,
	/** The thread is closed after this time without work. */
	idleMs: 5 * 1000,
	/** Largest JavaScript memory of the thread. */
	memoryMb: 256,
	/** Its short-lived objects: a small space keeps the memory of the forum's process lower. */
	youngMemoryMb: 8,
	memoryCheckMs: 200,
	/** Readings waiting for the thread, per process. */
	maxWaiting: 50,
});

/** Free space of the disk of the uploads (disk.js). */
const DISK = Object.freeze({
	/** Kept free for the server: this share of the disk, between min and max... */
	keepShare: 0.1,
	keepMinGb: 10,
	keepMaxGb: 50,
	/** ...but no more than this share on a small disk, and never under the floor. */
	smallDiskShare: 0.2,
	keepFloorGb: 5,
	/** Alert under this many times the space kept free. */
	alertFactor: 1.5,
	/** A threshold is passed back with this margin (no repeated notification). */
	margin: 1.05,
	timeoutMs: 5000,
});

/** Longest address of a feed, an article or an image. */
const MAX_URL_LENGTH = 2048;

/** Page size for every paginated ACP list. */
const PAGE_SIZE = 25;

/*
 * Settings schema.
 * type: int | bool | enum | string
 * Every setting has a default and, for numbers, hard bounds enforced server side.
 * "section" groups fields in the ACP.
 */
const SETTINGS_SCHEMA = Object.freeze([
	// General
	{ key: 'defaultIntervalMin', section: 'general', type: 'int', default: 30, min: 5, max: 10080 },
	{ key: 'defaultFeedMode', section: 'general', type: 'enum', default: 'manual', values: ['manual', 'auto'] },
	{ key: 'storageMode', section: 'general', type: 'enum', default: 'ephemeral', values: ['ephemeral', 'persistent'] },

	// Publication
	{ key: 'maxPerHour', section: 'publication', type: 'int', default: 20, min: 1, max: 200 },
	{ key: 'dripIntervalMin', section: 'publication', type: 'int', default: 5, min: 1, max: 1440 },
	{ key: 'topicDate', section: 'publication', type: 'enum', default: 'publish', values: ['publish', 'article'] },
	{ key: 'defaultTemplate', section: 'publication', type: 'string', default: '', maxLength: 12, pattern: /^(fr|en|[0-9]{1,9})?$/ },
	{ key: 'republishAfterPurge', section: 'publication', type: 'bool', default: false },
	{ key: 'duplicateCheck', section: 'publication', type: 'bool', default: true },
	{ key: 'longReplyMode', section: 'publication', type: 'enum', default: 'ask', values: ['ask', 'excerpt', 'parts'] },
	{ key: 'queueNonAdminPublishers', section: 'publication', type: 'bool', default: false },

	// Access
	{ key: 'enforceCategoryRights', section: 'access', type: 'bool', default: true },
	{ key: 'dailyCapPerUser', section: 'access', type: 'int', default: 15, min: 1, max: 50 },

	// Content
	{ key: 'defaultContentMode', section: 'content', type: 'enum', default: 'auto', values: ['auto', 'feed', 'excerpt'] },
	{ key: 'contentMaxKb', section: 'content', type: 'int', default: 1024, min: 64, max: 4096 },
	{ key: 'excerptMaxBytes', section: 'content', type: 'int', default: 2048, min: 512, max: 8192 },
	{ key: 'titleMaxLength', section: 'content', type: 'int', default: 255, min: 20, max: 255 },
	{ key: 'titlePrefix', section: 'content', type: 'string', default: '', maxLength: 50 },
	{ key: 'titleSuffix', section: 'content', type: 'string', default: '', maxLength: 50 },

	// Images
	{ key: 'defaultImageMode', section: 'images', type: 'enum', default: 'remote', values: ['none', 'remote', 'hosted'] },
	{ key: 'imageFailureMode', section: 'images', type: 'enum', default: 'noImage', values: ['noImage', 'host', 'fallback', 'hold'] },
	{ key: 'imageMaxSizeMb', section: 'images', type: 'int', default: 5, min: 1, max: 20 },
	{ key: 'imageMinWidth', section: 'images', type: 'int', default: 100, min: 1, max: 2000 },
	{ key: 'imageMinHeight', section: 'images', type: 'int', default: 100, min: 1, max: 2000 },
	{ key: 'hostedMaxWidth', section: 'images', type: 'int', default: 1280, min: 320, max: 4096 },
	{ key: 'imageQuotaMb', section: 'images', type: 'int', default: 0, min: 0, max: 1000000 },
	{ key: 'diskKeepFreeGb', section: 'images', type: 'int', default: 0, min: 0, max: 100000 },

	// Network
	{ key: 'fetchTimeoutSec', section: 'network', type: 'int', default: 15, min: 5, max: 60 },
	{ key: 'fetchMaxSizeMb', section: 'network', type: 'int', default: 5, min: 1, max: 20 },
	{ key: 'userAgent', section: 'network', type: 'string', default: '', maxLength: 200 },
	{ key: 'allowedPorts', section: 'network', type: 'string', default: '80,443,8080-8443', maxLength: 100, pattern: /^\s*\d{1,5}(\s*-\s*\d{1,5})?(\s*,\s*\d{1,5}(\s*-\s*\d{1,5})?)*\s*$/ },

	// Feeds
	{ key: 'maxFeeds', section: 'feeds', type: 'int', default: 200, min: 1, max: 1000 },
	{ key: 'maxEntriesPerFetch', section: 'feeds', type: 'int', default: 100, min: 1, max: 200 },
	{ key: 'maxArticleAgeDays', section: 'feeds', type: 'int', default: 14, min: 1, max: 365 },
	{ key: 'parallelFetches', section: 'feeds', type: 'int', default: 2, min: 1, max: 4 },
	{ key: 'deadFeedThreshold', section: 'feeds', type: 'int', default: 10, min: 1, max: 100 },

	// Memory
	{ key: 'cacheMaxItems', section: 'memory', type: 'int', default: 2000, min: 200, max: 10000 },
	{ key: 'cacheMaxPerFeed', section: 'memory', type: 'int', default: 100, min: 10, max: 500 },
	{ key: 'cacheMaxMb', section: 'memory', type: 'int', default: 16, min: 4, max: 64 },
	{ key: 'cacheTtlHours', section: 'memory', type: 'int', default: 24, min: 1, max: 168 },
	{ key: 'contentCacheMb', section: 'memory', type: 'int', default: 16, min: 4, max: 64 },
	{ key: 'imageCheckCacheSize', section: 'memory', type: 'int', default: 500, min: 100, max: 5000 },

	// Storage
	{ key: 'auditMaxEntries', section: 'storage', type: 'int', default: 5000, min: 500, max: 50000 },
	{ key: 'publishedRetentionDays', section: 'storage', type: 'int', default: 90, min: 7, max: 365 },
	{ key: 'failedRetentionDays', section: 'storage', type: 'int', default: 30, min: 1, max: 365 },
	{ key: 'seenRetentionDays', section: 'storage', type: 'int', default: 60, min: 7, max: 365 },
	{ key: 'ignoredRetentionDays', section: 'storage', type: 'int', default: 30, min: 1, max: 365 },
	{ key: 'ignoredMaxTotal', section: 'storage', type: 'int', default: 2000, min: 100, max: 20000 },
	{ key: 'persistentMaxTotal', section: 'storage', type: 'int', default: 5000, min: 500, max: 50000 },
	{ key: 'persistentMaxPerFeed', section: 'storage', type: 'int', default: 1000, min: 50, max: 10000 },
	{ key: 'persistentRetentionDays', section: 'storage', type: 'int', default: 30, min: 1, max: 365 },
	{ key: 'usageAlertPercent', section: 'storage', type: 'int', default: 80, min: 50, max: 95 },
]);

/*
 * Feed schema: the settings of one feed (its state lives in the same hash,
 * see lib/feeds.js). Same field format as SETTINGS_SCHEMA, plus:
 *  - type "url": http(s) address checked by the fetcher rules;
 *  - required: must be given on creation;
 *  - defaultFrom: default value taken from a global setting.
 */
const FEED_SCHEMA = Object.freeze([
	{ key: 'name', type: 'string', required: true, maxLength: 100 },
	{ key: 'url', type: 'url', required: true },
	{ key: 'enabled', type: 'bool', default: true },
	{ key: 'intervalMin', type: 'int', min: 5, max: 10080, defaultFrom: 'defaultIntervalMin' },
	{ key: 'maxEntries', type: 'int', min: 0, max: 200, default: 0 },
	{ key: 'maxAgeDays', type: 'int', min: 0, max: 365, default: 0 },
	{ key: 'mode', type: 'enum', values: ['manual', 'auto'], defaultFrom: 'defaultFeedMode' },
	{ key: 'cid', type: 'int', min: 0, max: Number.MAX_SAFE_INTEGER, default: 0 },
	{ key: 'target', type: 'enum', values: ['category', 'topic', 'ask'], default: 'category' },
	{ key: 'targetTid', type: 'int', min: 0, max: Number.MAX_SAFE_INTEGER, default: 0 },
	{ key: 'replyTemplateId', type: 'string', maxLength: 12, pattern: /^(fr-reply|en-reply|[0-9]{1,9})?$/, default: '' },
	{ key: 'longReply', type: 'enum', values: ['inherit', 'ask', 'excerpt', 'parts'], default: 'inherit' },
	{ key: 'botUid', type: 'int', min: 0, max: Number.MAX_SAFE_INTEGER, default: 0 },
	{ key: 'tags', type: 'string', maxLength: 200, default: '' },
	{ key: 'categoriesAsTags', type: 'bool', default: false },
	{ key: 'templateId', type: 'string', maxLength: 12, pattern: /^(fr|en|[0-9]{1,9})?$/, default: '' },
	{ key: 'contentMode', type: 'enum', values: ['inherit', 'auto', 'feed', 'excerpt'], default: 'inherit' },
	{ key: 'removeRules', type: 'lines', maxLines: 20, maxLength: 100, default: '' },
	{ key: 'imageMode', type: 'enum', values: ['inherit', 'none', 'remote', 'hosted'], default: 'inherit' },
	{ key: 'fallbackImage', type: 'url', default: '' },
]);

/** Articles read at once from an automatic feed, unless a number was chosen. */
const AUTO_MAX_ENTRIES = 20;
/** Older pages of a feed (history.js). No setting: the number of days is enough. */
const HISTORY = Object.freeze({
	maxPages: 10,
	pauseMs: 1000, // between two pages
	maxMs: 2 * 60 * 1000, // for all the pages of a feed
	testPauseMs: 200, // "Test" button: someone is waiting
	testMaxMs: 25 * 1000,
	minEveryMs: 6 * 60 * 60 * 1000,
	retryMs: 60 * 60 * 1000, // after an error
	noneMs: 7 * 24 * 60 * 60 * 1000, // the site gives no older page
	memoryShare: 0.75, // of the memory cache, all feeds together
});

/** Minimum delay between two manual fetches of the same feed. */
const MANUAL_FETCH_MIN_MS = 60 * 1000;

/** Order of the sections in the ACP settings tab. */
const SETTINGS_SECTIONS = Object.freeze([
	'general', 'publication', 'access', 'content', 'images', 'network', 'feeds', 'memory', 'storage',
]);

module.exports = {
	PLUGIN_ID,
	NAMESPACE,
	SCHEMA_VERSION,
	TESTED_NODEBB_RANGE,
	PRIVILEGES,
	LEVELS,
	FORBIDDEN_ACCESS_GROUPS,
	EVENT_TYPES,
	CHANNELS,
	LOOP_INTERVAL_MS,
	HOUSEKEEPING_INTERVAL_MS,
	BATCH_SIZE,
	READER,
	DISK,
	PAGE_SIZE,
	SETTINGS_SCHEMA,
	SETTINGS_SECTIONS,
	FEED_SCHEMA,
	MANUAL_FETCH_MIN_MS,
	AUTO_MAX_ENTRIES,
	HISTORY,
	MAX_URL_LENGTH,
};
