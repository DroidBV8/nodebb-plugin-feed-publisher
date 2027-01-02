'use strict';

/*
 * public/feeds.js
 * Rôle : onglet Flux de l'ACP. Liste avec santé, récupération en temps
 * relatif (rafraîchi toutes les 30 s) et compteurs d'articles, formulaire
 * d'ajout et de modification (dont « Où publier » : nouveau sujet, sujet
 * existant, ou à choisir sur la carte), test à blanc, récupération immédiate, articles
 * en mémoire, duplication, activation, suppression, ordre par glisser-déposer,
 * import et export OPML.
 * Ne fait pas : aucune vérification fiable (le serveur revalide tout) ;
 * aucune image distante chargée dans la page (seulement des liens).
 * Attention : tout texte venu d'un flux ou du serveur est échappé avant
 * affichage ; les liens externes s'ouvrent en noopener noreferrer.
 */

define('admin/plugins/feed-publisher/feeds', [
	'api', 'alerts', 'bootbox', 'bootstrap', 'Sortable', 'admin/plugins/feed-publisher/common', 'admin/plugins/feed-publisher/topics',
], function (api, alerts, bootbox, bootstrap, Sortable, common, Topics) {
	const Feeds = {};
	const { tx, escapeHtml, errorAlert, API } = common;
	const SortableLib = Sortable && Sortable.default ? Sortable.default : Sortable;
	const FIELDS = ['name', 'url', 'enabled', 'intervalMin', 'maxEntries', 'maxAgeDays', 'mode', 'target', 'targetTid', 'cid', 'botUsername', 'tags',
		'categoriesAsTags', 'templateId', 'replyTemplateId', 'longReply', 'contentMode', 'removeRules', 'imageMode', 'fallbackImage'];
	const FIELD_ALIASES = { botUid: 'botUsername', botAdmin: 'botUsername', botNotRegistered: 'botUsername' };
	const OPML_MAX_BYTES = 1024 * 1024;
	const OPML_BATCH = 100;
	const TIMES_REFRESH_MS = 30 * 1000;
	/** The page looks by itself, in what it already holds, for a feed whose time has come. */
	const WATCH_MS = 10 * 1000;
	/** Without any news after these tries (2 min), the server is asked once a minute only. */
	const WATCH_TRIES = 12;
	/** After some news, a few more looks: the older pages of a feed arrive one by one. */
	const WATCH_AFTER_NEWS = 3;

	let $tab;
	let data = { feeds: [], categories: [], defaults: {}, maxFeeds: 0 };
	let sortable = null;
	let opmlEntries = [];
	let timesTimer = null;
	let ticks = 0;
	let tries = 0;
	let more = 0;
	let asking = false;
	let dragging = false;
	let pressed = false; // mouse button (or finger) down on the list; ":active" stays on after a move
	let changes = 0; // every change of the list made by this page
	const tips = [];

	function link(url, text) {
		if (!/^https?:\/\//i.test(url || '')) {
			return escapeHtml(text || url || '');
		}
		return '<a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer nofollow">' + escapeHtml(text || url) + '</a>';
	}

	function byFid(fid) {
		return data.feeds.find(f => String(f.fid) === String(fid));
	}

	/* ---------- list ---------- */

	const HEALTH_CLASS = { ok: 'success', pending: 'secondary', failing: 'warning', dead: 'danger', disabled: 'light border' };

	/** Plugin paused, as told by the banner of the page (always up to date). */
	function isPaused() {
		return !$tab.closest('.feed-publisher').find('[data-banner="paused"]').hasClass('d-none');
	}

	/** What is wrong with a feed: a few words for the list, everything for the bubble. */
	async function healthNote(feed) {
		if (feed.lastStatus === 'error' && feed.lastErrorCode) {
			const code = feed.lastErrorCode;
			const [short, reason, failures] = await Promise.all([
				common.text('fetch-error-short.' + code, [feed.lastErrorDetail || '']), common.text('fetch-error.' + code),
				feed.failures ? common.text('health.failures', [feed.failures]) : '',
			]);
			return {
				tone: 'danger',
				short: short.trim(),
				full: [reason + (feed.lastErrorDetail ? ' (' + feed.lastErrorDetail + ')' : ''), failures].filter(Boolean).join('\n'),
			};
		}
		if (feed.lastRefusedCount) {
			const [short, full] = await Promise.all([
				common.text('feeds.refused-short', [feed.lastRefusedCount]), common.text('feeds.refused', [feed.lastRefusedCount]),
			]);
			return { tone: 'warning', short, full };
		}
		if (feed.health === 'pending') {
			return { full: await common.text(isPaused() ? 'health.pending-paused' : 'health.pending-help') };
		}
		return null;
	}

	async function healthCell(feed) {
		const label = escapeHtml(await common.text(feed.health === 'failing' ? 'health.failing-short' : 'health.' + feed.health));
		const look = 'badge text-bg-' + HEALTH_CLASS[feed.health];
		const note = await healthNote(feed);
		if (!note) {
			return '<span class="' + look + '">' + label + '</span>';
		}
		// A real button: the bubble also opens with a finger or the keyboard.
		return '<button class="' + look + ' fp-health" type="button" data-fp-tip="' + escapeHtml(note.full) + '">' +
			'<i class="fa fa-circle-info"></i> ' + label + '</button>' +
			(note.short ? '<div class="text-xs fp-short-' + note.tone + ' text-truncate mt-1" data-health-short>' + escapeHtml(note.short) + '</div>' : '');
	}

	/** Bubbles of the health column; those of the previous list leave with it. */
	function setupTips($rows) {
		tips.splice(0).forEach(tip => tip.dispose());
		$rows.find('[data-fp-tip]').each(function () {
			tips.push(new bootstrap.Tooltip(this, {
				title: this.getAttribute('data-fp-tip'), // shown as text, never as HTML
				trigger: 'hover focus',
				placement: 'bottom',
				customClass: 'fp-tip',
				container: $tab.get(0),
			}));
		});
	}

	async function actionsMenu(feed) {
		const items = [];
		const add = async (action, icon, key, extra) => {
			items.push('<li><button class="dropdown-item text-sm' + (extra || '') + '" type="button" data-feed-action="' + action + '" data-fid="' + feed.fid + '">' +
				'<i class="fa fa-fw ' + icon + '"></i> ' + escapeHtml(await common.text(key)) + '</button></li>');
		};
		// "Fetch now" has its own button next to the menu (most used action).
		await add('review', 'fa-rotate-left', 'feeds.action-review');
		await add('edit', 'fa-pen', 'feeds.action-edit');
		await add('entries', 'fa-list', 'feeds.action-entries');
		await add('duplicate', 'fa-copy', 'feeds.action-duplicate');
		if (feed.health === 'dead') {
			await add('enable', 'fa-heart-pulse', 'feeds.action-revive');
		} else if (feed.enabled) {
			await add('disable', 'fa-pause', 'feeds.action-disable');
		} else {
			await add('enable', 'fa-play', 'feeds.action-enable');
		}
		items.push('<li><hr class="dropdown-divider"></li>');
		await add('delete', 'fa-trash', 'feeds.action-delete', ' text-danger');
		const fetchLabel = escapeHtml(await common.text('feeds.action-fetch'));
		const moreLabel = escapeHtml(await common.text('feeds.col-actions'));
		return '<div class="d-inline-flex gap-1">' +
			'<button class="btn btn-light btn-sm" type="button" data-feed-action="fetch" data-fid="' + feed.fid + '"' +
			' title="' + fetchLabel + '" aria-label="' + fetchLabel + '"><i class="fa fa-download"></i></button>' +
			'<div class="dropdown">' +
			// "fixed" lets the menu leave the scrolling table instead of being cut by it.
			'<button class="btn btn-light btn-sm" type="button" data-bs-toggle="dropdown" aria-expanded="false"' +
			' aria-label="' + moreLabel + '" data-bs-popper-config=\'{"strategy":"fixed"}\'><i class="fa fa-ellipsis"></i></button>' +
			'<ul class="dropdown-menu dropdown-menu-end">' + items.join('') + '</ul></div></div>';
	}

	/** "blog.example" for "https://www.blog.example/feedfull": short, the link keeps the full address. */
	function hostOf(url) {
		try {
			return new URL(url).hostname.replace(/^www\./i, '');
		} catch (err) {
			return url;
		}
	}

	/** "Toutes les 30 min", "Toutes les heures", "Tous les 2 j". */
	function everyText(minutes) {
		if (minutes % 1440 === 0) {
			return minutes === 1440 ? common.text('feeds.every-1d') : common.text('feeds.every-d', [minutes / 1440]);
		}
		if (minutes % 60 === 0) {
			return minutes === 60 ? common.text('feeds.every-1h') : common.text('feeds.every-h', [minutes / 60]);
		}
		return common.text('feeds.every-min', [minutes]);
	}

	/**
	 * Relative time of a past ("ago") or coming ("next") date, from now.
	 * Minutes under 1 h, "1 h 35" under 6 h, rounded hours under 36 h, then days.
	 */
	function relativeText(kind, ms, now) {
		const past = kind === 'ago';
		const diff = past ? now - ms : ms - now;
		if (diff < (past ? 60000 : 1000)) {
			return common.text(past ? 'feeds.last-now' : 'feeds.next-now');
		}
		const minutes = past ? Math.floor(diff / 60000) : Math.ceil(diff / 60000);
		if (minutes < 60) {
			return common.text('feeds.' + (past ? 'last' : 'next') + '-min', [minutes]);
		}
		if (minutes < 6 * 60) {
			const rest = minutes % 60;
			return rest ?
				common.text('feeds.' + (past ? 'last' : 'next') + '-hm', [Math.floor(minutes / 60), String(rest).padStart(2, '0')]) :
				common.text('feeds.' + (past ? 'last' : 'next') + '-h', [minutes / 60]);
		}
		if (minutes < 36 * 60) {
			return common.text('feeds.' + (past ? 'last' : 'next') + '-h', [Math.round(minutes / 60)]);
		}
		return common.text('feeds.' + (past ? 'last' : 'next') + '-d', [Math.round(minutes / 1440)]);
	}

	/** Fills (or refreshes) every relative date of the list. */
	async function refreshTimes() {
		const now = Date.now();
		const cells = $tab.find('[data-fp-time]').get();
		await Promise.all(cells.map(async (el) => {
			const ms = parseInt(el.getAttribute('data-fp-ms'), 10);
			el.textContent = await relativeText(el.getAttribute('data-fp-time'), ms, now);
		}));
	}

	async function fetchCell(feed) {
		const lines = [];
		const titles = [];
		if (feed.lastFetchAt) {
			lines.push('<div data-fp-time="ago" data-fp-ms="' + (parseInt(feed.lastFetchAt, 10) || 0) + '"></div>');
			titles.push(await common.text('feeds.last-at', [common.formatDate(feed.lastFetchAt)]));
		} else {
			lines.push('<div>' + escapeHtml(await common.text('feeds.never-fetched')) + '</div>');
		}
		lines.push('<div class="text-xs text-secondary">' + escapeHtml(await everyText(feed.intervalMin)) + '</div>');
		if (feed.enabled && feed.nextFetchAt) {
			lines.push('<div class="text-xs text-secondary" data-fp-time="next" data-fp-ms="' + (parseInt(feed.nextFetchAt, 10) || 0) + '"></div>');
			titles.push(await common.text('feeds.next-at', [common.formatDate(feed.nextFetchAt)]));
		}
		return '<td class="text-sm text-nowrap"' + (titles.length ? ' title="' + escapeHtml(titles.join('\n')) + '"' : '') + '>' + lines.join('') + '</td>';
	}

	/** One counter: figure above, label below, explanation on hover. */
	async function counter(value, key, extraClass) {
		const [label, help] = await Promise.all([common.text('feeds.stat-' + key), common.text('feeds.stat-' + key + '-help')]);
		return '<div class="fp-count" title="' + escapeHtml(help) + '">' +
			'<div class="fp-count-value' + (extraClass || '') + '">' + value + '</div>' +
			'<div class="text-xs text-secondary">' + escapeHtml(label) + '</div></div>';
	}

	async function statsCell(feed) {
		const s = feed.stats;
		const counters = await Promise.all([
			counter(s.received, 'received'),
			counter(s.published, 'published', ' text-success'),
			counter(s.skipped, 'skipped'),
			counter(s.deleted, 'deleted', ' text-secondary'),
		]);
		const more = await common.text('feeds.stats-more', [s.fetches, s.notModified, s.errors, s.failed]);
		let bar = '';
		const footer = [];
		if (s.received) {
			// Shares of the received articles; "received" only counts since 0.2, hence the caps.
			const published = Math.min(100, Math.round((s.published / s.received) * 100));
			const skipped = Math.min(100 - published, Math.round((s.skipped / s.received) * 100));
			const [publishedLabel, skippedLabel] = await Promise.all([
				common.text('feeds.bar-published', [published]), common.text('feeds.bar-skipped', [skipped]),
			]);
			bar = '<div class="progress-stacked fp-rate-bar">' +
				'<div class="progress" role="progressbar" aria-label="' + escapeHtml(publishedLabel) + '" aria-valuenow="' + published + '" aria-valuemin="0" aria-valuemax="100" data-fp-width="' + published + '">' +
				'<div class="progress-bar bg-success"></div></div>' +
				'<div class="progress" role="progressbar" aria-label="' + escapeHtml(skippedLabel) + '" aria-valuenow="' + skipped + '" aria-valuemin="0" aria-valuemax="100" data-fp-width="' + skipped + '">' +
				'<div class="progress-bar bg-secondary"></div></div></div>';
			footer.push(escapeHtml(await common.text('feeds.publish-rate', [feed.publishRate])));
		}
		footer.push('<button class="btn btn-link btn-sm p-0 align-baseline text-xs" type="button" data-feed-action="entries" data-fid="' + feed.fid + '">' +
			escapeHtml(await common.text('feeds.in-memory', [feed.cached])) + '</button>');
		if (feed.limitedTo) {
			const [short, help] = await Promise.all([
				common.text('feeds.limited', [common.formatDay(feed.limitedTo)]), common.text('feeds.limited-help'),
			]);
			footer.push('<span class="text-warning-emphasis" title="' + escapeHtml(help) + '">' + escapeHtml(short) + '</span>');
		}
		// The block is as wide as its counters, so the bar spans them exactly.
		return '<td class="text-sm"><div>' +
			'<div class="d-flex fp-counts" title="' + escapeHtml(more) + '">' + counters.join('') + '</div>' +
			bar + '</div><div class="text-xs text-secondary">' + footer.join(' · ') + '</div></td>';
	}

	async function row(feed) {
		const [health, fetch, stats, actions, dragLabel] = await Promise.all([
			healthCell(feed), fetchCell(feed), statsCell(feed), actionsMenu(feed), tx('feeds.drag'),
		]);
		const auto = feed.mode === 'auto' ? ' <span class="badge text-bg-info">' + escapeHtml(await common.text('feeds.mode-auto')) + '</span>' : '';
		// Where its articles go: category, existing topic, or chosen on each card.
		const place = feed.target === 'topic' ? '<i class="fa fa-comments"></i> ' + await Topics.html(feed.targetTid) :
			(feed.target === 'ask' ? '<i class="fa fa-hand-pointer"></i> ' + escapeHtml(await common.text('feeds.place-ask')) :
				(feed.categoryName ? '<i class="fa fa-folder"></i> ' + escapeHtml(feed.categoryName) : ''));
		return '<tr data-fid="' + feed.fid + '"' + (feed.enabled ? '' : ' class="fp-feed-off"') + '>' +
			'<td class="fp-col-handle"><span class="fp-drag text-secondary" title="' + escapeHtml(dragLabel) + '"><i class="fa fa-grip-vertical"></i></span></td>' +
			'<td class="fp-col-name"><div class="fw-semibold">' + escapeHtml(feed.name) + auto + '</div>' +
			'<div class="text-xs text-break" title="' + escapeHtml(feed.url) + '">' + link(feed.url, hostOf(feed.url)) + '</div>' +
			(place ? '<div class="text-xs text-secondary" data-feed-place>' + place + '</div>' : '') +
			'</td>' +
			'<td class="fp-col-health text-center">' + health + '</td>' +
			fetch +
			stats +
			'<td class="text-end text-nowrap">' + actions + '</td>' +
			'</tr>';
	}

	/** Titles of the existing topics, sent with the feeds. */
	function rememberTopics(list) {
		list.forEach(feed => feed && feed.targetTopic && Topics.remember({ [feed.targetTopic.tid]: feed.targetTopic }));
	}

	async function render() {
		rememberTopics(data.feeds);
		$tab.find('[data-feeds-count]').text(await tx('feeds.count', [data.feeds.length, data.maxFeeds]));
		const $rows = $tab.find('[data-feeds-rows]');
		if (!data.feeds.length) {
			$rows.html('<tr><td colspan="6" class="text-secondary text-sm">' + escapeHtml(await common.text('feeds.empty')) + '</td></tr>');
		} else {
			$rows.html((await Promise.all(data.feeds.map(row))).join(''));
			// Widths set through the CSSOM: no inline style attribute in the markup.
			$rows.find('[data-fp-width]').each(function () {
				this.style.width = Math.max(0, Math.min(100, parseInt(this.getAttribute('data-fp-width'), 10) || 0)) + '%';
			});
			await refreshTimes();
		}
		setupTips($rows);
		setupSortable($rows.get(0));
	}

	function setupSortable(el) {
		if (sortable) {
			sortable.destroy();
			sortable = null;
		}
		if (!SortableLib || !el || data.feeds.length < 2) {
			return;
		}
		sortable = SortableLib.create(el, {
			handle: '.fp-drag',
			animation: 150,
			onStart: () => {
				dragging = true;
			},
			onEnd: saveOrder,
		});
	}

	async function saveOrder() {
		const fids = $tab.find('[data-feeds-rows] tr[data-fid]').map(function () {
			return $(this).attr('data-fid');
		}).get();
		try {
			const result = await api.put(API + '/feeds/order', { fids: fids });
			data.feeds = result.feeds;
			await render(); // a feed may have been fetched during the move
			alerts.success(await tx('feeds.order-saved'));
		} catch (err) {
			errorAlert(err);
			Feeds.load();
		} finally {
			changes += 1;
			dragging = false; // the list may be drawn again
		}
	}

	Feeds.load = async function () {
		try {
			data = await api.get(API + '/feeds', {});
			changes += 1;
			await render();
		} catch (err) {
			errorAlert(err);
		}
	};

	/** Someone is using the list: a new drawing would close a menu, a bubble, or lose a click. */
	function inUse() {
		return dragging || pressed || !!$tab.get(0).querySelector('[data-feeds-rows] :is(:disabled, .dropdown-menu.show), ' +
			'[data-feeds-rows] > .sortable-chosen, .fp-tip');
	}

	/** A feed waits for its first fetch, or its time has come: the server has (or will soon have) news. */
	function hasDueFeed() {
		const now = Date.now();
		return data.feeds.some(feed => feed.enabled && (!feed.lastStatus || (feed.nextFetchAt && feed.nextFetchAt <= now)));
	}

	/**
	 * The loop of the server fetches the feeds: the list follows, without a
	 * reload of the page. Asks only when a feed is due, and keeps nothing more
	 * than the list already shown.
	 */
	async function watch() {
		if (asking || isPaused() || inUse()) {
			return;
		}
		if (hasDueFeed()) {
			tries += 1;
			if (tries > WATCH_TRIES && tries % 6 && !more) {
				return;
			}
		} else if (!more) {
			tries = 0;
			return;
		}
		more = Math.max(0, more - 1);
		const before = changes;
		let fresh;
		asking = true;
		try {
			fresh = await api.get(API + '/feeds', {});
		} catch (err) {
			return; // connection lost, session ended...: nothing asked by the person, no message
		} finally {
			asking = false;
		}
		if (changes !== before || inUse() || JSON.stringify(fresh.feeds) === JSON.stringify(data.feeds)) {
			return;
		}
		data = fresh;
		tries = 0;
		more = WATCH_AFTER_NEWS;
		// Keyboard: the same button of the same feed, drawn again.
		const active = document.activeElement;
		const row = active && active.closest('[data-feeds-rows] tr[data-fid]');
		const same = row && ['[data-feed-action="fetch"]', '[data-feed-action="entries"]', '[data-bs-toggle]', '.fp-health', 'a']
			.find(selector => active.matches(selector));
		await render();
		const el = same && $tab.find('[data-feeds-rows] tr[data-fid="' + row.getAttribute('data-fid') + '"]').find(same).get(0);
		if (el) {
			el.focus({ preventScroll: true });
		}
	}

	function replaceFeed(feed) {
		changes += 1;
		tries = 0;
		more = WATCH_AFTER_NEWS;
		const index = data.feeds.findIndex(f => String(f.fid) === String(feed.fid));
		if (index === -1) {
			data.feeds.push(feed);
		} else {
			data.feeds[index] = feed;
		}
		return render();
	}

	/* ---------- form ---------- */

	function $form() {
		return $tab.find('.fp-feed-form');
	}

	async function fillCategories(selected) {
		const none = await tx('feeds.field.cid.none');
		const options = ['<option value="0">' + escapeHtml(none) + '</option>'].concat(data.categories.map((c) => {
			const indent = '\u00A0\u00A0'.repeat(c.depth || 0);
			return '<option value="' + c.cid + '"' + (c.disabled ? ' class="text-secondary"' : '') + '>' + indent + escapeHtml(c.name) + '</option>';
		}));
		$form().find('[name="cid"]').html(options.join('')).val(String(selected || 0));
	}

	/** Registered bots (by username, as the server expects) and templates. */
	async function fillBotsAndTemplates(values) {
		const defaultBot = (data.bots || []).find(b => b.isDefault);
		const botLabel = await tx('queue.default-bot', [defaultBot ? defaultBot.username : '-']);
		const current = values.botUsername || '';
		const known = (data.bots || []).some(b => b.username === current);
		$form().find('[name="botUsername"]').html('<option value="">' + escapeHtml(botLabel) + '</option>' +
			(current && !known ? '<option value="' + escapeHtml(current) + '">' + escapeHtml(current) + '</option>' : '') +
			(data.bots || []).map(b => '<option value="' + escapeHtml(b.username) + '">' + escapeHtml(b.username) + '</option>').join(''))
			.val(current);
		const tplLabel = await tx('feeds.field.templateId.default');
		$form().find('[name="templateId"]').html('<option value="">' + escapeHtml(tplLabel) + '</option>' +
			templateOptions(t => !t.reply)).val(values.templateId || '');
		// A template of the forum serves both; the built-in ones are made for one use.
		const replyLabel = await tx('feeds.field.replyTemplateId.default');
		$form().find('[name="replyTemplateId"]').html('<option value="">' + escapeHtml(replyLabel) + '</option>' +
			templateOptions(t => t.reply || !t.builtin)).val(values.replyTemplateId || '');
	}

	function templateOptions(keep) {
		return (data.templates || []).filter(keep)
			.map(t => '<option value="' + escapeHtml(t.id) + '">' + escapeHtml(t.name) + '</option>').join('');
	}

	/** Fields that go with the chosen destination; "choose on the card" needs someone, so never automatic. */
	function applyTarget() {
		const $f = $form();
		const auto = $f.find('[name="mode"]').val() === 'auto';
		const $target = $f.find('[name="target"]');
		$target.find('[value="ask"]').prop('disabled', auto);
		if (auto && $target.val() === 'ask') {
			$target.val('category');
		}
		const target = $target.val();
		$f.find('[data-for-target]').each(function () {
			$(this).toggleClass('d-none', !$(this).attr('data-for-target').split(' ').includes(target));
		});
	}

	function clearErrors() {
		$form().find('.is-invalid').removeClass('is-invalid');
	}

	/**
	 * Marks a field as refused. A tag field: red border on its pill box, and
	 * the wrapper that precedes the message (Bootstrap shows ".is-invalid ~ .invalid-feedback").
	 */
	function markInvalid(name) {
		const $field = $form().find('[name="' + name + '"]');
		if ($field.is('input[type="hidden"]')) {
			$field.closest('[data-topic-field]').addClass('is-invalid');
			$field.closest('[data-feed-topic]').addClass('is-invalid');
			$field.closest('[data-tags]').addClass('is-invalid');
			$field.closest('[data-feed-tags]').addClass('is-invalid');
		} else {
			$field.addClass('is-invalid');
		}
	}

	async function openForm(feed) {
		const $f = $form();
		clearErrors();
		$tab.find('[data-feeds-test-result]').addClass('d-none').empty();
		const d = data.defaults || {};
		const values = feed || {
			name: '', url: '', enabled: true, intervalMin: d.intervalMin, maxEntries: 0, maxAgeDays: 0,
			mode: d.mode || 'manual', cid: 0, botUsername: '', tags: '', imageMode: 'inherit', fallbackImage: '',
			categoriesAsTags: false, templateId: '', contentMode: 'inherit', removeRules: '',
			target: 'category', targetTid: 0, replyTemplateId: '', longReply: 'inherit',
		};
		$f.find('[name="fid"]').val(feed ? feed.fid : '');
		$f.find('[data-feed-tags]').html(await common.tagsHtml(values.tags || '', 'name="tags"', 'fp-feed-tags'));
		common.initTagBox($f.find('[data-feed-tags] [data-tags]'), () => ({ cid: parseInt($f.find('[name="cid"]').val(), 10) || 0, whitelist: [] }));
		['name', 'url', 'intervalMin', 'maxEntries', 'maxAgeDays', 'removeRules', 'fallbackImage'].forEach((key) => {
			$f.find('[name="' + key + '"]').val(values[key] === undefined || values[key] === null ? '' : values[key]);
		});
		$f.find('[name="enabled"]').prop('checked', !!values.enabled);
		$f.find('[name="categoriesAsTags"]').prop('checked', !!values.categoriesAsTags);
		await fillBotsAndTemplates(values);
		$f.find('[name="mode"]').val(values.mode || 'manual');
		$f.find('[name="target"]').val(values.target || 'category');
		$f.find('[name="longReply"]').val(values.longReply || 'inherit');
		rememberTopics([values]);
		$f.find('[data-feed-topic]').html(await Topics.fieldHtml(values.targetTid, 'name="targetTid"'));
		applyTarget();
		$f.find('[name="imageMode"]').val(values.imageMode || 'inherit');
		$f.find('[name="contentMode"]').val(values.contentMode || 'inherit');
		await fillCategories(values.cid);
		$f.find('[data-help="maxEntries"]').text(await tx('feeds.field.maxEntries.help', [d.maxEntries]));
		$f.find('[data-help="maxAgeDays"]').text(await tx('feeds.field.maxAgeDays.help', [d.maxAgeDays]));
		$tab.find('[data-feeds-form-title]').text(await tx(feed ? 'feeds.form-edit' : 'feeds.form-new'));
		const $card = $tab.find('[data-feeds-form-card]').removeClass('d-none');
		$card.get(0).scrollIntoView({ behavior: 'smooth', block: 'start' });
		$f.find('[name="name"]').get(0).focus({ preventScroll: true }); // the title and its buttons stay in view
	}

	function closeForm() {
		$tab.find('[data-feeds-form-card]').addClass('d-none');
		$tab.find('[data-feeds-test-result]').addClass('d-none').empty();
	}

	function collectForm() {
		const $f = $form();
		const values = {};
		let valid = true;
		clearErrors();
		['name', 'url', 'intervalMin', 'maxEntries', 'maxAgeDays', 'removeRules', 'fallbackImage'].forEach((key) => {
			const el = $f.find('[name="' + key + '"]').get(0);
			values[key] = String(el.value || '').trim();
			if (!el.checkValidity()) {
				$(el).addClass('is-invalid');
				valid = false;
			}
		});
		values.enabled = $f.find('[name="enabled"]').is(':checked');
		values.mode = $f.find('[name="mode"]').val();
		values.cid = $f.find('[name="cid"]').val() || '0';
		values.botUsername = String($f.find('[name="botUsername"]').val() || '').trim();
		values.tags = String($f.find('[name="tags"]').val() || '').trim();
		values.categoriesAsTags = $f.find('[name="categoriesAsTags"]').is(':checked');
		values.target = $f.find('[name="target"]').val() || 'category';
		values.targetTid = $f.find('[name="targetTid"]').val() || '0';
		values.replyTemplateId = $f.find('[name="replyTemplateId"]').val() || '';
		values.longReply = $f.find('[name="longReply"]').val() || 'inherit';
		values.templateId = $f.find('[name="templateId"]').val() || '';
		values.contentMode = $f.find('[name="contentMode"]').val() || 'inherit';
		values.imageMode = $f.find('[name="imageMode"]').val();
		return { values: values, valid: valid, fid: $f.find('[name="fid"]').val() };
	}

	async function markServerErrors(err) {
		const keys = common.fieldsFromError(err, FIELDS.concat(Object.keys(FIELD_ALIASES)));
		if (!keys.length) {
			return false;
		}
		for (const key of keys) {
			const field = FIELD_ALIASES[key] || key;
			markInvalid(field);
			if (field === 'botUsername') {
				// eslint-disable-next-line no-await-in-loop
				$form().find('[data-error-for="botUsername"]').text(await tx('feeds.field-error.' + key));
			}
		}
		alerts.error(await tx('feeds.form-invalid'));
		return true;
	}

	async function saveForm() {
		const { values, valid, fid } = collectForm();
		if (!valid) {
			alerts.error(await tx('feeds.form-invalid'));
			return;
		}
		try {
			const feed = fid ?
				await api.put(API + '/feeds/' + encodeURIComponent(fid), values) :
				await api.post(API + '/feeds', values);
			closeForm();
			await replaceFeed(feed);
			alerts.success(await tx(fid ? 'feeds.saved' : 'feeds.created'));
		} catch (err) {
			if (!(await markServerErrors(err))) {
				errorAlert(err);
			}
		}
	}

	/* ---------- test ---------- */

	async function renderTest(result) {
		const $box = $tab.find('[data-feeds-test-result]').removeClass('d-none');
		if (!result.ok) {
			let html = '<div class="alert alert-warning text-sm mb-0"><strong>' + escapeHtml(await common.text('feeds.test-failed')) + '</strong> ' +
				escapeHtml(await common.text('fetch-error.' + result.code)) +
				(result.detail ? ' <span class="text-secondary">(' + escapeHtml(result.detail) + ')</span>' : '');
			if (result.suggestions && result.suggestions.length) {
				const useLabel = await tx('feeds.test-use');
				html += '<div class="mt-2">' + escapeHtml(await common.text('feeds.test-suggestions')) + '</div><ul class="mb-0 mt-1">' +
					result.suggestions.map(url => '<li class="text-break">' + escapeHtml(url) +
						' <button class="btn btn-link btn-sm p-0 ms-1 align-baseline" type="button" data-feeds-use-url="' + escapeHtml(url) + '">' + escapeHtml(useLabel) + '</button></li>').join('') +
					'</ul>';
			}
			$box.html(html + '</div>');
			return;
		}
		const summary = await tx('feeds.test-ok', [
			// The translator escapes its arguments: raw text here, escaped once.
			result.title || result.finalUrl, result.entries, result.kept, result.tooOld, result.withImage,
			result.durationMs, Math.max(1, Math.round(result.bytes / 1024)),
		]);
		let html = '<div class="alert alert-success text-sm mb-2">' + summary;
		if (result.finalUrl && result.finalUrl !== $form().find('[name="url"]').val().trim()) {
			html += '<div class="text-xs mt-1 text-break">' + (await tx('feeds.test-redirect', [result.finalUrl])) + '</div>';
		}
		if (result.pages > 1) {
			html += '<div class="text-xs mt-1">' + (await tx('feeds.test-pages', [result.pages])) + '</div>';
		}
		if (result.limitedTo) {
			html += '<div class="text-xs mt-1">' + escapeHtml(await common.text('feeds.test-limited', [common.formatDay(result.limitedTo)])) + '</div>';
		}
		if (result.refused) {
			html += '<div class="text-xs mt-1">' + (await tx('feeds.refused', [result.refused])) + '</div>';
		}
		html += '<div class="text-xs text-secondary mt-1">' + escapeHtml(await common.text('feeds.test-nothing-written')) + '</div></div>';
		html += '<div class="text-sm fw-semibold mb-1">' + escapeHtml(await common.text('feeds.test-preview')) + '</div>';
		html += result.preview.length ? await entriesList(result.preview) : '<p class="text-sm text-secondary">' + escapeHtml(await common.text('feeds.test-no-entry')) + '</p>';
		$box.html(html);
		if (!$form().find('[name="name"]').val().trim() && result.title) {
			$form().find('[name="name"]').val(result.title.slice(0, 100));
		}
	}

	async function runTest() {
		const $f = $form();
		const url = String($f.find('[name="url"]').val() || '').trim();
		const $box = $tab.find('[data-feeds-test-result]').removeClass('d-none');
		if (!url) {
			$f.find('[name="url"]').addClass('is-invalid');
			$box.addClass('d-none');
			return;
		}
		$f.find('[name="url"]').removeClass('is-invalid');
		$box.html('<div class="text-sm text-secondary"><i class="fa fa-spinner fa-spin"></i> ' + escapeHtml(await common.text('feeds.test-running')) + '</div>');
		const $btn = $f.find('[data-feeds-action="test"]').prop('disabled', true);
		try {
			const result = await api.post(API + '/feeds/test', {
				url: url,
				maxEntries: $f.find('[name="maxEntries"]').val(),
				maxAgeDays: $f.find('[name="maxAgeDays"]').val(),
				mode: $f.find('[name="mode"]').val(),
			});
			await renderTest(result);
		} catch (err) {
			$box.addClass('d-none');
			errorAlert(err);
		} finally {
			$btn.prop('disabled', false);
		}
	}

	/** Article list used by the test preview and the "in memory" dialog. */
	async function entriesList(entries) {
		const imageLabel = await tx('feeds.test-image');
		return '<ul class="list-group list-group-flush fp-entries">' + entries.map((e) => {
			const meta = [common.formatDate(e.date), e.author].filter(Boolean).map(escapeHtml).join(' · ');
			return '<li class="list-group-item px-0">' +
				'<div class="fw-semibold text-sm">' + link(e.link, e.title || e.link) + '</div>' +
				'<div class="text-xs text-secondary">' + meta +
				(e.image ? ' · ' + link(e.image, imageLabel) : '') + '</div>' +
				(e.excerpt ? '<div class="text-xs mt-1 fp-excerpt">' + escapeHtml(common.readable(e.excerpt)) + '</div>' : '') +
				'</li>';
		}).join('') + '</ul>';
	}

	/* ---------- row actions ---------- */

	async function fetchNow(fid, $btn) {
		const feed = byFid(fid);
		$btn.prop('disabled', true);
		try {
			const { result, feed: updated } = await api.post(API + '/feeds/' + fid + '/fetch', {});
			await replaceFeed(updated);
			const name = feed ? feed.name : '#' + fid;
			if (result.status === 'ok') {
				// The number in memory is told once the older pages are read: it still grows before.
				alerts.success(await tx(result.olderPending ? 'feeds.fetch-older' : 'feeds.fetch-ok', [name, result.received, result.inMemory]));
			} else if (result.status === 'not-modified') {
				alerts.success(await tx('feeds.fetch-not-modified', [name]));
			} else {
				const reason = await tx('fetch-error.' + result.code);
				alerts.error((await tx('feeds.fetch-error', [name])) + ' ' + reason +
					(result.dead ? ' ' + (await tx('feeds.fetch-dead')) : ''));
			}
		} catch (err) {
			errorAlert(err);
		} finally {
			$btn.prop('disabled', false);
		}
	}

	/** "Revoir les articles retirés" (Manager): confirmation, then forget and full download. */
	async function reviewRemoved(fid, $btn) {
		const feed = byFid(fid);
		const name = feed ? feed.name : '#' + fid;
		const [title, message] = await Promise.all([
			tx('feeds.review-title'),
			tx(feed && feed.mode === 'auto' ? 'feeds.review-message-auto' : 'feeds.review-message', [name]),
		]);
		bootbox.confirm({
			title: escapeHtml(title),
			message: message,
			callback: async function (confirmed) {
				if (!confirmed) {
					return;
				}
				$btn.prop('disabled', true);
				try {
					const { forgotten, result, feed: updated } = await api.post(API + '/feeds/' + fid + '/review', {});
					await replaceFeed(updated);
					const back = result.status === 'ok' ? (feed && feed.mode === 'auto' ? result.scheduled : result.added) : 0;
					alerts.success(await tx('feeds.review-done', [name, forgotten, back]));
					if (result.status === 'error') {
						alerts.error((await tx('feeds.fetch-error', [name])) + ' ' + (await tx('fetch-error.' + result.code)));
					}
				} catch (err) {
					errorAlert(err);
				} finally {
					$btn.prop('disabled', false);
				}
			},
		});
	}

	async function showEntries(fid) {
		const feed = byFid(fid);
		try {
			const { entries } = await api.get(API + '/feeds/' + fid + '/entries', {});
			const body = '<p class="text-sm text-secondary">' + escapeHtml(await common.text('feeds.entries-note')) + '</p>' +
				(entries.length ? await entriesList(entries) : '<p class="text-sm">' + escapeHtml(await common.text('feeds.entries-empty')) + '</p>');
			bootbox.dialog({
				// Translated strings are already HTML safe: the translator escapes their arguments.
				title: await tx('feeds.entries-title', [feed ? feed.name : '#' + fid]),
				message: body,
				size: 'large',
				onEscape: true,
				backdrop: true,
			});
		} catch (err) {
			errorAlert(err);
		}
	}

	async function duplicateFeed(fid) {
		const feed = byFid(fid);
		try {
			const name = feed ? (feed.name + ' ' + (await tx('feeds.copy-suffix'))).slice(0, 100) : undefined;
			const copy = await api.post(API + '/feeds/' + fid + '/duplicate', { name: name });
			await replaceFeed(copy);
			alerts.success(await tx('feeds.duplicated'));
		} catch (err) {
			errorAlert(err);
		}
	}

	async function setEnabled(fid, enabled) {
		try {
			const feed = await api.post(API + '/feeds/' + fid + '/' + (enabled ? 'enable' : 'disable'), {});
			await replaceFeed(feed);
			alerts.success(await tx(enabled ? 'feeds.enabled' : 'feeds.disabled'));
		} catch (err) {
			errorAlert(err);
		}
	}

	async function deleteFeed(fid) {
		const feed = byFid(fid);
		const [title, message] = await Promise.all([
			tx('feeds.delete-title'),
			tx('feeds.delete-message', [feed ? feed.name : '#' + fid]),
		]);
		bootbox.confirm({
			title: escapeHtml(title),
			message: message,
			callback: async function (confirmed) {
				if (!confirmed) {
					return;
				}
				try {
					await api.del(API + '/feeds/' + fid, {});
					changes += 1;
					data.feeds = data.feeds.filter(f => String(f.fid) !== String(fid));
					await render();
					alerts.success(await tx('feeds.deleted'));
				} catch (err) {
					errorAlert(err);
				}
			},
		});
	}

	/* ---------- OPML ---------- */

	async function exportOpml() {
		try {
			const result = await api.get(API + '/feeds/opml/export', {});
			const blob = new Blob([result.opml], { type: 'text/x-opml;charset=utf-8' });
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = result.filename;
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch (err) {
			errorAlert(err);
		}
	}

	/** Text of the file, in the encoding it announces (old readers do not all write UTF-8). */
	async function opmlText(file) {
		const bytes = await file.arrayBuffer();
		const head = new TextDecoder('latin1').decode(bytes.slice(0, 200));
		const announced = /^\s*<\?xml[^>]*\sencoding=["']([\w.:-]+)["']/i.exec(head);
		try {
			return new TextDecoder(announced ? announced[1] : 'utf-8').decode(bytes);
		} catch (err) {
			return new TextDecoder('utf-8').decode(bytes); // unknown encoding
		}
	}

	function parseXml(text) {
		const doc = new DOMParser().parseFromString(text, 'application/xml');
		return doc.getElementsByTagName('parsererror').length ? null : doc;
	}

	/** "feed://site/rss" and "feed:https://site/rss", written by some readers. */
	function plainAddress(url) {
		return url.replace(/^feed:(?:\/\/)?(?=https?:)/i, '').replace(/^feed:\/\//i, 'http://');
	}

	/** Reads outlines with an xmlUrl, nested or not, without executing anything. */
	function readOpml(text) {
		// Many readers forget to write "&" as "&amp;" in the addresses: second try with that repaired.
		const doc = parseXml(text) || parseXml(text.replace(/&(?!(?:#\d+|#x[\da-f]+|amp|lt|gt|quot|apos);)/gi, '&amp;'));
		if (!doc) {
			return null;
		}
		const seen = new Set();
		const entries = [];
		Array.from(doc.getElementsByTagName('outline')).forEach((node) => {
			const url = plainAddress((node.getAttribute('xmlUrl') || node.getAttribute('xmlurl') || '').trim());
			if (!url || seen.has(url) || entries.length >= 1000) {
				return;
			}
			seen.add(url);
			entries.push({ name: (node.getAttribute('title') || node.getAttribute('text') || '').trim().slice(0, 100), url: url.slice(0, 2048) });
		});
		return entries;
	}

	async function onOpmlFile(file) {
		if (!file) {
			return;
		}
		if (file.size > OPML_MAX_BYTES) {
			alerts.error(await tx('feeds.opml-too-big'));
			return;
		}
		const entries = readOpml(await opmlText(file));
		if (!entries) {
			alerts.error(await tx('feeds.opml-read-error'));
			return;
		}
		if (!entries.length) {
			alerts.error(await tx('feeds.opml-empty'));
			return;
		}
		try {
			opmlEntries = [];
			let remaining = 0;
			for (let i = 0; i < entries.length; i += OPML_BATCH) {
				// eslint-disable-next-line no-await-in-loop
				const result = await api.post(API + '/feeds/opml/check', { entries: entries.slice(i, i + OPML_BATCH) });
				opmlEntries = opmlEntries.concat(result.entries);
				remaining = result.remaining;
			}
			await renderOpml(remaining);
		} catch (err) {
			errorAlert(err);
		}
	}

	async function renderOpml(remaining) {
		const count = status => opmlEntries.filter(e => e.status === status).length;
		$tab.find('[data-feeds-opml-summary]').text(await tx('feeds.opml-summary', [
			opmlEntries.length, count('new'), count('duplicate'), count('invalid'), remaining,
		]));
		const labels = {
			new: await tx('feeds.opml-status.new'),
			duplicate: await tx('feeds.opml-status.duplicate'),
			invalid: await tx('feeds.opml-status.invalid'),
		};
		const badge = { new: 'success', duplicate: 'secondary', invalid: 'danger' };
		$tab.find('[data-feeds-opml-rows]').html(opmlEntries.map((e, i) => (
			'<tr class="text-sm">' +
			'<td><input class="form-check-input" type="checkbox" data-opml-index="' + i + '"' +
			(e.status === 'new' ? ' checked' : ' disabled') + '></td>' +
			'<td><div class="fw-semibold">' + escapeHtml(e.name) + '</div><div class="text-xs text-break text-secondary">' + escapeHtml(e.url) + '</div></td>' +
			'<td><span class="badge text-bg-' + badge[e.status] + '">' + escapeHtml(labels[e.status]) + '</span></td>' +
			'</tr>'
		)).join(''));
		$tab.find('[data-feeds-opml-card]').removeClass('d-none').get(0).scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	async function importOpml() {
		const chosen = $tab.find('[data-opml-index]:checked').map(function () {
			const e = opmlEntries[parseInt($(this).attr('data-opml-index'), 10)];
			return { name: e.name, url: e.url };
		}).get();
		if (!chosen.length) {
			alerts.error(await tx('feeds.opml-none'));
			return;
		}
		const $button = $tab.find('[data-feeds-action="opml-import"]').prop('disabled', true); // a double click imports once
		let created = 0;
		let skipped = 0;
		let limitReached = false;
		try {
			for (let i = 0; i < chosen.length && !limitReached; i += OPML_BATCH) {
				// eslint-disable-next-line no-await-in-loop
				const result = await api.post(API + '/feeds/opml/import', { entries: chosen.slice(i, i + OPML_BATCH) });
				created += result.created;
				skipped += result.skipped;
				limitReached = result.limitReached;
			}
		} catch (err) {
			errorAlert(err);
		}
		$button.prop('disabled', false);
		$tab.find('[data-feeds-opml-card]').addClass('d-none');
		opmlEntries = [];
		alerts.success(await tx('feeds.opml-done', [created, skipped]));
		if (limitReached) {
			alerts.error(await tx('feeds.opml-limit'));
		}
		Feeds.load();
	}

	/* ---------- init ---------- */

	Feeds.init = function ($root) {
		$tab = $root.find('#fp-feeds');
		if (!$tab.length) {
			return;
		}
		common.bindTags($tab);
		common.preloadTags();
		$tab.on('keydown', '[data-fp-tip]', (e) => {
			if (e.key === 'Escape') {
				tips.forEach(tip => tip.hide());
			}
		});
		// Relative dates ("Il y a 3 min") follow the clock. The timer stops by
		// itself once the page has been left (ajaxify replaces the DOM).
		clearInterval(timesTimer);
		pressed = false;
		dragging = false;
		$tab.on('pointerdown', '[data-feeds-rows]', () => {
			pressed = true;
		});
		// Released anywhere, or taken over by a move of the list.
		$(window).off('.fpFeeds').on('pointerup.fpFeeds pointercancel.fpFeeds dragend.fpFeeds blur.fpFeeds', () => {
			pressed = false;
		});
		timesTimer = setInterval(() => {
			if (!$tab || !document.body.contains($tab.get(0))) {
				clearInterval(timesTimer);
				timesTimer = null;
				return;
			}
			if ($tab.hasClass('active') && !document.hidden) {
				ticks += 1;
				if (ticks % (TIMES_REFRESH_MS / WATCH_MS) === 0) {
					refreshTimes();
				}
				watch();
			}
		}, WATCH_MS);
		$tab.on('click', '[data-feeds-action]', function () {
			switch ($(this).attr('data-feeds-action')) {
				case 'new': openForm(null); break;
				case 'cancel': closeForm(); break;
				case 'save': saveForm(); break;
				case 'test': runTest(); break;
				case 'opml-export': exportOpml(); break;
				case 'opml-import': importOpml(); break;
				case 'opml-cancel':
					$tab.find('[data-feeds-opml-card]').addClass('d-none');
					opmlEntries = [];
					break;
			}
		});
		$tab.on('change', '.fp-feed-form [name="mode"], .fp-feed-form [name="target"]', applyTarget);
		$tab.on('change', '.fp-feed-form [name="targetTid"]', () => $form().find('[data-feed-topic]').removeClass('is-invalid'));
		// The topics proposed are the ones where the bot of the feed (or the default one) can reply.
		Topics.bind($tab, () => {
			const name = $form().find('[name="botUsername"]').val();
			const bot = (data.bots || []).find(b => b.username === name);
			return bot ? bot.uid : 0;
		});
		$tab.on('click', '[data-feeds-use-url]', function () {
			$form().find('[name="url"]').val($(this).attr('data-feeds-use-url'));
			runTest();
		});
		$tab.on('click', '[data-feed-action]', async function () {
			const $btn = $(this);
			const fid = $btn.attr('data-fid');
			switch ($btn.attr('data-feed-action')) {
				case 'fetch': fetchNow(fid, $btn); break;
				case 'review': reviewRemoved(fid, $btn); break;
				case 'edit': {
					try {
						openForm(await api.get(API + '/feeds/' + fid, {}));
					} catch (err) {
						errorAlert(err);
					}
					break;
				}
				case 'entries': showEntries(fid); break;
				case 'duplicate': duplicateFeed(fid); break;
				case 'enable': setEnabled(fid, true); break;
				case 'disable': setEnabled(fid, false); break;
				case 'delete': deleteFeed(fid); break;
			}
		});
		$tab.on('change', '[data-feeds-opml-file]', function () {
			const file = this.files && this.files[0];
			this.value = '';
			onOpmlFile(file);
		});
	};

	return Feeds;
});
