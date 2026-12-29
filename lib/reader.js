'use strict';

/*
 * reader.js
 * Rôle : faire lire le HTML et le XML venus du web dans un fil séparé
 * (worker_threads de Node.js, code dans reader-thread.js), pour qu'une page ou
 * un flux piégé ne bloque jamais le forum.
 * - Ce fil n'est PAS un process NodeBB : il marche de la même façon avec un
 *   seul process ou plusieurs, sans rien installer ni régler.
 * - Un seul fil et une seule lecture à la fois par process, file d'attente
 *   bornée. Le fil est fermé après quelques secondes sans travail.
 * - Minuteur (READER.stepTimeoutMs) et mémoire plafonnée (READER.memoryMb) :
 *   au-delà, le fil est arrêté net, le forum continue. Le plafond de Node.js
 *   ne vaut plus rien quand le forum est lancé avec --max-old-space-size :
 *   la mémoire du fil est donc aussi surveillée ici.
 * - Flux : si un article bloque le fil, la lecture reprend sans lui.
 * Ne fait pas : jamais de lecture dans le process du forum, même si le fil ne
 * peut pas démarrer (erreur "reader-unavailable", à réessayer plus tard).
 * Attention : tout ce qui est envoyé au fil est copié ; rien n'est partagé.
 */

const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { READER } = require('./constants');

const THREAD_FILE = path.join(__dirname, 'reader-thread.js');

/** Error with a stable code: too-complex, too-slow, reader-busy, reader-unavailable, or the parser's own. */
class ReadError extends Error {
	constructor(code, detail, suggestions) {
		super(`read failed: ${code}`);
		this.code = code;
		this.detail = detail || '';
		this.suggestions = suggestions || [];
	}
}

/** Problems of this server, not of the content: worth another try later. */
const TEMPORARY = Object.freeze(['reader-busy', 'reader-unavailable']);

let limits = { ...READER };
let threadFile = THREAD_FILE;
const waiting = [];
/** Reading in progress: { id, job, resolve, reject, step, restarts, startedAt } */
let current = null;
/** The thread: { worker, ready } */
let thread = null;
let stepTimer = null;
let memoryTimer = null;
let idleTimer = null;
let nextId = 1;

function closeThread() {
	clearInterval(memoryTimer);
	memoryTimer = null;
	clearTimeout(idleTimer);
	idleTimer = null;
	if (thread) {
		const { worker } = thread;
		thread = null; // its late events are ignored
		worker.terminate().catch(() => {});
	}
}

function settle(method, value) {
	const done = current;
	current = null;
	clearTimeout(stepTimer);
	stepTimer = null;
	clearInterval(memoryTimer);
	memoryTimer = null;
	done[method](value);
	if (waiting.length) {
		begin(waiting.shift());
	} else if (thread) {
		thread.worker.unref(); // an idle thread never keeps the process alive
		idleTimer = setTimeout(closeThread, limits.idleMs);
		idleTimer.unref();
	}
}

/**
 * The thread was stopped or broke while reading. In a feed, the article in
 * progress is set aside and the others are read again without it.
 */
function interrupted(code) {
	closeThread();
	const { job, step, restarts, startedAt } = current;
	if (code !== 'reader-unavailable' && step >= 0 && restarts < limits.maxRestarts &&
		Date.now() - startedAt < limits.totalTimeoutMs) {
		job.skip.push(step);
		current.restarts += 1;
		send();
		return;
	}
	settle('reject', new ReadError(code));
}

/** JavaScript memory of the thread in bytes (it answers even while it is busy). */
async function memoryOf(worker) {
	if (typeof worker.getHeapStatistics !== 'function') {
		return 0; // Node.js before 22.16: only its own limit applies
	}
	const stats = await worker.getHeapStatistics();
	return stats.used_heap_size;
}

/** Stops the thread when it takes more memory than allowed. */
function watchMemory() {
	clearInterval(memoryTimer);
	const watched = thread;
	const { id } = current;
	memoryTimer = setInterval(async () => {
		const used = await memoryOf(watched.worker).catch(() => 0);
		if (used > limits.memoryMb * 1024 * 1024 && watched === thread && current && current.id === id) {
			interrupted('too-complex');
		}
	}, limits.memoryCheckMs);
}

function armTimer() {
	clearTimeout(stepTimer);
	const left = limits.totalTimeoutMs - (Date.now() - current.startedAt);
	stepTimer = setTimeout(() => interrupted('too-slow'), Math.max(1, Math.min(limits.stepTimeoutMs, left)));
}

