'use strict';

/*
 * test/settings.test.js
 * Rôle : vérifie la conversion, les bornes et l'enregistrement des réglages.
 */

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const settings = require('../lib/settings');
const { SETTINGS_SCHEMA } = require('../lib/constants');

let core;

beforeEach(() => {
	core = createFakeCore();
	nodebb.setOverrides(core);
	settings.invalidate();
});

test('every schema field has a valid default inside its bounds', () => {
	for (const field of SETTINGS_SCHEMA) {
		const result = settings._coerce(field, field.default);
		assert.equal(result.ok, true, `default of ${field.key} must be valid`);
	}
});

test('defaults are returned when nothing is stored, and nothing is written', async () => {
	const conf = await settings.get();
	assert.equal(conf.dailyCapPerUser, 15);
	assert.equal(conf.imageQuotaMb, 0);
	assert.equal(conf.storageMode, 'ephemeral');
	assert.equal(core['./src/database'].store.size, 0);
});

test('integers are bounded (daily cap 1 to 50, image quota from 0, no limit)', () => {
	const { values, errors } = settings.validate({ dailyCapPerUser: '51', imageQuotaMb: '-1', maxPerHour: '10' });
	assert.deepEqual(errors.sort(), ['dailyCapPerUser', 'imageQuotaMb']);
	assert.equal(values.maxPerHour, 10);
});

test('non numeric, enum and pattern values are refused; unknown keys ignored', () => {
	const { values, errors } = settings.validate({
		maxPerHour: '1e3',
		storageMode: 'disk',
		allowedPorts: '80;443',
		somethingElse: 'x',
	});
	assert.deepEqual(errors.sort(), ['allowedPorts', 'maxPerHour', 'storageMode']);
	assert.equal(Object.keys(values).length, 0);
});

test('strings lose control characters and respect max length', () => {
	const ok = settings.validate({ titlePrefix: '[Actu]\u0000\u0007 ' });
	assert.equal(ok.values.titlePrefix, '[Actu]');
	const tooLong = settings.validate({ titlePrefix: 'x'.repeat(51) });
	assert.deepEqual(tooLong.errors, ['titlePrefix']);
});

test('only values different from the default are stored', async () => {
	await settings.save({ dailyCapPerUser: 20, maxPerHour: 20 });
	const stored = await core['./src/meta'].settings.get('feed-publisher');
	assert.deepEqual(stored, { dailyCapPerUser: '20' });

	// back to the default: the stored field is removed
	await settings.save({ dailyCapPerUser: 15 });
	const after = await core['./src/meta'].settings.get('feed-publisher');
	assert.deepEqual(after, {});
});

test('a corrupted stored value falls back to the default', async () => {
	await core['./src/database'].setObject('settings:feed-publisher', { dailyCapPerUser: '999' });
	settings.invalidate();
	const conf = await settings.get();
	assert.equal(conf.dailyCapPerUser, 15);
});
