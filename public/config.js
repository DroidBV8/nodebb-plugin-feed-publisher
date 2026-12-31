'use strict';

/*
 * public/config.js
 * Rôle : carte « Sauvegarde et restauration » de l'onglet Paramètres :
 * export dans un fichier JSON, et import en trois étapes (choix du fichier,
 * aperçu de ce qui sera ajouté ou modifié, confirmation). Juste avant un
 * import, la configuration actuelle est téléchargée pour pouvoir revenir en
 * arrière.
 * Ne fait pas : aucune décision ; le serveur compare, contrôle et écrit.
 * Attention : tout ce qui vient du fichier est échappé avant affichage.
 */

define('admin/plugins/feed-publisher/config', [
	'api', 'alerts', 'bootbox', 'admin/plugins/feed-publisher/common',
], function (api, alerts, bootbox, common) {
	const Config = {};
	const { escapeHtml, errorAlert, API } = common;
	const tx = common.text;
	const SECTIONS = ['settings', 'templates', 'bots', 'feeds'];
	/** Biggest file read; and biggest request, NodeBB takes 1 MB (the parts not chosen are not sent). */
	const FILE_MAX_BYTES = 8 * 1024 * 1024;
	const REQUEST_MAX_BYTES = 1000 * 1000;
	/** Feed fields whose label has another name in the feed form. */
	const FIELD_LABELS = { botUid: 'botUsername' };

	let $card;
	let file = null;
	let view = null;
	let checkSeq = 0;

	/* ---------- export ---------- */

	function download(name, text) {
		const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = name;
		document.body.appendChild(a);
		a.click();
		a.remove();
		window.setTimeout(() => URL.revokeObjectURL(url), 10000);
	}

	/** Downloads the current configuration. before: just before an import (other file name). */
	async function exportFile(before) {
		const result = await api.get(API + '/config/export', {});
		const name = before ? result.filename.replace('config-', 'config-before-import-') : result.filename;
		download(name, JSON.stringify(result.config, null, '\t') + '\n');
		return result.counts;
	}

	/* ---------- preview ---------- */

	/** The parts of the file that were chosen, and nothing else. */
	function partial(sections) {
		const out = { ...file };
		SECTIONS.filter(name => !sections.includes(name)).forEach(name => delete out[name]);
		return out;
	}

	function chosenOptions() {
		const $preview = $card.find('[data-config-preview]');
		return {
			sections: $preview.find('[data-config-section]:checked').map(function () {
				return $(this).attr('data-config-section');
			}).get(),
			activate: $preview.find('[data-config-activate]').is(':checked'),
		};
	}

	async function requestBody(options) {
		const body = { file: partial(options.sections), options: options };
		const size = new Blob([JSON.stringify(body)]).size;
		if (size > REQUEST_MAX_BYTES) {
			throw new Error(await tx('config.too-big', [Math.ceil(size / 1000), REQUEST_MAX_BYTES / 1000]));
		}
		return body;
	}

	async function onFile(chosen) {
		if (!chosen) {
			return;
		}
		close();
		if (chosen.size > FILE_MAX_BYTES) {
			alerts.error(escapeHtml(await tx('config.too-big', [Math.ceil(chosen.size / 1000), FILE_MAX_BYTES / 1000])));
			return;
		}
		try {
			file = JSON.parse(await chosen.text());
		} catch (err) {
			file = null;
		}
		if (!file || typeof file !== 'object' || Array.isArray(file)) {
			file = null;
			alerts.error(escapeHtml(await tx('error.config-not-ours')));
			return;
		}
		// Only what the server knows: anything else in the file is not sent.
		const known = {};
		['format', 'formatVersion', 'plugin', 'exportedAt', 'forum'].concat(SECTIONS).filter(key => file[key] !== undefined).forEach((key) => {
			known[key] = file[key];
		});
		file = known;
		await compare({ sections: SECTIONS.filter(name => file[name] !== undefined), activate: false });
	}

	/** Asks the server what these choices would change, and shows it. */
	async function compare(options) {
		checkSeq += 1;
		const mine = checkSeq;
		$card.find('[data-config-action="import"]').prop('disabled', true);
		try {
			// No part chosen: nothing to compare.
			const result = options.sections.length || !view ?
				await api.post(API + '/config/check', await requestBody(options)) :
				{
					...view, chosen: [], settings: { changes: [], ignored: [] },
					templates: [], bots: [], feeds: [], order: false, total: 0,
				};
			if (mine !== checkSeq || !file) {
				return;
			}
			view = result;
			await render(options);
		} catch (err) {
			if (mine === checkSeq) {
				errorAlert(err);
				if (!view) {
					close();
				}
			}
		}
	}

	function close() {
		checkSeq += 1;
		file = null;
		view = null;
		$card.find('[data-config-preview]').addClass('d-none').empty();
	}

	const badge = (cls, text) => '<span class="badge text-bg-' + cls + '">' + escapeHtml(text) + '</span>';

	/** One value: yes/no, the label of a choice, or the text itself. */
	async function valueText(key, change, value) {
		if (value === '' || value === null || value === undefined) {
			return tx('config.empty');
		}
		if (change.type === 'bool') {
			return tx(value === true ? 'journal.value-on' : 'journal.value-off');
		}
		if (change.type === 'level') {
			return tx('bots.level.' + (value === 'manage' ? 'manage' : 'publish'));
		}
		if (change.type === 'enum') {
			if (/^[A-Za-z]+$/.test(value)) {
				return enumText(key, value);
			}
		}
		return String(value);
	}

	async function enumText(key, value) {
		if (view && key.indexOf('settings.') === 0) {
			return tx(key + '.' + value);
		}
		const name = key.replace('feeds.field.', '');
		if (value === 'inherit') {
			return tx('feeds.field.contentMode.inherit');
		}
		if (name === 'contentMode') {
			return tx('content-mode.' + value);
		}
		return tx((name === 'longReply' ? 'settings.longReplyMode' : key) + '.' + value);
	}

	async function changeLine(key, change) {
		const label = await tx(key);
		if (change.type === undefined) {
			return '<li>' + escapeHtml(label) + '</li>'; // a template: its texts are too long to be shown
		}
		const [from, to] = await Promise.all([valueText(key, change, change.from), valueText(key, change, change.to)]);
		return '<li class="text-break">' + escapeHtml(label) + ' : ' + escapeHtml(from) + ' &rarr; <strong>' + escapeHtml(to) + '</strong></li>';
	}

	const fieldKey = key => 'feeds.field.' + (FIELD_LABELS[key] || key);
	const templateKey = key => 'templates.field.' + key;
	const botKey = key => (key === 'default' ? 'config.bot-default' : 'config.bot-level');

	async function noticeLine(notice) {
		const label = await tx(fieldKey(notice.key));
		const name = notice.name ? ' (' + notice.name + ')' : '';
		return '<li class="text-break text-warning-emphasis"><i class="fa fa-triangle-exclamation"></i> ' +
			escapeHtml(label + name + ' : ' + await tx('config.notice.' + notice.reason)) + '</li>';
	}

	/** One template, bot or feed of the file. */
	async function rowHtml(row, keyOf, isFeed) {
		const colours = { add: 'success', update: 'primary', ignored: 'warning' };
		const lines = row.action === 'update' ? await Promise.all(row.changes.map(change => changeLine(keyOf(change.key), change))) : [];
		const notices = await Promise.all((row.notices || []).map(noticeLine));
		const off = isFeed && row.action === 'add' && !row.enabled ? ' ' + badge('light border', await tx('health.disabled')) : '';
		return '<li class="list-group-item px-0 text-sm" data-config-row="' + escapeHtml(row.action) + '">' +
			badge(colours[row.action] || 'secondary', await tx('config.action.' + row.action)) + off +
			' <span class="fw-semibold text-break">' + escapeHtml(row.name || '-') + '</span>' +
			(row.reason ? ' <span class="text-secondary">: ' + escapeHtml(await tx('config.reason.' + row.reason)) + '</span>' : '') +
			(lines.length || notices.length ? '<ul class="mb-0 mt-1 text-xs">' + lines.concat(notices).join('') + '</ul>' : '') + '</li>';
	}

	async function listHtml(rows, keyOf, isFeed) {
		// A known feed whose value could not be found is worth a line, even unchanged.
		const quiet = row => row.action === 'same' && !(row.notices && row.notices.length);
		const same = rows.filter(quiet);
		const shown = rows.filter(row => !quiet(row));
		const items = await Promise.all(shown.map(row => rowHtml(row, keyOf, isFeed)));
		return (items.length ? '<ul class="list-group list-group-flush fp-config-list">' + items.join('') + '</ul>' : '') +
			(same.length || !rows.length ? '<p class="text-xs text-secondary mb-0">' + escapeHtml(await tx('config.same', [same.length])) + '</p>' : '');
	}

	async function settingsHtml(settings) {
		const lines = await Promise.all(settings.changes.map(change => changeLine('settings.' + change.key, change)));
		const ignored = await Promise.all(settings.ignored.map(async entry => '<li class="text-break text-warning-emphasis"><i class="fa fa-triangle-exclamation"></i> ' +
			escapeHtml((entry.reason === 'unknown' ? entry.key : await tx('settings.' + entry.key)) + ' : ' + await tx('config.reason.' + entry.reason)) + '</li>'));
		return lines.length || ignored.length ? '<ul class="mb-0 text-sm fp-config-list">' + lines.concat(ignored).join('') + '</ul>' :
			'<p class="text-xs text-secondary mb-0">' + escapeHtml(await tx('config.settings-same')) + '</p>';
	}

	async function render(options) {
		const bodies = {
			settings: () => settingsHtml(view.settings),
			templates: () => listHtml(view.templates, templateKey),
			bots: () => listHtml(view.bots, botKey),
			feeds: async () => (view.order ? '<p class="text-sm mb-1" data-config-order>' + badge('primary', await tx('config.action.update')) +
				' <span class="fw-semibold">' + escapeHtml(await tx('config.order')) + '</span></p>' : '') + await listHtml(view.feeds, fieldKey, true),
		};
		const parts = await Promise.all(SECTIONS.filter(name => file[name] !== undefined).map(async (name) => {
			const on = options.sections.includes(name);
			return '<div class="border rounded p-2 mb-2">' +
				'<div class="form-check mb-1"><input class="form-check-input" type="checkbox" id="fp-config-' + name + '" data-config-section="' + name + '"' + (on ? ' checked' : '') + '>' +
				'<label class="form-check-label fw-semibold" for="fp-config-' + name + '">' + escapeHtml(await tx('config.section.' + name)) + '</label></div>' +
				(on ? await bodies[name]() : '') +
				(on && name === 'feeds' ? '<div class="form-check mt-2"><input class="form-check-input" type="checkbox" id="fp-config-activate" data-config-activate' + (options.activate ? ' checked' : '') + '>' +
					'<label class="form-check-label text-sm" for="fp-config-activate">' + escapeHtml(await tx('config.activate')) + '</label>' +
					'<div class="form-text">' + escapeHtml(await tx('config.activate-help')) + '</div></div>' : '') +
				'</div>';
		}));
		const date = view.exportedAt ? common.formatDate(view.exportedAt) : '?';
		const intro = '<div class="fw-semibold mb-1">' + escapeHtml(await tx('config.preview-title')) + '</div>' +
			'<p class="text-sm mb-1 text-break">' + escapeHtml(await tx('config.from', [date, view.forum || '?', view.plugin || '?'])) + '</p>' +
			(view.sameForum ? '' : '<div class="alert alert-info text-sm p-2">' + escapeHtml(await tx('config.other-forum')) + '</div>') +
			'<p class="text-sm text-secondary">' + escapeHtml(await tx('config.never-deleted')) + '</p>';
		const end = '<p class="text-sm mb-2">' + escapeHtml(await tx(view.total ? 'config.backup-first' : 'config.nothing')) + '</p>' +
			'<div class="d-flex flex-wrap gap-2 justify-content-end">' +
			'<button class="btn btn-light btn-sm" type="button" data-config-action="cancel">' + escapeHtml(await tx('feeds.form-cancel')) + '</button>' +
			'<button class="btn btn-primary btn-sm fw-semibold" type="button" data-config-action="import"' + (view.total ? '' : ' disabled') + '>' +
			'<i class="fa fa-file-import"></i> ' + escapeHtml(await tx('config.import-now', [view.total])) + '</button></div>';
		if (!file) {
			return; // closed meanwhile
		}
		$card.find('[data-config-preview]').html(intro + parts.join('') + end).removeClass('d-none');
	}

	/* ---------- import ---------- */

	async function importFile() {
		const $button = $card.find('[data-config-action="import"]').prop('disabled', true);
		const options = { ...chosenOptions(), digest: view.digest };
		let result;
		try {
			const body = await requestBody(options);
			await exportFile(true);
			result = await api.post(API + '/config/import', body);
		} catch (err) {
			errorAlert(err);
			if (file) {
				// The forum may have changed since: the preview is made again.
				await compare(options);
			}
			$button.prop('disabled', false);
			return;
		}
		close();
		const problems = await Promise.all(result.problems.map(async p => '<li class="text-break"><strong>' + escapeHtml(p.name) + '</strong> : ' +
			escapeHtml(p.error ? await common.translateText(p.error) : await tx('config.problem.' + p.key)) + '</li>'));
		bootbox.alert({
			title: escapeHtml(await tx('config.done-title')),
			message: '<p data-config-done>' + escapeHtml(await tx('config.done', [result.counts.settings, result.counts.added, result.counts.updated])) +
				(result.counts.order ? ' ' + escapeHtml(await tx('config.done-order')) : '') + '</p>' +
				(problems.length ? '<ul class="text-sm">' + problems.join('') + '</ul>' : '') +
				'<p class="text-sm text-secondary mb-0">' + escapeHtml(await tx('config.done-reload')) + '</p>',
			// The settings form still shows the old values: saving it would undo the import.
			callback: () => {
				window.location.hash = 'settings';
				window.location.reload();
			},
		});
	}

	/* ---------- init ---------- */

	Config.init = function ($root) {
		$card = $root.find('[data-config-card]');
		file = null;
		view = null;
		if (!$card.length) {
			return;
		}
		$card.on('change', '[data-config-file]', function () {
			const [chosen] = this.files;
			this.value = ''; // the same file can be chosen again
			onFile(chosen).catch(errorAlert);
		});
		$card.on('keydown', '[data-config-choose]', function (e) {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				$card.find('[data-config-file]').trigger('click');
			}
		});
		$card.on('change', '[data-config-section], [data-config-activate]', () => {
			compare(chosenOptions()).catch(errorAlert);
		});
		$card.on('click', '[data-config-action]', async function () {
			switch ($(this).attr('data-config-action')) {
				case 'export':
					try {
						const counts = await exportFile(false);
						alerts.success(escapeHtml(await tx('config.exported', [counts.feeds, counts.templates, counts.bots])));
					} catch (err) {
						errorAlert(err);
					}
					break;
				case 'import':
					importFile().catch(errorAlert);
					break;
				case 'cancel':
					close();
					break;
			}
		});
	};

	return Config;
});
