'use strict';

/*
 * controllers.js
 * Rôle : rendu de la page ACP du plugin. Les onglets affichés dépendent du
 * niveau d'accès (Publieur, Gestionnaire, Administrateur).
 * Ne fait pas : aucune action ; tout passe ensuite par l'API (api.js).
 * Attention : l'accès à la page elle-même est contrôlé par NodeBB
 * (privilège admin:feed-publisher-publish, voir access.js).
 */

const access = require('./access');
const settings = require('./settings');
const disk = require('./disk');
const state = require('./state');
const { NAMESPACE, PLUGIN_ID } = require('./constants');
const { getCompatibility, forumUrl } = require('./nodebb');
const pkg = require('../package.json');

async function renderAdmin(req, res) {
	const level = await access.getLevel(req.uid);
	const isManager = access.satisfies(level, 'manage');
	const isAdmin = access.satisfies(level, 'admin');
	const compat = getCompatibility() || { version: '', tested: true, missingRequired: [], missingOptional: [] };

	res.render(`admin/plugins/${NAMESPACE}`, {
		title: `[[${NAMESPACE}:title]]`,
		pluginId: PLUGIN_ID,
		version: pkg.version,
		level,
		levelLabel: `${NAMESPACE}:level.${level}`,
		isManager,
		isAdmin,
		state: state.get(),
		compat,
		compatMissing: compat.missingRequired.length > 0 || compat.missingOptional.length > 0,
		compatWarning: !compat.tested || compat.missingRequired.length > 0 || compat.missingOptional.length > 0,
		disk: isManager ? await disk.describe(await settings.get()) : { banner: '' },
		sections: isManager ? await settings.describe() : [],
		directUrl: `${forumUrl()}/admin/plugins/${NAMESPACE}`,
	});
}

module.exports = {
	renderAdmin,
};
