'use strict';

/*
 * moderation.js
 * Rôle : ce que le plugin a besoin de savoir de la file de modération du
 * forum, pour l'afficher (1.0.4) :
 * - markAccepted() : la personne peut-elle accepter elle-même cette
 *   publication ? Sinon, pas de lien vers une file qu'elle verrait vide.
 * - withQueueState() : le forum enverrait-il les publications de ce bot en
 *   modération ? On le sait alors avant de publier.
 * Ne fait pas : aucun droit donné, aucune écriture, aucune décision. NodeBB
 * décide seul, au moment de la publication et de l'acceptation.
 */

const { core, log } = require('./nodebb');

/** An outside link, like the source of every article (NodeBB has a rule on links). */
const SAMPLE = '[source](https://example.com/)';

/**
 * Who may accept: the rule of NodeBB's page of the queue (administrators,
 * global moderators, moderators of the category).
 * @returns {Promise<function(number): boolean>} answers for a category
 */
async function acceptorOf(uid) {
	const n = parseInt(uid, 10) || 0;
	if (n <= 0) {
		return () => false;
	}
	const [isAdmin, isGlobalMod] = await Promise.all([
		core.user.isAdministrator(n), core.user.isGlobalModerator(n),
	]);
	if (isAdmin || isGlobalMod) {
		return () => true;
	}
	const cids = new Set((await core.user.getModeratedCids(n)).map(String));
	return cid => cids.has(String(cid));
}

/**
 * Adds canAccept to the articles waiting for a moderator. A failure only
 * hides the link: the list of the queue is always shown.
 */
async function markAccepted(list, uid) {
	const waiting = list.filter(item => item.status === 'moderation');
	if (!waiting.length) {
		return list;
	}
	try {
		const accepts = await acceptorOf(uid);
		// For a reply, the category is the one of its topic.
		const tidOf = (item) => {
			if (item.target) {
				return item.target === 'topic' ? item.targetTid || 0 : 0;
			}
			return item.feedTarget === 'topic' ? item.feedTargetTid || 0 : 0;
		};
		const tids = [...new Set(waiting.map(tidOf).filter(Boolean))];
		const topics = tids.length ? await core.topics.getTopicsFields(tids, ['tid', 'cid']) : [];
		const cidOfTopic = new Map(tids.map((tid, i) => [tid, topics[i] && topics[i].cid]));
		waiting.forEach((item) => {
			const tid = tidOf(item);
			item.canAccept = accepts(tid ? cidOfTopic.get(tid) : (item.cid || item.feedCid));
		});
	} catch (err) {
		log.warn(`moderation: rights of uid ${uid} not read (${err.message})`);
	}
	return list;
}

/**
 * Asks NodeBB itself, with its own rules (reputation, first post, exempt
 * groups, links), so that nothing is copied here. No category is given: a
 * category whose queue is turned off is an exception, told in the text.
 */
async function queuesPostsOf(uid) {
	try {
		return !!await core.posts.shouldQueue(uid, { cid: 0, title: '', content: SAMPLE });
	} catch (err) {
		log.warn(`moderation: queue state of uid ${uid} not read (${err.message})`);
		return false; // no warning rather than a wrong one
	}
}

/** Adds queued to the bots that can publish. */
async function withQueueState(bots) {
	return await Promise.all(bots.map(async bot => ({
		...bot, queued: !bot.problem && await queuesPostsOf(bot.uid),
	})));
}

module.exports = { markAccepted, withQueueState };
