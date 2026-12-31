'use strict';

/*
 * test/fetcher.test.js
 * Rôle : vérifie le téléchargement sécurisé (protection SSRF, adresses
 * déguisées, redirections revérifiées, taille, bombe gzip, délai, 304, type
 * de contenu). Un petit serveur local sert de site distant ; son adresse est
 * autorisée par le crochet de test, toute autre adresse interne reste refusée.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const dns = require('node:dns');

const fetcher = require('../lib/fetcher');

const ALL_PORTS = '1-65535';
let server;
let base;
const sockets = new Set();

function options(extra = {}) {
	return { timeoutMs: 2000, maxBytes: 1024 * 1024, ports: ALL_PORTS, userAgent: 'test', ...extra };
}

before(async () => {
	server = http.createServer((req, res) => {
		const url = new URL(req.url, 'http://x');
		switch (url.pathname) {
			case '/feed':
				if (req.headers['if-none-match'] === '"v1"') {
					res.writeHead(304);
					return res.end();
				}
				res.writeHead(200, { 'content-type': 'application/rss+xml', etag: '"v1"', 'last-modified': 'Wed, 02 Dec 2026 10:00:00 GMT' });
				return res.end('<rss/>');
			case '/gzip':
				res.writeHead(200, { 'content-type': 'text/xml', 'content-encoding': 'gzip' });
				return res.end(zlib.gzipSync('<rss>ok</rss>'));
			case '/bomb':
				res.writeHead(200, { 'content-type': 'text/xml', 'content-encoding': 'gzip' });
				return res.end(zlib.gzipSync(Buffer.alloc(5 * 1024 * 1024)));
			case '/big':
				res.writeHead(200, { 'content-type': 'text/xml' });
				return res.end(Buffer.alloc(2 * 1024 * 1024, 'a'));
			case '/slow':
				return; // never answers
			case '/image':
				res.writeHead(200, { 'content-type': 'image/png' });
				return res.end('x');
			case '/redirect':
				res.writeHead(302, { location: '/feed' });
				return res.end();
			case '/loop':
				res.writeHead(301, { location: `/loop?n=${(parseInt(url.searchParams.get('n'), 10) || 0) + 1}` });
				return res.end();
			case '/to-internal':
				res.writeHead(302, { location: `http://127.0.0.2:${server.address().port}/feed` });
				return res.end();
			case '/to-metadata':
				res.writeHead(307, { location: 'http://169.254.169.254/latest/meta-data/' });
				return res.end();
			case '/error':
				res.writeHead(503);
				return res.end('down');
			default:
				res.writeHead(404);
				return res.end();
		}
	});
	server.on('connection', (s) => {
		sockets.add(s);
		s.on('close', () => sockets.delete(s));
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	base = `http://127.0.0.1:${server.address().port}`;
	fetcher._allowAddressesForTests(['127.0.0.1']);
});

after(() => {
	fetcher._allowAddressesForTests(null);
	sockets.forEach(s => s.destroy());
	server.close();
});

test('only public unicast addresses are accepted', () => {
	fetcher._allowAddressesForTests(null);
	const refused = ['127.0.0.1', '10.0.0.1', '172.16.5.4', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
		'224.0.0.1', '255.255.255.255', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1',
		'::7f00:1', '64:ff9b:1::7f00:1', '4000::1', 'fec0::1', '2002:7f00:1::', '64:ff9b::7f00:1', '198.18.0.1', 'not-an-ip'];
	refused.forEach(ip => assert.equal(fetcher.isPublicAddress(ip), false, ip));
	['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111'].forEach(ip => assert.equal(fetcher.isPublicAddress(ip), true, ip));
	fetcher._allowAddressesForTests(['127.0.0.1']);
});

test('URL validation refuses schemes, credentials, ports, disguised and internal hosts', () => {
	fetcher._allowAddressesForTests(null);
	const ports = fetcher.parsePorts('80,443,8080-8443');
	const cases = {
		'ftp://example.com/feed': 'invalid-scheme',
		'javascript:alert(1)': 'invalid-scheme',
		'file:///etc/passwd': 'invalid-scheme',
		'http://user:pass@example.com/': 'credentials-in-url',
		'http://example.com:22/': 'forbidden-port',
		'http://2130706433/': 'forbidden-address', // 127.0.0.1 in decimal
		'http://0x7f.0.0.1/': 'forbidden-address', // hexadecimal
		'http://0177.0.0.1/': 'forbidden-address', // octal
		'http://127.1/': 'forbidden-address',
		'http://[::ffff:127.0.0.1]/': 'forbidden-address',
		'http://[::127.0.0.1]/': 'forbidden-address',
		'http://[::1]:8080/': 'forbidden-address',
		'http://169.254.169.254/latest/': 'forbidden-address',
		'http://localhost/': 'forbidden-address',
		'http://db.internal/': 'forbidden-address',
		'not a url': 'invalid-url',
	};
	for (const [url, code] of Object.entries(cases)) {
		assert.throws(() => fetcher.validateUrl(url, ports), err => err.code === code, url);
	}
	assert.equal(fetcher.validateUrl('https://example.com/feed', ports).href, 'https://example.com/feed');
	assert.equal(fetcher.validateUrl('http://example.com:8080/x', ports).port, '8080');
	fetcher._allowAddressesForTests(['127.0.0.1']);
});

test('a host name resolving to an internal address is refused before connecting', async () => {
	const original = dns.lookup;
	dns.lookup = (host, opts, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '10.1.2.3', family: 4 }]);
	try {
		await assert.rejects(
			fetcher.fetchUrl('http://rebind.example.com/feed', options()),
			err => err.code === 'forbidden-address' && err.detail === '10.1.2.3'
		);
	} finally {
		dns.lookup = original;
	}
});

test('download, ETag and Last-Modified, then 304 without body', async () => {
	const first = await fetcher.fetchUrl(`${base}/feed`, options());
	assert.equal(first.notModified, false);
	assert.equal(first.body.toString(), '<rss/>');
	assert.equal(first.etag, '"v1"');
	assert.ok(first.lastModified);
	const second = await fetcher.fetchUrl(`${base}/feed`, options({ etag: first.etag }));
	assert.equal(second.notModified, true);
	assert.equal(second.body, null);
});

test('gzip is decoded; a gzip bomb stops at the size limit', async () => {
	const ok = await fetcher.fetchUrl(`${base}/gzip`, options());
	assert.equal(ok.body.toString(), '<rss>ok</rss>');
	await assert.rejects(fetcher.fetchUrl(`${base}/bomb`, options()), err => err.code === 'too-large');
});

test('size limit, timeout, content type and HTTP errors', async () => {
	await assert.rejects(fetcher.fetchUrl(`${base}/big`, options()), err => err.code === 'too-large');
	await assert.rejects(fetcher.fetchUrl(`${base}/slow`, options({ timeoutMs: 300 })), err => err.code === 'timeout');
	await assert.rejects(fetcher.fetchUrl(`${base}/image`, options()), err => err.code === 'bad-content-type');
	await assert.rejects(fetcher.fetchUrl(`${base}/error`, options()), err => err.code === 'http-status' && err.detail === '503');
});

test('a bot check of Cloudflare has its own code; another 403 keeps the usual one', async () => {
	let answer = {};
	const site = http.createServer((req, res) => {
		res.writeHead(answer.status, answer.headers);
		res.end('<html><title>Just a moment...</title></html>');
	});
	await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
	const url = `http://127.0.0.1:${site.address().port}/feed/`;
	const codeFor = async (status, headers) => {
		answer = { status, headers };
		return fetcher.fetchUrl(url, options()).then(() => 'ok', err => `${err.code} ${err.detail}`.trim());
	};
	try {
		assert.equal(await codeFor(403, { 'cf-mitigated': 'challenge' }), 'bot-check');
		assert.equal(await codeFor(403, { 'CF-Mitigated': ' Challenge' }), 'bot-check');
		assert.equal(await codeFor(503, { 'cf-mitigated': 'challenge' }), 'bot-check');
		assert.equal(await codeFor(403, {}), 'http-status 403');
		assert.equal(await codeFor(403, { server: 'cloudflare', 'cf-ray': 'x' }), 'http-status 403');
		assert.equal(await codeFor(200, { 'cf-mitigated': 'challenge', 'content-type': 'application/rss+xml' }), 'ok');
	} finally {
		site.close();
	}
});

test('redirects are followed, limited, and each target is checked again', async () => {
	const redirected = await fetcher.fetchUrl(`${base}/redirect`, options());
	assert.equal(redirected.finalUrl, `${base}/feed`);
	await assert.rejects(fetcher.fetchUrl(`${base}/loop`, options()), err => err.code === 'too-many-redirects');
	await assert.rejects(fetcher.fetchUrl(`${base}/to-internal`, options()), err => err.code === 'forbidden-address');
	await assert.rejects(fetcher.fetchUrl(`${base}/to-metadata`, options()), err => err.code === 'forbidden-address');
});

test('no socket is left open after successes and failures', async () => {
	await fetcher.fetchUrl(`${base}/feed`, options());
	await fetcher.fetchUrl(`${base}/big`, options()).catch(() => {});
	await fetcher.fetchUrl(`${base}/slow`, options({ timeoutMs: 200 })).catch(() => {});
	await new Promise(resolve => setTimeout(resolve, 100));
	assert.equal(sockets.size, 0, 'every connection closed');
});
