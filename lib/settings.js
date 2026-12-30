'use strict';

/*
 * settings.js
 * Rôle : lecture, validation et enregistrement des réglages globaux, à partir
 * du schéma de constants.js. Les valeurs par défaut ne sont jamais écrites en
 * base : seules les valeurs modifiées par un admin le sont (hash NodeBB
 * "settings:feed-publisher", via meta.settings).
 * Ne fait pas : aucun réglage propre à un flux (voir feeds.js).
 * Attention : meta.settings peut renvoyer des chaînes ; tout est reconverti
 * et reborné ici à la lecture, une valeur stockée invalide retombe sur le défaut.
 */

const { NAMESPACE, SETTINGS_SCHEMA, SETTINGS_SECTIONS, CHANNELS } = require('./constants');
const { core, log } = require('./nodebb');
const sanitize = require('./sanitize');
const { isRule } = require('./strip');

const SCHEMA_BY_KEY = new Map(SETTINGS_SCHEMA.map(field => [field.key, field]));

let cached = null;
let subscribed = false;

/**
 * Converts one raw value to its typed form.
 * @returns {{ok: boolean, value?: *}}
 */
function coerce(field, raw) {
	if (raw === undefined || raw === null) {
		return { ok: false };
	}
	switch (field.type) {
		case 'int': {
			const str = String(raw).trim();
			if (!/^-?\d+$/.test(str)) {
				return { ok: false };
			}
			const n = parseInt(str, 10);
			if (n < field.min || n > field.max) {
				return { ok: false };
			}
			return { ok: true, value: n };
		}
		case 'bool': {
			if (raw === true || raw === 'true' || raw === 'on' || raw === '1' || raw === 1) {
				return { ok: true, value: true };
			}
			if (raw === false || raw === 'false' || raw === 'off' || raw === '0' || raw === 0) {
				return { ok: true, value: false };
			}
			return { ok: false };
		}
		case 'enum': {
			const str = String(raw);
			return field.values.includes(str) ? { ok: true, value: str } : { ok: false };
		}
		case 'string': {
			// Remove control characters (codes 0-31 and 127) without a control-char regex.
			const str = Array.from(String(raw)).filter((ch) => {
				const code = ch.charCodeAt(0);
				return code > 31 && code !== 127;
			}).join('').trim();
			if (str.length > field.maxLength) {
				return { ok: false };
			}
			if (field.pattern && str && !field.pattern.test(str)) {
				return { ok: false };
			}
			return { ok: true, value: str };
		}
		case 'lines': {
			// One element per line (see strip.js): cleaned, without repeats.
			const clean = sanitize.stripControls(String(raw).replace(/\r\n?/g, '\n').replace(/\t/g, ' '));
			const lines = Array.from(new Set(clean.split('\n').map(line => line.trim()).filter(Boolean)));
			const usable = lines.length <= field.maxLines &&
				lines.every(line => line.length <= field.maxLength && isRule(line));
			return usable ? { ok: true, value: lines.join('\n') } : { ok: false };
		}
		default:
			return { ok: false };
	}
}

/** Serialises a typed value for storage (all backends store strings safely). */
function serialise(field, value) {
	if (field.type === 'bool') {
		return value ? 'on' : 'off';
	}
	return String(value);
}

function defaults() {
	const out = {};
	for (const field of SETTINGS_SCHEMA) {
		out[field.key] = field.default;
	}
	return out;
}

/** Reloads settings from NodeBB (with defaults for anything missing or invalid). */
async function load() {
	const stored = (await core.meta.settings.get(NAMESPACE)) || {};
	const out = defaults();
	for (const field of SETTINGS_SCHEMA) {
		if (Object.prototype.hasOwnProperty.call(stored, field.key)) {
			const result = coerce(field, stored[field.key]);
			if (result.ok) {
				out[field.key] = result.value;
			} else {
				log.warn(`stored setting "${field.key}" is invalid, using its default`);
			}
		}
	}
	cached = Object.freeze(out);
	return cached;
}

