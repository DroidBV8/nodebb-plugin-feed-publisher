'use strict';

/*
 * test/access.test.js
 * Rôle : vérifie les niveaux d'accès et les règles d'attribution aux groupes.
 */

const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const { createFakeCore } = require('./helpers/fake-core');
const nodebb = require('../lib/nodebb');
const access = require('../lib/access');
const { PRIVILEGES } = require('../lib/constants');

let core;

beforeEach(() => {
	core = createFakeCore({
		admins: [1],
		groups: ['Modos', 'registered-users', 'administrators', 'banned-users', 'Global Moderators'],
		privilegeHolders: {
			[PRIVILEGES.publish]: new Set([2, 3]),
			[PRIVILEGES.manage]: new Set([3]),
		},
	});
	nodebb.setOverrides(core);
});

test('levels: admin, manage, publish, none', async () => {
	assert.equal(await access.getLevel(1), 'admin');
	assert.equal(await access.getLevel(3), 'manage');
	assert.equal(await access.getLevel(2), 'publish');
	assert.equal(await access.getLevel(4), null);
	assert.equal(await access.getLevel(0), null);
});

test('level ordering', () => {
	assert.equal(access.satisfies('admin', 'manage'), true);
	assert.equal(access.satisfies('manage', 'publish'), true);
	assert.equal(access.satisfies('publish', 'manage'), false);
	assert.equal(access.satisfies(null, 'publish'), false);
});

test('system groups can never receive a level', async () => {
	const allowed = await access.assignableGroups();
	assert.deepEqual(allowed, ['Global Moderators', 'Modos']);
	await assert.rejects(access.setGroupLevel('registered-users', 'publish', true), /group-not-allowed/);
	await assert.rejects(access.setGroupLevel('administrators', 'publish', true), /group-not-allowed/);
});

test('granting manage also grants publish; removing publish also removes manage', async () => {
	const members = core['./src/groups'].groupMembers;
	await access.setGroupLevel('Modos', 'manage', true);
	assert.ok(members.get(`cid:0:privileges:groups:${PRIVILEGES.publish}`).has('Modos'));
	assert.ok(members.get(`cid:0:privileges:groups:${PRIVILEGES.manage}`).has('Modos'));

	await access.setGroupLevel('Modos', 'publish', false);
	assert.ok(!members.get(`cid:0:privileges:groups:${PRIVILEGES.publish}`).has('Modos'));
	assert.ok(!members.get(`cid:0:privileges:groups:${PRIVILEGES.manage}`).has('Modos'));
});

test('privileges are declared and the ACP page is mapped to publish', () => {
	const privileges = new Map();
	const routeMap = {};
	access.declarePrivileges({ privileges, routeMap });
	assert.ok(privileges.has(PRIVILEGES.publish));
	assert.ok(privileges.has(PRIVILEGES.manage));
	assert.equal(routeMap['plugins/feed-publisher'], PRIVILEGES.publish);
});

test('NodeBB 4.14: the hook gives no route map, the one of the core is used; never a crash at startup', () => {
	core['./src/privileges'].admin.routeMap = {};
	access.declarePrivileges({ privileges: new Map() });
	assert.equal(core['./src/privileges'].admin.routeMap['plugins/feed-publisher'], PRIVILEGES.publish);
	delete core['./src/privileges'].admin.routeMap;
	assert.doesNotThrow(() => access.declarePrivileges({ privileges: new Map() }));
});

test('forum link: only for people with a level, never blocks a page', async () => {
	for (const uid of [1, 2, 3]) {
		assert.equal((await access.addForumConfig({ uid })).feedPublisher, true, `uid ${uid}`);
	}
	for (const uid of [4, 0, -1, undefined]) {
		const config = await access.addForumConfig({ uid });
		assert.ok(!('feedPublisher' in config), `uid ${uid}`);
	}
	core['./src/user'].isAdministrator = async () => {
		throw new Error('database down');
	};
	assert.deepEqual(await access.addForumConfig({ uid: 1 }), { uid: 1 });
});

test('ACP page: marked only for members of the plugin without the dashboard privilege', () => {
	const mark = privileges => access.markAdminPage({ templateData: { bodyClass: 'a', user: { privileges } } }).templateData.bodyClass;
	assert.equal(mark({ [PRIVILEGES.publish]: true }), 'a feed-publisher-member');
	assert.equal(mark({ [PRIVILEGES.publish]: true, [PRIVILEGES.manage]: true }), 'a feed-publisher-member');
	assert.equal(mark({ [PRIVILEGES.publish]: true, 'admin:dashboard': true }), 'a');
	assert.equal(mark({ [PRIVILEGES.publish]: true, 'admin:dashboard': true, superadmin: true }), 'a');
	assert.equal(mark({ 'admin:users': true }), 'a');
	assert.deepEqual(access.markAdminPage({ templateData: {} }), { templateData: {} });
});
