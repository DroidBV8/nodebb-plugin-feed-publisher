'use strict';

/*
 * scripts/check-dash.js
 * Rôle : refuse la livraison si le caractère « tiret quadratin » (U+2014)
 * apparaît dans un fichier du dépôt (règle du projet : tiret simple « - »).
 * Ne fait pas : ne modifie aucun fichier.
 * Usage : npm run check:dash (lancé aussi par npm test).
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FORBIDDEN = String.fromCharCode(0x2014);
const SKIP_DIRS = new Set(['node_modules', '.git', 'coverage']);
const TEXT_EXT = new Set(['.js', '.mjs', '.json', '.tpl', '.scss', '.css', '.md', '.txt', '.yml', '.yaml', '']);

function walk(dir, out) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (entry.isDirectory()) {
			if (!SKIP_DIRS.has(entry.name)) {
				walk(path.join(dir, entry.name), out);
			}
		} else if (TEXT_EXT.has(path.extname(entry.name))) {
			out.push(path.join(dir, entry.name));
		}
	}
	return out;
}

const offenders = [];
for (const file of walk(ROOT, [])) {
	const lines = fs.readFileSync(file, 'utf8').split('\n');
	lines.forEach((line, i) => {
		if (line.includes(FORBIDDEN)) {
			offenders.push(`${path.relative(ROOT, file)}:${i + 1}`);
		}
	});
}

if (offenders.length) {
	console.error(`Forbidden em dash found in:\n  ${offenders.join('\n  ')}`);
	process.exit(1);
}
console.log('check:dash OK (no em dash in the repository)');