function onMessage(source, message) {
	if (source !== thread) {
		return;
	}
	if (message.ready) {
		source.ready = true;
		return;
	}
	if (!current || message.id !== current.id) {
		return;
	}
	if (message.step !== undefined) {
		current.step = message.step;
		armTimer();
		return;
	}
	if (message.error) {
		settle('reject', new ReadError(message.error.code, message.error.detail, message.error.suggestions));
		return;
	}
	settle('resolve', message.result);
}

/** The thread died by itself: out of memory, broken content, or it never started. */
function onDeath(source) {
	if (source !== thread) {
		return;
	}
	if (current) {
		interrupted(source.ready ? 'too-complex' : 'reader-unavailable');
	} else {
		closeThread();
	}
}

function openThread() {
	const worker = new Worker(threadFile, {
		argv: [],
		execArgv: [],
		// Nothing of the forum's environment, except the time zone (dates without one).
		env: process.env.TZ ? { TZ: process.env.TZ } : {},
		resourceLimits: { maxOldGenerationSizeMb: limits.memoryMb, maxYoungGenerationSizeMb: limits.youngMemoryMb },
	});
	const own = { worker, ready: false };
	worker.on('message', message => onMessage(own, message));
	worker.on('error', () => onDeath(own));
	worker.on('exit', () => onDeath(own));
	return own;
}

/** Gives the current job to the thread, opened first when needed. */
function send() {
	current.id = nextId;
	nextId += 1;
	current.step = -1;
	try {
		thread = thread || openThread();
		thread.worker.ref();
		thread.worker.postMessage({ id: current.id, job: current.job });
	} catch (err) {
		interrupted('reader-unavailable');
		return;
	}
	armTimer();
	watchMemory();
}

function begin(entry) {
	clearTimeout(idleTimer);
	idleTimer = null;
	current = entry;
	current.startedAt = Date.now();
	send();
}

function run(job) {
	return new Promise((resolve, reject) => {
		const entry = { job: { skip: [], ...job }, resolve, reject, step: -1, restarts: 0 };
		if (!current) {
			begin(entry);
		} else if (waiting.length < limits.maxWaiting) {
			waiting.push(entry);
		} else {
			reject(new ReadError('reader-busy'));
		}
	});
}

/**
 * Reads a feed.
 * @param {string} xml decoded document
 * @param {object} parseLimits { titleMaxLength, excerptMaxBytes, lang }
 * @param {string} [pageUrl] address, to look for announced feeds when it is a web page
 * @returns {Promise<{title, siteUrl, items, invalid, refused}>}
 */
function readFeed(xml, parseLimits, pageUrl) {
	return run({ task: 'feed', xml, limits: parseLimits, lang: parseLimits.lang, pageUrl });
}

/**
 * Full texts of feed entries, in the same order.
 * @param {{html, link, image}[]} entries
 * @param {number} maxBytes
 * @param {string} [lang] language of the forum
 * @returns {Promise<({text: string}|{tooLarge: number}|null)[]>} null: refused
 */
function readTexts(entries, maxBytes, lang) {
	if (!entries.length) {
		return Promise.resolve([]);
	}
	return run({
		task: 'texts',
		maxBytes,
		lang,
		entries: entries.map(({ html, link, image }) => ({ html, link, image })),
	});
}

/**
 * Text and image of an article page.
 * @param {string} html decoded page
 * @param {{url: string, minChars: number, maxBytes: number, maxUrlLength: number, lang?: string}} options
 * @returns {Promise<{text?: string, tooLarge?: number, image: string}>}
 */
function readPage(html, options) {
	return run({ task: 'page', html, ...options });
}

/** Plugin stopped: the thread is closed, pending readings fail. */
function stop() {
	const pending = waiting.splice(0);
	closeThread();
	if (current) {
		settle('reject', new ReadError('reader-unavailable'));
	}
	pending.forEach(entry => entry.reject(new ReadError('reader-unavailable')));
}

/** Test hook: other limits or thread file; no argument: back to normal. */
function _configure(changes = {}) {
	const { file, ...others } = changes;
	closeThread();
	threadFile = file || THREAD_FILE;
	limits = { ...READER, ...others };
}

module.exports = {
	ReadError,
	TEMPORARY,
	readFeed,
	readTexts,
	readPage,
	stop,
	// exported for tests
	_configure,
	_isOpen: () => !!thread,
};
