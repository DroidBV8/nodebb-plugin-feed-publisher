'use strict';

/*
 * public/templates.js
 * Rôle : onglet Modèles (liste, éditeur, modèle par défaut, aide sur les
 * variables, aperçu en direct rendu par le Markdown de NodeBB, sur un
 * article réel du flux choisi) et carte « Comptes de publication (bots) »
 * de l'onglet Paramètres.
 * Ne fait pas : aucun rendu local ; l'aperçu vient du serveur.
 * Attention : l'aperçu HTML vient du parseur Markdown de NodeBB (le même que
 * pour les posts) ; tout le reste est échappé.
 */

define('admin/plugins/feed-publisher/templates', [
	'api', 'alerts', 'bootbox', 'autocomplete', 'helpers', 'admin/plugins/feed-publisher/common',
], function (api, alerts, bootbox, autocomplete, helpers, common) {
	const Templates = {};
	const { escapeHtml, errorAlert, API } = common;
	// Plain text: every string below is escaped where it goes into HTML.
	const tx = common.text;
	const VARIABLES = [
		['titre', 'title'], ['lien', 'link'], ['source', 'source'], ['domaine', 'domain'],
		['texte', 'text'], ['contenu', 'content'], ['extrait', 'excerpt'],
		['image', 'image'], ['date', 'date'], ['auteur', 'author'], ['tags', 'tags'], ['bloc_source', 'source_block'],
		['libelle_source', 'source_label'], ['sources_origine', 'origins'], ['site', 'site'], ['relais', 'relay'],
	];
	const PREVIEW_DELAY_MS = 400;

	let $tab;
	let list = [];
	let defaultId = '';
	let currentId = '';
	let timer = null;

	function $form() {
		return $tab.find('.fp-tpl-form');
	}

	async function renderList() {
		const builtinLabel = await tx('templates.builtin');
		const defaultLabel = await tx('templates.is-default');
		$tab.find('[data-tpl-list]').html(list.map(t => (
			'<button type="button" class="list-group-item list-group-item-action text-sm' + (t.id === currentId ? ' active' : '') + '" data-tpl-id="' + escapeHtml(t.id) + '"' +
			(t.usedBy && t.usedBy.length ? ' title="' + escapeHtml(t.usedBy.join(', ')) + '"' : '') + '>' +
			escapeHtml(t.name) +
			(t.builtin ? ' <span class="badge text-bg-light border">' + escapeHtml(builtinLabel) + '</span>' : '') +
			(t.id === defaultId ? ' <span class="badge text-bg-primary">' + escapeHtml(defaultLabel) + '</span>' : '') +
			'</button>'
		)).join(''));
		// The built-in "reply" templates are chosen in the feeds, never as the default one.
		$tab.find('[data-tpl-default]').html(list.filter(t => !t.reply).map(t => '<option value="' + escapeHtml(t.id) + '"' +
			(t.id === defaultId ? ' selected' : '') + '>' + escapeHtml(t.name) + '</option>').join(''));
	}

	async function renderVariables() {
		const rows = await Promise.all(VARIABLES.map(async ([fr, en]) => '<tr><td><code>{' + fr + '}</code> <code>{' + en + '}</code></td><td>' +
			escapeHtml(await common.text('templates.var.' + en)) + '</td></tr>'));
		$tab.find('[data-tpl-variables]').html('<table class="table table-sm mb-2">' + rows.join('') + '</table>' +
			'<p class="mb-0">' + escapeHtml(await common.text('templates.conditions')) + '</p>');
	}

	async function open(id) {
		const tpl = list.find(t => t.id === id) || list[0];
		if (!tpl) {
			return;
		}
		currentId = tpl.id;
		const $f = $form();
		$f.find('[name="id"]').val(tpl.builtin ? '' : tpl.id);
		$f.find('[name="name"]').val(tpl.name);
		$f.find('[name="lang"]').val(tpl.lang);
		$f.find('[name="title"]').val(tpl.title);
		$f.find('[name="body"]').val(tpl.body);
		$f.find('[name="sourceBlock"]').val(tpl.sourceBlock);
		$f.find('input, textarea, select').prop('readonly', !!tpl.builtin).prop('disabled', !!tpl.builtin);
		$tab.find('[data-tpl-builtin]').toggleClass('d-none', !tpl.builtin);
		$tab.find('[data-tpl-action="save"], [data-tpl-action="delete"]').toggleClass('d-none', !!tpl.builtin);
		$tab.find('[data-tpl-title]').text(tpl.name);
		await renderList();
		schedulePreview();
	}

	function values() {
		const $f = $form();
		return {
			name: String($f.find('[name="name"]').val() || '').trim(),
			lang: $f.find('[name="lang"]').val(),
			title: String($f.find('[name="title"]').val() || ''),
			body: String($f.find('[name="body"]').val() || ''),
			sourceBlock: String($f.find('[name="sourceBlock"]').val() || ''),
		};
	}

	function schedulePreview() {
		clearTimeout(timer);
		timer = setTimeout(preview, PREVIEW_DELAY_MS);
	}

	async function preview() {
		try {
			const result = await api.post(API + '/templates/preview', { ...values(), fid: $tab.find('[data-tpl-preview-feed]').val() });
			$tab.find('[data-tpl-preview-title]').text(result.title);
			$tab.find('[data-tpl-preview]').html(result.html);
			const notes = [];
			if (result.unknown.length) {
				notes.push(await tx('templates.unknown', [result.unknown.join(' ')]));
			}
			if (result.contentError) {
				notes.push(await tx('templates.content-error', [await common.translateText(result.contentError)]));
			}
			$tab.find('[data-tpl-unknown]').toggleClass('d-none', !notes.length).text(notes.join(' '));
			$tab.find('[data-tpl-content-source]').text(result.contentSource ? await tx('queue.content.' + result.contentSource) : '');
		} catch (err) {
			errorAlert(err);
		}
	}

	async function save() {
		const id = $form().find('[name="id"]').val();
		try {
			const tpl = id ?
				await api.put(API + '/templates/' + encodeURIComponent(id), values()) :
				await api.post(API + '/templates', values());
			alerts.success(escapeHtml(await common.text('templates.saved')));
			await Templates.load(tpl.id);
		} catch (err) {
			errorAlert(err);
		}
	}

	async function duplicate() {
		try {
			const copy = { ...values(), name: (values().name + ' ' + (await tx('feeds.copy-suffix'))).slice(0, 60) };
			const tpl = await api.post(API + '/templates', copy);
			alerts.success(escapeHtml(await common.text('templates.saved')));
			await Templates.load(tpl.id);
		} catch (err) {
			errorAlert(err);
		}
	}

	async function remove() {
		const id = $form().find('[name="id"]').val();
		if (!id) {
			return;
		}
		const tpl = list.find(t => t.id === id);
		const users = tpl && tpl.usedBy ? tpl.usedBy : [];
		const question = (await tx('templates.delete-confirm')) +
			(users.length ? ' ' + (await tx('templates.used-by', [users.join(', ')])) : '');
		bootbox.confirm(escapeHtml(question), async (ok) => {
			if (!ok) {
				return;
			}
			try {
				await api.del(API + '/templates/' + encodeURIComponent(id), {});
				await Templates.load();
			} catch (err) {
				errorAlert(err);
			}
		});
	}

	async function setDefault() {
		try {
			const id = $tab.find('[data-tpl-default]').val();
			const current = await api.get(API + '/settings', {});
			const valuesNow = {};
			current.sections.forEach(section => section.fields.forEach((field) => {
				valuesNow[field.key] = field.isBool ? !!field.checked : field.value;
			}));
			valuesNow.defaultTemplate = id;
			await api.put(API + '/settings', { values: valuesNow });
			defaultId = id;
			await renderList();
			alerts.success(escapeHtml(await common.text('templates.saved')));
		} catch (err) {
			errorAlert(err);
		}
	}

	Templates.load = async function (openId) {
		try {
			const [result, feedData] = await Promise.all([api.get(API + '/templates', {}), api.get(API + '/feeds', {})]);
			list = result.templates;
			defaultId = result.defaultId;
			const sample = await tx('templates.sample');
			$tab.find('[data-tpl-preview-feed]').html('<option value="">' + escapeHtml(sample) + '</option>' +
				feedData.feeds.map(f => '<option value="' + f.fid + '">' + escapeHtml(f.name) + '</option>').join(''));
			await renderVariables();
			await open(openId || currentId || defaultId);
		} catch (err) {
			errorAlert(err);
		}
	};

	async function newTemplate() {
		const base = list.find(t => t.id === defaultId) || list[0];
		currentId = '';
		const $f = $form();
		$f.find('input, textarea, select').prop('readonly', false).prop('disabled', false);
		$f.find('[name="id"]').val('');
		$f.find('[name="name"]').val(await tx('templates.new'));
		$f.find('[name="lang"]').val(base.lang);
		$f.find('[name="title"]').val(base.title);
		$f.find('[name="body"]').val(base.body);
		$f.find('[name="sourceBlock"]').val(base.sourceBlock);
		$tab.find('[data-tpl-builtin]').addClass('d-none');
		$tab.find('[data-tpl-action="save"]').removeClass('d-none');
		$tab.find('[data-tpl-action="delete"]').addClass('d-none');
		$tab.find('[data-tpl-title]').text(await tx('templates.new'));
		await renderList();
		schedulePreview();
	}

	/* ---------- bots card (Settings tab) ---------- */

	async function renderBots(bots) {
		const $box = $('[data-bots-list]');
		if (!bots.length) {
			$box.html('<p class="text-sm text-secondary mb-0">' + escapeHtml(await common.text('bots.empty')) + '</p>');
			return;
		}
		const labels = {
			publish: await tx('bots.level.publish'),
			manage: await tx('bots.level.manage'),
			def: await tx('bots.default'),
			makeDefault: await tx('bots.make-default'),
			remove: await tx('access.remove'),
			queued: await tx('bots.queued'),
			queueSettings: await tx('bots.queued-link'),
		};
		// Only an administrator has the add field, and may open the settings of the forum.
		const isAdmin = $('[data-bots-add]').length > 0;
		const rows = await Promise.all(bots.map(async b => '<tr data-bot="' + b.uid + '">' +
			'<td><div class="d-flex align-items-center gap-3"><div class="flex-shrink-0">' + helpers.buildAvatar(b, '40px', true) + '</div><div class="min-w-0">' +
			link('/user/' + b.userslug, b.username) + (b.isDefault ? ' <span class="badge text-bg-primary">' + escapeHtml(labels.def) + '</span>' : '') +
			(b.problem ? '<div class="text-xs text-danger">' + escapeHtml(await common.text('error.' + b.problem)) + '</div>' : '') +
			'<div class="text-xs text-secondary">' + escapeHtml(await common.text('bots.stats', [b.reputation, b.postcount])) + '</div>' +
			(b.queued ? '<div class="text-xs" data-bot-queued><i class="fa fa-hourglass-half text-warning"></i> ' + escapeHtml(labels.queued) +
				(isAdmin ? ' ' + link('/admin/settings/post', labels.queueSettings) : '') + '</div>' : '') +
			'</div></div></td>' +
			'<td><select class="form-select form-select-sm" data-bot-level>' +
			['publish', 'manage'].map(l => '<option value="' + l + '"' + (b.level === l ? ' selected' : '') + '>' + escapeHtml(labels[l]) + '</option>').join('') +
			'</select></td>' +
			'<td class="text-end text-nowrap">' + (b.isDefault ? '' : '<button class="btn btn-sm btn-light" type="button" data-bot-action="default">' + escapeHtml(labels.makeDefault) + '</button> ') +
			'<button class="btn btn-sm btn-outline-danger" type="button" data-bot-action="remove">' + escapeHtml(labels.remove) + '</button></td></tr>'));
		$box.html('<table class="table table-sm align-middle mb-0 fp-bots">' + rows.join('') + '</table>');
	}

	function link(href, text) {
		return '<a href="' + escapeHtml((config.relative_path || '') + href) + '" target="_blank">' + escapeHtml(text) + '</a>';
	}

	Templates.loadBots = async function () {
		if (!$('[data-bots-list]').length) {
			return;
		}
		try {
			const result = await api.get(API + '/bots', {});
			await renderBots(result.bots);
		} catch (err) {
			errorAlert(err);
		}
	};

	function initBots() {
		const $card = $('[data-bots-card]');
		if (!$card.length) {
			return;
		}
		// Same user search as the core "Admins & Mods" page: suggestions
		// while typing, the server still checks the chosen account.
		const $username = $card.find('[data-bots-username]');
		autocomplete.user($username, function (ev, ui) {
			$username.val(ui.item.user.username);
		});
		$username.on('keydown', (e) => {
			if (e.key === 'Enter' && !$('.ui-autocomplete:visible').length) {
				e.preventDefault();
				$card.find('[data-bots-add]').trigger('click');
			}
		});
		$card.on('click', '[data-bots-add]', async () => {
			if (!String($username.val() || '').trim()) {
				$username.trigger('focus');
				return;
			}
			try {
				const result = await api.post(API + '/bots', {
					username: String($card.find('[data-bots-username]').val() || '').trim(),
					level: $card.find('[data-bots-new-level]').val(),
				});
				$card.find('[data-bots-username]').val('');
				await renderBots(result.bots);
				alerts.success(escapeHtml(await common.text('bots.added')));
			} catch (err) {
				errorAlert(err);
			}
		});
		$card.on('change', '[data-bot-level]', async function () {
			try {
				const uid = $(this).closest('[data-bot]').attr('data-bot');
				await renderBots((await api.put(API + '/bots/' + uid, { level: $(this).val() })).bots);
				alerts.success(escapeHtml(await common.text('bots.level-saved')));
			} catch (err) {
				errorAlert(err);
			}
		});
		$card.on('click', '[data-bot-action]', async function () {
			const uid = $(this).closest('[data-bot]').attr('data-bot');
			const makeDefault = $(this).attr('data-bot-action') === 'default';
			if (!makeDefault) {
				const question = await tx('bots.remove-confirm');
				if (!(await new Promise(resolve => bootbox.confirm(escapeHtml(question), resolve)))) {
					return;
				}
			}
			try {
				const result = makeDefault ?
					await api.put(API + '/bots/' + uid, { isDefault: true }) :
					await api.del(API + '/bots/' + uid, {});
				await renderBots(result.bots);
				alerts.success(escapeHtml(await common.text(makeDefault ? 'bots.default-saved' : 'bots.removed')));
			} catch (err) {
				errorAlert(err);
			}
		});
	}

	Templates.init = function ($root) {
		initBots();
		$tab = $root.find('#fp-templates');
		if (!$tab.length) {
			return;
		}
		$tab.on('click', '[data-tpl-id]', function () {
			open($(this).attr('data-tpl-id'));
		});
		$tab.on('click', '[data-tpl-action]', function () {
			switch ($(this).attr('data-tpl-action')) {
				case 'new': newTemplate(); break;
				case 'save': save(); break;
				case 'duplicate': duplicate(); break;
				case 'delete': remove(); break;
				case 'set-default': setDefault(); break;
			}
		});
		$tab.on('input change', '.fp-tpl-form input, .fp-tpl-form textarea, .fp-tpl-form select', schedulePreview);
		$tab.on('change', '[data-tpl-preview-feed]', schedulePreview);
	};

	return Templates;
});
