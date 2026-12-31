'use strict';

/*
 * videos.js
 * Rôle : une vidéo YouTube, Vimeo ou Dailymotion d'un article devient son
 * adresse, seule dans son paragraphe (1.0.7) : le forum en fait un lecteur
 * s'il a un plugin pour cela, sinon elle reste un lien.
 * - toFrames (avant le mode lecture) : chaque lecteur, normal ou chargé au
 *   clic (vignette, bouton, avertissement sur les traceurs), devient un
 *   <iframe> simple, que Readability sait garder.
 * - toAddresses (après) : chaque <iframe> connu devient l'adresse de la vidéo,
 *   une seule fois par vidéo. Un lien vers une vidéo déjà montrée garde ses
 *   mots sans le lien ; « Voir cette vidéo sur YouTube », seul, disparaît.
 * Ne fait pas : aucun téléchargement, aucun nettoyage de sécurité (la liste
 * blanche de sanitize.js reste seule juge de ce qui sort).
 * Attention : HTML hostile, lu en une seule passe, dans le fil séparé
 * seulement. Un bloc jamais fermé peut contenir la suite de l'article : seul
 * ce qui ressemble à un lecteur en est retiré, jamais le reste.
 */

const { Parser } = require('htmlparser2');

const MAYBE = /youtu|vimeo|dailymotion|dai\.ly/i;
const YOUTUBE_ID = /^[\w-]{11}$/;
const VIMEO_ID = /^\d{5,12}$/;
const DAILYMOTION_ID = /^[a-z0-9]{5,12}$/i;
/** "90", "90s", "1m30s", "1h2m3s". */
const TIME = /^(?:(\d{1,2})h)?(?:(\d{1,3})m)?(?:(\d{1,6})s?)?$/;
/** Attributes that hold nothing but the id of a YouTube video. */
const ID_ATTRIBUTES = ['data-youtube-id', 'data-youtube', 'data-youtube-video-id', 'data-yt-id', 'data-ytid', 'data-yt-video-id'];
/** Never a player, whatever their attributes. */
const NOT_PLAYERS = new Set(['html', 'head', 'body', 'main', 'article', 'a', 'link', 'meta', 'script', 'style', 'img', 'source', 'input']);
/** What a player loaded on click is made of. */
const PLAYER_PARTS = new Set(['button', 'img', 'picture', 'svg', 'span', 'i', 'input', 'style', 'script', 'noscript', 'iframe', 'template']);
/** Words of a player: "Load the video", "Watch on YouTube"... */
const PLAYER_WORDS = /youtube|vimeo|dailymotion|google|vid[ée]o|\bplay\b|\bload\b|lecture|charger|cliqu|\bclick/i;
/** What a player says before it contacts another site. */
const CONSENT_WORDS = /cookie|traceur|tracker|consent|confidentialit|privacy/i;
/** "Watch the video", and not a sentence of the article about a video. */
const ORDER = /^(?:play|load|watch|click|lire|charger|voir|regarder|cliquez|lancer|afficher)\b/i;
const PART_MAX = 400;
/** A longer text in a player has to look like one. */
const PLAIN_MAX = 100;
/** Text of a link that only says "here is the video". */
const LINK_MAX = 80;
const INLINE = new Set(['span', 'strong', 'b', 'em', 'i', 'small', 'u', 'font', 'mark']);
const HOLDERS = new Set(['p', 'div', 'figure', 'figcaption', 'center', 'section']);
const VOID = new Set(['img', 'br', 'hr', 'input', 'source', 'wbr', 'embed', 'param', 'track', 'col', 'link', 'meta', 'area', 'base']);

function seconds(value) {
	const match = TIME.exec(String(value || ''));
	return match ? (Number(match[1] || 0) * 3600) + (Number(match[2] || 0) * 60) + Number(match[3] || 0) : 0;
}

function youtube(id, time = 0, short = false) {
	return YOUTUBE_ID.test(id || '') ? {
		key: `youtube:${id}`,
		page: short ? `https://www.youtube.com/shorts/${id}` : `https://www.youtube.com/watch?v=${id}${time ? `&t=${time}s` : ''}`,
		frame: `https://www.youtube.com/embed/${id}${time ? `?start=${time}` : ''}`,
	} : null;
}

function vimeo(id, hash) {
	const secret = /^[0-9a-f]{6,20}$/i.test(hash || '') ? hash : ''; // unlisted video
	return VIMEO_ID.test(id || '') ? {
		key: `vimeo:${id}`,
		page: `https://vimeo.com/${id}${secret ? `/${secret}` : ''}`,
		frame: `https://player.vimeo.com/video/${id}${secret ? `?h=${secret}` : ''}`,
	} : null;
}

function dailymotion(id) {
	return DAILYMOTION_ID.test(id || '') ? {
		key: `dailymotion:${id}`,
		page: `https://www.dailymotion.com/video/${id}`,
		frame: `https://www.dailymotion.com/embed/video/${id}`,
	} : null;
}

/**
 * The video an address leads to, or null (channel, playlist, other site...).
 * @param {string} raw
 * @returns {{key: string, page: string, frame: string, player: boolean}|null}
 *   page: address to publish; player: the address is the one of a player
 */
