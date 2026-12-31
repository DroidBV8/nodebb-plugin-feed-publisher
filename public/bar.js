'use strict';

/*
 * public/bar.js
 * Rôle : ce qui reste à l'écran quand on descend dans la page du plugin :
 * hauteurs des barres fixes (données au CSS), bouton « Filtres » de la file,
 * bouton pour remonter en haut.
 * Ne fait pas : aucun appel réseau, aucun texte, rien de gardé.
 * Attention : NodeBB navigue sans recharger la page ; les écouteurs posés sur
 * la fenêtre se retirent seuls quand le conteneur a disparu.
 */

define('admin/plugins/feed-publisher/bar', [], function () {
	const Bar = {};
	// Same condition as "$fp-fixed-bar" in scss/admin.scss: elsewhere only the title stays.
	const ROOM = '(min-width: 768px) and (min-height: 560px)';

	let root = null;
	let observer = null;
	let frame = 0;
	let bulkTop = 0;
	let toStart = false;

	const one = selector => root.querySelector(selector);
	/** What scrolls: the window, or the body on small screens (NodeBB's choice). */
	const scroller = () => (window.getComputedStyle(document.documentElement).overflowY === 'hidden' ? document.body : document.scrollingElement);
	const height = el => (el ? el.getBoundingClientRect().height : 0);

	function queueShown() {
		const pane = one('#fp-queue');
		return !!pane && pane.classList.contains('active');
	}

	/** Heights of the bars, one under the other, given to the style sheet. */
	function measure() {
		const title = height(one('.acp-page-main-header'));
		const room = window.matchMedia(ROOM).matches;
		const status = title + (room ? height(one('.fp-tabs')) : 0);
		bulkTop = status + (room && queueShown() ? height(one('.fp-status-pills')) : 0);
		const end = bulkTop + (room && queueShown() ? height(one('.fp-bulk')) : 0);
		const set = (name, px) => root.style.setProperty(name, px + 'px');
		set('--fp-top-tabs', title);
		set('--fp-top-status', status);
		set('--fp-top-bulk', bulkTop);
		set('--fp-bar', end);
		// Filters open under the bars: they hide a part of the list too.
		set('--fp-over', end + height(one('.fp-queue-filters.fp-open')));
	}

	function showFilters(open) {
		const form = one('.fp-queue-filters');
		const button = one('[data-filters-toggle]');
		if (form && button) {
			form.classList.toggle('fp-open', open);
			button.setAttribute('aria-expanded', String(open));
			measure();
		}
	}

	/** Is this bar held at the top (and not at its own place in the page)? */
	function held(el, top) {
		return !!el && scroller().scrollTop > 0 && window.matchMedia(ROOM).matches &&
			el.getBoundingClientRect().height > 0 && el.getBoundingClientRect().top <= top + 0.5;
	}

	function refresh() {
		const tabs = one('.fp-tabs');
		const bulk = one('.fp-bulk');
		const tabsHeld = held(tabs, height(one('.acp-page-main-header')));
		const bulkHeld = queueShown() && held(bulk, bulkTop);
		root.classList.toggle('fp-tabs-held', tabsHeld);
		root.classList.toggle('fp-bulk-held', bulkHeld);
		if (!bulkHeld && one('.fp-queue-filters.fp-open')) {
			showFilters(false);
		}
		one('[data-to-top]').classList.toggle('fp-shown', scroller().scrollTop > window.innerHeight);
	}

	function onMove() {
		if (!root || !root.isConnected) {
			stop();
			return;
		}
		if (!frame) {
			frame = window.requestAnimationFrame(() => {
				frame = 0;
				if (root && root.isConnected) {
					measure();
					refresh();
				}
			});
		}
	}

	function stop() {
		window.removeEventListener('scroll', onMove, true);
		window.removeEventListener('resize', onMove);
		if (observer) {
			observer.disconnect();
			observer = null;
		}
		window.cancelAnimationFrame(frame);
		frame = 0;
		toStart = false;
		root = null;
	}

	/** Another tab of the plugin is shown: it starts at its top. */
	Bar.tabShown = function () {
		if (!root) {
			return;
		}
		if (root.classList.contains('fp-tabs-held')) {
			scroller().scrollTo({ top: 0, behavior: 'instant' });
		}
		onMove();
	};

	/** Another list is about to be shown: back to its first card, the bars stay in place. */
	Bar.listChanged = function () {
		if (root && root.classList.contains('fp-bulk-held')) {
			one('[data-queue-start]').scrollIntoView({ behavior: 'instant', block: 'start' });
			toStart = true;
		}
	};

	/** The new list is there, with its own buttons: the bars may be lower or higher than before. */
	Bar.listShown = function () {
		if (root && toStart) {
			toStart = false;
			measure();
			one('[data-queue-start]').scrollIntoView({ behavior: 'instant', block: 'start' });
		}
	};

	Bar.closeFilters = function () {
		if (root) {
			showFilters(false);
		}
	};

	Bar.init = function ($root) {
		stop();
		root = $root.get(0);
		if (!root) {
			return;
		}
		$root.on('click', '[data-to-top]', () => {
			const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
			// The button is about to disappear: the keyboard goes on from the tabs.
			const active = one('.fp-tabs .nav-link.active');
			if (active) {
				active.focus({ preventScroll: true });
			}
			scroller().scrollTo({ top: 0, behavior: calm ? 'instant' : 'smooth' });
		});
		$root.on('click', '[data-filters-toggle]', () => {
			const open = !one('.fp-queue-filters').classList.contains('fp-open');
			showFilters(open);
			if (open) {
				one('.fp-queue-filters [name="q"]').focus({ preventScroll: true });
			}
		});
		window.addEventListener('scroll', onMove, { capture: true, passive: true });
		window.addEventListener('resize', onMove);
		// Tabs on two lines, buttons that change, list shorter or longer.
		observer = new ResizeObserver(onMove);
		[root, one('.acp-page-main-header'), one('.fp-tabs'), one('.fp-status-pills'), one('.fp-bulk')]
			.filter(Boolean).forEach(el => observer.observe(el));
		onMove();
	};

	return Bar;
});
