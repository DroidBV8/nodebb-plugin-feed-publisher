'use strict';

/*
 * tables.js
 * Rôle : les tableaux d'un article (1.0.5), convertis par turndown.
 * - Tableau de données : vrai tableau Markdown. Une case qui en couvre
 *   plusieurs est écrite une fois en largeur, répétée en hauteur.
 * - Tableau trop chargé (cases longues, code, trop de colonnes) : une liste,
 *   une ligne du tableau par point, avec le nom des colonnes.
 * - Tableau de mise en page (une seule colonne ou une seule ligne, tableau
 *   dans un tableau, titres) : le contenu des cases, à la suite.
 * Ne fait pas : aucun tri, aucun calcul. Rien n'est coupé.
 * Attention : HTML hostile, dans le fil séparé seulement. Le nombre de cases
 * est borné, une case peut annoncer une largeur énorme.
 */

const MAX_COLUMNS = 10;
const MAX_CELLS = 5000;
const MAX_CELL_LENGTH = 300;
/** Content that does not fit in a line of a table. */
const BLOCK = /^(?:`{3,}|~{3,}|#{1,6} |> )/m;

/** Rows of a table, without those of a table inside a cell. */
function rowsOf(table) {
	const rows = [];
	const walk = (parent, head) => {
		for (const node of Array.from(parent.childNodes)) {
			if (node.nodeName === 'TR') {
				rows.push({ head, cells: Array.from(node.childNodes).filter(cell => ['TD', 'TH'].includes(cell.nodeName)) });
			} else if (['THEAD', 'TBODY', 'TFOOT'].includes(node.nodeName)) {
				walk(node, node.nodeName === 'THEAD');
			}
		}
	};
	walk(table, false);
	return rows.filter(row => row.cells.length);
}

/** One line of text for a cell: paragraphs side by side, points of a list marked. */
function oneLine(content) {
	return content.split('\n').map(line => line.trim().replace(/^(?:[-*+]|\d{1,9}\.)\s+/, '• ')).filter(Boolean).join(' ')
		.replace(/(?<!\\)\|/g, '\\|');
}

const spanOf = (cell, name, max) => Math.max(1, Math.min(parseInt(cell.getAttribute(name), 10) || 1, max));

/** Texts of the table, one per column and row, wide and high cells unfolded. */
function gridOf(rows, contents) {
	const grid = rows.map(() => []);
	let cells = 0;
	for (const [y, row] of rows.entries()) {
		let x = 0;
		for (const cell of row.cells) {
			while (grid[y][x] !== undefined) {
				x += 1;
			}
			const text = oneLine(contents.get(cell) || '');
			const width = spanOf(cell, 'colspan', MAX_COLUMNS + 1);
			const height = spanOf(cell, 'rowspan', rows.length - y);
			cells += width * height;
			if (cells > MAX_CELLS) {
				return null;
			}
			for (let dy = 0; dy < height; dy += 1) {
				for (let dx = 0; dx < width; dx += 1) {
					grid[y + dy][x + dx] = dx ? '' : text;
				}
			}
			x += width;
		}
	}
	const width = Math.max(...grid.map(row => row.length));
	return grid.map(row => Array.from({ length: width }, (_, i) => row[i] || ''));
}

/** "**Nom**" as a column name: a table head is already bold. */
const unbold = text => text.replace(/^\*\*((?:(?!\*\*).)+)\*\*$/, '$1');

function convert(table, contents) {
	const rows = rowsOf(table);
	const all = rows.flatMap(row => row.cells);
	const flow = () => `\n\n${all.map(cell => (contents.get(cell) || '').trim()).filter(Boolean).join('\n\n')}\n\n`;
	const nested = all.some(cell => cell.getElementsByTagName('table').length > 0);
	const headings = all.some(cell => /^#{1,6} /m.test(contents.get(cell) || ''));
	if (rows.length < 2 || nested || headings) {
		return flow();
	}
	const grid = gridOf(rows, contents);
	if (!grid || grid[0].length < 2) {
		return flow();
	}
	// A title written across the first row: above the table.
	let title = '';
	if (rows[0].cells.length === 1 && grid.length > 2) {
		title = `\n\n${(contents.get(rows.shift().cells[0]) || '').trim()}`;
		grid.shift();
	}
	const filled = grid[0].filter(Boolean);
	const isHead = rows[0].head || rows[0].cells.every(cell => cell.nodeName === 'TH') ||
		(filled.length > 1 && filled.every(text => unbold(text) !== text));
	const head = isHead ? grid.shift().map(unbold) : grid[0].map(() => '');
	const heavy = grid[0].length > MAX_COLUMNS ||
		all.some(cell => (contents.get(cell) || '').length > MAX_CELL_LENGTH || BLOCK.test(contents.get(cell) || ''));
	if (heavy) {
		if (all.some(cell => BLOCK.test(contents.get(cell) || ''))) {
			return flow(); // a code block would be broken in a list as well
		}
		const line = row => row.map((text, i) => text && (head[i] ? `**${head[i]}** ${text}` : text)).filter(Boolean).join(' - ');
		return `${title}\n\n${grid.map(line).filter(Boolean).map(text => `- ${text.replace(/\\\|/g, '|')}`).join('\n')}\n\n`;
	}
	const line = row => `| ${row.join(' | ')} |`;
	return `${title}\n\n${[line(head), line(head.map(() => '---')), ...grid.map(line)].join('\n')}\n\n`;
}

/** Adds the conversion to a turndown service. */
function addRules(turndown) {
	/** Markdown of each cell, kept until its table is written. */
	const contents = new WeakMap();
	turndown.addRule('tableCells', {
		filter: ['td', 'th'],
		replacement: (content, node) => {
			contents.set(node, content.trim());
			return `\n\n${content}\n\n`;
		},
	});
	turndown.addRule('tableParts', { filter: ['tr', 'thead', 'tbody', 'tfoot'], replacement: content => content });
	turndown.addRule('tables', { filter: 'table', replacement: (content, node) => convert(node, contents) });
}

module.exports = { addRules };
