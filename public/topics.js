'use strict';

/*
 * public/topics.js
 * Rôle : choix d'un sujet existant (carte d'un article, fenêtre « Éditer »,
 * formulaire d'un flux) : un champ qui montre le sujet choisi et un bouton
 * qui ouvre la recherche (par titre, ou en collant l'adresse d'un sujet).
 * Ne fait pas : aucune vérification fiable. Le serveur ne propose que les
 * sujets que la personne peut lire et où le bot peut répondre, et revérifie
 * tout à la publication.
 * Attention : les titres viennent du forum, ils sont échappés.
 */

define('admin/plugins/feed-publisher/topics', [
	'api', 'bootbox', 'admin/plugins/feed-publisher/common',
], function (api, bootbox, common) {
	const Topics = {};
	const { escapeHtml, API } = common;
	const SEARCH_DELAY_MS = 350;
	const MAX_KNOWN = 2000;
	/** Topics this page has seen: tid -> { tid, title, url, category, problem } (hidden: not readable). */
	const known = new Map();

	/** Keeps the topics given by the server with a list (an object: tid -> topic). */
	Topics.remember = function (topics) {
		Object.values(topics || {}).filter(Boolean).forEach((topic) => {
			known.delete(String(topic.tid));
			known.set(String(topic.tid), topic);
		});
		while (known.size > MAX_KNOWN) {
			known.delete(known.keys().next().value);
		}
	};

	/** Asks for the topics this page does not know (kept by the browser tab from an earlier page). */
	Topics.load = async function (tids) {
		const missing = Array.from(new Set(tids.map(String))).filter(tid => /^[1-9]\d*$/.test(tid) && !known.has(tid)).slice(0, 100);
		if (missing.length) {
			Topics.remember((await api.get(API + '/topics/info', { tids: missing.join(',') })).topics);
		}
	};

	Topics.title = function (tid) {
		const topic = known.get(String(tid));
		return (topic && topic.title) || '';
	};

	/** Chosen topic: linked title, category, and why it refuses replies when it does. */
	Topics.html = async function (tid) {
		if (!(parseInt(tid, 10) > 0)) {
			return '<span class="text-secondary">' + escapeHtml(await common.text('target.none')) + '</span>';
		}
		const topic = known.get(String(tid));
		if (!topic || topic.hidden || !topic.title) {
			const key = topic && topic.problem === 'missing' ? 'target.missing' : 'target.hidden';
			return '<span class="text-warning-emphasis">' + escapeHtml(await common.text(key)) + '</span>';
		}
		return '<a class="fw-semibold" href="' + escapeHtml(topic.url) + '" target="_blank" rel="noopener">' + escapeHtml(topic.title) + '</a>' +
			(topic.category ? ' <span class="text-secondary">(' + escapeHtml(topic.category) + ')</span>' : '') +
			(topic.problem ? ' <span class="badge text-bg-warning">' + escapeHtml(await common.text('target.problem.' + topic.problem)) + '</span>' : '');
	};

	/** Field: the chosen topic, a button, and the hidden input that is sent (`hidden`: its attributes). */
	Topics.fieldHtml = async function (tid, hidden) {
		const value = parseInt(tid, 10) || 0;
		return '<div class="d-flex flex-wrap gap-2 align-items-center text-sm" data-topic-field>' +
			'<button class="btn btn-sm btn-light" type="button" data-topic-pick><i class="fa fa-magnifying-glass"></i> <span data-topic-button>' +
			escapeHtml(await common.text(value ? 'target.change' : 'target.pick')) + '</span></button>' +
			'<span class="min-w-0 text-break" data-topic-chosen>' + await Topics.html(value) + '</span>' +
			'<input type="hidden" ' + hidden + ' value="' + (value || '') + '"></div>';
	};

	/** Opens the search for a field; the hidden input then says "change". */
	Topics.choose = async function ($field, botUid) {
		const topic = await Topics.pick(botUid);
		if (!topic) {
			return false;
		}
		Topics.remember({ [topic.tid]: topic });
		$field.find('[data-topic-chosen]').html(await Topics.html(topic.tid));
		$field.find('[data-topic-button]').text(await common.text('target.change'));
		$field.removeClass('is-invalid').find('input[type="hidden"]').val(topic.tid).trigger('change');
		return true;
	};

	/** Buttons of every topic field inside $root (bound once). botUidOf($field): bot used for the search. */
	Topics.bind = function ($root, botUidOf) {
		$root.on('click', '[data-topic-pick]', function () {
			const $field = $(this).closest('[data-topic-field]');
			Topics.choose($field, botUidOf($field));
		});
	};

	/** Search window. Gives the topic clicked, or null. */
	Topics.pick = async function (botUid) {
		const text = key => common.text(key);
		const [title, label, help, cancel, start, none] = await Promise.all([
			text('target.dialog-title'), text('target.dialog-label'), text('target.dialog-help'), text('feeds.form-cancel'),
			text('target.dialog-start'), text('target.dialog-empty'),
		]);
		return new Promise((resolve) => {
			let timer = null;
			let seq = 0;
			let found = [];
			const $dialog = bootbox.dialog({
				title: escapeHtml(title),
				message: '<div data-topic-search><label class="form-label text-sm fw-semibold mb-1" for="fp-topic-query">' + escapeHtml(label) + '</label>' +
					'<input class="form-control" id="fp-topic-query" type="search" maxlength="500" autocomplete="off" data-topic-query>' +
					'<div class="form-text mb-2">' + escapeHtml(help) + '</div>' +
					'<div class="list-group" data-topic-results aria-live="polite"><p class="text-sm text-secondary mb-0">' + escapeHtml(start) + '</p></div></div>',
				onEscape: () => resolve(null),
				buttons: { cancel: { label: escapeHtml(cancel), className: 'btn-light', callback: () => resolve(null) } },
			});
			const $results = $dialog.find('[data-topic-results]');
			const note = (message, cls) => $results.html('<p class="text-sm mb-0 ' + cls + '">' + escapeHtml(message) + '</p>');
			const run = async () => {
				const query = String($dialog.find('[data-topic-query]').val() || '').trim();
				seq += 1;
				const mine = seq;
				if (query.length < 2 && !/^\d$/.test(query)) {
					note(start, 'text-secondary');
					return;
				}
				try {
					const result = await api.get(API + '/topics/search', { q: query, botUid: botUid || 0 });
					if (mine !== seq) {
						return; // typed again meanwhile
					}
					found = result.topics;
					if (result.problem) {
						note(await text(result.problem), 'text-danger');
					} else if (!found.length) {
						note(none, 'text-secondary');
					} else {
						$results.html(found.map(topic => '<button type="button" class="list-group-item list-group-item-action text-sm" data-topic-choice="' + topic.tid + '">' +
							'<span class="fw-semibold">' + escapeHtml(topic.title) + '</span> <span class="text-secondary">' + escapeHtml(topic.category) + '</span></button>').join(''));
					}
				} catch (err) {
					if (mine === seq) {
						note(await common.translateText((err && err.message) || err), 'text-danger');
					}
				}
			};
			$dialog.on('input', '[data-topic-query]', () => {
				clearTimeout(timer);
				timer = setTimeout(run, SEARCH_DELAY_MS);
			});
			$dialog.on('keydown', '[data-topic-query]', (e) => {
				if (e.key === 'Enter') {
					e.preventDefault();
					clearTimeout(timer);
					run();
				}
			});
			$dialog.on('click', '[data-topic-choice]', function () {
				const tid = $(this).attr('data-topic-choice');
				resolve(found.find(topic => String(topic.tid) === tid) || null);
				$dialog.modal('hide');
			});
			$dialog.on('shown.bs.modal', () => $dialog.find('[data-topic-query]').trigger('focus'));
		});
	};

	return Topics;
});
