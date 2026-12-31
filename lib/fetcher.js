'use strict';

/*
 * fetcher.js
 * Rôle : téléchargement sécurisé d'une URL de flux (et plus tard d'une image).
 * - URL acceptée uniquement en http(s), sans identifiants, sur un port autorisé.
 * - Résolution DNS faite ici ; refus si UNE des adresses n'est pas publique
 *   (privée, locale, bouclage, lien-local, métadonnées cloud, multicast,
 *   réservée, IPv4 cachée dans IPv6...). La connexion se fait sur l'adresse
 *   vérifiée : pas de second lookup qui pourrait répondre autre chose.
 * - Redirections suivies à la main (3 au plus), chacune revérifiée.
 * - Délai global (AbortController), taille maximale comptée après
 *   décompression (anti-bombe gzip), socket détruite dans tous les cas.
 * - En-têtes conditionnels (ETag, Last-Modified) : un 304 ne coûte rien.
 * - Lecture partielle sur demande (vérification d'une image) : seuls les
 *   premiers octets sont lus, puis la connexion est coupée.
 * Ne fait pas : aucune lecture du XML (parser.js), aucune écriture en base.
 * Attention : ne jamais remplacer http.request par fetch() ou une librairie
 * qui ferait sa propre résolution DNS : la protection SSRF repose sur
 * l'option "lookup" ci-dessous.
 */

const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');
const zlib = require('node:zlib');
const ipaddr = require('ipaddr.js');

const { MAX_URL_LENGTH } = require('./constants');

const MAX_REDIRECTS = 3;
/** Content types that can never be a feed. */
const REFUSED_TYPES = /^(image|audio|video|font)\/|^application\/(pdf|zip|gzip|x-tar|x-7z|vnd\.)/i;

/** Public Internet in IPv6: 2000::/3. */
const PUBLIC_IPV6 = ipaddr.parse('2000::');

/** Addresses allowed despite being private. Unit tests only, never set in production. */
let testAllowedAddresses = null;

/** Error carrying a stable code (translated in the ACP as fetch-error.<code>). */
class FetchError extends Error {
	constructor(code, detail) {
		super(`fetch failed: ${code}${detail ? ` (${detail})` : ''}`);
		this.code = code;
		this.detail = detail ? String(detail).slice(0, 200) : '';
	}
}

/* ---------- ports ---------- */

/**
 * Parses "80,443,8080-8443" into ranges. Invalid parts are ignored.
 * @returns {Array<[number, number]>}
 */
function parsePorts(spec) {
	const ranges = [];
	String(spec || '').split(',').forEach((part) => {
		const m = part.trim().match(/^(\d{1,5})(?:\s*-\s*(\d{1,5}))?$/);
		if (!m) {
			return;
		}
		const lo = parseInt(m[1], 10);
		const hi = m[2] ? parseInt(m[2], 10) : lo;
		if (lo >= 1 && hi <= 65535 && lo <= hi) {
			ranges.push([lo, hi]);
		}
	});
	return ranges;
}

function portAllowed(port, ranges) {
	return ranges.some(([lo, hi]) => port >= lo && port <= hi);
}

/* ---------- addresses ---------- */

/**
 * True when the address is a public unicast address.
 * ipaddr.process() turns an IPv4-mapped IPv6 (::ffff:127.0.0.1) back into
 * IPv4 so that it is checked as such. Every range other than "unicast"
 * (private, loopback, linkLocal incl. 169.254.169.254, carrierGradeNat,
 * multicast, reserved, uniqueLocal, 6to4, teredo, NAT64...) is refused.
 * In IPv6, only 2000::/3 is given out for the public Internet: anything else
 * is refused, such as the old form of an IPv4 address (::7f00:1 = 127.0.0.1).
 */
function isPublicAddress(address) {
	if (testAllowedAddresses && testAllowedAddresses.has(address)) {
		return true;
	}
	let parsed;
	try {
		parsed = ipaddr.process(String(address).replace(/^\[|\]$/g, ''));
	} catch (err) {
		return false;
	}
	if (parsed.range() !== 'unicast') {
		return false;
	}
	return parsed.kind() === 'ipv4' || parsed.match(PUBLIC_IPV6, 3);
}

/**
 * DNS lookup used by http.request: resolves every address, refuses the whole
 * host if any of them is not public, then hands the checked addresses to the
 * socket. Supports both callback shapes (single address and options.all).
 */
function safeLookup(hostname, options, callback) {
	const opts = typeof options === 'object' && options ? options : {};
	dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
		if (err) {
			return callback(new FetchError('dns', err.code || err.message));
		}
		if (!addresses || !addresses.length) {
			return callback(new FetchError('dns', 'no address'));
		}
		const refused = addresses.find(a => !isPublicAddress(a.address));
		if (refused) {
			return callback(new FetchError('forbidden-address', refused.address));
		}
		const wanted = opts.family === 4 || opts.family === 6 ?
			addresses.filter(a => a.family === opts.family) :
			addresses;
		if (!wanted.length) {
			return callback(new FetchError('dns', 'no address for family'));
		}
		if (opts.all) {
			return callback(null, wanted);
		}
		callback(null, wanted[0].address, wanted[0].family);
	});
}

