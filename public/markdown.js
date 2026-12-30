'use strict';

/*
 * public/markdown.js
 * Rôle : barre de boutons Markdown de la fenêtre « Éditer » (gras, italique,
 * titre, lien, image, liste, citation, code, tableau) et ses raccourcis
 * (Ctrl ou Cmd + B, I, K).
 * - Markdown.edit() calcule le changement sans toucher à la page : il est
 *   testé sans navigateur (test/markdown.test.js).
 * - Le changement passe par la saisie du navigateur : Ctrl + Z l'annule, et
 *   la fenêtre le voit comme une frappe (événement « input »).
 * Ne fait pas : aucun rendu (l'aperçu vient du forum), aucun envoi d'image.
 */

define('admin/plugins/feed-publisher/markdown', ['admin/plugins/feed-publisher/common'], function (common) {
	const Markdown = {};
	const BUTTONS = [
		['bold', 'bold'], ['italic', 'italic'], ['heading', 'heading'], ['link', 'link'], ['image', 'image'],
		['list', 'list-ul'], ['quote', 'quote-right'], ['code', 'code'], ['table', 'table'],
	];
	const SHORTCUTS = { b: 'bold', i: 'italic', k: 'link' };
	/** Start of a line that is not its text: quote, list, heading. */
	const LINE_MARK = /^(?:\s*(?:>|[-*+](?=\s)|\d+[.)](?=\s)|#{1,6}(?=\s)))*\s*/;
	const RULE = /^\s*(?:([-*_])\s*(?:\1\s*){2,}|`{3,}.*|~{3,}.*)$/;
	const LINE_TOOLS = {
		// "##" is the title of the article in a reply: its parts are one level below.
		heading: { mark: '### ', on: /^### /, old: /^#{1,6}\s+/ },
		list: { mark: '- ', on: /^\s*[-*+]\s+/, old: /^\s*(?:[-*+]|\d+[.)])\s+/ },
		quote: { mark: '> ', on: /^> ?/, old: /^> ?/, blank: true },
	};
	const ADDRESS = /^https?:\/\/\S+$/i;

	const lineStart = (text, at) => text.lastIndexOf('\n', at - 1) + 1;
	const lineEnd = (text, at) => (text.indexOf('\n', at) === -1 ? text.length : text.indexOf('\n', at));
	const run = (text, char) => {
		let n = 0;
		while (n < text.length && text[n] === char) {
			n += 1;
		}
		return n;
	};
	const runBefore = (text, at, char) => {
		let n = 0;
		while (at - n > 0 && text[at - n - 1] === char) {
			n += 1;
		}
		return n;
	};

	/** One replacement out of several edits (in order), and the selection moved with them. */
	function combine(text, edits, a, b) {
		if (!edits.length) {
			return null;
		}
		const from = edits[0].from;
		const to = edits[edits.length - 1].to;
		let insert = '';
		let at = from;
		for (const edit of edits) {
			insert += text.slice(at, edit.from) + edit.insert;
			at = edit.to;
		}
		const moved = (p, taken) => edits.filter(taken).reduce((sum, e) => sum + e.insert.length - (e.to - e.from), p);
		const start = moved(a, e => e.to <= a);
		return { from, to, insert, start, end: Math.max(start, moved(b, e => e.from < b && e.to <= b)) };
	}

	/** New text in place of from..to, with "select" (part of it) selected. */
	function put(from, to, insert, select) {
		const at = from + (select ? insert.indexOf(select) : insert.length);
		return { from, to, insert, start: at, end: at + select.length };
	}

	/** Same, selection counted from the end of the new text. */
	function putEnd(from, to, insert, length, after) {
		const end = from + insert.length - after;
		return { from, to, insert, start: end - length, end };
	}

	/** Selected text of each line, without the marks of the line nor the spaces around. */
	function pieces(text, start, end) {
		const out = [];
		for (let at = lineStart(text, start); at <= end; at = lineEnd(text, at) + 1) {
			const stop = lineEnd(text, at);
			const line = text.slice(at, stop);
			let a = Math.max(start, at + LINE_MARK.exec(line)[0].length);
			let b = Math.min(end, stop);
			while (a < b && /\s/.test(text[a])) {
				a += 1;
			}
			while (b > a && /\s/.test(text[b - 1])) {
				b -= 1;
			}
			// Bold around a whole row would break the table, and a rule is not text.
			if (a < b && !RULE.test(line) && text[a] !== '|') {
				out.push({ a, b });
			}
			if (stop === text.length) {
				break;
			}
		}
		return out;
	}

	/** Marks already around a piece, in or out of the selection: its text and their size, or null. */
	function wrapped(text, piece, kind) {
		const has = n => (kind === 'bold' ? n >= 2 : n === 1 || n >= 3);
		const size = kind === 'bold' ? 2 : 1;
		const inner = text.slice(piece.a, piece.b);
		for (const char of kind === 'bold' ? ['*'] : ['_', '*']) {
			const a = piece.a + run(inner, char);
			const b = piece.b - runBefore(inner, inner.length, char);
			// "**a** and **b**" starts and ends with marks that are not one pair.
			if (a < b && has(Math.min(runBefore(text, a, char), run(text.slice(b), char))) &&
				!text.slice(a, b).includes(char.repeat(size))) {
				return { a, b, size };
			}
		}
		return null;
	}

	function emphasis(kind, text, start, end, word) {
		const found = pieces(text, start, end);
		if (!found.length) {
			if (start !== end && text.slice(start, end).trim()) {
				return null; // a rule or the row of a table
			}
			const mark = kind === 'bold' ? '**' : '_';
			return put(start, start, mark + word + mark, word);
		}
		const marks = found.map(piece => wrapped(text, piece, kind));
		const edits = [];
		const last = found.length - 1;
		if (marks.every(Boolean)) {
			marks.forEach(({ a, b, size }) => edits.push({ from: a - size, to: a, insert: '' }, { from: b, to: b + size, insert: '' }));
			return combine(text, edits, marks[0].a, marks[last].b);
		}
		found.forEach(({ a, b }, i) => {
			if (marks[i]) {
				return;
			}
			const inner = text.slice(a, b);
			let mark = '**';
			if (kind === 'italic') {
				// "_" is not read in the middle of a word.
				const word = /[\p{L}\p{N}_]/u;
				mark = word.test(text[a - 1] || '') || word.test(text[b] || '') || /^_|_$/.test(inner) ? '*' : '_';
			}
			edits.push({ from: a, to: a, insert: mark });
			if (kind === 'bold') {
				// Bold parts inside: one pair is enough. Never in code.
				const inside = Array.from(inner.matchAll(/(`+)[^`]+\1|\*\*/g)).filter(part => part[0] === '**');
				if (inside.length % 2 === 0) {
					inside.forEach(part => edits.push({ from: a + part.index, to: a + part.index + 2, insert: '' }));
				}
			}
			edits.push({ from: b, to: b, insert: mark });
		});
		const change = combine(text, edits, found[0].a, found[last].b);
		if (last > 0) {
			// Several lines: the marks are selected too, a second click finds the same lines.
			change.start = marks[0] ? marks[0].a - marks[0].size : change.from;
			change.end = marks[last] ? change.end + marks[last].b + marks[last].size - found[last].b :
				change.from + change.insert.length;
		}
		return change;
	}

	/** Lines of the selection (a selection that stops at the start of a line leaves it out). */
	function linesOf(text, start, end) {
		const stop = end > start && text[end - 1] === '\n' ? end - 1 : end;
		const from = lineStart(text, start);
		const to = lineEnd(text, Math.max(stop, from));
		const lines = [];
		let at = from;
		for (const line of text.slice(from, to).split('\n')) {
			lines.push({ at, line });
			at += line.length + 1;
		}
		return { from, to, lines };
	}

	/** Blank line needed before / after a block so that its neighbours stay out of it. */
	function gaps(text, from, to, same) {
		const before = from > 0 ? text.slice(lineStart(text, from - 1), from - 1) : '';
		const after = to < text.length ? text.slice(to + 1, lineEnd(text, to + 1)) : '';
		const needs = line => !!line.trim() && !(same && same.test(line));
		return { before: needs(before) ? '\n' : '', after: needs(after) ? '\n' : '' };
	}

	function lineTool(kind, text, start, end, word) {
		const tool = LINE_TOOLS[kind];
		const { from, to, lines } = linesOf(text, start, end);
		const gap = gaps(text, from, to, tool.on);
		const full = lines.filter(({ line }) => line.trim());
		if (!full.length) {
			return put(from, to, gap.before + tool.mark + word + gap.after, word);
		}
		const edits = [];
		let pushed = false;
		if (full.every(({ line }) => tool.on.test(line))) {
			lines.forEach(({ at, line }) => {
				const mark = tool.on.exec(line);
				if (mark) {
					edits.push({ from: at, to: at + mark[0].length, insert: '' });
				}
			});
		} else {
			if (gap.before) {
				edits.push({ from, to: from, insert: gap.before });
			}
			lines.forEach(({ at, line }) => {
				if (line.trim() || tool.blank) {
					const old = kind === 'quote' && !tool.on.test(line) ? null : tool.old.exec(line);
					edits.push({ from: at, to: at + (old ? old[0].length : 0), insert: tool.mark });
				}
			});
			if (gap.after) {
				edits.push({ from: to, to, insert: gap.after });
				pushed = true;
			}
		}
		const change = combine(text, edits, start === end ? Math.max(start, from) : from, start === end ? start : to);
		if (start === end) {
			change.start -= pushed && start === to ? 1 : 0; // stays on its line
			change.end = change.start;
		} else {
			// The marks are part of the selection: a second click finds the same lines.
			change.start = change.from + (edits[0].from === edits[0].to && edits[0].insert === '\n' ? 1 : 0);
		}
		return change;
	}

	const cleanAddress = url => url.replace(/\(/g, '%28').replace(/\)/g, '%29');

	function link(kind, text, start, end, word) {
		let a = start;
		let b = end;
		while (a < b && /\s/.test(text[a])) {
			a += 1;
		}
		while (b > a && /\s/.test(text[b - 1])) {
			b -= 1;
		}
		const inner = text.slice(a, b);
		const open = kind === 'image' ? '![' : '[';
		if (kind === 'link') {
			const known = /^\[([^[\]]+)\]\([^()\s]*\)$/.exec(inner);
			if (known) {
				return put(a, b, known[1], known[1]);
			}
		} else if (inner.includes('](')) {
			return null; // already an image, or a link
		}
		if (ADDRESS.test(inner)) {
			const url = cleanAddress(inner);
			// The description of an image may stay empty, the text of a link may not.
			const label = kind === 'image' ? '' : word;
			const insert = open + label + '](' + url + ')';
			return { from: a, to: b, insert, start: a + open.length, end: a + open.length + label.length };
		}
		const label = inner.replace(/\s*\n\s*/g, ' ') || (kind === 'image' ? '' : word);
		return putEnd(a, b, open + label + '](https://)', 'https://'.length, 1);
	}

	function code(text, start, end, word) {
		const selected = text.slice(start, end);
		if (selected.trim().includes('\n')) {
			const { from, to, lines } = linesOf(text, start, end);
			const fence = /^\s*(`{3,}|~{3,})/;
			const first = fence.exec(lines[0].line);
			if (first && lines.length > 1 && lines[lines.length - 1].line.trim() === first[1]) {
				const body = lines.slice(1, -1).map(({ line }) => line).join('\n');
				return put(from, to, body, body);
			}
			const body = text.slice(from, to);
			const longest = Math.max(2, ...Array.from(body.matchAll(/`+/g), m => m[0].length));
			const mark = '`'.repeat(longest + 1);
			const gap = gaps(text, from, to, null);
			const block = mark + '\n' + body + '\n' + mark;
			return putEnd(from, to, gap.before + block + gap.after, block.length, gap.after.length);
		}
		let a = start;
		let b = end;
		while (a < b && /\s/.test(text[a])) {
			a += 1;
		}
		while (b > a && /\s/.test(text[b - 1])) {
			b -= 1;
		}
		const inner = text.slice(a, b);
		if (!inner) {
			return put(start, start, '`' + word + '`', word);
		}
		if (runBefore(text, a, '`') === 1 && run(text.slice(b), '`') === 1) {
			return put(a - 1, b + 1, inner, inner);
		}
		const whole = /^`([^`]+)`$/.exec(inner);
		if (whole) {
			return put(a, b, whole[1], whole[1]);
		}
		if (inner.includes('`')) {
			const mark = '`'.repeat(Math.max(...Array.from(inner.matchAll(/`+/g), m => m[0].length)) + 1);
			return putEnd(a, b, mark + ' ' + inner + ' ' + mark, inner.length, mark.length + 1);
		}
		return put(a, b, '`' + inner + '`', inner);
	}

	/** Always added under the line of the selection, which is never replaced. */
	function table(text, end, words) {
		const to = lineEnd(text, end);
		const filled = text.slice(lineStart(text, end), to).trim();
		const gap = gaps(text, lineStart(text, end), to, null);
		const row = '| ' + words.cell + ' | ' + words.cell + ' |';
		const first = words.column + ' 1';
		const insert = (filled ? '\n\n' : gap.before) + '| ' + first + ' | ' + words.column + ' 2 |\n| --- | --- |\n' + row + '\n' + row + gap.after;
		return put(filled ? to : lineStart(text, end), to, insert, first);
	}

	/**
	 * What a button changes: { from, to, insert, start, end } (text to replace,
	 * new text, then the selection), or null when there is nothing to do.
	 */
	Markdown.edit = function (kind, text, start, end, words) {
		if (kind === 'bold' || kind === 'italic') {
			return emphasis(kind, text, start, end, words.text);
		}
		if (LINE_TOOLS[kind]) {
			return lineTool(kind, text, start, end, kind === 'heading' ? words.heading : words.text);
		}
		if (kind === 'link' || kind === 'image') {
			return link(kind, text, start, end, words.text);
		}
		return kind === 'code' ? code(text, start, end, words.code) : table(text, end, words);
	};

	/** Buttons, as HTML. */
	Markdown.barHtml = async function () {
		const mac = /mac|iphone|ipad/i.test(navigator.platform || '');
		let html = '';
		for (const [kind, icon] of BUTTONS) {
			const key = Object.keys(SHORTCUTS).find(k => SHORTCUTS[k] === kind);
			// eslint-disable-next-line no-await-in-loop
			const name = await common.text('editor.md.' + kind);
			const title = common.escapeHtml(name + (key ? ' (' + (mac ? 'Cmd' : 'Ctrl') + ' + ' + key.toUpperCase() + ')' : ''));
			html += '<button type="button" class="btn btn-light btn-sm" data-md="' + kind + '" title="' + title + '" aria-label="' + title + '"><i class="fa fa-fw fa-' + icon + '" aria-hidden="true"></i></button>';
		}
		return '<div class="d-flex flex-wrap gap-1 mb-2" role="group" aria-label="' + common.escapeHtml(await common.text('editor.md.bar')) + '" data-md-bar>' + html + '</div>';
	};

	/** Writes as if typed (undo with Ctrl + Z); by hand where the browser refuses. */
	function write(area, change) {
		const { value, scrollTop } = area;
		const wanted = value.slice(0, change.from) + change.insert + value.slice(change.to);
		area.focus();
		area.setSelectionRange(change.from, change.to);
		// Seen as typing, "input" event included. A browser that refuses leaves the text as it was.
		document.execCommand(change.insert ? 'insertText' : 'delete', false, change.insert);
		if (area.value !== wanted) {
			area.value = wanted;
			area.dispatchEvent(new Event('input', { bubbles: true }));
		}
		area.setSelectionRange(change.start, change.end);
		area.scrollTop = scrollTop;
	}

	/** Buttons and shortcuts of a window. */
	Markdown.bind = async function ($dialog, area) {
		const words = {};
		for (const word of ['text', 'heading', 'code', 'column', 'cell']) {
			// eslint-disable-next-line no-await-in-loop
			words[word] = await common.text('editor.md.word-' + word);
		}
		const apply = (kind) => {
			const change = Markdown.edit(kind, area.value, area.selectionStart, area.selectionEnd, words);
			if (change) {
				write(area, change);
			} else {
				area.focus();
			}
		};
		// The text keeps the focus (and the keyboard of a phone stays open).
		$dialog.on('mousedown', '[data-md]', e => e.preventDefault());
		$dialog.on('click', '[data-md]', function () {
			apply($(this).attr('data-md'));
		});
		$(area).on('keydown', (e) => {
			const kind = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && SHORTCUTS[String(e.key).toLowerCase()];
			if (kind) {
				e.preventDefault();
				e.stopPropagation();
				apply(kind);
			}
		});
	};

	return Markdown;
});
