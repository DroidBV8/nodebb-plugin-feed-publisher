'use strict';

/*
 * public/queue.js
 * Rôle : onglet File d'attente. Statuts avec compteurs (dont « Ignorés »),
 * filtres (recherche, flux, catégorie, plage de dates, tri), cartes
 * d'articles (catégorie, bot, tags en pastilles avec autocomplétion),
 * actions unitaires et en masse adaptées à chaque onglet, rattrapage,
 * « Vider l'onglet », raccourcis clavier, pagination commune.
 * - Les valeurs changées sur la carte d'un article pas encore décidé restent
 *   dans l'onglet du navigateur (sessionStorage : Actualiser, F5, autre page
 *   de l'ACP) et disparaissent à sa fermeture. Rien n'est écrit en base
 *   avant une décision.
 * - Les cartes d'articles décidés sont enregistrées à chaque changement ; un
 *   rechargement attend la fin de ces enregistrements.
 * - L'onglet « Planifiés » se rafraîchit tout seul.
 * - Un filtre changé s'applique tout de suite (texte : après une courte
 *   pause de frappe).
 * - Article sans image dans son flux : quand sa carte est à l'écran, le
 *   serveur est interrogé (une carte à la fois) et lit la page de l'article
 *   pour trouver l'adresse de l'image ; rien n'est copié sur le forum.
 * - Un rechargement automatique ne redessine jamais une carte pendant un clic,
 *   ni une liste qui n'a pas changé.
 * - Où publier (0.5.3) : chaque carte propose un nouveau sujet (catégorie,
 *   tags) ou un sujet existant (topics.js), avec l'article complet ou
 *   l'extrait. Une réponse trop longue pour un message est annoncée sur la
 *   carte (le serveur mesure les cartes à l'écran, une à la fois) et une
 *   question est posée avant toute décision.
 * - La fenêtre « Éditer » montre et règle l'hébergement de l'image ; sa barre
 *   de boutons Markdown est dans markdown.js.
 * Ne fait pas : aucune décision côté navigateur, le serveur revérifie tout.
 * Attention : tout texte venu d'un flux ou du serveur est échappé ; les
 * liens externes s'ouvrent en noopener noreferrer ; les vignettes sont
 * chargées sans en-tête Referer.
 */