function videoOf(raw) {
	const text = String(raw || '').trim();
	if (text.length > 2048 || !MAYBE.test(text)) {
		return null;
	}
	let url;
	try {
		url = new URL(text.startsWith('//') ? `https:${text}` : text);
	} catch (err) {
		return null;
	}
	if (!['http:', 'https:'].includes(url.protocol)) {
		return null;
	}
	const host = url.hostname.toLowerCase().replace(/^(?:www|m)\./, '');
	const [, first = '', second = '', third = ''] = url.pathname.split('/');
	const get = name => url.searchParams.get(name);
	const found = (video, player) => video && { ...video, player };
	if (host === 'youtu.be') {
		return found(youtube(first, seconds(get('t'))), false);
	}
	if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
		if (first === 'watch') {
			return found(youtube(get('v'), seconds(get('t'))), false);
		}
		if (first === 'embed' || first === 'v') {
			// "videoseries" is a playlist, "live_stream" a channel: neither is a video.
			return second === 'videoseries' ? null : found(youtube(second, seconds(get('start'))), true);
		}
		return ['shorts', 'live'].includes(first) ? found(youtube(second, 0, first === 'shorts'), false) : null;
	}
	if (host === 'player.vimeo.com') {
		return first === 'video' ? found(vimeo(second, get('h')), true) : null;
	}
	if (host === 'vimeo.com') {
		return found(vimeo(first, second), false);
	}
	if (host === 'dai.ly') {
		return found(dailymotion(first), false);
	}
	if (host === 'geo.dailymotion.com') {
		return found(dailymotion(get('video')), true);
	}
	if (host === 'dailymotion.com') {
		return first === 'embed' && second === 'video' ? found(dailymotion(third), true) :
			found(first === 'video' ? dailymotion(second) : null, false);
	}
	return null;
}

/** The video an element plays, from its attributes, or null. */
function playedBy(name, attribs) {
	if (NOT_PLAYERS.has(name)) {
		return null;
	}
	const frame = ['iframe', 'embed', 'object'].includes(name);
	for (const [key, value] of Object.entries(attribs)) {
		const id = String(value || '').trim();
		let video = null;
		if (frame || key.startsWith('data-')) {
			video = videoOf(id);
			video = video && (video.player || name === 'iframe') ? video : null;
		}
		if (!video && (ID_ATTRIBUTES.includes(key) || (key === 'videoid' && name === 'lite-youtube') ||
			(key === 'data-videoid' && name === 'amp-youtube'))) {
			video = youtube(id);
		}
		if (!video && ((key === 'videoid' && name === 'lite-vimeo') || (key === 'data-videoid' && name === 'amp-vimeo') || key === 'data-vimeo-id')) {
			video = vimeo(id);
		}
		if (video) {
			return video;
		}
	}
	return null;
}

const escapeAttribute = text => text.replace(/&/g, '&amp;');
const frameHtml = video => `<iframe src="${escapeAttribute(video.frame)}"></iframe>`;
const addressHtml = video => `<p><a href="${escapeAttribute(video.page)}">${escapeAttribute(video.page)}</a></p>`;

/** The edits, outermost first: what is inside a replaced block is gone with it. */
function apply(html, edits, textOf) {
	if (!edits.length) {
		return html;
	}
	edits.sort((a, b) => a.start - b.start || b.end - a.end);
	let out = '';
	let at = 0;
	for (const edit of edits) {
		if (edit.start >= at) {
			out += html.slice(at, edit.start) + textOf(edit);
			at = edit.end;
		}
	}
	return out + html.slice(at);
}

/** One reading of the HTML: open(el, attribs) and close(el, parent, closed) for each element. */
function read(html, { open, close, text }) {
	const stack = [];
	const parser = new Parser({
		onopentag(name, attribs) {
			const el = { name, start: parser.startIndex, openEnd: parser.endIndex + 1, end: 0, closeStart: 0, text: '', length: 0, media: false, parts: [] };
			open(el, attribs, stack);
			stack.push(el);
		},
		ontext(value) {
			const el = stack[stack.length - 1];
			if (el && !['script', 'style'].includes(el.name)) {
				el.length += value.trim().length;
				el.text = (el.text + value).slice(0, PART_MAX + 1);
				if (text) {
					text(el, value, parser.startIndex, parser.endIndex + 1);
				}
			}
		},
		onclosetag(name, implied) {
			const el = stack.pop();
			if (!el) {
				return;
			}
			const closed = !implied || VOID.has(name);
			el.end = implied ? el.openEnd : parser.endIndex + 1;
			el.closeStart = parser.startIndex;
			el.media = el.media || ['img', 'picture', 'video', 'audio', 'svg'].includes(name);
			const parent = stack[stack.length - 1];
			if (parent) {
				parent.length += el.length;
				parent.media = parent.media || el.media;
				parent.text = (parent.text + el.text).slice(0, PART_MAX + 1);
			}
			close(el, parent, closed, stack);
		},
	}, { decodeEntities: true });
	parser.write(html);
	parser.end();
}

