'use strict';

/*
 * public/common.js
 * Rôle : petits outils partagés par les scripts de l'ACP du plugin
 * (traduction, échappement HTML, dates).
 * Ne fait pas : aucun appel réseau, aucun accès au DOM.
 * Attention : tout texte venant du serveur ou d'un flux passe par
 * escapeHtml() avant d'être inséré dans la page.
 */

define('admin/plugins/feed-publisher/common', ['translator', 'alerts', 'autocomplete'], function (translator, alerts, autocomplete) {
	const NS = 'feed-publisher';
	const common = { NS: NS, API: '/plugins/' + NS };

	/**
	 * Translates a key of the plugin namespace, with optional arguments.
	 * The result is HTML safe (NodeBB's translator escapes the arguments):
	 * insert it with .html(), or decode nothing before .text().
	 */
	common.tx = function (key, args) {
		const suffix = args && args.length ?
			', ' + args.map(a => String(a === undefined || a === null ? '' : a).replace(/[[\],%]/g, '')).join(', ') :
			'';
		return translator.translate('[[' + NS + ':' + key + suffix + ']]');
	};

	common.escapeHtml = function (value) {
		return String(value === undefined || value === null ? '' : value)
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;')
			.replace(/'/g, '&#39;');
	};

	/** Local date and time, or '' for 0. */
	common.formatDate = function (ms) {
		return ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '';
	};

	common.formatDay = function (ms) {
		return ms ? new Date(ms).toLocaleDateString(undefined, { dateStyle: 'short' }) : '';
	};

	/**
	 * Field keys listed at the end of a "values refused: a b c" error.
	 * Works whether the message was translated or not.
	 */
	common.fieldsFromError = function (err, known) {
		const message = String((err && err.message) || '');
		const tail = message.slice(message.lastIndexOf(':') + 1).replace(/\]\]$/, '');
		return tail.split(/[\s,]+/).filter(word => known.includes(word));
	};

	/**
	 * HTML entities back to plain text. The translator escapes the arguments
	 * of a message (tx output is safe HTML): code that escapes its strings
	 * itself, or shows them with .text(), uses plain text instead.
	 * A <textarea> decodes entities without running anything.
	 */
	common.plain = function (html) {
		const el = document.createElement('textarea');
		el.innerHTML = String(html === undefined || html === null ? '' : html);
		return el.value;
	};

	/** Shows an error of the API (already translated by the server, or a translation token). */
	common.errorAlert = function (err) {
		alerts.error(err && err.message ? err.message : err);
	};

	/** tx() as plain text: to be escaped (escapeHtml) or shown with .text(). */
	common.text = async function (key, args) {
		return common.plain(await common.tx(key, args));
	};

	/** Translates a raw text that may hold [[...]] tokens (server errors). */
	common.translateRaw = function (text) {
		return translator.translate(String(text || ''));
	};

	/** translateRaw() as plain text. */
	common.translateText = async function (text) {
		return common.plain(await common.translateRaw(text));
	};

	/** An error stored with an article, ready for an alert: it may hold any text. */
	common.storedError = async function (text) {
		return common.escapeHtml(await common.translateText(text));
	};

	/**
	 * Markdown excerpt shown as plain reading text: link text without its
	 * address, no ** or _ markers, no escaping backslashes.
	 */
	common.readable = function (markdown) {
		return String(markdown || '')
			.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
			.replace(/\*\*([^*]+)\*\*/g, '$1')
			.replace(/(^|\s)_([^_]+)_(?=\s|[.,;:!?]|$)/g, '$1$2')
			.replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1');
	};

	/** Local day bounds of an <input type="date"> value (0 when empty). */
	common.dayStart = function (value) {
		return value ? new Date(value + 'T00:00:00').getTime() : 0;
	};
	common.dayEnd = function (value) {
		return value ? new Date(value + 'T23:59:59.999').getTime() : 0;
	};

	/**
	 * Same pager everywhere: "Page 2 sur 5 (120)" on the left, then three
	 * boxes of the same size: previous, current page, next. The arrows are
	 * greyed out at both ends.
	 * The markup lives in the templates (queue.tpl, journal.tpl).
	 * @param {jQuery} $nav element holding [data-pager-info], [data-pager-current] and [data-pager-go]
	 */
	common.renderPager = async function ($nav, page, pageCount, total) {
		$nav.find('[data-pager-info]').text(await common.tx('pager.info', [page, pageCount, total]));
		$nav.find('[data-pager-current]').text(page + ' / ' + pageCount);
		$nav.find('[data-pager-go="prev"]').prop('disabled', page <= 1);
		$nav.find('[data-pager-go="next"]').prop('disabled', page >= pageCount);
	};

	/* ---------- tags as pills (queue cards, feed form) ---------- */

	const TAGS_MAX_CHARS = 200;
	const TAG_MAX_CHARS = 100;

	common.splitTags = function (text) {
		return String(text || '').split(/[,;\n]+/).map(t => t.trim()).filter(Boolean);
	};

	function tagPill(tag) {
		return '<span class="badge text-bg-light border fp-tag" data-tag="' + common.escapeHtml(tag) + '">' + common.escapeHtml(tag) +
			' <button type="button" class="btn-close fp-tag-remove" data-tag-remove aria-label="x"></button></span>';
	}

	/**
	 * Markup of a tag field: pills, a text input, and a hidden input that
	 * holds "a, b, c" (what is sent). `hidden` = the attributes of that input.
	 */
	common.tagsHtml = async function (tagsText, hidden, inputId) {
		const list = common.splitTags(tagsText);
		const placeholder = common.plain(await common.tx('queue.add-tag'));
		const label = common.plain(await common.tx('feeds.field.tags'));
		return '<div class="form-control form-control-sm d-flex flex-wrap gap-1 align-items-center fp-tags" data-tags>' +
			list.map(tagPill).join('') +
			'<input class="fp-tag-input flex-grow-1" type="text" data-tag-input maxlength="' + TAG_MAX_CHARS + '" autocomplete="off"' +
			(inputId ? ' id="' + common.escapeHtml(inputId) + '"' : '') +
			' placeholder="' + common.escapeHtml(placeholder) + '" aria-label="' + common.escapeHtml(label) + '">' +
			'<input type="hidden" ' + hidden + ' value="' + common.escapeHtml(list.join(', ')) + '">' +
			'</div>';
	};

	function tagsOf($box) {
		return $box.find('[data-tag]').map(function () {
			return $(this).attr('data-tag');
		}).get();
	}

	/** Replaces the pills; the hidden input changes and says so ("change"). */
	common.setTags = function ($box, list) {
		$box.find('[data-tag]').remove();
		$box.find('[data-tag-input]').before(list.map(tagPill).join(''));
		$box.find('input[type="hidden"]').val(list.join(', ')).trigger('change');
	};

	/** Adds the tags typed or pasted (comma separated). */
	common.addTags = async function ($box, text) {
		const list = tagsOf($box);
		const known = new Set(list.map(t => t.toLowerCase()));
		let changed = false;
		for (const tag of common.splitTags(text)) {
			const value = tag.slice(0, TAG_MAX_CHARS);
			if (known.has(value.toLowerCase())) {
				continue;
			}
			if (list.concat(value).join(', ').length > TAGS_MAX_CHARS) {
				// eslint-disable-next-line no-await-in-loop
				alerts.error(common.escapeHtml(common.plain(await common.tx('queue.tags-too-long', [TAGS_MAX_CHARS]))));
				break;
			}
			list.push(value);
			known.add(value.toLowerCase());
			changed = true;
		}
		if (changed) {
			common.setTags($box, list);
		}
		return changed;
	};

	/** Loads the autocompletion library ahead, so that the first suggestion comes fast. */
	common.preloadTags = function () {
		if (window.app && typeof app.loadJQueryUI === 'function') {
			app.loadJQueryUI(() => {});
		}
	};

	/**
	 * Suggestions for one tag field. `context($box)` gives { cid, whitelist }:
	 * with a whitelist, only its tags; otherwise NodeBB's own tag search
	 * (which checks the person's rights on the category).
	 */
	common.initTagBox = function ($box, context) {
		const $input = $box.find('[data-tag-input]');
		autocomplete.init({
			input: $input,
			minLength: 1,
			delay: 80,
			source: (request, response) => {
				const { cid, whitelist } = context($box);
				const chosen = new Set(tagsOf($box).map(t => t.toLowerCase()));
				const fresh = t => !chosen.has(String(t).toLowerCase());
				const term = String(request.term || '').trim().toLowerCase();
				if (whitelist && whitelist.length) {
					response(whitelist.filter(t => t.toLowerCase().includes(term) && fresh(t)).slice(0, 10));
					return;
				}
				socket.emit('topics.autocompleteTags', { query: term, cid: cid || 0 }, (err, list) => {
					response(err || !Array.isArray(list) ? [] : list.filter(fresh).slice(0, 10));
				});
			},
			onSelect: (event, ui) => {
				event.preventDefault();
				common.addTags($box, ui.item.value);
				$input.val('');
			},
		});
	};

	/**
	 * Keyboard and mouse of every tag field inside $root (bound once): Enter
	 * or comma adds, Backspace on an empty field removes the last one,
	 * leaving the field adds what was typed, the cross removes a pill.
	 */
	common.bindTags = function ($root) {
		$root.on('keydown', '[data-tag-input]', function (e) {
			const $input = $(this);
			const $box = $input.closest('[data-tags]');
			if ((e.key === 'Enter' || e.key === ',') && !$('.ui-autocomplete:visible .ui-state-active').length) {
				e.preventDefault();
				common.addTags($box, $input.val()).then(() => $input.val(''));
			} else if (e.key === 'Backspace' && !$input.val()) {
				const list = tagsOf($box);
				if (list.length) {
					common.setTags($box, list.slice(0, -1));
				}
			}
		});
		$root.on('input', '[data-tag-input]', function () {
			const $input = $(this);
			if (/[,;\n]/.test($input.val())) {
				common.addTags($input.closest('[data-tags]'), $input.val()).then(() => $input.val(''));
			}
		});
		$root.on('blur', '[data-tag-input]', function () {
			const $input = $(this);
			if ($input.val().trim()) {
				common.addTags($input.closest('[data-tags]'), $input.val()).then(() => $input.val(''));
			}
		});
		$root.on('click', '[data-tag-remove]', function (e) {
			e.preventDefault();
			const $box = $(this).closest('[data-tags]');
			$(this).closest('[data-tag]').remove();
			common.setTags($box, tagsOf($box));
		});
		$root.on('click', '[data-tags]', function (e) {
			if (e.target === this) {
				$(this).find('[data-tag-input]').trigger('focus');
			}
		});
	};

	return common;
});