define('admin/plugins/feed-publisher/queue', [
	'api', 'alerts', 'bootbox', 'autocomplete', 'admin/plugins/feed-publisher/common', 'admin/plugins/feed-publisher/topics',
	'admin/plugins/feed-publisher/markdown', 'admin/plugins/feed-publisher/bar',
], function (api, alerts, bootbox, autocomplete, common, Topics, Markdown, Bar) {
	const Queue = {};
	const { escapeHtml, errorAlert, API } = common;
	// Plain text: every string below is escaped where it goes into HTML.
	const tx = common.text;
	/** Statuses whose cards can be edited ("queued" = put back in "Nouveaux"). */
	const EDITABLE = ['new', 'queued', 'held', 'scheduled', 'failed'];
	/** States of a remote image that hosting it would not change. */
	const NOT_HOSTABLE = ['not-found', 'too-small', 'too-large', 'not-image'];
	const CLEARABLE = ['published', 'failed', 'ignored'];
	const CATCHUP_MAX_PAGES = 5;
	const AUTO_REFRESH_MS = 30 * 1000;
	const SOON_REFRESH_MS = 10 * 1000;
	/** Channel shared with forum.js (same site, never leaves the browser). */
	const CHANNEL = 'feed-publisher';
	const CHANGED_DELAY_MS = 1500;
	/** Pause after the last key (or date change) before a filter applies. */
	const FILTER_DELAY_MS = 500;
	/** Shorter absences (a quick look elsewhere) do not reload. */
	const HIDDEN_MIN_MS = 1000;
	const MAX_EDITS = 2000;
	/** Quiet time before the messages of the text being written are counted. */
	const LENGTH_DELAY_MS = 700;
	const EDITS_STORAGE = 'feed-publisher:card-edits';

	let $tab;
	let options = null;
	let current = { status: 'new', page: 1 };
	let data = { items: [], total: 0, page: 1, pageCount: 1 };
	let selected = new Set();
	let selectFilter = false;
	let focusIndex = -1;
	let refreshTimer = null;
	let loadSeq = 0;
	let changedTimer = null;
	let filterTimer = null;
	/** Page images already asked for by this page: key -> address ('' when there is none). */
	const pageImages = new Map();
	/** Cards on screen whose image is still to be asked for (keys, in order). */
	let imageQueue = [];
	let imageObserver = null;
	let imageBusy = false;
	/** Messages needed by the articles already measured: lengthKey() -> { parts, used, limitTooLow }. */
	const lengths = new Map();
	/** Cards on screen whose article is still to be measured (keys, in order). */
	let lengthQueue = [];
	let lengthObserver = null;
	let lengthBusy = false;
	/** Messages from the forum tabs ("a topic was posted"), shared by every ACP page load. */
	let channel = null;
	let hiddenAt = 0;
	/** What the shown list came from (see signatureOf). */
	let shownSignature = '';
	/** A mouse button or a finger is down: the page must not move under it. */
	let pointerDown = false;
	/**
	 * Card values changed in this page for articles not decided yet:
	 * key -> { target?, targetTid?, textChoice?, cid?, botUid?, tags?, imageChoice? }.
	 * Module scope: kept while the browser page lives, across list reloads and ACP navigation.
	 */
	const edits = new Map();
	/** Saves of stored cards still running (a reload waits for them). */
	const saving = new Set();

	const isMemory = key => /^m-/.test(String(key || ''));

	/**
	 * Decided meanwhile (another tab, another person, another process). The
	 * forum's API sends its messages already translated: compared with the
	 * same message translated here (or the raw key, untranslated).
	 */
	async function isAlreadyDecided(err) {
		const message = String((err && err.message) || err || '').trim();
		return /error\.already-decided/.test(message) || message === (await tx('error.already-decided')).trim();
	}

	/** An action failed: the message, and a fresh list when the card was out of date. */
	async function actionFailed(err, key) {
		errorAlert(err);
		if (await isAlreadyDecided(err)) {
			forgetEdit(key);
			selected.delete(key);
			Queue.load({ quiet: true });
			return true;
		}
		return false;
	}

	/**
	 * "A similar topic already exists": publish anyway? onYes runs inside the
	 * click on the button (so that a new tab may open there).
	 */
	async function confirmDuplicate(duplicate, onYes) {
		const reason = await tx('duplicate.reason.' + (duplicate.reason === 'title' ? 'title' : 'link'));
		// Already published as a reply, or only cited by a member's topic: said as such.
		const own = ['reply', 'cited'].includes(duplicate.reason);
		// A topic of a category this person cannot read: no title, link or category.
		const found = duplicate.hidden ?
			'<p>' + escapeHtml(await common.text('duplicate.found-hidden', [reason])) + '</p>' :
			'<p>' + escapeHtml(await (own ? common.text('duplicate.found-' + duplicate.reason, [duplicate.category || '']) :
				common.text('duplicate.found', [reason, duplicate.category || '']))) + '</p>' +
				'<p class="fw-semibold">' + link(duplicate.url, duplicate.title) + '</p>';
		const message = found +
			'<p class="text-sm text-secondary mb-0">' + escapeHtml(await common.text('duplicate.question')) + '</p>';
		const labels = { title: await tx('duplicate.title'), yes: await tx('duplicate.publish-anyway'), no: await tx('feeds.form-cancel') };
		return new Promise((resolve) => {
			bootbox.confirm({
				title: escapeHtml(labels.title),
				message: message,
				buttons: {
					confirm: { label: escapeHtml(labels.yes), className: 'btn-warning' },
					cancel: { label: escapeHtml(labels.no), className: 'btn-light' },
				},
				callback: (ok) => {
					if (ok && onYes) {
						onYes();
					}
					resolve(!!ok);
				},
			});
		});
	}

	/**
	 * "The image will not show": go on without it, or host it on the forum
	 * when that solves the problem? Nothing was decided. Gives the choice
	 * ('none', 'host', 'remote') or '' when the person cancelled. onChoice(choice) runs
	 * inside the click on the button (the composer opens a tab there).
	 */
	async function askImageChoice(problem, onChoice) {
		// Hosting stopped because of the disk: the image may still show from its own site.
		const questionKey = problem.canHost ? 'image.dialog-question-host' :
			(problem.canRemote ? 'image.dialog-question-remote' : 'image.dialog-question');
		const [title, state, question, yes, host, remote, no] = await Promise.all([
			common.text('image.dialog-title'),
			common.text('image.state.' + problem.state),
			common.text(questionKey),
			common.text('image.dialog-yes'),
			common.text('image.host'),
			common.text('image.dialog-remote'),
			common.text('feeds.form-cancel'),
		]);
		const message = '<p>' + escapeHtml(await common.text(/^disk-/.test(problem.state) ? 'image.dialog-text-host' : 'image.dialog-text', [state])) + '</p>' +
			'<p class="text-xs text-break">' + link(problem.url, problem.url) + '</p>' +
			'<p class="text-sm text-secondary mb-0">' + escapeHtml(question) + '</p>';
		return new Promise((resolve) => {
			const choose = choice => () => {
				if (choice && onChoice) {
					onChoice(choice);
				}
				resolve(choice);
			};
			const buttons = {
				cancel: { label: escapeHtml(no), className: 'btn-light', callback: choose('') },
				none: { label: escapeHtml(yes), className: 'btn-warning', callback: choose('none') },
			};
			if (problem.canHost) {
				buttons.host = { label: escapeHtml(host), className: 'btn-primary', callback: choose('host') };
			}
			if (problem.canRemote) {
				buttons.remote = { label: escapeHtml(remote), className: 'btn-primary', callback: choose('remote') };
			}
			bootbox.dialog({ title: escapeHtml(title), message: message, buttons: buttons, onEscape: choose('') });
		});
	}

	/** A text whose %1 is a title: put in place here, the translator would drop its commas and brackets. */
	async function textWithTitle(key, title, args) {
		return (await common.text(key, ['FPTITLE'].concat(args || []))).replace('FPTITLE', () => title);
	}

	/**
	 * "Too long for one message": the excerpt, or several replies in a row?
	 * Nothing was decided. Gives 'excerpt', 'parts' or '' (cancelled). A text
	 * written by hand is never replaced by the excerpt: that button is not there.
	 */
	async function askLongChoice(problem) {
		const [title, text, note, excerpt, parts, no] = await Promise.all([
			common.text('long.dialog-title'),
			textWithTitle('long.dialog-text', problem.title, [problem.parts]),
			common.text(problem.canExcerpt ? 'long.dialog-note' : 'long.dialog-note-custom'),
			common.text('long.dialog-excerpt'),
			common.text('long.dialog-parts', [problem.parts]),
			common.text('feeds.form-cancel'),
		]);
		return new Promise((resolve) => {
			const buttons = {};
			if (problem.canExcerpt) {
				buttons.excerpt = { label: escapeHtml(excerpt), className: 'btn-primary', callback: () => resolve('excerpt') };
			}
			buttons.parts = { label: escapeHtml(parts), className: problem.canExcerpt ? 'btn-light' : 'btn-primary', callback: () => resolve('parts') };
			buttons.cancel = { label: escapeHtml(no), className: 'btn-light', callback: () => resolve('') };
			bootbox.dialog({
				title: escapeHtml(title),
				message: '<p>' + escapeHtml(text) + '</p><p class="text-sm text-secondary mb-0">' + escapeHtml(note) + '</p>',
				buttons: buttons,
				onEscape: () => resolve(''),
			});
		});
	}

	/**
	 * Sends a decision; asks first when the image will not show, when a
	 * similar topic exists or when a reply is too long for one message, then
	 * sends it again with the answers. Null when the person cancelled
	 * (nothing decided).
	 */
	async function decide(url, body) {
		let sent = body;
		let result = await api.post(url, sent);
		if (result && result.imageProblem) {
			const choice = await askImageChoice(result.imageProblem);
			if (!choice) {
				return null;
			}
			sent = { ...sent, imageChoice: choice };
			result = await api.post(url, sent);
			if (result && result.imageProblem) {
				// "Héberger" chosen, and the quota was reached meanwhile: asked again.
				return decide(url, sent);
			}
		}
		if (result && result.duplicate) {
			if (!(await confirmDuplicate(result.duplicate))) {
				return null;
			}
			sent = { ...sent, allowDuplicate: '1' };
			result = await api.post(url, sent);
		}
		if (result && result.tooLong) {
			const choice = await askLongChoice(result.tooLong);
			if (!choice) {
				return null;
			}
			result = await api.post(url, { ...sent, longChoice: choice });
		}
		return result;
	}

	/** "Héberger l'image" chosen on an article not decided yet (kept by this page). */
	function hostAsked(item) {
		return isMemory(item.key) && (edits.get(item.key) || {}).imageChoice === 'host';
	}

	async function hostedBadge() {
		if (data.hostingProblem) {
			return '<span class="badge text-bg-warning" data-image-hosted="stopped"><i class="fa fa-server"></i> ' +
				escapeHtml(await common.text('image.will-not-host', [await common.text('image.state.' + data.hostingProblem)])) + '</span>';
		}
		return '<span class="badge text-bg-info" data-image-hosted><i class="fa fa-server"></i> ' + escapeHtml(await common.text('image.will-host')) + '</span>';
	}

	/** Image line of a card: what this process knows of the image, and what can be done. */
	async function imageLine(item) {
		if (EDITABLE.includes(item.status) && !item.image && item.imageWanted) {
			return '<div class="text-xs mt-1 text-secondary"><i class="fa fa-image"></i> ' + escapeHtml(await common.text('image.searching')) +
				(hostAsked(item) ? ' ' + await hostedBadge() : '') + '</div>';
		}
		if (!EDITABLE.includes(item.status) || !item.image) {
			return '';
		}
		const small = async (action, icon, key) => '<button class="btn btn-link btn-sm p-0 text-xs align-baseline" type="button" data-item-action="' + action + '">' +
			'<i class="fa ' + icon + '"></i> ' + escapeHtml(await common.text(key)) + '</button>';
		if (item.imageChoice === 'none') {
			return '<div class="text-xs mt-1"><span class="badge text-bg-light border">' + escapeHtml(await common.text('image.chosen-none')) + '</span> ' +
				(isMemory(item.key) ? '' : await small('image-restore', 'fa-image', 'image.restore')) + '</div>';
		}
		if (item.imageMode === 'none') {
			return '<div class="text-xs mt-1 text-secondary"><i class="fa fa-image"></i> ' + escapeHtml(await common.text('image.mode-none')) + '</div>';
		}
		// "Héberger l'image" on an undecided card: kept by the page (edits) until a decision.
		const asked = hostAsked(item);
		const chosen = asked || item.imageChoice === 'host';
		const hosted = chosen || item.imageMode === 'hosted';
		const check = asked ? item.imageCheckHosted : item.imageCheck;
		const state = check ? check.state : '';
		const cls = !state ? 'text-bg-light border' : (state === 'ok' ? 'text-bg-success' : 'text-bg-warning');
		const size = state && check.width ? ' (' + check.width + ' x ' + check.height + ')' : '';
		const badge = '<span class="badge ' + cls + '" data-image-state="' + escapeHtml(state || 'unknown') + '">' +
			escapeHtml(await common.text(state ? 'image.state.' + state : 'image.unchecked')) + escapeHtml(size) + '</span>';
		const parts = [badge];
		if (hosted) {
			parts.push(await hostedBadge());
		}
		parts.push(await small('image-check', 'fa-rotate', 'image.check'));
		if (chosen) {
			parts.push(await small('image-unhost', 'fa-xmark', 'image.unhost'));
		} else if (!hosted && !NOT_HOSTABLE.includes(state)) {
			if (data.hostingProblem) {
				// Greyed, with the reason: the server cannot host anything now.
				const reason = escapeHtml(await common.text('image.state.' + data.hostingProblem));
				parts.push('<span class="text-secondary opacity-75" data-host-stopped><i class="fa fa-server"></i> ' +
					escapeHtml(await common.text('image.host')) + ' (' + reason + ')</span>');
			} else {
				parts.push(await small('image-host', 'fa-server', 'image.host'));
			}
		}
		if (state && state !== 'ok') {
			parts.push(await small('publish-noimage', 'fa-paper-plane', 'image.publish-without'));
		}
		return '<div class="text-xs mt-1 d-flex flex-wrap gap-2 align-items-center fp-image-line">' + parts.join('') + '</div>';
	}

	/** Link to an outside page (new tab, no referrer) or to a forum page (relative path). */
	function link(url, text) {
		const value = String(url || '');
		if (/^https?:\/\//i.test(value)) {
			return '<a href="' + escapeHtml(value) + '" target="_blank" rel="noopener noreferrer nofollow">' + escapeHtml(text || value) + '</a>';
		}
		if (/^\/(?!\/)/.test(value)) {
			return '<a href="' + escapeHtml(value) + '" target="_blank" rel="noopener">' + escapeHtml(text || value) + '</a>';
		}
		return escapeHtml(text || '');
	}

	/** Only the card values, checked (the storage can hold anything). */
	function cleanEdit(values) {
		const out = {};
		if (values && typeof values === 'object') {
			if (['category', 'topic'].includes(values.target)) {
				out.target = values.target;
			}
			if (values.targetTid !== undefined) {
				out.targetTid = Math.max(0, parseInt(values.targetTid, 10) || 0);
			}
			if (['full', 'excerpt'].includes(values.textChoice)) {
				out.textChoice = values.textChoice;
			}
			if (values.cid !== undefined) {
				out.cid = Math.max(0, parseInt(values.cid, 10) || 0);
			}
			if (values.botUid !== undefined) {
				out.botUid = Math.max(0, parseInt(values.botUid, 10) || 0);
			}
			if (values.tags !== undefined) {
				out.tags = String(values.tags || '').slice(0, 200);
			}
			if (values.imageChoice === 'host') {
				out.imageChoice = 'host';
			}
		}
		return out;
	}

	/**
	 * The browser tab keeps the values of undecided cards (sessionStorage):
	 * they survive F5 and go when the tab is closed. Never in the database.
	 */
	function saveEdits() {
		try {
			const list = Array.from(edits.entries()).filter(([key]) => isMemory(key));
			window.sessionStorage.setItem(EDITS_STORAGE, JSON.stringify(list));
		} catch (err) {
			// storage full or disabled: the values stay in the page only
		}
	}

	function loadEdits() {
		try {
			const list = JSON.parse(window.sessionStorage.getItem(EDITS_STORAGE) || '[]');
			if (Array.isArray(list)) {
				list.slice(-MAX_EDITS).forEach((entry) => {
					if (Array.isArray(entry) && isMemory(entry[0])) {
						edits.set(String(entry[0]), cleanEdit(entry[1]));
					}
				});
			}
		} catch (err) {
			// nothing usable kept
		}
	}

	function rememberEdit(key, values) {
		edits.delete(key);
		edits.set(key, cleanEdit(values));
		while (edits.size > MAX_EDITS) {
			edits.delete(edits.keys().next().value);
		}
		saveEdits();
	}

	/** The feed now imposes its topic: a destination chosen earlier on the card goes. */
	function dropFixedEdit(item) {
		const own = edits.get(item.key);
		if (own && item.feedTarget === 'topic' && (own.target || own.targetTid)) {
			const values = { ...own };
			delete values.target;
			delete values.targetTid;
			rememberEdit(item.key, values);
		}
	}

	function forgetEdit(key) {
		if (edits.delete(key)) {
			saveEdits();
		}
	}

	/* ---------- options (feeds, categories, bots) ---------- */

	async function loadOptions() {
		options = await api.get(API + '/queue/options', {});
		const allFeeds = await tx('queue.all-feeds');
		const allCats = await tx('queue.all-categories');
		const feedOptions = '<option value="">' + escapeHtml(allFeeds) + '</option>' +
			options.feeds.map(f => '<option value="' + f.fid + '">' + escapeHtml(f.name) + '</option>').join('');
		$tab.find('[name="fid"], [name="cfid"]').each(function () {
			const value = $(this).val();
			$(this).html(feedOptions).val(value || '');
		});
		const $cid = $tab.find('[name="cid"]');
		const cidValue = $cid.val();
		$cid.html('<option value="">' + escapeHtml(allCats) + '</option>' + categoryOptions(0)).val(cidValue || '');
		$tab.find('[data-bulk-cid]').html('<option value="">' + escapeHtml(await tx('queue.bulk-category-pick')) + '</option>' + categoryOptions(0)).val('');
		$tab.find('[data-manage-only]').toggleClass('d-none', options.level === 'publish');
	}

	function categoryOf(cid) {
		return options ? options.categories.find(c => String(c.cid) === String(cid)) : null;
	}

	/** Category of the card a tag field belongs to, and its allowed tags. */
	function tagContext($box) {
		const cid = parseInt($box.closest('.fp-item, [data-editor]').find('[data-field="cid"]').val(), 10) || 0;
		const category = categoryOf(cid);
		return { cid, whitelist: category ? category.tagWhitelist : [] };
	}

	function categoryOptions(selectedCid) {
		return options.categories.map(c => '<option value="' + c.cid + '"' + (String(c.cid) === String(selectedCid) ? ' selected' : '') + '>' +
			'  '.repeat(c.depth || 0) + escapeHtml(c.name) + (c.federated ? ' ↗' : '') + '</option>').join('');
	}

	async function botOptions(selectedUid) {
		const def = options.bots.find(b => b.uid === options.defaultBot);
		const label = await tx('queue.default-bot', [def ? def.username : '-']);
		return '<option value="0">' + escapeHtml(label) + '</option>' + options.bots.map(b => (
			'<option value="' + b.uid + '"' + (String(b.uid) === String(selectedUid) ? ' selected' : '') + '>' + escapeHtml(b.username) + '</option>'
		)).join('');
	}

	/* ---------- list ---------- */

	function readFilters() {
		const $f = $tab.find('[data-queue-filters]');
		return {
			status: current.status,
			page: current.page,
			q: String($f.find('[name="q"]').val() || '').trim(),
			fid: $f.find('[name="fid"]').val() || '',
			cid: $f.find('[name="cid"]').val() || '',
			from: common.dayStart($f.find('[name="from"]').val()) || '',
			to: common.dayEnd($f.find('[name="to"]').val()) || '',
			planned: (current.status === 'scheduled' && $f.find('[name="planned"]').val()) || '',
			sort: $f.find('[name="sort"]').val() || 'desc',
		};
	}

	/** Text as HTML, with the words searched for marked. Cut first, then escaped: never inside a tag or an entity. */
	function highlight(text, terms) {
		const words = terms.filter(t => t.length > 1).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
		if (!words.length) {
			return escapeHtml(text);
		}
		return String(text || '').split(new RegExp('(' + words.join('|') + ')', 'gi'))
			.map((piece, i) => (i % 2 ? '<mark>' + escapeHtml(piece) + '</mark>' : escapeHtml(piece))).join('');
	}

	/** State of an article, in its own box: seen at once among the texts of the card. */
	function stateBox(tone, icon, html) {
		return '<div class="fp-state text-xs bg-' + tone + '-subtle border-' + tone + '-subtle text-' + tone + '-emphasis" data-state-box="' + tone + '">' +
			'<i class="fa ' + icon + '"></i><span>' + html + '</span></div>';
	}

	async function stateBoxes(item) {
		const boxes = [];
		const base = config.relative_path || '';
		if (item.status === 'scheduled' && item.scheduledAt) {
			if (item.scheduledAt <= Date.now()) {
				boxes.push(stateBox('primary', 'fa-spinner fa-spin', escapeHtml(await common.text('queue.publishing-now'))));
			} else {
				// The drip, or a date chosen by someone: only the first follows the interval of the settings.
				const drip = item.planned === 'drip';
				const text = escapeHtml(await common.text(drip ? 'queue.scheduled-drip' : 'queue.scheduled-hand', ['@date@']));
				boxes.push(stateBox('primary', drip ? 'fa-droplet' : 'fa-clock', text.replace('@date@', () => '<strong>' + escapeHtml(common.formatDate(item.scheduledAt)) + '</strong>')));
			}
		}
		if (item.status === 'published' && item.reply && item.pid) {
			boxes.push(stateBox('success', 'fa-check', link(base + '/post/' + item.pid, await tx('queue.open-reply')) +
				' ' + escapeHtml(await textWithTitle('queue.in-topic', Topics.title(item.tid) || '#' + item.tid))));
		} else if (item.status === 'published' && item.tid) {
			boxes.push(stateBox('success', 'fa-check', link(base + '/topic/' + item.tid, await tx('queue.open-topic'))));
		}
		if (item.status === 'moderation') {
			// The queue of the forum shows a person only what they may accept: no link to an empty page.
			boxes.push(stateBox('warning', 'fa-hourglass-half', item.canAccept ?
				link(base + '/post-queue', await tx('queue.in-moderation')) :
				'<span data-moderation-wait>' + escapeHtml(await common.text('queue.waits-moderator')) + '</span>'));
		}
		if (item.status === 'failed' && item.error) {
			boxes.push(stateBox('danger', 'fa-triangle-exclamation', escapeHtml(await common.translateText(item.error)) +
				(item.duplicateTid ? ' · ' + link(base + '/topic/' + item.duplicateTid, await tx('duplicate.open-existing')) : '')));
		}
		if (item.partsError) {
			boxes.push(stateBox('danger', 'fa-triangle-exclamation', escapeHtml(await common.text('queue.parts-error', [await common.translateText(item.partsError)]))));
		}
		return boxes.join('');
	}

	/** The state of the article in a box, then the details, small and discreet. */
	async function statusLine(item) {
		const parts = [];
		if (item.status === 'published' && item.tid && item.parts > 1) {
			parts.push(escapeHtml(await common.text('queue.published-parts', [item.parts])));
		}
		if (item.contentSource && ['published', 'moderation'].includes(item.status)) {
			parts.push(escapeHtml(await common.text('queue.content.' + item.contentSource)));
		}
		if (item.longNote === 'excerpt' && ['published', 'moderation'].includes(item.status)) {
			parts.push('<span class="text-warning-emphasis" data-long-note>' + escapeHtml(await common.text('long.note-excerpt')) + '</span>');
		}
		if (item.contentNote) {
			parts.push('<span class="text-warning-emphasis">' + escapeHtml(await common.text('queue.content-note', [await common.translateText(item.contentNote)])) + '</span>');
		}
		if (item.imageNote && ['published', 'moderation'].includes(item.status)) {
			const instead = item.imageNote.startsWith('remote-');
			const reason = await common.text('image.state.' + item.imageNote.replace(/^remote-/, ''));
			parts.push('<span class="text-warning-emphasis">' + escapeHtml(await common.text(instead ? 'image.note-remote' : 'image.note', [reason])) + '</span>');
		}
		if (item.hostedFile && ['published', 'moderation'].includes(item.status)) {
			parts.push('<i class="fa fa-server"></i> ' + escapeHtml(await common.text('image.hosted')));
		}
		if (item.removedTags) {
			parts.push('<span class="text-warning-emphasis">' + escapeHtml(await common.text('queue.removed-tags', [item.removedTags])) + '</span>');
		}
		return await stateBoxes(item) + (parts.length ? '<div class="text-xs mt-1">' + parts.join(' · ') + '</div>' : '');
	}

	async function actionButtons(item) {
		const btn = async (action, cls, icon, key, hint) => '<button class="btn btn-sm ' + cls + '" type="button" data-item-action="' + action + '"' +
			(hint ? ' title="' + escapeHtml(hint) + '"' : '') + '><i class="fa ' + icon + '"></i> ' + escapeHtml(await common.text(key)) + '</button>';
		const list = [];
		const status = item.status;
		if (EDITABLE.includes(status)) {
			list.push(await btn('publish', 'btn-success', 'fa-paper-plane', status === 'failed' ? 'queue.retry' : 'queue.publish', 'P'));
			list.push(await btn('schedule', 'btn-light', 'fa-clock', 'queue.schedule', status === 'scheduled' ? await common.text('queue.reschedule') + ' (S)' : 'S'));
			list.push(await btn('edit', 'btn-light', 'fa-pen-to-square', 'queue.edit', 'E'));
			list.push(await btn('compose', 'btn-light', 'fa-user-pen', 'queue.compose', await common.text('queue.compose-help')));
			list.push(await btn('preview', 'btn-light', 'fa-eye', 'queue.preview'));
			if (['new', 'queued'].includes(status)) {
				list.push(await btn('hold', 'btn-light', 'fa-bookmark', 'queue.hold'));
			} else {
				list.push(await btn('requeue', 'btn-light', 'fa-rotate-left', 'queue.requeue', await common.text('queue.requeue-help')));
			}
			list.push(await btn('skip', 'fp-skip', 'fa-eye-slash', 'queue.skip', 'I'));
		}
		if (status === 'ignored') {
			list.push(await btn('requeue', 'btn-light', 'fa-rotate-left', 'queue.requeue', await common.text('queue.requeue-help')));
		}
		if (CLEARABLE.includes(status)) {
			list.push(await btn('remove', 'btn-outline-secondary', 'fa-xmark', 'queue.remove'));
		}
		return list.join(' ');
	}

	/** Card values: the server's, then what was changed in this page. */
	function cardValues(item) {
		const own = edits.get(item.key) || {};
		const fixed = item.feedTarget === 'topic';
		const chosen = own.target || item.target || (item.feedTarget === 'ask' ? '' : item.feedTarget) || '';
		return {
			fixed: fixed, // the feed imposes its topic: shown, not changeable
			target: fixed ? 'topic' : chosen,
			targetTid: fixed ? item.feedTargetTid : (own.targetTid !== undefined ? own.targetTid : (item.targetTid || 0)),
			textChoice: own.textChoice || item.textChoice || item.feedText || 'full',
			cid: own.cid !== undefined ? own.cid : (item.cid || item.feedCid || ''),
			botUid: own.botUid !== undefined ? own.botUid : (item.botUid || item.feedBotUid || 0),
			tags: own.tags !== undefined ? own.tags : (item.tags || item.feedTags || ''),
		};
	}

	async function editors(item) {
		if (!EDITABLE.includes(item.status)) {
			return '';
		}
		const values = cardValues(item);
		const noCat = await tx('feeds.field.cid.none');
		return '<div class="row g-2 mt-1 fp-item-editors">' +
			(values.fixed ? '' : '<div class="col-12 col-md-4">' + await targetSelect(values.target) + '</div>') +
			await textColumn(values) +
			'<div class="col-12 col-md-4"' + placeFor('category', values.target) + '><select class="form-select form-select-sm" data-field="cid" aria-label="' + escapeHtml(await common.text('queue.category')) + '">' +
			(values.cid ? '' : '<option value="">' + escapeHtml(noCat) + '</option>') + categoryOptions(values.cid) + '</select></div>' +
			'<div class="col-12 col-md-4"><select class="form-select form-select-sm" data-field="botUid" aria-label="bot">' +
			await botOptions(values.botUid) + '</select></div>' +
			'<div class="col-12"' + placeFor('category', values.target) + '>' + await common.tagsHtml(values.tags, 'data-field="tags"') + '</div>' +
			await topicColumn(values) +
			'</div>';
	}

	/* ---------- where to publish (cards and editor) ---------- */

	/** Attributes of a field shown for one destination only; its value stays, and is sent, when hidden. */
	function placeFor(kind, target) {
		return ' data-place="' + kind + '"' + ((target === 'topic') === (kind === 'topic') ? '' : ' hidden');
	}

	/** "Nouveau sujet" or "Sujet existant" ('' first when the feed leaves the choice to the card). */
	async function targetSelect(target, id) {
		const option = async (value, key) => '<option value="' + value + '"' + (value === target ? ' selected' : '') + '>' + escapeHtml(await common.text(key)) + '</option>';
		return '<select class="form-select form-select-sm" data-field="target"' + (id ? ' id="' + id + '"' : '') +
			' aria-label="' + escapeHtml(await common.text('feeds.field.target')) + '">' +
			(target ? '' : await option('', 'target.to-choose')) +
			await option('category', 'target.category') + await option('topic', 'target.topic') + '</select>';
	}

	/** Existing topic: the topic and its search button. */
	async function topicColumn(values, label) {
		if (values.fixed) {
			// Sent like the others: the server refuses anything else than the feed's topic.
			return '<div class="col-12 text-sm" data-topic-fixed><i class="fa fa-lock text-secondary"></i> ' + await Topics.html(values.targetTid) +
				' <span class="text-xs text-secondary">' + escapeHtml(await common.text('target.fixed')) + '</span>' +
				'<input type="hidden" data-field="target" value="topic"><input type="hidden" data-field="targetTid" value="' + (parseInt(values.targetTid, 10) || 0) + '"></div>';
		}
		return '<div class="col-12"' + placeFor('topic', values.target) + '>' + (label || '') +
			await Topics.fieldHtml(values.targetTid, 'data-field="targetTid"') + '</div>';
	}

	/** Existing topic: full text or excerpt. */
	async function textColumn(values, label) {
		const option = async value => '<option value="' + value + '"' + (value === values.textChoice ? ' selected' : '') + '>' +
			escapeHtml(await common.text('target.text-' + value)) + '</option>';
		return '<div class="col-12 col-md-4"' + placeFor('topic', values.target) + '>' + (label || '') +
			'<select class="form-select form-select-sm" data-field="textChoice" aria-label="' + escapeHtml(await common.text('target.text')) + '">' +
			await option('full') + await option('excerpt') + '</select></div>';
	}

	/** Shows the fields of the chosen destination. */
	function applyPlace($box) {
		const topic = $box.find('[data-field="target"]').val() === 'topic';
		$box.find('[data-place]').each(function () {
			this.hidden = ($(this).attr('data-place') === 'topic') !== topic;
		});
	}

	/** "Sujet existant" just chosen without a topic: its search opens at once. */
	function openMissingTopic($box) {
		const $field = $box.find('[data-topic-field]');
		if ($box.find('[data-field="target"]').val() === 'topic' && !$field.find('input[type="hidden"]').val()) {
			Topics.choose($field, botOfField($field));
		}
	}

	/** Bot of the card (or editor) a topic field belongs to: only its topics are proposed. */
	function botOfField($field) {
		return parseInt($field.closest('.fp-item, [data-editor]').find('[data-field="botUid"]').val(), 10) || 0;
	}

	/* ---------- number of messages (announced on the card) ---------- */

	/** What the length depends on ('' when no destination is chosen yet). */
	function lengthKey($card) {
		const v = overridesOf($card);
		if (v.target === 'category') {
			return $card.attr('data-key') + ':new';
		}
		return v.target === 'topic' && parseInt(v.targetTid, 10) > 0 ? [$card.attr('data-key'), v.targetTid, v.textChoice, v.botUid].join(':') : '';
	}

	/** What to say of a measured article ('' when one message is enough, or nothing is known). */
	async function lengthText(known, isReply) {
		if (known && known.limitTooLow) {
			return common.text('long.limit-too-low');
		}
		if (!known || known.parts < 2) {
			return '';
		}
		if (known.used === 'excerpt') {
			return common.text('long.card-excerpt');
		}
		return common.text(isReply ? 'long.card-parts' : 'long.card-messages', [known.parts]);
	}

	async function showLength($card) {
		const wanted = lengthKey($card);
		const known = lengths.get(wanted);
		const text = await lengthText(known, overridesOf($card).target === 'topic');
		if (wanted !== lengthKey($card)) {
			return; // another destination was chosen meanwhile
		}
		// Several messages in a new topic is nothing to worry about: no warning colour.
		const colour = known && known.limitTooLow ? 'text-bg-danger' : (overridesOf($card).target === 'topic' ? 'text-bg-warning' : 'text-bg-info');
		$card.find('[data-length-line]').html(text ? '<span class="badge ' + colour + ' mt-1 text-wrap text-start" data-too-long="' + known.parts + '"><i class="fa fa-text-height"></i> ' +
			escapeHtml(text) + '</span>' : '');
	}

	/** One card at a time, like the images: the server may read the page of the article. */
	async function nextLength() {
		if (lengthBusy) {
			return;
		}
		lengthBusy = true;
		try {
			while (lengthQueue.length && document.visibilityState === 'visible' && document.body.contains($tab.get(0))) {
				const key = lengthQueue.shift();
				const wanted = lengthKey(cardOf(key));
				if (wanted && !lengths.has(wanted)) {
					let result = { parts: 0, used: '' };
					try {
						// The card's save (if any) and this question do not depend on each other: the values are sent.
						// eslint-disable-next-line no-await-in-loop
						result = await api.get(API + '/items/' + encodeURIComponent(key) + '/length', overridesOf(cardOf(key)));
					} catch (err) {
						// decided elsewhere, or server busy: nothing announced, the publication checks anyway
					}
					lengths.set(wanted, { parts: result.parts, used: result.used, limitTooLow: !!result.limitTooLow });
					if (lengths.size > MAX_EDITS) {
						lengths.delete(lengths.keys().next().value);
					}
				}
				// eslint-disable-next-line no-await-in-loop
				await showLength(cardOf(key));
			}
		} finally {
			lengthBusy = false;
		}
	}

	function askLength(key) {
		if (!lengthQueue.includes(key)) {
			lengthQueue.push(key);
		}
		nextLength();
	}

	/** Measures the articles of the cards that come on screen. */
	function watchLengths() {
		if (lengthObserver) {
			lengthObserver.disconnect();
			lengthObserver = null;
		}
		lengthQueue = [];
		if (!window.IntersectionObserver || !EDITABLE.includes(current.status)) {
			return;
		}
		lengthObserver = new IntersectionObserver((entries) => {
			entries.filter(entry => entry.isIntersecting && lengthKey($(entry.target))).forEach(entry => askLength($(entry.target).attr('data-key')));
		});
		$tab.find('.fp-item').each((i, el) => lengthObserver.observe(el));
	}

	/** Small picture of a card, loaded by the browser from its own site. */
	function thumbHtml(item) {
		return item.image && /^https?:\/\//i.test(item.image) ?
			'<img class="fp-thumb rounded" loading="lazy" referrerpolicy="no-referrer" alt="" src="' + escapeHtml(item.image) + '">' : '';
	}

	/** A picture that does not load leaves its card. */
	function watchThumbs($where) {
		$where.find('img.fp-thumb').on('error', function () {
			$(this).remove();
		});
	}

	async function card(item, terms) {
		const meta = [escapeHtml(item.feedName), escapeHtml(common.formatDate(item.date)), escapeHtml(item.author)].filter(Boolean).join(' · ');
		const custom = item.custom === '1' ?
			' <span class="badge text-bg-info fp-changed" title="' + escapeHtml(await common.text('editor.custom')) + '">' + escapeHtml(await common.text('queue.custom-badge')) + '</span>' : '';
		const changed = isMemory(item.key) && edits.has(item.key) ?
			' <span class="badge text-bg-warning fp-changed" data-changed title="' + escapeHtml(await common.text('queue.changed-help')) + '">' + escapeHtml(await common.text('queue.changed')) + '</span>' : '';
		const shownTitle = item.topicTitle || item.customTitle || item.title;
		const actions = await actionButtons(item);
		return '<div class="card fp-item" data-key="' + escapeHtml(item.key) + '" data-item-status="' + escapeHtml(item.status) + '" tabindex="-1">' +
			'<div class="card-body">' +
			'<div class="fp-item-top d-flex gap-2">' +
			'<div><input class="form-check-input mt-1" type="checkbox" data-select' + (selected.has(item.key) ? ' checked' : '') + ' aria-label="' + escapeHtml(await common.text('queue.select-one')) + '"></div>' +
			'<div class="flex-shrink-0" data-thumb>' + thumbHtml(item) + '</div>' +
			'<div class="flex-grow-1 min-w-0">' +
			'<div class="fw-semibold">' + (item.link ? '<a href="' + escapeHtml(item.link) + '" target="_blank" rel="noopener noreferrer nofollow">' +
				highlight(shownTitle || item.link, terms) + '</a>' : highlight(shownTitle, terms)) + custom + changed + '</div>' +
			(shownTitle !== item.title ? '<div class="text-xs text-secondary fp-original-title">' +
				escapeHtml(await common.text('queue.original-title', [item.title])) + '</div>' : '') +
			'<div class="text-xs text-secondary">' + meta + '</div>' +
			(item.excerpt ? '<div class="text-sm mt-1 fp-excerpt fp-clamp">' + highlight(common.readable(item.excerpt), terms) + '</div>' : '') +
			await statusLine(item) +
			'<div data-image-line>' + await imageLine(item) + '</div>' +
			// Apart from the image line: the choice counts even while the image is being looked for.
			(hostAsked(item) ? '<input type="hidden" data-field="imageChoice" value="host">' : '') +
			await editors(item) +
			'<div data-length-line></div>' +
			'</div></div>' +
			// Under the picture too: the whole width of the card, for one line of buttons.
			(actions ? '<div class="fp-item-actions d-flex flex-wrap">' + actions + '</div>' : '') +
			'</div></div>';
	}

	/** Draws one card again (after "Vérifier"), keeping what was changed on it. */
	async function refreshCard(item) {
		const terms = String(readFilters().q || '').split(/\s+/).filter(Boolean);
		const $old = cardOf(item.key);
		if (!$old.length) {
			return;
		}
		const $new = $(await card(item, terms));
		$old.replaceWith($new);
		watchThumbs($new);
		$new.find('[data-tags]').each(function () {
			common.initTagBox($(this), tagContext);
		});
		showLength($new);
		if (lengthObserver) {
			lengthObserver.observe($new.get(0));
		}
	}

	/* ---------- image of the article page (feeds without image) ---------- */

	/** The page image is known: only the image parts of the card change (a tag being typed stays). */
	async function applyPageImage(item, image) {
		item.imageWanted = false;
		item.image = image;
		const line = await imageLine(item);
		const $card = cardOf(item.key);
		$card.find('[data-image-line]').html(line);
		$card.find('[data-thumb]').html(thumbHtml(item));
		watchThumbs($card);
	}

	/** One card at a time: the server reads one page at a time too. */
	async function nextPageImage() {
		if (imageBusy) {
			return;
		}
		imageBusy = true;
		try {
			while (imageQueue.length && document.visibilityState === 'visible' && document.body.contains($tab.get(0))) {
				const item = itemOf(imageQueue.shift());
				if (item && item.imageWanted) {
					let image = '';
					try {
						// eslint-disable-next-line no-await-in-loop
						image = (await api.get(API + '/items/' + encodeURIComponent(item.key) + '/image', {})).image;
						pageImages.set(item.key, String(image || ''));
						if (pageImages.size > MAX_EDITS) {
							pageImages.delete(pageImages.keys().next().value);
						}
					} catch (err) {
						// decided elsewhere, or server busy: no image until the list is read again
					}
					// The list may have been read again meanwhile: its own copy of the article.
					// eslint-disable-next-line no-await-in-loop
					await applyPageImage(itemOf(item.key) || item, String(image || ''));
				}
			}
		} finally {
			imageBusy = false;
		}
	}

	/** Asks for the missing images of the cards that come on screen. */
	function watchPageImages() {
		if (imageObserver) {
			imageObserver.disconnect();
		}
		imageQueue = [];
		const missing = data.items.filter(item => item.imageWanted);
		if (!missing.length || !window.IntersectionObserver) {
			return;
		}
		imageObserver = new window.IntersectionObserver((entries) => {
			entries.forEach((entry) => {
				const key = $(entry.target).attr('data-key');
				if (entry.isIntersecting) {
					if (!imageQueue.includes(key)) {
						imageQueue.push(key);
					}
				} else {
					imageQueue = imageQueue.filter(k => k !== key); // scrolled away before its turn
				}
			});
			nextPageImage();
		});
		missing.forEach(item => cardOf(item.key).each((i, el) => imageObserver.observe(el)));
	}

	async function render() {
		// Images this page already found: another process may not know them.
		data.items.forEach((item) => {
			if (item.imageWanted && pageImages.has(item.key)) {
				item.imageWanted = false;
				item.image = pageImages.get(item.key);
			}
		});
		const terms = String(readFilters().q || '').split(/\s+/).filter(Boolean);
		const $list = $tab.find('[data-queue-list]');
		if (!data.items.length) {
			$list.html('<p class="text-secondary text-sm">' + escapeHtml(await common.text('queue.empty.' + current.status)) + '</p>');
		} else {
			$list.html((await Promise.all(data.items.map(item => card(item, terms)))).join(''));
			watchThumbs($list);
			$list.find('[data-tags]').each(function () {
				common.initTagBox($(this), tagContext);
			});
		}
		Object.entries(data.counts || {}).forEach(([status, n]) => {
			$tab.find('[data-count="' + status + '"]').text(n);
		});
		await common.renderPager($tab.find('[data-pager="queue"]'), data.page, data.pageCount, data.total);
		let info = '';
		if (current.status === 'new' && options && options.storageMode === 'ephemeral' && data.oldest) {
			info = await tx('queue.ephemeral-note', [common.formatDate(data.oldest)]);
		}
		if (options && options.categories.some(c => c.federated) && EDITABLE.includes(current.status)) {
			info = (info ? info + ' ' : '') + (await tx('queue.federated-note'));
		}
		$tab.find('[data-queue-info]').text(info);
		const clearable = CLEARABLE.includes(current.status);
		$tab.find('[data-queue-clear-bar]').toggleClass('d-none', !clearable);
		if (clearable && options) {
			$tab.find('[data-queue-retention]').text(await tx('queue.retention.' + current.status, [options.retention[current.status]]));
			$tab.find('[data-queue-action="clear"]').prop('disabled', !data.total);
		}
		focusIndex = -1;
		watchPageImages();
		watchLengths();
		await updateBulk();
		Bar.listShown();
		scheduleRefresh();
	}

	/** What the cards show, apart from the images (found by this page too). */
	function signatureOf(fresh) {
		const items = fresh.items.map(item => ({ ...item, image: '', imageWanted: '', imageCheck: '', imageCheckHosted: '' }));
		return JSON.stringify([current, items, fresh.counts, fresh.total, fresh.pageCount, fresh.topics]);
	}

	/** Resolves once no mouse button (or finger) is down: a card redrawn in between would lose the click. */
	async function pointerReleased() {
		while (pointerDown) {
			// eslint-disable-next-line no-await-in-loop
			await new Promise(resolve => setTimeout(resolve, 50));
		}
	}

	/** "Filters (2)": a filtered list says so, even with its filters out of sight. */
	async function showFilterCount() {
		const { q, fid, cid, from, to, planned } = readFilters();
		const n = [q, fid, cid, from, to, planned].filter(v => v && v !== '0').length;
		$tab.find('[data-filters-label]').text(await tx('queue.filters') + (n ? ' (' + n + ')' : ''));
	}

	Queue.load = async function (opts) {
		const quiet = opts && opts.quiet;
		// Several reloads may overlap (action, other tab, return to the tab): the last one wins.
		loadSeq += 1;
		const seq = loadSeq;
		try {
			// A card being saved must be saved before the list is read again.
			await Promise.allSettled(Array.from(saving));
			if (!options || (opts && opts.reloadOptions)) {
				await loadOptions();
			}
			if (!quiet) {
				$tab.find('[data-queue-list]').addClass('opacity-50');
			}
			showFilterCount();
			const fresh = await api.get(API + '/items', readFilters());
			Topics.remember(fresh.topics);
			fresh.items.forEach(dropFixedEdit);
			// Chosen in this page, or before F5: not in the server's list.
			await Topics.load(fresh.items.map(item => (edits.get(item.key) || {}).targetTid).filter(Boolean));
			if (quiet) {
				await pointerReleased();
			}
			if (seq !== loadSeq) {
				return;
			}
			const signature = signatureOf(fresh);
			if (opts && opts.ifChanged && signature === shownSignature) {
				return; // nothing new: the cards stay as they are
			}
			shownSignature = signature;
			data = fresh;
			await render();
		} catch (err) {
			if (!quiet) {
				errorAlert(err);
			}
		} finally {
			if (seq === loadSeq) {
				$tab.find('[data-queue-list]').removeClass('opacity-50');
			}
		}
	};

	/* ---------- changes made elsewhere ---------- */

	/**
	 * A topic was posted from the forum's composer (another tab), or this tab
	 * is shown again: list and counters are read again, quietly. Waits a
	 * little (the forum links the topic just after creating it) and never
	 * while a field of the list is being typed in (done when it is left).
	 */
	function changedElsewhere() {
		clearTimeout(changedTimer);
		changedTimer = setTimeout(() => {
			if (!$tab || !document.body.contains($tab.get(0))) {
				return; // left the plugin page
			}
			const active = document.activeElement;
			if (active && $tab.get(0).contains(active) && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName)) {
				$(active).one('blur', changedElsewhere);
				return;
			}
			Queue.load({ quiet: true, ifChanged: true });
		}, CHANGED_DELAY_MS);
	}

	function listenElsewhere() {
		if (window.BroadcastChannel) {
			if (channel) {
				channel.close();
			}
			channel = new window.BroadcastChannel(CHANNEL);
			channel.onmessage = (e) => {
				if (e && e.data && e.data.type === 'topic-posted') {
					changedElsewhere();
				}
			};
		}
		// "up" may be sent outside the page: "cancel" and the loss of focus count too.
		$(document).off('.fppointer').on('pointerdown.fppointer', () => {
			pointerDown = true;
		}).on('pointerup.fppointer pointercancel.fppointer', () => {
			// The click comes just after: let its handler run first.
			setTimeout(() => {
				pointerDown = false;
			}, 0);
		});
		$(window).off('blur.fppointer').on('blur.fppointer', () => {
			pointerDown = false;
		});
		$(document).off('visibilitychange.fpqueue').on('visibilitychange.fpqueue', () => {
			if (document.visibilityState === 'hidden') {
				hiddenAt = Date.now();
			} else if (hiddenAt && Date.now() - hiddenAt >= HIDDEN_MIN_MS) {
				hiddenAt = 0;
				changedElsewhere();
			} else if ($tab) {
				nextPageImage(); // stopped while the tab was hidden
				nextLength();
			}
		});
	}

	/* ---------- automatic refresh ("Planifiés") ---------- */

	function canRefreshNow() {
		const active = document.activeElement;
		return $tab.hasClass('active') && document.visibilityState === 'visible' && !$('.modal.show').length &&
			!$('.ui-autocomplete:visible').length && !(active && $tab.get(0).contains(active) && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName));
	}

	function scheduleRefresh() {
		clearTimeout(refreshTimer);
		refreshTimer = null;
		if (current.status !== 'scheduled' || !data.items.length) {
			return;
		}
		const due = data.items.some(item => item.scheduledAt && item.scheduledAt <= Date.now() + SOON_REFRESH_MS);
		refreshTimer = setTimeout(() => {
			if (!$tab || !document.body.contains($tab.get(0))) {
				return; // left the plugin page
			}
			if (canRefreshNow()) {
				Queue.load({ quiet: true });
			} else {
				scheduleRefresh();
			}
		}, due ? SOON_REFRESH_MS : AUTO_REFRESH_MS);
	}

	/* ---------- selection and bulk ---------- */

	async function updateBulk() {
		const status = current.status;
		$tab.find('[data-planned-filter]').toggleClass('d-none', status !== 'scheduled');
		let visible = 0;
		$tab.find('[data-bulk-on]').each(function () {
			const on = $(this).attr('data-bulk-on').split(' ').includes(status);
			$(this).toggleClass('d-none', !on);
			visible += on ? 1 : 0;
		});
		// No action on this tab: the bar only holds the "Filters" button.
		$tab.find('[data-queue-bulk]').toggleClass('fp-bulk-empty', !visible);
		$tab.find('[data-queue-select]').toggleClass('d-none', !visible);
		const count = selectFilter ? data.total : selected.size;
		$tab.find('[data-bulk], [data-bulk-cid]').prop('disabled', !count);
		// In place of "Select the page": the bar keeps its size when an article is ticked.
		$tab.find('[data-queue-select-label]').text(await tx(count ? 'queue.selected' : 'queue.select-page', [count]));
		const allOnPage = data.items.length && data.items.every(i => selected.has(i.key));
		$tab.find('[data-queue-select-page]').prop('checked', !!allOnPage || selectFilter);
		const $all = $tab.find('[data-queue-action="select-filter"]');
		if (allOnPage && data.total > data.items.length && !selectFilter) {
			$all.removeClass('d-none').text(await tx('queue.select-filter', [data.total]));
		} else {
			$all.addClass('d-none');
		}
	}

	function clearSelection() {
		selected = new Set();
		selectFilter = false;
	}

	/** Card values of every selected article (from its card when shown, else from this page's memory). */
	function overridesForSelection(keys) {
		const out = {};
		keys.forEach((key) => {
			const $card = cardOf(key);
			if ($card.length && $card.find('[data-field]').length) {
				out[key] = overridesOf($card);
			} else if (edits.has(key)) {
				out[key] = edits.get(key);
			}
		});
		return out;
	}

	async function runBulk(action) {
		const body = { action: action };
		const keys = Array.from(selected);
		if (selectFilter) {
			const filter = readFilters();
			delete filter.page;
			body.filter = filter;
		} else {
			body.keys = keys;
		}
		if (action === 'category') {
			body.cid = $tab.find('[data-bulk-cid]').val();
		}
		if (['publish', 'hold'].includes(action)) {
			// With "everything in the filter", the values kept in this page are sent too.
			const concerned = selectFilter ? Array.from(new Set(keys.concat(Array.from(edits.keys())))) : keys;
			body.overridesByKey = overridesForSelection(concerned);
		}
		const count = selectFilter ? data.total : selected.size;
		if (action === 'publish') {
			const start = await askDrip(count);
			if (!start) {
				return;
			}
			body.from = start.from;
		} else {
			const question = await tx('queue.bulk-confirm.' + action, [count]);
			const confirmed = await new Promise(resolve => bootbox.confirm(escapeHtml(question), resolve));
			if (!confirmed) {
				return;
			}
		}
		try {
			const result = await api.post(API + '/items/bulk', body);
			if (action === 'category') {
				// Not decided yet: only their cards change (nothing stored).
				(result.memoryKeys || []).forEach((key) => {
					rememberEdit(key, { ...(edits.get(key) || {}), cid: parseInt(body.cid, 10) || 0, target: 'category' });
				});
			} else {
				(body.keys || []).forEach(forgetEdit);
			}
			alerts.success(escapeHtml(await common.text('queue.bulk-done', [result.done, result.failed])));
			if (result.errors && result.errors.length) {
				alerts.error(await common.storedError(result.errors[0]));
			}
			clearSelection();
			Queue.load();
		} catch (err) {
			errorAlert(err);
		}
	}

	async function clearTab() {
		const status = current.status;
		const question = await tx('queue.clear-confirm.' + status, [data.total]);
		const confirmed = await new Promise(resolve => bootbox.confirm(escapeHtml(question), resolve));
		if (!confirmed) {
			return;
		}
		try {
			const result = await api.post(API + '/items/clear', { status: status });
			alerts.success(escapeHtml(await common.text('queue.clear-done', [result.removed])));
			clearSelection();
			Queue.load();
		} catch (err) {
			errorAlert(err);
		}
	}

	/* ---------- item actions ---------- */

	function cardOf(key) {
		return $tab.find('.fp-item').filter(function () {
			return $(this).attr('data-key') === key;
		});
	}

	function overridesOf($card) {
		const out = {};
		$card.find('[data-field]').each(function () {
			out[$(this).attr('data-field')] = $(this).val();
		});
		return out;
	}

	function itemOf(key) {
		return data.items.find(i => i.key === key);
	}

	/** Date for a datetime-local field: local time, without seconds. */
	function localInput(ms) {
		return new Date(ms - (new Date(ms).getTimezoneOffset() * 60000)).toISOString().slice(0, 16);
	}

	/**
	 * Starts a drip: now, or from a chosen date. The server tells the first and
	 * last dates. Resolves to { from } (0: now), or null when cancelled.
	 */
	async function askDrip(count) {
		const t = (key, args) => common.text('drip.' + key, args);
		const [title, nowLabel, fromLabel, cancel, go, first, last, only, past] = await Promise.all([
			t('title', [count]), t('now'), t('from'), tx('feeds.form-cancel'), t('go'), t('first'), t('last'), t('only'), tx('error.schedule-past'),
		]);
		const tomorrow = new Date();
		tomorrow.setDate(tomorrow.getDate() + 1);
		tomorrow.setHours(9, 0, 0, 0);
		const radio = (value, label, extra) => '<div class="form-check d-flex flex-wrap align-items-center gap-2 mb-2">' +
			'<input class="form-check-input mt-0" type="radio" name="fp-drip-start" id="fp-drip-' + value + '" value="' + value + '"' + (value === 'now' ? ' checked' : '') + '>' +
			'<label class="form-check-label" for="fp-drip-' + value + '">' + escapeHtml(label) + '</label>' + (extra || '') + '</div>';
		return new Promise((resolve) => {
			let seq = 0;
			let timer = null;
			const $dialog = bootbox.dialog({
				title: escapeHtml(title),
				message: '<div class="fp-drip">' + radio('now', nowLabel) +
					radio('date', fromLabel, '<input class="form-control form-control-sm w-auto" type="datetime-local" data-drip-from aria-label="' + escapeHtml(fromLabel) + '"' +
						' min="' + localInput(Date.now()) + '" value="' + localInput(tomorrow.getTime()) + '">') +
					'<div class="text-sm mt-3" data-drip-view></div></div>',
				onEscape: () => resolve(null),
				buttons: {
					cancel: { label: escapeHtml(cancel), className: 'btn-light', callback: () => resolve(null) },
					ok: { label: escapeHtml(go), className: 'btn-primary', callback: () => resolve({ from: chosen() }) },
				},
			});
			const isNow = () => $dialog.find('[name="fp-drip-start"]:checked').val() === 'now';
			function chosen() {
				return isNow() ? 0 : (new Date($dialog.find('[data-drip-from]').val()).getTime() || 0);
			}
			async function show() {
				seq += 1;
				const mine = seq;
				const from = chosen();
				const $ok = $dialog.find('.modal-footer .btn-primary').prop('disabled', true);
				const $view = $dialog.find('[data-drip-view]');
				if (!isNow() && !(from > Date.now())) {
					$view.html('<span class="text-danger" data-drip-error>' + escapeHtml(past) + '</span>');
					return;
				}
				try {
					const plan = await api.get(API + '/items/drip', { from: from, count: count });
					const every = await t('every', [plan.everyMin]);
					if (mine !== seq) {
						return; // another date was chosen meanwhile
					}
					const line = (label, at) => '<div>' + escapeHtml(label) + ' <strong>' + escapeHtml(common.formatDate(at)) + '</strong></div>';
					$view.html(count > 1 ? '<div class="text-secondary mb-1">' + escapeHtml(every) + '</div>' + line(first, plan.first) + line(last, plan.last) : line(only, plan.first));
					$ok.prop('disabled', false);
				} catch (err) {
					if (mine === seq) {
						$view.empty();
						errorAlert(err);
					}
				}
			}
			$dialog.on('hidden.bs.modal', () => {
				clearTimeout(timer);
				resolve(null); // closed in another way (page left)
			});
			$dialog.on('change', '[name="fp-drip-start"]', show);
			// Touching the date chooses it.
			$dialog.on('input focus', '[data-drip-from]', () => {
				$dialog.find('#fp-drip-date').prop('checked', true);
				clearTimeout(timer);
				timer = setTimeout(show, 250);
			});
			show();
		});
	}

	async function askDate(title, value) {
		const now = new Date(Date.now() - (new Date().getTimezoneOffset() * 60000));
		const preset = value ? new Date(value - (new Date().getTimezoneOffset() * 60000)) : null;
		const hint = await tx('queue.schedule-hint');
		const [cancelLabel, okLabel] = await Promise.all([tx('feeds.form-cancel'), tx('queue.schedule-ok')]);
		return new Promise((resolve) => {
			bootbox.dialog({
				title: escapeHtml(title),
				message: '<p class="text-sm text-secondary">' + escapeHtml(hint) + '</p>' +
					'<input class="form-control" type="datetime-local" data-when min="' + now.toISOString().slice(0, 16) + '"' +
					(preset ? ' value="' + preset.toISOString().slice(0, 16) + '"' : '') + '>',
				onEscape: () => resolve(null),
				buttons: {
					cancel: { label: escapeHtml(cancelLabel), className: 'btn-light', callback: () => resolve(null) },
					ok: {
						label: escapeHtml(okLabel),
						className: 'btn-primary',
						callback: function () {
							const raw = $(this).find('[data-when]').val();
							resolve({ at: raw ? new Date(raw).getTime() : 0 });
						},
					},
				},
			});
		});
	}

	/** Images of a preview, asked without Referer: an image to host may be refused to the forum's pages. */
	function withoutReferrer(html) {
		return String(html || '').replace(/<img /g, '<img referrerpolicy="no-referrer" ');
	}

	/** Notes and rendered parts of a preview (the HTML comes from NodeBB's own Markdown parser). */
	async function previewHtml(preview) {
		let notes = '';
		if (preview.contentSource) {
			notes += '<div class="text-sm text-secondary mb-2">' + escapeHtml(await common.text('queue.content.' + preview.contentSource)) + '</div>';
		}
		if (preview.tid) {
			notes += '<div class="text-sm mb-2" data-preview-topic><i class="fa fa-comments"></i> ' + escapeHtml(await textWithTitle('queue.preview-in-topic', preview.topicTitle)) + '</div>';
		}
		if (preview.long) {
			const key = preview.long.used === 'excerpt' ? 'long.preview-excerpt' : (preview.long.asks ? 'long.preview-asks' : 'long.preview-parts');
			notes += '<div class="alert alert-warning text-sm" data-preview-long>' + escapeHtml(await common.text(key, [preview.long.parts])) + '</div>';
		}
		if (preview.contentNote) {
			notes += '<div class="alert alert-warning text-sm">' + escapeHtml(await common.text('queue.content-note', [await common.translateText(preview.contentNote)])) + '</div>';
		}
		if (preview.image && preview.image.fromPage && preview.image.state === 'ok') {
			notes += '<div class="text-sm text-secondary mb-2"><i class="fa fa-image"></i> ' + escapeHtml(await common.text('image.from-page')) + '</div>';
		}
		if (preview.image && preview.image.insteadOfHosting) {
			notes += '<div class="alert alert-warning text-sm">' + escapeHtml(await common.text('image.preview-remote',
				[await common.text('image.state.' + preview.image.insteadOfHosting)])) + '</div>';
		}
		if (preview.image && preview.image.host) {
			notes += '<div class="text-sm text-secondary mb-2"><i class="fa fa-server"></i> ' + escapeHtml(await common.text('image.preview-hosted')) + '</div>';
		}
		if (preview.image && preview.image.mode !== 'none' && !['ok', 'none'].includes(preview.image.state)) {
			// The post below is the one that would go out: without the image.
			notes += '<div class="alert alert-warning text-sm">' + escapeHtml(await common.text('image.preview-without',
				[await common.text('image.state.' + preview.image.state)])) + '</div>';
		}
		if (preview.unknown && preview.unknown.length) {
			notes += '<div class="alert alert-warning text-sm">' + escapeHtml(await common.text('templates.unknown', [preview.unknown.join(' ')])) + '</div>';
		}
		if (preview.removedTags && preview.removedTags.length) {
			notes += '<div class="alert alert-light border text-sm">' + escapeHtml(await common.text('queue.removed-tags', [preview.removedTags.join(', ')])) + '</div>';
		}
		const parts = preview.parts && preview.parts.length ? preview.parts : [preview.html];
		if (parts.length > 1 && !preview.tid) {
			notes += '<div class="alert alert-info text-sm">' + escapeHtml(await common.text('queue.preview-parts', [parts.length])) + '</div>';
		}
		const body = (await Promise.all(parts.map(async (html, i) => (parts.length > 1 ?
			'<div class="text-xs text-uppercase text-secondary fw-semibold mt-3 mb-1 border-top pt-2">' +
			escapeHtml(await common.text(i || preview.tid ? 'queue.preview-reply' : 'queue.preview-topic', [i + 1, parts.length])) + '</div>' : '') +
			'<div class="fp-preview">' + withoutReferrer(html) + '</div>'))).join('');
		const tags = preview.tags && preview.tags.length ?
			'<div class="mt-2">' + preview.tags.map(t => '<span class="badge text-bg-light border me-1">' + escapeHtml(t) + '</span>').join('') + '</div>' : '';
		return notes + body + tags;
	}

	async function showPreview(key, $card) {
		try {
			const preview = await api.get(API + '/items/' + encodeURIComponent(key) + '/preview', overridesOf($card));
			bootbox.dialog({
				title: escapeHtml(preview.title),
				message: await previewHtml(preview),
				size: 'large',
				onEscape: true,
				backdrop: true,
			});
		} catch (err) {
			errorAlert(err);
		}
	}

	/* ---------- editor ("Éditer": published by the bot) ---------- */

	function byteSize(text) {
		return new Blob([String(text || '')]).size;
	}

	/**
	 * Editor of one article: destination (new or existing topic), bot, tags, title and Markdown text,
	 * with a live preview. The post goes out under the bot. The text is sent
	 * only when it was changed (or was already hand-written): otherwise the
	 * template stays in use. "Revenir au modèle" brings the template back.
	 */
	async function openEditor(key) {
		const $card = cardOf(key);
		let draft;
		try {
			draft = await api.get(API + '/items/' + encodeURIComponent(key) + '/draft', overridesOf($card));
		} catch (err) {
			return actionFailed(err, key);
		}
		const memory = isMemory(key);
		// "kept": hand-written text stored on the item; "dirty": changed in this window;
		// "reset": back to the template asked (the stored text is cleared on save).
		const state = { kept: !!draft.custom, dirty: false, reset: false };
		const noCat = await tx('feeds.field.cid.none');
		const t = async k => escapeHtml(await common.text(k));
		const cardNow = overridesOf($card);
		const fixed = (itemOf(key) || {}).feedTarget === 'topic';
		const place = { fixed: fixed, target: draft.target === 'ask' ? '' : draft.target, targetTid: draft.targetTid, textChoice: cardNow.textChoice || 'full' };
		await Topics.load([draft.targetTid]);
		const message = '<div data-editor data-key="' + escapeHtml(key) + '">' +
			'<p class="text-sm text-secondary mb-2">' + await t('editor.intro') + '</p>' +
			'<div class="row g-2 mb-2">' +
			(fixed ? '' : '<div class="col-12 col-md-4"><label class="form-label text-sm fw-semibold mb-1" for="fp-editor-target">' + await t('feeds.field.target') + '</label>' +
			await targetSelect(place.target, 'fp-editor-target') + '</div>') +
			await textColumn(place, '<label class="form-label text-sm fw-semibold mb-1">' + await t('target.text') + '</label>') +
			'<div class="col-12 col-md-4"' + placeFor('category', place.target) + '><label class="form-label text-sm fw-semibold mb-1">' + await t('queue.category') + '</label>' +
			'<select class="form-select form-select-sm" data-field="cid">' + (draft.cid ? '' : '<option value="">' + escapeHtml(noCat) + '</option>') +
			categoryOptions(draft.cid) + '</select></div>' +
			'<div class="col-12 col-md-4"><label class="form-label text-sm fw-semibold mb-1">Bot</label>' +
			'<select class="form-select form-select-sm" data-field="botUid">' + await botOptions(overridesOf($card).botUid || 0) + '</select></div>' +
			await topicColumn(place) +
			'<div class="col-12"' + placeFor('category', place.target) + '><label class="form-label text-sm fw-semibold mb-1">' + await t('feeds.field.tags') + '</label>' +
			await common.tagsHtml(draft.tags.join(', '), 'data-field="tags"') + '</div>' +
			'</div>' +
			'<p class="text-sm text-secondary mb-2"' + placeFor('topic', place.target) + '>' + await t('editor.reply-title') + '</p>' +
			'<div' + placeFor('category', place.target) + '>' +
			'<label class="form-label text-sm fw-semibold mb-1" for="fp-editor-title">' + await t('editor.title') + '</label>' +
			'<input class="form-control mb-2" id="fp-editor-title" data-editor-title maxlength="255" value="' + escapeHtml(draft.title) + '"></div>' +
			'<div class="form-check mb-2 d-none" data-editor-host>' +
			'<input class="form-check-input" type="checkbox" id="fp-editor-host">' +
			'<label class="form-check-label text-sm" for="fp-editor-host">' + await t('editor.host') + '</label>' +
			' <span class="text-xs text-secondary" data-editor-host-help></span></div>' +
			'<ul class="nav nav-tabs mb-2" role="tablist">' +
			'<li class="nav-item"><button class="nav-link active" type="button" data-editor-tab="write">' + await t('editor.write') + '</button></li>' +
			'<li class="nav-item"><button class="nav-link" type="button" data-editor-tab="preview">' + await t('editor.preview') + '</button></li>' +
			'</ul>' +
			await Markdown.barHtml() +
			'<textarea class="form-control font-monospace text-sm" rows="16" data-editor-body aria-label="' + await t('editor.body') + '">' + escapeHtml(draft.body) + '</textarea>' +
			'<div class="d-none border rounded p-2 fp-editor-preview" data-editor-preview></div>' +
			'<div class="d-flex flex-wrap gap-2 justify-content-between text-xs text-secondary mt-1">' +
			'<span data-editor-source></span><span class="ms-auto" data-editor-length></span><span data-editor-size></span></div>' +
			'</div>';
		const labels = {
			cancel: await t('feeds.form-cancel'),
			reset: await t('editor.reset'),
			keep: await t(memory ? 'queue.hold' : 'editor.save'),
			schedule: await t('queue.schedule'),
			publish: await t('editor.publish'),
		};
		// The helpers below are declared after the window: its buttons call them on click only.
		const $dialog = bootbox.dialog({
			title: escapeHtml(await common.text('editor.heading')),
			message: message,
			size: 'xl',
			backdrop: 'static',
			onEscape: () => {
				confirmClose().then(ok => ok && $dialog.modal('hide'));
				return false;
			},
			buttons: {
				cancel: {
					label: labels.cancel,
					className: 'btn-light',
					callback: () => {
						confirmClose().then(ok => ok && $dialog.modal('hide'));
						return false;
					},
				},
				reset: {
					label: '<i class="fa fa-rotate-left"></i> ' + labels.reset,
					className: 'btn-outline-secondary me-auto',
					callback: () => {
						fromTemplate(true).catch(errorAlert);
						return false;
					},
				},
				keep: {
					label: '<i class="fa fa-' + (memory ? 'bookmark' : 'floppy-disk') + '"></i> ' + labels.keep,
					className: 'btn-light',
					callback: () => {
						run(memory ? 'hold' : 'save');
						return false;
					},
				},
				schedule: {
					label: '<i class="fa fa-clock"></i> ' + labels.schedule,
					className: 'btn-light',
					callback: () => {
						run('schedule');
						return false;
					},
				},
				publish: {
					label: '<i class="fa fa-paper-plane"></i> ' + labels.publish,
					className: 'btn-success',
					callback: () => {
						run('publish');
						return false;
					},
				},
			},
		});
		const sourceLine = async () => {
			const custom = (state.kept && !state.reset) || state.dirty;
			$dialog.find('[data-editor-source]').text(custom ? await tx('editor.custom') : await tx('queue.content.' + draft.contentSource));
		};
		const sizeLine = async () => {
			const bytes = byteSize($dialog.find('[data-editor-body]').val());
			const $size = $dialog.find('[data-editor-size]');
			$size.text(await tx('editor.size', [Math.ceil(bytes / 1024), Math.floor(draft.maxBytes / 1024)]));
			$size.toggleClass('text-danger fw-semibold', bytes > draft.maxBytes);
			lengthLine();
		};
		/**
		 * "Publié en 4 messages": counted by the server, like the publication,
		 * and only for a text near or over the longest message of the forum.
		 */
		let lengthSeq = 0;
		let lengthTimer = null;
		const lengthLine = () => {
			lengthSeq += 1;
			const mine = lengthSeq;
			window.clearTimeout(lengthTimer);
			const $length = $dialog.find('[data-editor-length]');
			const text = String($dialog.find('[data-editor-body]').val() || '');
			if (text.length <= draft.maxPostLength * 0.9 || byteSize(text) > draft.maxBytes) {
				$length.text('');
				return;
			}
			lengthTimer = window.setTimeout(async () => {
				if (!document.body.contains($dialog.get(0))) {
					return; // window closed meanwhile
				}
				try {
					const body = values();
					const known = await api.post(API + '/items/' + encodeURIComponent(key) + '/length', body);
					const line = known.limitTooLow || known.used === 'excerpt' || known.parts < 2 ?
						await lengthText(known, body.target === 'topic') :
						await common.text(body.target === 'topic' ? 'editor.replies' : 'editor.messages', [known.parts]);
					if (mine === lengthSeq) {
						$length.text(line).toggleClass('text-danger', !!known.limitTooLow).toggleClass('fw-semibold', !!line);
					}
				} catch (err) {
					// nothing announced: the preview and the publication say what is wrong
				}
			}, LENGTH_DELAY_MS);
		};
		const $host = $dialog.find('#fp-editor-host');
		/** "Héberger l'image": shown when the post has an image; not changeable when the feed asks for it. */
		const hostBox = async (image) => {
			draft.image = image;
			$dialog.find('[data-editor-host]').toggleClass('d-none', !image);
			// Hosting stopped: the box cannot be ticked (a choice already made can be undone).
			const stopped = !!(image && image.problem && !image.fixed);
			$host.prop({ checked: !!(image && image.host), disabled: !!(image && image.fixed) || (stopped && !image.host) });
			$dialog.find('[data-editor-host-help]').text(stopped ? '(' + (await common.text('image.state.' + image.problem)) + ')' :
				await tx(image && image.fixed ? 'editor.host-fixed' : 'editor.host-help'));
		};
		let templateSeq = 0;
		/** Title and text of the template for the destination shown (reset: the hand-written ones are given up). */
		const fromTemplate = async (reset) => {
			templateSeq += 1;
			const mine = templateSeq;
			const query = overridesOf($dialog.find('[data-editor]'));
			const original = await api.get(API + '/items/' + encodeURIComponent(key) + '/draft', reset ? { ...query, reset: '1' } : query);
			if (mine !== templateSeq || (state.dirty && !reset)) {
				return; // changed again meanwhile
			}
			$dialog.find('[data-editor-title]').val(original.title);
			$dialog.find('[data-editor-body]').val(original.body);
			draft.contentSource = original.contentSource;
			await hostBox(original.image);
			if (reset) {
				state.dirty = false;
				state.reset = state.kept;
			}
			sourceLine();
			sizeLine();
		};
		/**
		 * Destination or text changed. The template is written again; a text
		 * changed by hand stays, only its title moves: on top of the text for a
		 * reply (which has no title apart), back in its field for a new topic.
		 */
		let shownTarget = place.target;
		const placeChanged = async () => {
			const $editor = $dialog.find('[data-editor]');
			applyPlace($editor);
			const target = $editor.find('[data-field="target"]').val();
			const custom = state.dirty || (state.kept && !state.reset);
			if (!custom) {
				shownTarget = target;
				await fromTemplate(false);
				return;
			}
			const $title = $dialog.find('[data-editor-title]');
			const $body = $dialog.find('[data-editor-body]');
			if (target === 'topic' && shownTarget !== 'topic' && $title.val()) {
				$body.val('## ' + String($title.val()).replace(/([\\`*_{}[\]()#+!|<>~])/g, '\\$1') + '\n\n' + $body.val());
				$title.val('');
				state.dirty = true;
			} else if (target !== 'topic' && shownTarget === 'topic' && !$title.val()) {
				const heading = /^## (.+)\n+/.exec($body.val());
				if (heading) {
					$title.val(heading[1].replace(/\\([\\`*_{}[\]()#+!|<>~])/g, '$1'));
					$body.val(String($body.val()).slice(heading[0].length));
					state.dirty = true;
				}
			}
			shownTarget = target;
			sizeLine();
		};
		/** Values sent with any action of the editor. */
		const values = () => {
			const out = overridesOf($dialog.find('[data-editor]'));
			if (draft.image && !draft.image.fixed) {
				out.imageChoice = $host.prop('checked') ? 'host' : '';
			}
			if (state.dirty || state.kept || state.reset) {
				const custom = state.dirty || (state.kept && !state.reset);
				out.customTitle = custom && out.target !== 'topic' ? String($dialog.find('[data-editor-title]').val() || '') : '';
				out.customBody = custom ? String($dialog.find('[data-editor-body]').val() || '') : '';
			}
			return out;
		};
		const tooLarge = async () => {
			const bytes = byteSize($dialog.find('[data-editor-body]').val());
			if (bytes > draft.maxBytes) {
				alerts.error(escapeHtml(await common.text('editor.too-large', [Math.ceil(bytes / 1024), Math.floor(draft.maxBytes / 1024)])));
				return true;
			}
			return false;
		};
		/** Fills the preview, if it is the tab shown. The last one asked wins. */
		let previewAsked = 0;
		const showPreview = async () => {
			const $preview = $dialog.find('[data-editor-preview]');
			if ($preview.hasClass('d-none')) {
				return;
			}
			previewAsked += 1;
			const mine = previewAsked;
			// What is shown stays, dimmed, until the new one comes.
			if ($preview.children().length) {
				$preview.addClass('opacity-50');
			} else {
				$preview.html('<i class="fa fa-spinner fa-spin"></i>');
			}
			let html;
			try {
				const preview = await api.post(API + '/items/' + encodeURIComponent(key) + '/preview', values());
				html = '<div class="fw-semibold mb-2">' + escapeHtml(preview.title) + '</div>' + await previewHtml(preview);
			} catch (err) {
				html = '<div class="alert alert-danger text-sm">' + escapeHtml(await common.translateText(err.message)) + '</div>';
			}
			if (mine === previewAsked) {
				$preview.removeClass('opacity-50').html(html);
			}
		};
		const busy = (on) => {
			$dialog.find('.modal-footer button').prop('disabled', on);
		};
		/** Runs an action; the window closes once it is done. */
		const run = async (action) => {
			if (await tooLarge()) {
				return;
			}
			const body = values();
			let at = null;
			if (action === 'schedule') {
				const answer = await askDate(await tx('queue.schedule'), 0);
				if (!answer) {
					return;
				}
				at = answer.at;
			}
			busy(true);
			try {
				if (action === 'publish' || action === 'schedule') {
					// Same checks as the publication (category, bot, tags, length): a problem
					// is shown here, the window stays open and nothing is decided.
					await api.post(API + '/items/' + encodeURIComponent(key) + '/preview', body);
				}
				let result;
				if (action === 'save') {
					result = await api.put(API + '/items/' + encodeURIComponent(key), body);
				} else {
					const url = API + '/items/' + encodeURIComponent(key) + '/' + action;
					// Nothing is decided before the questions are answered: the window stays open.
					result = await decide(url, at === null ? body : { ...body, at });
					if (!result) {
						busy(false);
						return;
					}
				}
				if (result && result.test) {
					alerts.success(escapeHtml(await common.text('queue.done.test', [result.test.title])));
				} else if (result && result.status === 'failed') {
					alerts.error(await common.storedError(result.error));
				} else if (result && result.status === 'moderation') {
					alerts.success(escapeHtml(await common.text('queue.done.moderation')));
				} else if (result && result.partsError) {
					alerts.error(escapeHtml(await common.text('queue.parts-error', [await common.translateText(result.partsError)])));
				} else {
					alerts.success(escapeHtml(await common.text('queue.done.' + action)));
				}
				state.dirty = false;
				state.reset = false;
				$dialog.modal('hide');
				forgetEdit(key);
				selected.delete(key);
				lengths.clear(); // the text may have changed
				Queue.load();
			} catch (err) {
				busy(false);
				if (await actionFailed(err, key)) {
					// Decided elsewhere: nothing left to do in this window.
					state.dirty = false;
					state.reset = false;
					$dialog.modal('hide');
				}
			}
		};
		const confirmClose = async () => {
			if (!state.dirty && !state.reset) {
				return true;
			}
			const question = await tx('editor.close-confirm');
			return new Promise(resolve => bootbox.confirm(escapeHtml(question), resolve));
		};
		$dialog.find('[data-tags]').each(function () {
			common.initTagBox($(this), tagContext);
		});
		common.bindTags($dialog);
		Topics.bind($dialog, botOfField);
		Markdown.bind($dialog, $dialog.find('[data-editor-body]').get(0)).catch(errorAlert);
		$dialog.on('change', '[data-field="target"], [data-field="targetTid"], [data-field="textChoice"]', function () {
			placeChanged().then(showPreview).catch(errorAlert);
			if ($(this).attr('data-field') === 'target') {
				openMissingTopic($dialog.find('[data-editor]'));
			}
		});
		// Every other field: the preview says what would be published now.
		$dialog.on('change', '[data-field="cid"], [data-field="botUid"], [data-field="tags"]', () => {
			showPreview();
		});
		let titleTimer = 0;
		$dialog.on('input', '[data-editor-title]', () => {
			clearTimeout(titleTimer);
			titleTimer = setTimeout(showPreview, 500);
		});
		$dialog.on('input', '[data-editor-title], [data-editor-body]', () => {
			state.dirty = true;
			sourceLine();
			sizeLine();
		});
		$dialog.on('click', '[data-editor-tab]', async function () {
			const tab = $(this).attr('data-editor-tab');
			$dialog.find('[data-editor-tab]').removeClass('active');
			$(this).addClass('active');
			const $body = $dialog.find('[data-editor-body], [data-md-bar]');
			if (tab === 'write') {
				$dialog.find('[data-editor-preview]').addClass('d-none');
				$body.removeClass('d-none');
				return;
			}
			if (await tooLarge()) {
				return;
			}
			$body.addClass('d-none');
			$dialog.find('[data-editor-preview]').removeClass('d-none');
			await showPreview();
		});
		// An image that only shows once hosted (http, blocked by its site) is not in the text yet.
		$host.on('change', () => {
			const $body = $dialog.find('[data-editor-body]');
			if ($host.prop('checked') && draft.image && !String($body.val()).includes(draft.image.url)) {
				$body.val('![](' + draft.image.url + ')\n\n' + $body.val());
				state.dirty = true;
				sourceLine();
				sizeLine();
			}
			showPreview();
		});
		await hostBox(draft.image);
		await sourceLine();
		await sizeLine();
	}

	/**
	 * "Publier avec mon compte": the forum's composer opens in a new tab,
	 * filled in. False when a question was asked first (image that will not
	 * show, probable duplicate): the composer then opens from the answer.
	 */
	async function compose(key, $card, answers = {}) {
		// Opened at once (inside the click), filled when the server answers:
		// browsers block windows opened later.
		const win = window.open('about:blank', '_blank');
		try {
			const body = { ...overridesOf($card), ...answers };
			const result = await api.post(API + '/items/' + encodeURIComponent(key) + '/compose', body);
			const again = (answer) => {
				compose(key, $card, { ...answers, ...answer }).then((done) => {
					if (done) {
						forgetEdit(key);
						selected.delete(key);
						Queue.load();
					}
				}).catch(err => actionFailed(err, key));
			};
			if (result && result.imageProblem) {
				if (win) {
					win.close();
				}
				await askImageChoice(result.imageProblem, choice => again({ imageChoice: choice }));
				return false;
			}
			if (result && result.duplicate) {
				if (win) {
					win.close();
				}
				await confirmDuplicate(result.duplicate, () => again({ allowDuplicate: '1' }));
				return false;
			}
			if (win) {
				win.opener = null;
				win.location.href = result.url;
				alerts.success(escapeHtml(await common.text(result.reply ? 'queue.done.compose-reply' : 'queue.done.compose', [result.tags.join(', ')])));
			} else {
				// New tabs blocked by the browser: a link instead (the ACP page stays).
				alerts.alert({
					type: 'info',
					timeout: 60000,
					title: '',
					message: '<a href="' + escapeHtml(result.url) + '" target="_blank" rel="noopener">' + escapeHtml(await common.text('queue.compose-open')) + '</a>',
				});
			}
			if (result.length > result.max) {
				alerts.alert({ type: 'warning', timeout: 15000, title: '', message: escapeHtml(await common.text('queue.compose-too-long', [result.length, result.max])) });
			}
		} catch (err) {
			if (win) {
				win.close();
			}
			throw err;
		}
		return true;
	}

	/** "Vérifier": the image as it will be used (remote, or hosted when that was chosen). */
	async function checkCardImage(item, $card) {
		if (!item) {
			return;
		}
		$card.find('[data-item-action="image-check"]').prop('disabled', true).find('.fa').addClass('fa-spin');
		const { imageChoice } = overridesOf($card);
		const result = await api.post(API + '/items/' + encodeURIComponent(item.key) + '/image-check', imageChoice ? { imageChoice } : {});
		if (imageChoice) {
			item.imageCheckHosted = result.image;
		} else {
			item.imageCheck = result.image;
			item.imageMode = result.image.mode;
		}
		await refreshCard(item);
	}

	async function act(action, key) {
		const $card = cardOf(key);
		const item = itemOf(key);
		const url = API + '/items/' + encodeURIComponent(key) + '/' + action;
		try {
			if (action === 'preview') {
				return showPreview(key, $card);
			}
			if (action === 'edit') {
				return openEditor(key);
			}
			if (action === 'image-check') {
				$card.find('[data-item-action="image-check"]').prop('disabled', true).find('.fa').addClass('fa-spin');
				await checkCardImage(item, $card);
				return;
			}
			if (isMemory(key) && ['image-host', 'image-unhost'].includes(action)) {
				// Undecided article: kept by this page, sent with the decision.
				const values = { ...overridesOf($card) };
				delete values.imageChoice;
				rememberEdit(key, action === 'image-host' ? { ...values, imageChoice: 'host' } : values);
				await refreshCard(item);
				if (action === 'image-host') {
					await checkCardImage(item, cardOf(key));
				}
				return;
			}
			if (action === 'image-host') {
				await api.put(API + '/items/' + encodeURIComponent(key), { imageChoice: 'host' });
				await api.post(API + '/items/' + encodeURIComponent(key) + '/image-check', {});
				await Queue.load({ quiet: true });
				return;
			}
			if (['image-restore', 'image-unhost'].includes(action)) {
				await api.put(API + '/items/' + encodeURIComponent(key), { imageChoice: '' });
				await Queue.load({ quiet: true });
				return;
			}
			if (action === 'remove') {
				const question = await tx('queue.remove-confirm');
				const confirmed = await new Promise(resolve => bootbox.confirm(escapeHtml(question), resolve));
				if (!confirmed) {
					return;
				}
			}
			$card.find('button').prop('disabled', true);
			if (action === 'schedule') {
				const answer = await askDate(await tx('queue.schedule'), item && item.scheduledAt);
				if (!answer) {
					$card.find('button').prop('disabled', false);
					return;
				}
				const scheduled = await decide(url, { ...overridesOf($card), at: answer.at });
				if (!scheduled) {
					$card.find('button').prop('disabled', false);
					return;
				}
				alerts.success(escapeHtml(await common.text('queue.done.schedule')));
			} else if (action === 'compose') {
				if (!(await compose(key, $card))) {
					$card.find('button').prop('disabled', false);
					return;
				}
			} else {
				let result;
				if (action === 'publish' || action === 'publish-noimage') {
					// Nothing is decided before the questions are answered.
					const body = action === 'publish' ? overridesOf($card) : { ...overridesOf($card), imageChoice: 'none' };
					result = await decide(API + '/items/' + encodeURIComponent(key) + '/publish', body);
					if (!result) {
						$card.find('button').prop('disabled', false);
						return;
					}
					action = 'publish';
				} else {
					result = await api.post(url, action === 'hold' ? overridesOf($card) : {});
				}
				if (result && result.test) {
					alerts.success(escapeHtml(await common.text('queue.done.test', [result.test.title])));
				} else if (result && result.status === 'failed') {
					alerts.error(await common.storedError(result.error));
				} else if (result && result.status === 'moderation') {
					alerts.success(escapeHtml(await common.text('queue.done.moderation')));
				} else if (result && result.partsError) {
					alerts.error(escapeHtml(await common.text('queue.parts-error', [await common.translateText(result.partsError)])));
				} else {
					alerts.success(escapeHtml(await common.text('queue.done.' + action)));
				}
			}
			forgetEdit(key);
			selected.delete(key);
			await Queue.load();
		} catch (err) {
			$card.find('button').prop('disabled', false);
			actionFailed(err, key);
		}
	}

	/**
	 * A card changed. Not decided yet: kept in this page (nothing stored).
	 * Decided: saved at once; a reload waits for the save.
	 */
	function cardChanged($card) {
		const key = $card.attr('data-key');
		showLength($card);
		if (lengthKey($card)) {
			askLength(key);
		}
		if (isMemory(key)) {
			rememberEdit(key, overridesOf($card));
			if (!$card.find('[data-changed]').length) {
				tx('queue.changed').then((label) => {
					$card.find('.fw-semibold').first().append(' <span class="badge text-bg-warning fp-changed" data-changed>' + escapeHtml(label) + '</span>');
				});
			}
			return;
		}
		const save = api.put(API + '/items/' + encodeURIComponent(key), overridesOf($card))
			.catch(errorAlert)
			.finally(() => saving.delete(save));
		saving.add(save);
	}

	/* ---------- catch-up ---------- */

	async function openCatchup() {
		const $card = $tab.find('[data-catchup-card]').removeClass('d-none');
		const $f = $tab.find('[data-queue-filters]');
		$card.find('[name="cfrom"]').val($f.find('[name="from"]').val());
		$card.find('[name="cto"]').val($f.find('[name="to"]').val());
		$card.find('[name="cfid"]').val($f.find('[name="fid"]').val());
		const note = options.storageMode === 'ephemeral' && data.oldest ?
			await tx('queue.ephemeral-note', [common.formatDate(data.oldest)]) : '';
		$card.find('[data-catchup-intro]').text((await tx('catchup.intro')) + (note ? ' ' + note : ''));
		Bar.closeFilters();
		$card.get(0).scrollIntoView({ behavior: 'smooth', block: 'start' });
	}

	async function loadCatchup() {
		const $card = $tab.find('[data-catchup-card]');
		const query = {
			status: 'new',
			from: common.dayStart($card.find('[name="cfrom"]').val()) || '',
			to: common.dayEnd($card.find('[name="cto"]').val()) || '',
			fid: $card.find('[name="cfid"]').val() || '',
			sort: 'asc',
			perPage: 100,
		};
		try {
			let list = [];
			for (let page = 1; page <= CATCHUP_MAX_PAGES; page += 1) {
				// eslint-disable-next-line no-await-in-loop
				const result = await api.get(API + '/items', { ...query, page: page });
				list = list.concat(result.items);
				if (page >= result.pageCount) {
					break;
				}
			}
			$card.data('query', query);
			const groups = new Map();
			list.forEach((item) => {
				const feedKey = item.feedName || '-';
				const day = item.date ? new Date(item.date).toLocaleDateString() : '-';
				if (!groups.has(feedKey)) {
					groups.set(feedKey, new Map());
				}
				const days = groups.get(feedKey);
				days.set(day, (days.get(day) || []).concat(item));
			});
			let html = '';
			groups.forEach((days, feedName) => {
				html += '<div class="fw-semibold mt-2">' + escapeHtml(feedName) + '</div>';
				days.forEach((dayItems, day) => {
					html += '<div class="text-xs text-secondary mt-1">' + escapeHtml(day) + '</div>';
					dayItems.forEach((item) => {
						html += '<div class="form-check text-sm"><input class="form-check-input" type="checkbox" data-catchup-key="' + escapeHtml(item.key) + '" id="fp-c-' + escapeHtml(item.key) + '">' +
							'<label class="form-check-label" for="fp-c-' + escapeHtml(item.key) + '">' + escapeHtml(item.title) + '</label></div>';
					});
				});
			});
			$card.find('[data-catchup-list]').html(html || '<p class="text-sm text-secondary">' + escapeHtml(await common.text('queue.empty.new')) + '</p>');
			$card.find('[data-catchup-actions]').toggleClass('d-none', !list.length);
		} catch (err) {
			errorAlert(err);
		}
	}

	async function applyCatchup() {
		const $card = $tab.find('[data-catchup-card]');
		const query = $card.data('query') || {};
		const chosen = $card.find('[data-catchup-key]:checked').map(function () {
			return $(this).attr('data-catchup-key');
		}).get();
		const refused = $card.find('[data-catchup-key]:not(:checked)').map(function () {
			return $(this).attr('data-catchup-key');
		}).get();
		const message = await tx('catchup.confirm', [chosen.length, refused.length]);
		bootbox.confirm(escapeHtml(message), async (ok) => {
			if (!ok) {
				return;
			}
			try {
				const result = await api.post(API + '/items/catchup', {
					from: query.from, to: query.to, fid: query.fid, publish: chosen, skip: refused,
					useArticleDate: $card.find('[name="cdate"]:checked').val() === 'article',
				});
				alerts.success(escapeHtml(await common.text('catchup.done', [result.published, result.skipped])));
				if (result.failed) {
					alerts.error(escapeHtml(await common.text('catchup.failed', [result.failed])) + ' ' + await common.storedError(result.errors[0]));
				}
				$card.addClass('d-none');
				Queue.load();
			} catch (err) {
				errorAlert(err);
			}
		});
	}

	/* ---------- keyboard ---------- */

	async function showHelp() {
		const keysHelp = ['j', 'k', 'p', 'i', 'e', 's', 'x', 'h'];
		const shift = escapeHtml(await common.text('queue.key-shift'));
		const rows = await Promise.all(keysHelp.map(async k => '<tr><td><kbd>' + (k === 'h' ? '?</kbd> (' + shift + ') / <kbd>H' : k.toUpperCase()) +
			'</kbd></td><td>' + escapeHtml(await common.text('queue.key.' + k)) + '</td></tr>'));
		bootbox.dialog({
			title: escapeHtml(await common.text('queue.shortcuts')),
			message: '<p class="text-sm text-secondary">' + escapeHtml(await common.text('queue.shortcuts-intro')) + '</p>' +
				'<table class="table table-sm mb-0">' + rows.join('') + '</table>',
			onEscape: true,
			backdrop: true,
		});
	}

	function focusCard(index) {
		const $cards = $tab.find('.fp-item');
		if (!$cards.length) {
			return;
		}
		focusIndex = Math.max(0, Math.min(index, $cards.length - 1));
		$cards.removeClass('fp-focus');
		const el = $cards.eq(focusIndex).addClass('fp-focus').get(0);
		el.scrollIntoView({ block: 'nearest' });
	}

	function onKey(e) {
		const target = e.target || {};
		if (!$tab || !$tab.hasClass('active') || e.ctrlKey || e.metaKey || e.altKey ||
			/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName || '') || target.isContentEditable || $('.modal.show').length) {
			return;
		}
		// e.key is the character typed, whatever the keyboard layout ("?" is
		// Shift+, on AZERTY): "?" and "h" both open the help.
		const key = String(e.key || '').toLowerCase();
		const $cards = $tab.find('.fp-item');
		const $card = focusIndex >= 0 ? $cards.eq(focusIndex) : $();
		const map = { p: 'publish', i: 'skip', e: 'edit', s: 'schedule' };
		if (key === 'j') {
			focusCard(focusIndex + 1);
		} else if (key === 'k') {
			focusCard(focusIndex - 1);
		} else if (key === 'x' && $card.length) {
			$card.find('[data-select]').trigger('click');
		} else if (map[key] && $card.length && $card.find('[data-item-action="' + map[key] + '"]').length) {
			act(map[key], $card.attr('data-key'));
		} else if (key === '?' || key === 'h') {
			showHelp();
		} else {
			return;
		}
		e.preventDefault();
	}

	/** Filters changed: first page, nothing ticked, new list. */
	function applyFilters() {
		clearTimeout(filterTimer);
		const typing = $tab.find('[data-queue-filters] [type="date"]').get()
			.some(el => el.value && parseInt(el.value, 10) < 1970); // year typed halfway ("0002")
		if (typing) {
			return;
		}
		current.page = 1;
		clearSelection();
		Bar.listChanged();
		Queue.load();
	}

	/* ---------- init ---------- */

	Queue.init = function ($root) {
		lengths.clear(); // NodeBB's longest message may have changed since the last visit
		$tab = $root.find('#fp-queue');
		if (!$tab.length) {
			return;
		}
		// Status tabs carry their own attribute so that clicks inside an
		// article card (selects, tag field, buttons) never reach this handler.
		$tab.on('click', '[data-queue-status]', function () {
			current = { status: $(this).attr('data-queue-status'), page: 1 };
			$tab.find('[data-queue-status]').removeClass('active');
			$(this).addClass('active');
			clearSelection();
			Bar.listChanged();
			Queue.load();
		});
		// A filter applies as soon as it changes; text and dates wait for the end of the typing.
		$tab.on('submit', '[data-queue-filters]', (e) => {
			e.preventDefault();
			applyFilters();
		});
		$tab.on('change', '[data-queue-filters] select', applyFilters);
		$tab.on('input', '[data-queue-filters] [name="q"], [data-queue-filters] [type="date"]', () => {
			clearTimeout(filterTimer);
			filterTimer = setTimeout(applyFilters, FILTER_DELAY_MS);
		});
		$tab.on('keydown', '[data-queue-filters] input', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				applyFilters();
			}
		});
		$tab.on('click', '[data-pager="queue"] [data-pager-go]', function () {
			const step = $(this).attr('data-pager-go') === 'prev' ? -1 : 1;
			const page = Math.min(Math.max(1, current.page + step), data.pageCount);
			if (page !== current.page) {
				current.page = page;
				Queue.load();
			}
		});
		$tab.on('click', '[data-queue-action]', function () {
			switch ($(this).attr('data-queue-action')) {
				case 'reset':
					clearTimeout(filterTimer);
					$tab.find('[data-queue-filters]').get(0).reset();
					current.page = 1;
					clearSelection();
					Bar.listChanged();
					Queue.load();
					break;
				case 'refresh': Queue.load({ reloadOptions: true }); break;
				case 'select-filter':
					selectFilter = true;
					updateBulk();
					break;
				case 'catchup': openCatchup(); break;
				case 'help': showHelp(); break;
				case 'clear': clearTab(); break;
			}
		});
		$tab.on('change', '[data-select]', function () {
			const key = $(this).closest('.fp-item').attr('data-key');
			selectFilter = false;
			if (this.checked) {
				selected.add(key);
			} else {
				selected.delete(key);
			}
			updateBulk();
		});
		$tab.on('change', '[data-queue-select-page]', function () {
			selectFilter = false;
			data.items.forEach(item => (this.checked ? selected.add(item.key) : selected.delete(item.key)));
			$tab.find('[data-select]').prop('checked', this.checked);
			updateBulk();
		});
		$tab.on('click', '[data-bulk]', function () {
			runBulk($(this).attr('data-bulk'));
		});
		// Choosing a category asks for the confirmation; the list then goes back to its name.
		$tab.on('change', '[data-bulk-cid]', async function () {
			if (this.value) {
				await runBulk('category');
				this.value = '';
			}
		});
		$tab.on('click', '[data-item-action]', function () {
			act($(this).attr('data-item-action'), $(this).closest('.fp-item').attr('data-key'));
		});
		$tab.on('change', '.fp-item [data-field]', function () {
			const $card = $(this).closest('.fp-item');
			applyPlace($card);
			cardChanged($card);
			if ($(this).attr('data-field') === 'target') {
				openMissingTopic($card);
			}
		});
		Topics.bind($tab, botOfField);
		common.bindTags($tab);
		common.preloadTags();
		$tab.on('click', '[data-catchup-action]', function () {
			switch ($(this).attr('data-catchup-action')) {
				case 'load': loadCatchup(); break;
				case 'apply': applyCatchup(); break;
				default: $tab.find('[data-catchup-card]').addClass('d-none');
			}
		});
		$(document).off('keydown.fpqueue').on('keydown.fpqueue', onKey);
		listenElsewhere();
	};

	// Once, when the module loads (everything above is defined by now).
	loadEdits();

	return Queue;
});
