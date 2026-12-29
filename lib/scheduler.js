'use strict';

/*
 * scheduler.js
 * Rôle : l'unique boucle planifiée du plugin. Elle tourne seulement sur le
 * process NodeBB chargé des tâches (runJobs), une fois par minute, et exécute
 * les tâches enregistrées quand leur échéance est passée.
 * Ne fait pas : aucune tâche métier elle-même (les modules s'enregistrent).
 * Attention : un seul minuteur à la fois (start() est idempotent), libéré par
 * stop() ; une tâche ne peut pas se chevaucher avec elle-même ; la pause et
 * l'état « effacé » suspendent tout.
 */

const state = require('./state');
const { LOOP_INTERVAL_MS } = require('./constants');
const { log, isJobsProcess } = require('./nodebb');

const tasks = new Map();
let timer = null;
let ticking = false;
/** A task due a little after a tick runs at that tick, not a whole period later. */
const TICK_TOLERANCE_MS = 5000;

/**
 * Registers a periodic task.
 * @param {string} name unique name
 * @param {number} intervalMs minimum delay between two runs
 * @param {Function} fn async task
 * @param {{runWhenPaused?: boolean}} [options] housekeeping may run while paused
 */
function register(name, intervalMs, fn, options = {}) {
	tasks.set(name, {
		name,
		intervalMs,
		fn,
		runWhenPaused: !!options.runWhenPaused,
		nextRun: Date.now() + Math.min(intervalMs, LOOP_INTERVAL_MS),
		running: false,
	});
}

function unregisterAll() {
	tasks.clear();
}

async function runTask(task) {
	const started = Date.now();
	task.running = true;
	try {
		await task.fn();
	} catch (err) {
		log.error(`task "${task.name}" failed`, err);
	} finally {
		task.running = false;
		// Counted from the start: from the end, the next tick always came a few
		// milliseconds too early and the task ran every other time only.
		task.nextRun = started + task.intervalMs;
	}
}

async function tick() {
	if (ticking) {
		return;
	}
	ticking = true;
	try {
		const { paused, wiped } = state.get();
		if (wiped) {
			return;
		}
		const now = Date.now();
		for (const task of tasks.values()) {
			if (task.running || task.nextRun - TICK_TOLERANCE_MS > now) {
				continue;
			}
			if (paused && !task.runWhenPaused) {
				continue;
			}
			// Tasks run one after the other: keeps memory and database load flat.
			// eslint-disable-next-line no-await-in-loop
			await runTask(task);
		}
	} finally {
		ticking = false;
	}
}

/** Starts the loop on the jobs process only. Safe to call more than once. */
function start() {
	if (timer || !isJobsProcess()) {
		return false;
	}
	timer = setInterval(() => {
		tick().catch(err => log.error('scheduler tick failed', err));
	}, LOOP_INTERVAL_MS);
	// Never keep the process alive just for this timer.
	if (typeof timer.unref === 'function') {
		timer.unref();
	}
	log.verbose('scheduler started');
	return true;
}

function stop() {
	if (timer) {
		clearInterval(timer);
		timer = null;
		log.verbose('scheduler stopped');
	}
}

function isRunning() {
	return !!timer;
}

module.exports = {
	register,
	unregisterAll,
	start,
	stop,
	isRunning,
	// exported for tests
	_tick: tick,
};
