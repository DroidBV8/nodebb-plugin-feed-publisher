'use strict';

/*
 * library.js
 * Rôle : point d'entrée du plugin. Branche les hooks NodeBB déclarés dans
 * plugin.json sur les modules de lib/, rien d'autre.
 * Ne fait pas : aucune logique ici.
 */

const publisher = require('./lib/publisher');
const access = require('./lib/access');
const api = require('./lib/api');
const controllers = require('./lib/controllers');
const lifecycle = require('./lib/lifecycle');
const { PLUGIN_ID, NAMESPACE } = require('./lib/constants');
const { core } = require('./lib/nodebb');

const plugin = {};

/** static:app.load */
plugin.init = async function ({ router }) {
	core.routeHelpers.setupAdminPageRoute(router, `/admin/plugins/${NAMESPACE}`, controllers.renderAdmin);
	await lifecycle.start();
};

/** static:api.routes */
plugin.addRoutes = async function (params) {
	api.register(params);
};

/** static:privileges.admin.init */
plugin.declarePrivileges = async function (params) {
	access.declarePrivileges(params);
};

/** filter:admin.header.build */
plugin.addAdminNavigation = async function (header) {
	header.plugins.push({
		route: `/plugins/${NAMESPACE}`,
		icon: 'fa-rss',
		name: `[[${NAMESPACE}:menu]]`,
	});
	return header;
};

/** filter:config.get */
plugin.addForumConfig = config => access.addForumConfig(config);

/** filter:middleware.renderAdminHeader */
plugin.markAdminPage = async data => access.markAdminPage(data);

/** action:plugin.deactivate */
plugin.onDeactivate = function ({ id }) {
	if (id === PLUGIN_ID) {
		lifecycle.stop();
	}
};

/* NodeBB hooks used by the publication, see lib/publisher.js. */
plugin.onIsReady = data => publisher.onIsReady(data);
plugin.onShouldQueue = data => publisher.onShouldQueue(data);
plugin.onTopicPost = data => publisher.onTopicPost(data);
plugin.onTopicPosted = data => publisher.onTopicPosted(data);
plugin.onTopicReplied = data => publisher.onTopicReplied(data);
plugin.onQueueRemoved = data => publisher.onQueueRemoved(data);
plugin.onTopicsPurge = data => publisher.onTopicsPurge(data);
plugin.onPostEdit = data => publisher.onPostEdit(data);
plugin.onPostsPurge = data => publisher.onPostsPurge(data);

module.exports = plugin;