/* ---------- URL ---------- */

/**
 * Validates a URL against the network rules. IP literals are checked here
 * because Node does not call the lookup function for them.
 * @returns {URL}
 */
function validateUrl(raw, ports) {
	if (typeof raw !== 'string' || !raw.trim() || raw.length > MAX_URL_LENGTH) {
		throw new FetchError('invalid-url');
	}
	let url;
	try {
		// WHATWG URL normalises disguised IPv4 (decimal, octal, hex) to dotted form.
		url = new URL(raw.trim());
	} catch (err) {
		throw new FetchError('invalid-url');
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new FetchError('invalid-scheme', url.protocol);
	}
	if (url.username || url.password) {
		throw new FetchError('credentials-in-url');
	}
	if (!url.hostname) {
		throw new FetchError('invalid-url');
	}
	const port = url.port ? parseInt(url.port, 10) : (url.protocol === 'https:' ? 443 : 80);
	if (!portAllowed(port, ports)) {
		throw new FetchError('forbidden-port', port);
	}
	// A trailing dot ("localhost.") is the same name for DNS: drop it before the checks.
	const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '');
	if (net.isIP(host) && !isPublicAddress(host)) {
		throw new FetchError('forbidden-address', host);
	}
	if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) {
		throw new FetchError('forbidden-address', host);
	}
	return url;
}

/* ---------- one HTTP exchange ---------- */

function decompressor(encoding) {
	switch (String(encoding || '').trim().toLowerCase()) {
		case 'gzip':
		case 'x-gzip':
			return zlib.createGunzip();
		case 'deflate':
			return zlib.createInflate();
		case 'br':
			return zlib.createBrotliDecompress();
		case '':
		case 'identity':
			return null;
		default:
			throw new FetchError('bad-encoding', encoding);
	}
}

/**
 * Performs one request (no redirect handling). Resolves with status, headers
 * and, for 2xx answers, the decompressed body (Buffer).
 */
function exchange(url, { headers, signal, maxBytes, partial }) {
	return new Promise((resolve, reject) => {
		const lib = url.protocol === 'https:' ? https : http;
		let settled = false;
		let req = null;
		let res = null;
		let stream = null;

		const cleanup = () => {
			if (stream && stream !== res) {
				stream.destroy();
			}
			if (res) {
				res.destroy();
			}
			if (req) {
				req.destroy();
			}
		};
		const finish = (err, value) => {
			if (settled) {
				return;
			}
			settled = true;
			cleanup();
			if (err) {
				reject(err);
			} else {
				resolve(value);
			}
		};

		try {
			req = lib.request(url, {
				method: 'GET',
				headers,
				signal,
				lookup: safeLookup,
				agent: false, // one socket per request, closed afterwards
				maxHeaderSize: 16 * 1024,
			});
		} catch (err) {
			return finish(new FetchError('network', err.message));
		}

		req.on('error', (err) => {
			if (err instanceof FetchError) {
				return finish(err);
			}
			if (err && (err.name === 'AbortError' || err.code === 'ABORT_ERR')) {
				return finish(new FetchError('timeout'));
			}
			finish(new FetchError('network', err && (err.code || err.message)));
		});

		req.on('response', (response) => {
			res = response;
			const status = response.statusCode;
			if (status < 200 || status >= 300) {
				// Body not needed (redirect, 304, error): do not read it.
				return finish(null, { status, headers: response.headers, body: null });
			}
			let total = 0;
			const chunks = [];
			try {
				const unzip = decompressor(response.headers['content-encoding']);
				stream = unzip ? response.pipe(unzip) : response;
			} catch (err) {
				return finish(err);
			}
			stream.on('data', (chunk) => {
				if (partial && total + chunk.length >= maxBytes) {
					// Enough to look at: keep the first bytes and close the connection.
					chunks.push(chunk.subarray(0, maxBytes - total));
					total = maxBytes;
					finish(null, { status, headers: response.headers, body: Buffer.concat(chunks, total), truncated: true });
					return;
				}
				total += chunk.length;
				if (total > maxBytes) {
					finish(new FetchError('too-large', maxBytes));
					return;
				}
				chunks.push(chunk);
			});
			stream.on('end', () => finish(null, { status, headers: response.headers, body: Buffer.concat(chunks, total) }));
			const streamFailed = (err) => {
				if (err instanceof FetchError) {
					return finish(err);
				}
				finish(signal.aborted ? new FetchError('timeout') : new FetchError('network', (err && (err.code || err.message)) || 'aborted'));
			};
			stream.on('error', streamFailed);
			response.on('aborted', () => streamFailed(null));
		});

		req.end();
	});
}

/* ---------- public API ---------- */

