'use strict';

/*
 * public/forum.js (côté forum, chargé sur toutes les pages)
 * Rôle : 1) montrer le lien « Feed Publisher » dans le menu du profil, aux
 * seules personnes qui ont un accès au plugin ; 2) ouvrir le composer habituel
 * du forum, pré-rempli, quand l'ACP du plugin envoie ici avec « Publier avec
 * mon compte ».
 * Le lien (1.0.2) :
 * - Le serveur seul décide qui le voit (config.feedPublisher, lib/access.js).
 *   Il ne donne aucun droit : la page revérifie tout à l'ouverture.
 * - NodeBB n'offre aucun hook dans ce menu : la ligne est ajoutée ici, avant
 *   « Déconnexion », dans l'habillage du thème (classes d'une ligne voisine).
 *   Un thème sans ce menu n'a pas le lien, rien d'autre ne change.
 * Le composer :
 * - Ne fait RIEN sans "#feed-publisher-compose=<jeton>" dans l'adresse.
 * - Le jeton (après "#", jamais envoyé au serveur ni aux autres sites) est
 *   retiré de l'adresse et de l'historique dès sa lecture.
 * - Le brouillon est demandé par l'API du forum (session + CSRF) ; le serveur
 *   ne le donne qu'une fois, au compte qui l'a préparé, dans les 10 minutes.
 * - Pour un sujet existant (0.5.3), le composer s'ouvre en réponse dans ce
 *   sujet ; le reste est identique.
 * - Le composer reçoit catégorie, titre, texte et tags comme des valeurs de
 *   champ (aucun HTML inséré dans la page).
 * - À l'envoi de CE composer seulement, un second jeton prouve au serveur
 *   que le sujet vient de l'article (pour le relier). Ajouté par
 *   "action:composer.submit" et protégé : rien ici ne peut bloquer l'envoi,
 *   même si un autre plugin casse la chaîne "filter:composer.submit".
 * - Une fois CE sujet posté, prévient les onglets de l'ACP du même
 *   navigateur (BroadcastChannel, même site) pour qu'ils rechargent la
 *   file ; seul l'événement passe, jamais le jeton.
 * Ne fait pas : aucune publication par lui-même ; si le composer n'est pas
 * installé, il ne se passe rien.
 */

(function () {
	const PATTERN = /^#feed-publisher-compose=([0-9a-f]{48})$/;
	const LINK = /^[0-9a-f]{48}$/;
	/** Shared with the ACP page (public/queue.js); same site only. */
	const CHANNEL = 'feed-publisher';
	/** Name of the plugin, the same in every language. */
	const NAME = 'Feed Publisher';
	const LINK_ID = 'feed-publisher/link';
	let hooksReady = false;

	function setupHooks(hooks) {
		if (hooksReady) {
			return;
		}
		hooksReady = true;
		// Keep the link token on the composer we open (its own data object).
		// Guarded: another plugin earlier in this filter chain may hand over
		// nothing; this listener then passes it on untouched, never throws.
		const keepLink = (payload) => {
			try {
				if (payload && payload.data && payload.pushData && LINK.test(payload.data.feedPublisherLink || '')) {
					payload.pushData.feedPublisherLink = payload.data.feedPublisherLink;
				}
			} catch (err) {
				// never block the composer
			}
			return payload;
		};
		hooks.on('filter:composer.topic.push', keepLink);
		hooks.on('filter:composer.reply.push', keepLink);
		// Sent with that composer's topic (or reply) only. An action hook, not the
		// "filter:composer.submit" chain: the composer gives every listener
		// the same data directly (a filter listener of another plugin that
		// returns nothing cannot break it), then posts composerData itself.
		hooks.on('action:composer.submit', (data) => {
			try {
				const link = data && data.postData && data.postData.feedPublisherLink;
				if (data && ['topics.post', 'posts.reply'].includes(data.action) && data.composerData && LINK.test(link || '')) {
					data.composerData._feedPublisherCompose = link;
				}
			} catch (err) {
				// never block the submission
			}
		});
		// Our topic or reply is posted (or waits for a moderator): the ACP tabs of this
		// browser reload their list. Only the event goes, never the token.
		const tellPages = (data) => {
			try {
				if (data && data.composerData && LINK.test(data.composerData._feedPublisherCompose || '') && window.BroadcastChannel) {
					const channel = new window.BroadcastChannel(CHANNEL);
					channel.postMessage({ type: 'topic-posted' });
					channel.close();
				}
			} catch (err) {
				// the ACP also reloads when its tab is shown again
			}
		};
		hooks.on('action:composer.topics.post', tellPages);
		hooks.on('action:composer.posts.reply', tellPages);
	}

	function separator() {
		const li = document.createElement('li');
		li.setAttribute('role', 'presentation');
		li.className = 'dropdown-divider';
		return li;
	}

	/** The line of the menu, dressed like "Settings" of the same theme. */
	function menuLine(menu) {
		const model = menu.querySelector('[component="header/profilelink/settings"]');
		const modelIcon = model && model.querySelector('i');
		const icon = document.createElement('i');
		icon.className = 'fa fa-fw fa-rss' + (modelIcon && modelIcon.classList.contains('text-secondary') ? ' text-secondary' : '');
		const label = document.createElement('span');
		label.textContent = NAME;
		const link = document.createElement('a');
		link.className = model ? model.className : 'dropdown-item';
		link.href = config.relative_path + '/admin/plugins/feed-publisher';
		link.setAttribute('role', 'menuitem');
		link.append(icon, ' ', label);
		const li = document.createElement('li');
		li.setAttribute('component', LINK_ID);
		li.append(link);
		return li;
	}

	/** Own section, just before "Log out", in every profile menu of the page (screen and phone). */
	function addProfileLink() {
		if (!window.config || !config.feedPublisher) {
			return;
		}
		document.querySelectorAll('[component="header/usercontrol"]').forEach((menu) => {
			const logout = menu.querySelector('[component="user/logout"]');
			if (!logout || menu.querySelector('[component="' + LINK_ID + '"]')) {
				return;
			}
			const before = logout.previousElementSibling;
			if (before && !before.classList.contains('dropdown-divider')) {
				logout.before(separator());
			}
			logout.before(menuLine(menu), separator());
		});
	}

	function claim() {
		const match = PATTERN.exec(window.location.hash || '');
		if (!match) {
			return;
		}
		// Out of the address bar and of the history before anything else.
		window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
		if (!window.app || !app.user || !(parseInt(app.user.uid, 10) > 0)) {
			return;
		}
		require(['api', 'alerts', 'hooks', 'composer'], (api, alerts, hooks, composer) => {
			setupHooks(hooks);
			api.post('/plugins/feed-publisher/compose/claim', { token: match[1] }).then(draft => (draft.tid ? composer.newReply({
				tid: draft.tid,
				title: draft.title,
				body: draft.body,
				feedPublisherLink: draft.link,
			}) : composer.newTopic({
				cid: draft.cid,
				title: draft.title,
				body: draft.body,
				tags: draft.tags,
				feedPublisherLink: draft.link,
			}))).catch(alerts.error);
		});
	}

	require(['hooks'], (hooks) => {
		hooks.on('action:ajaxify.end', addProfileLink);
		hooks.on('action:ajaxify.end', claim);
	});
}());