/**
 * Every player becomes a plain <iframe>.
 * @param {string} html
 * @returns {string}
 */
function toFrames(html) {
	if (typeof html !== 'string' || !MAYBE.test(html)) {
		return html;
	}
	const edits = []; // { start, end, video, spare }
	const isPart = (part) => {
		const words = part.text.replace(/\s+/g, ' ').trim();
		if (!part.closed || words.length > PART_MAX) {
			return false;
		}
		return !words || CONSENT_WORDS.test(words) || (PLAYER_PARTS.has(part.name) ?
			words.length <= PLAIN_MAX || PLAYER_WORDS.test(words) :
			words.length <= LINK_MAX && ORDER.test(words));
	};
	read(html, {
		open(el, attribs) {
			el.video = playedBy(el.name, attribs);
		},
		text(el, value, start, end) {
			if (el.video && value.trim()) {
				el.parts.push({ name: '', start, end, text: value, closed: true });
			}
		},
		close(el, parent, closed, stack) {
			if (parent && parent.video) {
				parent.parts.push({ name: el.name, start: el.start, end: el.end, text: el.text, closed });
			}
			if (el.name === 'noscript' && el.spare && closed) {
				// Copy for browsers without script: used when the player itself was not recognised.
				edits.push({ start: el.start, end: el.end, video: el.spare, spare: true });
			}
			if (!el.video) {
				if (parent && el.spare) {
					parent.spare = parent.spare || el.spare;
				}
				return;
			}
			if (parent) {
				parent.spare = parent.spare || el.video;
			}
			if (stack.some(({ name }) => name === 'noscript')) {
				return; // see above
			}
			if (['iframe', 'embed', 'object'].includes(el.name)) {
				edits.push({ start: el.start, end: closed ? el.end : el.openEnd, video: el.video });
				return;
			}
			const stop = el.parts.findIndex(part => !isPart(part));
			if (stop === -1 && closed) {
				edits.push({ start: el.start, end: el.end, video: el.video });
				return;
			}
			// The block goes on with something else (it was never closed, or holds a caption):
			// its first parts only, those of the player.
			const last = stop === -1 ? el.parts.length - 1 : stop - 1;
			edits.push({ start: el.openEnd, end: last >= 0 ? el.parts[last].end : el.openEnd, video: el.video });
		},
	});
	const real = new Set(edits.filter(edit => !edit.spare).map(edit => edit.video.key));
	return apply(html, edits.filter(edit => !edit.spare || !real.has(edit.video.key)), edit => frameHtml(edit.video));
}

/**
 * Every known <iframe>, and every paragraph that only holds the address of a
 * video, becomes the address of the page of the video. Said once.
 * @param {string} html
 * @returns {string}
 */
function toAddresses(html) {
	if (typeof html !== 'string' || !MAYBE.test(html)) {
		return html;
	}
	const shown = []; // { start, end, video }
	const anchors = []; // { start, openEnd, closeStart, end, video, text, holder }
	let code = 0;
	read(html, {
		open(el, attribs) {
			code += ['pre', 'code'].includes(el.name) ? 1 : 0;
			el.video = code ? null : (el.name === 'iframe' && videoOf(attribs.src)) || (el.name === 'a' && videoOf(attribs.href)) || null;
		},
		close(el, parent, closed, stack) {
			code -= ['pre', 'code'].includes(el.name) ? 1 : 0;
			if (el.name === 'iframe' && el.video) {
				shown.push({ start: el.start, end: closed ? el.end : el.openEnd, video: el.video });
			} else if (el.name === 'a' && el.video && closed) {
				let i = stack.length - 1;
				while (i > 0 && INLINE.has(stack[i].name)) {
					i -= 1;
				}
				anchors.push({ ...el, text: el.text.trim(), holder: stack[i] || null });
			} else if (!code && closed && HOLDERS.has(el.name) && !el.media && el.length <= 300 && !/\s/.test(el.text.trim())) {
				const video = videoOf(el.text);
				if (video) {
					shown.push({ start: el.start, end: el.end, video });
				}
			}
		},
	});
	const keys = new Set(shown.map(({ video }) => video.key));
	const edits = shown.map(edit => ({ ...edit, address: true }));
	for (const link of anchors) {
		if (!keys.has(link.video.key)) {
			continue;
		}
		const alone = link.holder && HOLDERS.has(link.holder.name) && link.holder.length === link.length;
		if (alone && link.length <= LINK_MAX && (!link.text || PLAYER_WORDS.test(link.text))) {
			edits.push({ start: link.start, end: link.end });
		} else {
			edits.push({ start: link.start, end: link.openEnd }, { start: link.closeStart, end: link.end });
		}
	}
	const said = new Set();
	return apply(html, edits, (edit) => {
		if (!edit.address || said.has(edit.video.key)) {
			return '';
		}
		said.add(edit.video.key);
		return addressHtml(edit.video);
	});
}

/** Is this the address toAddresses() writes? */
function isAddress(url) {
	const video = videoOf(url);
	return !!video && video.page === url;
}

module.exports = { toFrames, toAddresses, isAddress, videoOf };