/**
 * Downloads a URL with every protection applied.
 * @param {string} rawUrl
 * @param {object} options
 * @param {string} [options.etag] previous ETag
 * @param {string} [options.lastModified] previous Last-Modified
 * @param {number} options.timeoutMs whole operation, redirects included
 * @param {number} options.maxBytes body limit after decompression
 * @param {string} options.ports allowed ports spec, e.g. "80,443,8080-8443"
 * @param {string} options.userAgent
 * @param {string} [options.accept]
 * @param {boolean} [options.partial] read the first maxBytes only (no error past them)
 * @param {string} [options.referer] Referer header (image hotlink check)
 * @param {boolean} [options.anyType] skip the "never a feed" content-type check (images)
 * @returns {Promise<{notModified: boolean, status: number, body: Buffer|null,
 *   contentType: string, etag: string, lastModified: string, finalUrl: string, bytes: number,
 *   truncated: boolean, declaredBytes: number}>}
 */
async function fetchUrl(rawUrl, options) {
	const ports = parsePorts(options.ports);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), options.timeoutMs);
	try {
		let url = validateUrl(rawUrl, ports);
		for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
			const headers = {
				'user-agent': options.userAgent,
				accept: options.accept || 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.5',
				'accept-encoding': 'gzip, deflate, br',
			};
			if (options.referer) {
				headers.referer = options.referer;
			}
			// Conditional headers only on the original URL.
			if (hop === 0 && options.etag) {
				headers['if-none-match'] = options.etag;
			}
			if (hop === 0 && options.lastModified) {
				headers['if-modified-since'] = options.lastModified;
			}
			// eslint-disable-next-line no-await-in-loop
			const result = await exchange(url, {
				headers, signal: controller.signal, maxBytes: options.maxBytes, partial: !!options.partial,
			});
			const { status } = result;

			if ([301, 302, 303, 307, 308].includes(status)) {
				const { location } = result.headers;
				if (!location) {
					throw new FetchError('http-status', status);
				}
				if (hop === MAX_REDIRECTS) {
					throw new FetchError('too-many-redirects');
				}
				let next;
				try {
					next = new URL(location, url).href;
				} catch (err) {
					throw new FetchError('invalid-url');
				}
				url = validateUrl(next, ports);
				continue;
			}
			if (status === 304) {
				return {
					notModified: true, status, body: null, contentType: '', etag: options.etag || '',
					lastModified: options.lastModified || '', finalUrl: url.href, bytes: 0,
				};
			}
			if (status < 200 || status >= 300) {
				// Cloudflare asks for a browser that runs its script: a reader cannot
				// answer, and must not try. Only the owner of the site can allow it.
				if (String(result.headers['cf-mitigated'] || '').trim().toLowerCase() === 'challenge') {
					throw new FetchError('bot-check');
				}
				throw new FetchError('http-status', status);
			}
			const contentType = String(result.headers['content-type'] || '');
			if (!options.anyType && REFUSED_TYPES.test(contentType)) {
				throw new FetchError('bad-content-type', contentType.split(';')[0]);
			}
			return {
				notModified: false,
				status,
				body: result.body,
				contentType,
				etag: String(result.headers.etag || '').slice(0, 200),
				lastModified: String(result.headers['last-modified'] || '').slice(0, 100),
				finalUrl: url.href,
				bytes: result.body.length,
				truncated: !!result.truncated,
				// Size announced by the server (0 when unknown or compressed).
				declaredBytes: result.headers['content-encoding'] ? 0 : (parseInt(result.headers['content-length'], 10) || 0),
			};
		}
		throw new FetchError('too-many-redirects');
	} catch (err) {
		if (err instanceof FetchError) {
			throw err;
		}
		if (controller.signal.aborted) {
			throw new FetchError('timeout');
		}
		throw new FetchError('network', err && (err.code || err.message));
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Decodes a body to text: charset from the Content-Type header, then from the
 * XML declaration, then a BOM, UTF-8 by default. Unknown charsets fall back
 * to UTF-8 (TextDecoder never throws on bad bytes, it uses U+FFFD).
 */
function decodeBody(buffer, contentType) {
	let label = '';
	const fromHeader = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType || '');
	if (fromHeader) {
		label = fromHeader[1];
	} else if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
		label = 'utf-8';
	} else if (buffer.length >= 2 && ((buffer[0] === 0xFF && buffer[1] === 0xFE) ||
		(buffer[0] === 0xFE && buffer[1] === 0xFF))) {
		label = buffer[0] === 0xFF ? 'utf-16le' : 'utf-16be';
	} else {
		const head = buffer.subarray(0, 300).toString('latin1');
		const fromXml = /<\?xml[^>]*encoding\s*=\s*["']([\w.:-]+)["']/i.exec(head);
		if (fromXml) {
			label = fromXml[1];
		}
	}
	let decoder;
	try {
		decoder = new TextDecoder(label || 'utf-8');
	} catch (err) {
		decoder = new TextDecoder('utf-8');
	}
	return decoder.decode(buffer);
}

/** Test hook: lets unit tests reach a local server. Never used in production. */
function _allowAddressesForTests(list) {
	testAllowedAddresses = list ? new Set(list) : null;
}

module.exports = {
	FetchError,
	fetchUrl,
	decodeBody,
	validateUrl,
	parsePorts,
	isPublicAddress,
	MAX_URL_LENGTH,
	_allowAddressesForTests,
};
