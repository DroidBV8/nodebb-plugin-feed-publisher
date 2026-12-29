'use strict';

/*
 * access.js
 * Rôle : les deux niveaux d'accès du plugin (Publieur, Gestionnaire), déclarés
 * comme de vrais privilèges admin NodeBB. L'onglet Accès et la page
 * ACP > Gérer > Privilèges lisent donc exactement la même chose.
 * Dit aussi au forum à qui montrer le lien du plugin (menu du profil), et à
 * l'ACP à qui cacher "Tableaux de bord" (1.0.2) : simple affichage, les droits
 * restent vérifiés à l'ouverture de chaque page et à chaque action.
 * Ne fait pas : aucune liste d'accès propre au plugin n'est stockée.
 * Attention : le niveau Gestionnaire implique le niveau Publieur (la page ACP
 * du plugin est rattachée au privilège Publieur). Accorder Gestionnaire
 * accorde donc aussi Publieur ; retirer Publieur retire aussi Gestionnaire.
 */

const { PRIVILEGES, LEVELS, FORBIDDEN_ACCESS_GROUPS, NAMESPACE } = require('./constants');
const { core } = require('./nodebb');

const ACP_ROUTE = `plugins/${NAMESPACE}`;
/** Class of the ACP body for members of the plugin who may not open the dashboard. */
const MEMBER_CLASS = 'feed-publisher-member';

/**
 * static:privileges.admin.init
 * Declares the privileges and maps the ACP page to the "publish" privilege.
 * Older versions (4.14) do not give routeMap to the hook: the same object is
 * then taken from the core. Without it only administrators open the page.
 */
function declarePrivileges({ privileges, routeMap }) {
	privileges.set(PRIVILEGES.publish, { label: `[[${NAMESPACE}:privilege.publish]]`, type: 'admin' });
	privileges.set(PRIVILEGES.manage, { label: `[[${NAMESPACE}:privilege.manage]]`, type: 'admin' });
	const routes = routeMap || core.privileges.admin.routeMap;
	if (routes) {
		routes[ACP_ROUTE] = PRIVILEGES.publish;
	}
}

/**
 * Highest access level of a user.
 * @returns {Promise<'admin'|'manage'|'publish'|null>}
 */
async function getLevel(uid) {
	uid = parseInt(uid, 10);
	if (!uid || uid <= 0) {
		return null;
	}
	if (await core.user.isAdministrator(uid)) {
		return 'admin';
	}
	const [canManage, canPublish] = await Promise.all([
		core.privileges.admin.can(PRIVILEGES.manage, uid),
		core.privileges.admin.can(PRIVILEGES.publish, uid),
	]);
	if (canManage) {
		return 'manage';
	}
	if (canPublish) {
		return 'publish';
	}
	return null;
}

/**
 * filter:config.get, on every page of the forum: tells the page to show the
 * link to the plugin (public/forum.js). Nothing is added for the others, and
 * a failure here never stops a page of the forum: it only hides the link.
 */
async function addForumConfig(config) {
	try {
		if (config && await getLevel(config.uid)) {
			config.feedPublisher = true;
		}
	} catch (err) {
		// no link on this page, the direct address still works
	}
	return config;
}

/**
 * filter:middleware.renderAdminHeader, on every page of the ACP.
 * NodeBB shows "Dashboards" to everyone who enters the ACP, even without the
 * right to open it. A class on the page lets scss/admin.scss hide it, only
 * for people who came in through this plugin. No database call: NodeBB has
 * already read the privileges of the person.
 */
function markAdminPage(data) {
	const page = data && data.templateData;
	const privileges = page && page.user && page.user.privileges;
	if (privileges && !privileges.superadmin && !privileges['admin:dashboard'] &&
		(privileges[PRIVILEGES.publish] || privileges[PRIVILEGES.manage])) {
		page.bodyClass = `${page.bodyClass || ''} ${MEMBER_CLASS}`.trim();
	}
	return data;
}

/** True when `level` is at least `required`. */
function satisfies(level, required) {
	if (!level) {
		return false;
	}
	return LEVELS.indexOf(level) >= LEVELS.indexOf(required);
}

/**
 * Express middleware for API routes.
 * Stores the level in res.locals.feedPublisherLevel for the handlers.
 */
function requireLevel(required) {
	return async function feedPublisherAccess(req, res, next) {
		try {
			const level = await getLevel(req.uid);
			if (!satisfies(level, required)) {
				return core.controllerHelpers.formatApiResponse(403, res, new Error('[[error:no-privileges]]'));
			}
			res.locals.feedPublisherLevel = level;
			next();
		} catch (err) {
			next(err);
		}
	};
}

/** Group names currently holding a privilege (group-level grants only). */
async function groupsWith(privilege) {
	return core.groups.getMembers(`cid:0:privileges:groups:${privilege}`, 0, -1);
}

/** Users holding a privilege directly (set from ACP > Privileges), as {uid, username}. */
async function usersWith(privilege) {
	const uids = await core.groups.getMembers(`cid:0:privileges:${privilege}`, 0, -1);
	if (!uids.length) {
		return [];
	}
	const users = await core.user.getUsersFields(uids, ['username']);
	return users.filter(Boolean).map(u => ({ uid: u.uid, username: u.username }));
}

/** Groups that may receive a level: real, non-system groups (+ Global Moderators). */
async function assignableGroups() {
	const all = await core.groups.getNonPrivilegeGroups('groups:createtime', 0, -1, { ephemeral: false });
	return all
		.filter(g => g && g.name && !FORBIDDEN_ACCESS_GROUPS.includes(g.name) && g.name !== 'administrators')
		.map(g => g.name)
		.sort((a, b) => a.localeCompare(b));
}

/** Everything the Access tab needs. */
async function describe() {
	const [publishGroups, manageGroups, publishUsers, manageUsers, available] = await Promise.all([
		groupsWith(PRIVILEGES.publish),
		groupsWith(PRIVILEGES.manage),
		usersWith(PRIVILEGES.publish),
		usersWith(PRIVILEGES.manage),
		assignableGroups(),
	]);
	return {
		levels: [
			{ level: 'publish', groups: publishGroups.map(name => ({ name })), users: publishUsers },
			{ level: 'manage', groups: manageGroups.map(name => ({ name })), users: manageUsers },
		],
		availableGroups: available.map(name => ({ name })),
	};
}

/**
 * Grants or removes a level for a group.
 * @returns {Promise<string[]>} privileges actually changed
 */
async function setGroupLevel(groupName, level, enabled) {
	if (!['publish', 'manage'].includes(level)) {
		throw new Error('[[error:invalid-data]]');
	}
	const available = await assignableGroups();
	if (!available.includes(groupName)) {
		throw new Error(`[[${NAMESPACE}:error.group-not-allowed]]`);
	}
	let privs;
	if (enabled) {
		privs = level === 'manage' ? [PRIVILEGES.publish, PRIVILEGES.manage] : [PRIVILEGES.publish];
		await core.privileges.admin.give(privs.map(p => `groups:${p}`), groupName);
	} else {
		privs = level === 'publish' ? [PRIVILEGES.publish, PRIVILEGES.manage] : [PRIVILEGES.manage];
		await core.privileges.admin.rescind(privs.map(p => `groups:${p}`), groupName);
	}
	return privs;
}

module.exports = {
	ACP_ROUTE,
	declarePrivileges,
	getLevel,
	addForumConfig,
	markAdminPage,
	satisfies,
	requireLevel,
	describe,
	setGroupLevel,
	assignableGroups,
};