/** Returns the current settings (cached per process, refreshed through pubsub). */
async function get() {
	return cached || load();
}

/**
 * Validates a set of submitted values. Unknown keys are ignored.
 * @returns {{values: object, errors: string[]}} errors = keys that failed
 */
function validate(input) {
	const values = {};
	const errors = [];
	if (!input || typeof input !== 'object') {
		return { values, errors: ['_payload'] };
	}
	for (const [key, raw] of Object.entries(input)) {
		const field = SCHEMA_BY_KEY.get(key);
		if (!field) {
			continue;
		}
		const result = coerce(field, raw);
		if (result.ok) {
			values[key] = result.value;
		} else {
			errors.push(key);
		}
	}
	return { values, errors };
}

/**
 * Saves validated values. Values equal to the default are removed from storage
 * so that the database only holds what an admin actually changed.
 * @returns {Promise<object>} the new full settings
 */
async function save(values) {
	const toStore = {};
	const toRemove = [];
	for (const [key, value] of Object.entries(values)) {
		const field = SCHEMA_BY_KEY.get(key);
		if (!field) {
			continue;
		}
		if (value === field.default) {
			toRemove.push(key);
		} else {
			toStore[key] = serialise(field, value);
		}
	}
	if (toRemove.length) {
		await core.db.deleteObjectFields(`settings:${NAMESPACE}`, toRemove);
	}
	// quiet = true: plugin settings never require a NodeBB restart.
	// meta.settings.set always clears its own cache and notifies every process
	// (pubsub "action:settings.set.feed-publisher"), even with nothing to write.
	await core.meta.settings.set(NAMESPACE, toStore, true);
	cached = null;
	return get();
}

/** Describes the settings form for the ACP template. */
async function describe() {
	const current = await get();
	return SETTINGS_SECTIONS.map(section => ({
		section,
		label: `${NAMESPACE}:section.${section}`,
		fields: SETTINGS_SCHEMA.filter(field => field.section === section).map(field => ({
			key: field.key,
			type: field.type,
			labelKey: `${NAMESPACE}:settings.${field.key}`,
			helpKey: `${NAMESPACE}:settings.${field.key}.help`,
			isInt: field.type === 'int',
			isBool: field.type === 'bool',
			isEnum: field.type === 'enum',
			isString: field.type === 'string',
			value: field.type === 'bool' ? undefined : current[field.key],
			checked: field.type === 'bool' ? current[field.key] : undefined,
			defaultValue: field.type === 'bool' ? (field.default ? 'on' : 'off') : field.default,
			min: field.min,
			max: field.max,
			maxLength: field.maxLength,
			options: field.type === 'enum' ? field.values.map(v => ({
				value: v,
				label: `${NAMESPACE}:settings.${field.key}.${v}`,
				selected: v === current[field.key],
			})) : [],
		})),
	}));
}

/** Drops the local cache (called on wipe and on pubsub notifications). */
function invalidate() {
	cached = null;
}

/** Listens for changes made on other processes (once per process). */
function subscribe() {
	if (subscribed) {
		return;
	}
	core.pubsub.on(CHANNELS.settings, invalidate);
	subscribed = true;
}

function unsubscribe() {
	if (!subscribed) {
		return;
	}
	core.pubsub.removeAllListeners(CHANNELS.settings);
	subscribed = false;
}

/** Type of a setting ('int', 'bool', 'enum', 'string'), or null if unknown. */
function typeOf(key) {
	const field = SCHEMA_BY_KEY.get(key);
	return field ? field.type : null;
}

module.exports = {
	get,
	typeOf,
	load,
	validate,
	save,
	describe,
	invalidate,
	subscribe,
	unsubscribe,
	// exported for tests
	coerce,
	_coerce: coerce,
	_defaults: defaults,
};
