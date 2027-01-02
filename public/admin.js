'use strict';

/*
 * public/admin.js
 * Rôle : comportement de la page ACP du plugin (onglets, réglages, contrôle,
 * journal, accès, zone de danger). Toutes les actions passent par l'API du
 * plugin (/api/v3/plugins/feed-publisher/...), jamais par des sockets.
 * Ne fait pas : aucune vérification de droits fiable (c'est le serveur qui
 * décide) ; aucun texte en dur (tout passe par le traducteur NodeBB).
 * Attention : NodeBB navigue sans recharger la page ; les gestionnaires sont
 * attachés au conteneur de la page, qui disparaît avec elle (aucune fuite).
 */

define('admin/plugins/feed-publisher', [
	'api', 'alerts', 'bootbox', 'modals', 'admin/plugins/feed-publisher/feeds',
	'admin/plugins/feed-publisher/queue', 'admin/plugins/feed-publisher/templates', 'admin/plugins/feed-publisher/config', 'admin/plugins/feed-publisher/common',
	'admin/plugins/feed-publisher/bar',
], function (api, alerts, bootbox, modals, Feeds, Queue, Templates, Config, common, Bar) {
	const FeedPublisher = {};
	const { tx, escapeHtml, errorAlert, API } = common;

	let $root;
	const journal = { page: 1, pageCount: 1, type: '' };
	let accessData = null;
	/** Dashboard: feeds waiting for their first fetch, looked at again every 10 s, 12 times at most. */
	const PENDING_MS = 10 * 1000;
	const PENDING_TRIES = 12;
	let pendingTimer = null;
	let savingSettings = false;

	/* ---------- state banners and badges ---------- */

	function applyState(state) {
		if (!state) {
			return;
		}
		$root.find('[data-banner="paused"]').toggleClass('d-none', !state.paused);
		$root.find('[data-banner="test"]').toggleClass('d-none', !state.testMode);
		$root.find('[data-banner="wiped"]').toggleClass('d-none', !state.wiped);

		const $paused = $root.find('[data-state="paused"]');
		$paused.toggleClass('text-bg-warning', !!state.paused).toggleClass('text-bg-success', !state.paused);
		tx(state.paused ? 'dashboard.paused' : 'dashboard.running').then(text => $paused.text(text));

		const $test = $root.find('[data-state="test"]');
		$test.toggleClass('text-bg-info', !!state.testMode).toggleClass('text-bg-secondary', !state.testMode);
		tx(state.testMode ? 'dashboard.test-on' : 'dashboard.test-off').then(text => $test.text(text));

		// One button per switch: show only the action that makes sense now.
		const visible = {
			running: !state.paused,
			paused: !!state.paused,
			'test-off': !state.testMode,
			'test-on': !!state.testMode,
		};
		$root.find('[data-show-when]').each(function () {
			$(this).toggleClass('d-none', !visible[$(this).attr('data-show-when')]);
		});
		// After a wipe every change is refused by the server: hide the buttons.
		$root.find('[data-controls]').toggleClass('d-none', !!state.wiped);
	}

	/* ---------- dashboard ---------- */

	async function loadStatus() {
		try {
			const status = await api.get(API + '/status', {});
			applyState(status.state);
			const usage = status.usage;
			if (usage) {
				$root.find('[data-usage="keyCount"]').text(usage.keyCount);
				$root.find('[data-usage="audit"]').text(usage.auditEntries + ' / ' + usage.auditMax);
				$root.find('[data-usage="feeds"]').text(usage.feedCount + ' / ' + usage.feedMax);
				tx(usage.images.quotaMb ? 'dashboard.usage-images-value' : 'dashboard.usage-images-free', [usage.images.files, usage.images.mb, usage.images.quotaMb])
					.then(text => $root.find('[data-usage="images"]').text(text));
				renderDisk(usage.disk);
				$root.find('[data-usage="cache"]').text(usage.memory.cacheItems + ' / ' + usage.memory.cacheMax);
				tx('dashboard.mb', [usage.memory.cacheMb, usage.memory.cacheMaxMb]).then(text => $root.find('[data-usage="cache-mb"]').text(text));
				$root.find('[data-usage="alert"]').toggleClass('d-none', !usage.alert);
			}
			if (status.feeds) {
				renderFeedSummary(status.feeds);
				watchPending(status.feeds.pending, status.state, PENDING_TRIES);
			}
			if (status.items) {
				Object.entries(status.items).forEach(([name, n]) => {
					$root.find('[data-counter="' + name + '"]').text(n);
				});
			}
		} catch (err) {
			errorAlert(err);
		}
	}

	/** Free space of the disk of the images: dashboard figures and banners. */
	async function renderDisk(disk) {
		const known = disk.level !== 'unknown';
		const [free, keep, hosting, banner] = await Promise.all([
			known ? tx('dashboard.usage-disk-value', [disk.freeGb, disk.totalGb]) : '-',
			known ? tx('dashboard.usage-disk-keep-value', [disk.keepGb]) : '-',
			tx('dashboard.hosting-' + disk.level),
			disk.banner ? tx('banner.disk-' + disk.banner, known ? [disk.freeGb, disk.keepGb] : []) : '',
		]);
		$root.find('[data-usage="disk"]').text(free);
		$root.find('[data-usage="disk-keep"]').text(keep);
		$root.find('[data-usage="hosting"]').text(hosting)
			.toggleClass('text-danger', ['stopped', 'unknown'].includes(disk.level))
			.toggleClass('text-warning-emphasis', disk.level === 'warning');
		$root.find('[data-disk-banner]').each(function () {
			const shown = $(this).attr('data-disk-banner') === disk.banner;
			$(this).toggleClass('d-none', !shown);
			if (shown) {
				$(this).find('[data-disk-text]').text(banner);
			}
		});
	}

	/** Dashboard card: number of feeds per health state. */
	async function renderFeedSummary(summary) {
		const $box = $root.find('[data-feed-summary]');
		if (!$box.length) {
			return;
		}
		if (!summary.total) {
			$box.html('<span class="text-secondary">' + escapeHtml(await common.text('dashboard.feeds-empty')) + '</span>');
			return;
		}
		const classes = { ok: 'success', pending: 'secondary', failing: 'warning', dead: 'danger', disabled: 'light border' };
		const badges = await Promise.all(Object.keys(classes).filter(h => summary[h]).map(async h => (
			'<span class="badge text-bg-' + classes[h] + '">' + escapeHtml(await common.text(h === 'failing' ? 'health.failing-short' : 'health.' + h)) + ' : ' + summary[h] + '</span>'
		)));
		$box.html(badges.join(' '));
	}

	/** The badge "Pending" follows the first fetch of a new feed, without a reload of the page. */
	function watchPending(pending, state, tries) {
		clearTimeout(pendingTimer);
		if (!pending || !tries || (state && state.paused)) {
			return;
		}
		pendingTimer = setTimeout(async () => {
			const pane = $root.find('#fp-dashboard').get(0);
			if (!pane || !document.body.contains(pane) || !pane.classList.contains('active')) {
				return; // the dashboard is read again when it is shown
			}
			let left = pending;
			if (!document.hidden) {
				try {
					// Lighter than the whole status, which counts the keys of the database.
					const { feeds } = await api.get(API + '/feeds', {});
					const summary = { total: feeds.length };
					feeds.forEach((feed) => {
						summary[feed.health] = (summary[feed.health] || 0) + 1;
					});
					left = summary.pending || 0;
					if (left !== pending) {
						renderFeedSummary(summary);
					}
				} catch (err) {
					return; // nothing asked by the person: no message
				}
			}
			watchPending(left, null, tries - 1);
		}, PENDING_MS);
	}

	async function control(action) {
		try {
			const result = await api.post(API + '/control', { action: action });
			applyState(result.state);
			alerts.success(await tx('control.done.' + action));
			// The action added a journal entry: refresh the usage figures.
			loadStatus();
		} catch (err) {
			errorAlert(err);
		}
	}

	/* ---------- settings ---------- */

	function collectSettings() {
		const values = {};
		let valid = true;
		$root.find('.fp-settings-form [name]').each(function () {
			const $field = $(this);
			const name = $field.attr('name');
			const type = $field.attr('data-type');
			if (type === 'bool') {
				values[name] = $field.is(':checked');
				return;
			}
			const value = String($field.val() || '').trim();
			if (type === 'int') {
				const ok = this.checkValidity() && /^-?\d+$/.test(value);
				$field.toggleClass('is-invalid', !ok);
				valid = valid && ok;
			}
			values[name] = value;
		});
		return { values: values, valid: valid };
	}

	async function saveSettings() {
		const collected = collectSettings();
		if (!collected.valid) {
			alerts.error(await tx('settings.invalid-form'));
			return;
		}
		if (savingSettings) {
			return; // a second click while the first one is being answered
		}
		savingSettings = true;
		try {
			let result = await api.put(API + '/settings', { values: collected.values, respace: 'ask' });
			if (result.ask) {
				// Nothing is saved yet.
				const answer = await askRespace(result.ask);
				if (!answer) {
					alerts.info(await tx('respace.cancelled'));
					return;
				}
				result = await api.put(API + '/settings', { values: collected.values, respace: answer });
			}
			let message = await tx(result.changed.length ? 'settings.saved' : 'settings.unchanged');
			if (result.respaced) {
				message += ' ' + await tx('respace.done', [result.respaced]);
			} else if (result.kept) {
				message += ' ' + await tx('respace.kept');
			}
			alerts.success(message);
			// The space to keep free or the quota may have changed: figures and banners.
			loadStatus();
		} catch (err) {
			errorAlert(err);
		} finally {
			savingSettings = false;
		}
	}

	/**
	 * New drip interval, before it is saved: what it would give for the articles
	 * already scheduled. Resolves to 'yes' (space them again), 'no' (keep their
	 * dates) or '' (cancelled: nothing is saved).
	 */
	async function askRespace(plan) {
		const t = (key, args) => common.text('respace.' + key, args);
		const one = plan.count === 1;
		const [title, intro, now, then, first, last, cancel, keep, go, later, hand] = await Promise.all([
			t('title'), t('intro', [plan.everyMin, plan.count]), t('now'), t('then'), t(one ? 'only' : 'first'), t('last'),
			tx('feeds.form-cancel'), t('keep'), t('go'), t('later'), t('hand', [plan.hand]),
		]);
		const cell = at => escapeHtml(common.formatDate(at));
		const row = (label, view) => '<tr><td>' + escapeHtml(label) + '</td><td>' + cell(view.from) + '</td><td><strong>' + cell(view.to) + '</strong></td></tr>';
		const note = text => '<p class="text-sm text-secondary mt-2 mb-0">' + escapeHtml(text) + '</p>';
		return new Promise((resolve) => {
			bootbox.dialog({
				title: escapeHtml(title),
				message: '<div data-respace-view><p class="mb-2">' + escapeHtml(intro) + '</p>' +
					'<table class="table table-sm text-sm mb-0"><thead><tr><th></th><th>' + escapeHtml(now) + '</th><th>' + escapeHtml(then) + '</th></tr></thead><tbody>' +
					row(first, plan.first) + (one ? '' : row(last, plan.last)) + '</tbody></table>' +
					(plan.later ? note(later) : '') + (plan.hand ? note(hand) : '') + '</div>',
				onEscape: () => resolve(''),
				buttons: {
					cancel: { label: escapeHtml(cancel), className: 'btn-light', callback: () => resolve('') },
					keep: { label: escapeHtml(keep), className: 'btn-light', callback: () => resolve('no') },
					go: { label: escapeHtml(go), className: 'btn-primary', callback: () => resolve('yes') },
				},
			}).on('hidden.bs.modal', () => resolve('')); // closed in another way (page left)
		});
	}

	/* ---------- journal ---------- */

	/** Formats one setting value for the journal (yes/no, enum label, raw). */
	async function formatValue(key, type, value) {
		if (value === undefined || value === null || value === '') {
			return '-';
		}
		if (type === 'bool') {
			return tx(value ? 'journal.value-on' : 'journal.value-off');
		}
		if (type === 'enum') {
			return tx('settings.' + key + '.' + value);
		}
		return String(value);
	}

	/**
	 * Turns the stored details of a journal entry into readable HTML.
	 * Every piece of text is escaped; unknown shapes fall back to raw JSON.
	 */
	async function formatDetails(entry) {
		const data = entry.data;
		if (!data || !Object.keys(data).length) {
			return '';
		}
		if (data.truncated) {
			return escapeHtml(await common.text('journal.details-truncated'));
		}
		if (entry.type === 'settings' && Array.isArray(data.changes)) {
			const items = await Promise.all(data.changes.map(async function (c) {
				const [label, from, to] = await Promise.all([
					tx('settings.' + c.key),
					formatValue(c.key, c.type, c.from),
					formatValue(c.key, c.type, c.to),
				]);
				return '<li>' + escapeHtml(label) + ' : ' + escapeHtml(from) + ' &rarr; <strong>' + escapeHtml(to) + '</strong></li>';
			}));
			return '<ul>' + items.join('') + '</ul>';
		}
		if (entry.type === 'settings' && Array.isArray(data.changed)) {
			const labels = await Promise.all(data.changed.map(key => tx('settings.' + key)));
			return '<ul>' + labels.map(l => '<li>' + escapeHtml(l) + '</li>').join('') + '</ul>';
		}
		if (entry.type === 'feed') {
			return formatFeedDetails(entry.action, data);
		}
		if (entry.type === 'access' && data.group) {
			const level = await tx('level.' + data.level);
			return escapeHtml(data.group) + ' (' + escapeHtml(level) + ')';
		}
		if (entry.type === 'config') {
			const parts = await Promise.all((Array.isArray(data.sections) ? data.sections : []).map(name => common.text('config.section.' + name)));
			return escapeHtml(parts.join(', ')) + ' : ' + escapeHtml(await common.text('config.done', [data.settings, data.added, data.updated])) +
				(data.order ? ' ' + escapeHtml(await common.text('config.done-order')) : '') +
				(data.problems ? ' ' + escapeHtml(await common.text('config.done-problems', [data.problems])) : '');
		}
		if (['publish', 'skip', 'error', 'purge', 'bot', 'template', 'item'].includes(entry.type)) {
			return formatItemDetails(data);
		}
		return '<code>' + escapeHtml(JSON.stringify(data)) + '</code>';
	}

	/** Queue, bot and template entries: title or name, topic, date, counts, reason. */
	async function formatItemDetails(data) {
		const parts = [];
		const label = data.title || data.name || data.username;
		if (label) {
			parts.push('<strong>' + escapeHtml(label) + '</strong>');
		}
		if (data.tid) {
			parts.push('<a href="' + escapeHtml((config.relative_path || '') + '/topic/' + data.tid) + '" target="_blank">#' + escapeHtml(data.tid) + '</a>');
		}
		if (data.bot && ['publish', 'manage'].includes(data.level)) {
			parts.push(escapeHtml(await common.text('bots.level.' + data.level)));
		}
		if (data.bot && data.isDefault) {
			parts.push(escapeHtml(await common.text('bots.default')));
		}
		if (data.at) {
			parts.push(escapeHtml(new Date(data.at).toLocaleString()));
		}
		if (data.everyMin) {
			return escapeHtml(await common.text('journal.detail-respace', [data.count, data.everyMin]));
		}
		if (data.count !== undefined) {
			parts.push(escapeHtml(String(data.count)));
		}
		if (data.published !== undefined) {
			parts.push(escapeHtml(data.published + ' / ' + data.skipped));
		}
		if (data.status && data.removed !== undefined) {
			const statusLabel = /^[a-z]+$/.test(data.status) ? await common.text('queue.status.' + data.status) : data.status;
			parts.push(escapeHtml(statusLabel + ' : ' + data.removed));
		}
		if (data.requeued) {
			parts.push(escapeHtml(await common.text('journal.detail-requeued')));
		}
		if (data.error) {
			parts.push('<span class="text-danger">' + escapeHtml(await common.translateText(String(data.error))) + '</span>');
		}
		return parts.join(' : ') || '<code>' + escapeHtml(JSON.stringify(data)) + '</code>';
	}

	/** Feed journal entries: name, changed fields, error reason, import counts. */
	async function formatFeedDetails(action, data) {
		const parts = [];
		if (data.name) {
			parts.push('<strong>' + escapeHtml(data.name) + '</strong>');
		}
		if (Array.isArray(data.changed) && data.changed.length) {
			const labels = await Promise.all(data.changed.map(key => tx('feeds.field.' + (key === 'botUid' ? 'botUsername' : key))));
			parts.push(labels.join(', '));
		}
		if (data.code) {
			parts.push(await tx('fetch-error.' + data.code));
		}
		if (action === 'import') {
			parts.push(await tx('journal.detail-created', [data.created, data.skipped]));
		}
		if (action === 'review') {
			parts.push(escapeHtml(await common.text('journal.detail-forgotten', [parseInt(data.forgotten, 10) || 0])));
		}
		return parts.join(' : ');
	}

	async function renderJournal(data) {
		const $rows = $root.find('#fp-journal-rows');
		if (!data.entries.length) {
			$rows.html('<tr><td colspan="5" class="text-secondary">' + escapeHtml(await common.text('journal.empty')) + '</td></tr>');
		} else {
			const rows = await Promise.all(data.entries.map(async function (e) {
				const [typeLabel, actionLabel, details] = await Promise.all([
					tx('journal.type.' + e.type),
					tx('journal.action.' + e.action),
					formatDetails(e),
				]);
				const date = new Date(e.date);
				return '<tr>' +
					'<td class="text-nowrap">' + escapeHtml(date.toLocaleString()) + '</td>' +
					'<td>' + escapeHtml(e.username || (e.uid ? '#' + e.uid : '-')) + '</td>' +
					'<td>' + escapeHtml(typeLabel) + '</td>' +
					'<td>' + escapeHtml(actionLabel) + '</td>' +
					'<td class="fp-journal-details">' + details + '</td>' +
					'</tr>';
			}));
			$rows.html(rows.join(''));
		}
		journal.page = data.page;
		journal.pageCount = data.pageCount;
		await common.renderPager($root.find('[data-pager="journal"]'), data.page, data.pageCount, data.total);
	}

	async function loadJournal(page) {
		try {
			const data = await api.get(API + '/audit', { page: page || 1, type: journal.type });
			await renderJournal(data);
		} catch (err) {
			errorAlert(err);
		}
	}

	/* ---------- access ---------- */

	async function renderAccess() {
		if (!accessData) {
			return;
		}
		const removeLabel = await tx('access.remove');
		const noneLabel = await tx('access.none');
		const directLabel = await tx('access.direct-users');
		const chooseLabel = await tx('access.choose-group');
		const [missingLabel, completeLabel] = await Promise.all([tx('access.missing-publish'), tx('access.complete')]);
		const publishers = accessData.levels.find(l => l.level === 'publish').groups.map(g => g.name);

		for (const entry of accessData.levels) {
			const $card = $root.find('[data-access-level="' + entry.level + '"]');
			const present = entry.groups.map(g => g.name);
			const items = present.length ? present.map(name => (
				'<li class="list-group-item d-flex flex-wrap gap-2 justify-content-between align-items-center px-0">' +
				'<span class="text-break"><i class="fa fa-users text-secondary"></i> ' + escapeHtml(name) + '</span>' +
				'<button class="btn btn-sm btn-outline-danger" type="button" data-action="access-remove" data-level="' + entry.level + '" data-group="' + escapeHtml(name) + '">' + escapeHtml(removeLabel) + '</button>' +
				// Manager ticked alone in ACP > Privileges: the plugin page stays closed to the group.
				(entry.level === 'manage' && !publishers.includes(name) ?
					'<div class="alert alert-warning d-flex flex-wrap gap-2 justify-content-between align-items-center w-100 p-2 mb-0" data-access-incomplete>' +
					'<span>' + escapeHtml(missingLabel) + '</span>' +
					'<button class="btn btn-sm btn-warning" type="button" data-action="access-complete" data-group="' + escapeHtml(name) + '">' + escapeHtml(completeLabel) + '</button></div>' : '') +
				'</li>'
			)).join('') : '<li class="list-group-item px-0 text-secondary">' + escapeHtml(noneLabel) + '</li>';
			$card.find('[data-access-groups]').html(items);

			const options = accessData.availableGroups
				.filter(g => !present.includes(g.name))
				.map(g => '<option value="' + escapeHtml(g.name) + '">' + escapeHtml(g.name) + '</option>');
			// Nothing chosen by default: the first group of the list is never added by mistake.
			$card.find('[data-access-select]')
				.html('<option value="">' + escapeHtml(chooseLabel) + '</option>' + options.join(''))
				.prop('disabled', !options.length);
			$card.find('[data-action="access-add"]').prop('disabled', true);

			const $users = $card.find('[data-access-users]');
			if (entry.users.length) {
				$users.removeClass('d-none').text(directLabel + ' ' + entry.users.map(u => u.username).join(', '));
			} else {
				$users.addClass('d-none').text('');
			}
		}
	}

	async function loadAccess() {
		try {
			accessData = await api.get(API + '/access', {});
			await renderAccess();
		} catch (err) {
			errorAlert(err);
		}
	}

	async function setAccess(level, group, enabled) {
		try {
			accessData = await api.put(API + '/access', { level: level, group: group, enabled: enabled });
			await renderAccess();
			alerts.success(await tx(enabled ? 'access.granted' : 'access.revoked', [group]));
		} catch (err) {
			errorAlert(err);
		}
	}

	/* ---------- danger zone ---------- */

	async function wipe() {
		const pluginId = $root.attr('data-plugin-id');
		const [title, message] = await Promise.all([
			tx('danger.confirm-title'),
			tx('danger.confirm-message', [pluginId]),
		]);
		modals.prompt({
			title: title,
			message: message,
			callback: async function (value) {
				if (value === null) {
					return;
				}
				if (value !== pluginId) {
					alerts.error(await tx('error.wipe-confirm'));
					return;
				}
				try {
					const result = await api.post(API + '/danger/wipe', { confirm: value });
					const text = await tx('danger.done', [result.deletedKeys, result.remainingKeys]);
					$root.find('[data-wipe-result]').removeClass('d-none').addClass(result.remainingKeys ? 'text-danger' : 'text-success').text(text);
					applyState({ paused: true, testMode: false, wiped: true });
					alerts.success(text);
					// Re-read state and usage from the server (keys are now 0).
					loadStatus();
				} catch (err) {
					errorAlert(err);
				}
			},
		});
	}

	/* ---------- init ---------- */

	/**
	 * Members of the plugin who are not administrators: NodeBB gives them no
	 * link to it in the ACP menu (screen and phone). Added once per menu.
	 */
	function addMenuLink() {
		if (!$('body').hasClass('feed-publisher-member')) {
			return;
		}
		const href = config.relative_path + '/admin/plugins/feed-publisher';
		tx('menu').then((label) => {
			$('[component="acp/accordion"]').each(function () {
				if ($(this).find('a[href="' + href + '"]').length) {
					return;
				}
				$('<a class="btn btn-ghost btn-sm d-flex gap-2 align-items-center text-start"></a>')
					.attr('href', href)
					.append('<i class="fa fa-fw fa-rss"></i>', $('<span class="flex-1 font-serif text-sm fw-semibold"></span>').text(label))
					.prependTo(this);
			});
		});
	}

	FeedPublisher.init = function () {
		$root = $('.feed-publisher');
		addMenuLink();
		const loaded = new Set();

		// Each time a tab is shown, refresh what may have changed elsewhere
		// (another tab, another admin, the ACP privileges page).
		$root.on('shown.bs.tab', '[data-bs-toggle="tab"]', function () {
			const what = $(this).attr('data-load');
			Bar.tabShown();
			if (what === 'dashboard') {
				loadStatus();
			} else if (what === 'feeds') {
				Feeds.load();
			} else if (what === 'queue') {
				Queue.load({ reloadOptions: true });
			} else if (what === 'templates') {
				Templates.load();
			} else if (what === 'settings') {
				Templates.loadBots();
			} else if (what === 'journal') {
				loadJournal(loaded.has(what) ? journal.page : 1);
			} else if (what === 'access') {
				loadAccess();
			}
			if (what) {
				loaded.add(what);
			}
		});

		$root.on('change', '[data-access-select]', function () {
			$(this).closest('[data-access-level]').find('[data-action="access-add"]').prop('disabled', !$(this).val());
		});

		$root.on('click', '[data-action]', function () {
			const $btn = $(this);
			switch ($btn.attr('data-action')) {
				case 'control':
					control($btn.attr('data-value'));
					break;
				case 'refresh-usage':
					loadStatus();
					break;
				case 'save-settings':
					saveSettings();
					break;
				case 'refresh-journal':
					loadJournal(journal.page);
					break;
				case 'access-add': {
					const level = $btn.attr('data-level');
					const group = $root.find('[data-access-level="' + level + '"] [data-access-select]').val();
					if (group) {
						setAccess(level, group, true);
					}
					break;
				}
				case 'access-complete':
					setAccess('manage', $btn.attr('data-group'), true);
					break;
				case 'access-remove':
					setAccess($btn.attr('data-level'), $btn.attr('data-group'), false);
					break;
				case 'wipe':
					wipe();
					break;
			}
		});

		$root.on('change', '#fp-journal-type', function () {
			journal.type = $(this).val();
			loadJournal(1);
		});

		Feeds.init($root);
		Queue.init($root);
		Templates.init($root);
		Config.init($root);
		Bar.init($root);
		$root.on('click', '[data-open-tab]', function () {
			openTab($(this).attr('data-open-tab'));
		});
		$root.on('click', '[data-pager="journal"] [data-pager-go]', function () {
			const step = $(this).attr('data-pager-go') === 'prev' ? -1 : 1;
			loadJournal(Math.min(Math.max(1, journal.page + step), journal.pageCount));
		});

		if ($root.find('#fp-usage').length) {
			loadStatus();
		}
		// Links such as /admin/plugins/feed-publisher#feeds (dead feed notification).
		if (window.location.hash) {
			openTab(window.location.hash.slice(1));
		}
	};

	/** Shows a tab by name (dashboard, feeds, journal...). */
	function openTab(name) {
		const $btn = $root.find('[data-bs-target="#fp-' + String(name).replace(/[^a-z-]/g, '') + '"]');
		if ($btn.length && window.bootstrap && window.bootstrap.Tab) {
			window.bootstrap.Tab.getOrCreateInstance($btn.get(0)).show();
		} else if ($btn.length) {
			$btn.trigger('click');
		}
	}

	return FeedPublisher;
});
