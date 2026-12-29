'use strict';

/*
 * media.js
 * Rôle : une vidéo ou un son placé directement dans un article (balises
 * <video> et <audio>) devient un simple lien « Voir la vidéo » ou « Écouter
 * l'audio » (0.5.6). Le texte de secours que ces balises contiennent
 * (« Votre navigateur ne supporte pas... ») n'est jamais publié.
 * - Adresse : celle de la balise, sinon la première <source>, rendue absolue ;
 *   sans adresse http(s), il ne reste rien.
 * - Texte de secours sorti de sa balise par une page mal formée : un bloc de
 *   code qui parle du navigateur et contient un lien vers un fichier vidéo ou
 *   audio devient le même lien. Un vrai exemple de code (avec sa balise
 *   <video> ou <audio>) reste.
 * Ne fait pas : aucun téléchargement, aucune vérification du fichier.
 * Attention : HTML hostile. Lu en une seule passe, dans le fil séparé
 * seulement (reader-thread.js) ; ce qui sort d'ici repasse par la liste
 * blanche de sanitize.js.
 */

const { Parser } = require('htmlparser2');

const LABELS = Object.freeze({
	fr: Object.freeze({ video: 'Voir la vidéo', audio: 'Écouter l\'audio' }),
	en: Object.freeze({ video: 'Watch the video', audio: 'Listen to the audio' }),
});
const HAS_MEDIA = /<(?:video|audio|pre)\b/i;
/** Longest code block looked at as a stray fallback text. */
const FALLBACK_MAX = 1000;
const BROWSER = /navigateur|browser|html5/i;
const MEDIA_FILE = /<a\s[^<>]{0,500}?href\s?=\s?["']?([^"'\s<>]{1,2048}\.(mp4|m4v|webm|ogv|mov|mp3|m4a|ogg|oga|wav))(?:["'?#\s>])/i;
const AUDIO_FILE = /^(?:mp3|m4a|ogg|oga|wav)$/i;

/** Language of the links, set for each reading (the thread reads one thing at a time). */
let labels = LABELS.en;

function setLanguage(lang) {
	labels = String(lang || '').toLowerCase().startsWith('fr') ? LABELS.fr : LABELS.en;
}

function escapeAttribute(text) {
	return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * @param {string} html
 * @param {(url: string) => string} absolute absolute http(s) form of an address, or ''
 * @returns {string} the same HTML, each media replaced
 */
function toLinks(html, absolute) {
	if (typeof html !== 'string' || !HAS_MEDIA.test(html)) {
		return html;
	}
	const cuts = []; // { start, end, link }
	let open = null; // outermost <video>, <audio> or <pre> being read
	let depth = 0;
	let atEnd = false;
	const linkOf = (kind, raw) => {
		const url = absolute(raw);
		return url ? `<p><a href="${escapeAttribute(url)}">${labels[kind]}</a></p>` : '';
	};
	const parser = new Parser({
		onopentag(name, attribs) {
			if (open) {
				depth += name === open.name ? 1 : 0;
				if (open.name !== 'pre' && name === 'source' && !open.src) {
					open.src = attribs.src || '';
				}
				if (['video', 'audio'].includes(name)) {
					open.example = true; // a <pre> that holds a real media: not a fallback text
				}
				return;
			}
			if (['video', 'audio', 'pre'].includes(name)) {
				open = { name, start: parser.startIndex, src: attribs.src || attribs['data-src'] || '', text: '', example: false, openEnd: parser.endIndex + 1 };
				depth = 1;
			}
		},
		ontext(text) {
			if (open && open.name === 'pre' && open.text.length <= FALLBACK_MAX) {
				open.text += text;
			}
		},
		onclosetag(name, implied) {
			if (!open || name !== open.name) {
				return;
			}
			depth -= 1;
			if (depth > 0) {
				return;
			}
			const { start, src, text, example, openEnd } = open;
			// Never closed: only its opening tag goes, the rest may be the article.
			const end = implied ? (atEnd ? openEnd : Math.max(openEnd, parser.startIndex)) : parser.endIndex + 1;
			const kind = open.name;
			open = null;
			if (kind !== 'pre') {
				cuts.push({ start, end, link: linkOf(kind, src) });
				return;
			}
			const file = !example && text.length <= FALLBACK_MAX && BROWSER.test(text) && !/<(?:video|audio|source)\b/i.test(text) ?
				MEDIA_FILE.exec(text) : null;
			if (file) {
				const link = linkOf(AUDIO_FILE.test(file[2]) ? 'audio' : 'video', file[1]);
				const previous = cuts[cuts.length - 1];
				// Just after the media it belongs to: said once.
				cuts.push({ start, end, link: previous && previous.link === link ? '' : link });
			}
		},
	}, { decodeEntities: true });
	parser.write(html);
	atEnd = true;
	parser.end();
	let out = '';
	let at = 0;
	for (const cut of cuts) {
		out += html.slice(at, cut.start) + cut.link;
		at = Math.max(at, cut.end);
	}
	return out + html.slice(at);
}

module.exports = { toLinks, setLanguage };
