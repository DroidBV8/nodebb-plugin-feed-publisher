'use strict';

/*
 * test/helpers/fake-core.js
 * Rôle : faux modules NodeBB en mémoire (base, settings, pubsub, groupes...)
 * pour tester le plugin sans lancer NodeBB. Reproduit seulement les
 * fonctions utilisées par le plugin, avec le même comportement.
 */

const { EventEmitter } = require('events');
const fs = require('node:fs');
const path = require('node:path');

function createFakeCore(options = {}) {
	const store = new Map(); // key -> { type: 'hash'|'zset', value }

	function hash(key, create) {
		let entry = store.get(key);
		if (!entry && create) {
			entry = { type: 'hash', value: {} };
			store.set(key, entry);
		}
		return entry ? entry.value : null;
	}

	function zset(key, create) {
		let entry = store.get(key);
		if (!entry && create) {
			entry = { type: 'zset', value: new Map() };
			store.set(key, entry);
		}
		return entry ? entry.value : null;
	}

	function sortedMembers(key) {
		const z = zset(key);
		if (!z) {
			return [];
		}
		return [...z.entries()].sort((a, b) => a[1] - b[1] || String(a[0]).localeCompare(String(b[0])));
	}

	function range(list, start, stop) {
		const end = stop === -1 ? list.length : stop + 1;
		return list.slice(start, end);
	}

	const db = {
		store,
		async exists(key) { return store.has(key); },
		async getObject(key) { const h = hash(key); return h ? { ...h } : null; },
		async getObjectField(key, field) { const h = hash(key); return h ? h[field] : null; },
		async setObject(key, data) { Object.assign(hash(key, true), data); },
		async deleteObjectFields(key, fields) { const h = hash(key); if (h) { fields.forEach(f => delete h[f]); } },
		async incrObjectField(key, field) {
			const h = hash(key, true);
			h[field] = (parseInt(h[field], 10) || 0) + 1;
			return h[field];
		},
		async setObjectField(key, field, value) { hash(key, true)[field] = value; },
		async deleteObjectField(key, field) { const h = hash(key); if (h) { delete h[field]; } },
		async getObjectFields(key, fields) { const h = hash(key) || {}; const out = {}; fields.forEach((f) => { out[f] = h[f] === undefined ? null : h[f]; }); return out; },
		async getObjects(keyList) { return keyList.map((key) => { const h = hash(key); return h ? { ...h } : null; }); },
		async incrObjectFieldBy(key, field, by) {
			const h = hash(key, true);
			h[field] = (parseInt(h[field], 10) || 0) + by;
			return h[field];
		},
		// Like NodeBB: one member, or arrays of scores and members.
		async sortedSetAdd(key, score, value) {
			const z = zset(key, true);
			if (Array.isArray(score)) {
				score.forEach((sc, i) => z.set(String(value[i]), sc));
			} else {
				z.set(String(value), score);
			}
		},
		async getSortedSetRevRangeWithScores(key, start, stop) { return range(sortedMembers(key).reverse(), start, stop).map(([value, score]) => ({ value, score })); },
		async isSortedSetMember(key, value) { const z = zset(key); return !!z && z.has(String(value)); },
		async isSortedSetMembers(key, values) { const z = zset(key); return values.map(v => !!z && z.has(String(v))); },
		async sortedSetScore(key, value) { const z = zset(key); return z && z.has(String(value)) ? z.get(String(value)) : null; },
		// Like NodeBB: (key, start, count, max, min), highest scores first.
		async getSortedSetRevRangeByScore(key, start, count, max, min) {
			const lo = min === '-inf' ? -Infinity : Number(min);
			const hi = max === '+inf' ? Infinity : Number(max);
			const list = sortedMembers(key).reverse().filter(([, sc]) => sc >= lo && sc <= hi).map(e => e[0]);
			return count === -1 ? list.slice(start) : list.slice(start, start + count);
		},
		async getSortedSetRangeByScore(key, start, count, min, max) {
			const lo = min === '-inf' ? -Infinity : Number(min);
			const hi = max === '+inf' ? Infinity : Number(max);
			const list = sortedMembers(key).filter(([, sc]) => sc >= lo && sc <= hi).map(e => e[0]);
			return count === -1 ? list.slice(start) : list.slice(start, start + count);
		},
		async sortedSetRemove(keyOrKeys, values) {
			(Array.isArray(keyOrKeys) ? keyOrKeys : [keyOrKeys]).forEach((key) => {
				const z = zset(key);
				if (z) {
					(Array.isArray(values) ? values : [values]).forEach(v => z.delete(String(v)));
					if (!z.size) {
						store.delete(key);
					}
				}
			});
		},
		async getObjectsFields(keyList, fields) {
			return keyList.map((key) => {
				const h = hash(key);
				if (!h) {
					return null;
				}
				const out = {};
				fields.forEach((f) => { out[f] = h[f]; });
				return out;
			});
		},
		async delete(key) { store.delete(key); },
		async expire() {},
		async deleteObjectFields(key, fields) { const h = hash(key); if (h) { fields.forEach((f) => { delete h[f]; }); } },
		async sortedSetScores(key, values) { const z = zset(key); return values.map(v => (z && z.has(String(v)) ? z.get(String(v)) : null)); },
		async sortedSetCount(key, min, max) {
			const lo = min === '-inf' ? -Infinity : Number(min);
			const hi = max === '+inf' ? Infinity : Number(max);
			return sortedMembers(key).filter(([, sc]) => sc >= lo && sc <= hi).length;
		},
		async sortedSetsRemoveRangeByScore(keyList, min, max) {
			const lo = min === '-inf' ? -Infinity : Number(min);
			const hi = max === '+inf' ? Infinity : Number(max);
			keyList.forEach((key) => {
				const z = zset(key);
				if (z) {
					[...z.entries()].filter(([, sc]) => sc >= lo && sc <= hi).forEach(([m]) => z.delete(m));
				}
			});
		},
		async sortedSetCard(key) { const z = zset(key); return z ? z.size : 0; },
		async getSortedSetRange(key, start, stop) { return range(sortedMembers(key), start, stop).map(e => e[0]); },
		async getSortedSetRevRange(key, start, stop) { return range(sortedMembers(key).reverse(), start, stop).map(e => e[0]); },
		async deleteAll(keys) { keys.forEach(k => store.delete(k)); },
		async scan({ match }) {
			const re = new RegExp(`^${match.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
			return [...store.keys()].filter(k => re.test(k));
		},
	};

	const bus = new EventEmitter();
	const pubsub = {
		publish: (event, data) => bus.emit(event, data),
		on: (event, fn) => bus.on(event, fn),
		removeAllListeners: event => bus.removeAllListeners(event),
		bus,
	};

	const meta = {
		config: { defaultLang: 'fr', minimumTitleLength: 3, maximumTitleLength: 255, minimumPostLength: 8, maximumPostLength: 32767, maximumTagLength: 15, ...(options.config || {}) },
		settings: {
			async get(ns) { return { ...(hash(`settings:${ns}`) || {}) }; },
			async set(ns, values) {
				if (Object.keys(values).length) {
					Object.assign(hash(`settings:${ns}`, true), values);
				}
				pubsub.publish(`action:settings.set.${ns}`, values);
			},
		},
	};

	const destroyedGroups = [];
	const groupMembers = new Map(); // groupName -> Set(members)
	const groups = {
		destroyedGroups,
		groupMembers,
		async destroy(names) { names.forEach((n) => { destroyedGroups.push(n); groupMembers.delete(n); store.delete(`group:${n}`); }); },
		async getMembers(name) { return [...(groupMembers.get(name) || [])]; },
		async getNonPrivilegeGroups() { return (options.groups || []).map(name => ({ name })); },
	};

	const admins = new Set(options.admins || []);
	const deniedForUsers = options.deniedForUsers || {}; // uid -> [cid] the user cannot post in
	const deniedCidsFor = uid => new Set(deniedForUsers[uid] || []);
	const privilegeHolders = options.privilegeHolders || {}; // priv -> Set(uid)
	const privileges = {
		categories: {
			async can(priv, cid, uid) {
				if (priv === 'topics:read') {
					// options.unreadable: uid (0 = guests) -> [cid] that uid cannot read
					return !((options.unreadable || {})[uid] || []).includes(Number(cid));
				}
				if (priv === 'topics:reply' && ((options.noReply || {})[uid] || []).includes(Number(cid))) {
					return false; // options.noReply: uid -> [cid] that uid cannot reply in
				}
				return !deniedCidsFor(uid).has(Number(cid));
			},
		},
		admin: {
			async can(priv, uid) { return admins.has(uid) || !!(privilegeHolders[priv] && privilegeHolders[priv].has(uid)); },
			async give(privs, groupName) {
				privs.forEach((p) => {
					const key = `cid:0:privileges:${p}`;
					if (!groupMembers.has(key)) {
						groupMembers.set(key, new Set());
					}
					groupMembers.get(key).add(groupName);
				});
			},
			async rescind(privs, groupName) {
				privs.forEach((p) => {
					const set = groupMembers.get(`cid:0:privileges:${p}`);
					if (set) {
						set.delete(groupName);
					}
				});
			},
		},
	};

	const usernames = options.usernames || {}; // username -> uid
	const banned = new Set(options.banned || []);
	const lastPost = new Map(); // uid -> time, for the post delay rule
	const user = {
		async getUidByUsername(name) { return usernames[name] || null; },
		async isAdministrator(uid) { return admins.has(uid); },
		async isPrivileged(uid) { return admins.has(uid); },
		async isGlobalModerator(uid) { return (options.globalMods || []).includes(uid); },
		async getModeratedCids(uid) { return (options.moderated || {})[uid] || []; },
		async exists(uid) { return Object.values(usernames).includes(uid) || admins.has(uid); },
		bans: { async isBanned(uid) { return banned.has(uid); } },
		async getUsersFields(uids) { return uids.map(uid => ({ uid, username: Object.keys(usernames).find(n => usernames[n] === uid) || `user${uid}` })); },
		banned,
	};

	// Plugin hooks: tests register the plugin's own methods here, like plugin.json does.
	const registered = new Map();
	const plugins = {
		hooks: {
			hasListeners(name) { return registered.has(name); },
			register(name, fn) { registered.set(name, (registered.get(name) || []).concat(fn)); },
			async fire(name, data) {
				let value = data;
				for (const fn of registered.get(name) || []) {
					 
					const out = await fn(value);
					if (name.startsWith('filter:') && out !== undefined) {
						value = out;
					}
				}
				if (name === 'filter:parse.raw') {
					return `<p>${String(value)}</p>`;
				}
				return value;
			},
		},
	};

	// A tiny NodeBB topic engine, enough to check what the plugin sends and how it reacts.
	const createdTopics = new Map(); // tid -> data
	const postQueue = [];
	const categoryFields = options.categoryFields || {}; // cid -> {minTags, maxTags}
	const deniedCids = new Set(options.deniedCids || []);
	let nextTid = 0;
	const topics = {
		created: createdTopics,
		async exists(tids) { return Array.isArray(tids) ? tids.map(t => createdTopics.has(parseInt(t, 10))) : createdTopics.has(parseInt(tids, 10)); },
		async getTopicsFields(tids) { return tids.map(t => createdTopics.get(parseInt(t, 10)) || null); },
		async getTopicFields(tid, fields) {
			const topic = createdTopics.get(parseInt(tid, 10)) || {};
			return Object.fromEntries(fields.map(f => [f, topic[f]]));
		},
		async deleteTopicFields(tid, fields) {
			const topic = createdTopics.get(parseInt(tid, 10));
			fields.forEach((f) => { if (topic) { delete topic[f]; } });
		},
		async filterTags(tagList) { return Array.from(new Set(tagList.map(t => String(t).toLowerCase().trim()))).filter(t => t.length >= 3); },
	};
	const api = {
		topics: {
			async create(caller, payloadIn) {
				let data = { ...payloadIn, uid: caller.uid, timestamp: Date.now(), fromQueue: false };
				if (!categoryList.some(c => String(c.cid) === String(data.cid))) {
					throw new Error('[[error:no-category]]');
				}
				const { shouldQueue } = await plugins.hooks.fire('filter:post.shouldQueue', { shouldQueue: !!options.postQueue, uid: caller.uid, data });
				if (shouldQueue) {
					const id = `topic-${postQueue.length + 1}`;
					postQueue.push({ id, type: 'topic', data });
					await db.sortedSetAdd('post:queue', Date.now(), id);
					return { id, type: 'topic', queued: true };
				}
				return topics.post(data);
			},
			// Like NodeBB: the whole body is copied, then the default post data.
			async reply(caller, payloadIn) {
				const data = { ...payloadIn, uid: caller.uid, timestamp: Date.now(), fromQueue: false };
				const { shouldQueue } = await plugins.hooks.fire('filter:post.shouldQueue', {
					shouldQueue: !!options.postQueue || (options.queueReplies || false), uid: caller.uid, data,
				});
				if (shouldQueue) {
					const id = `reply-${postQueue.length + 1}`;
					postQueue.push({ id, type: 'reply', data });
					return { id, type: 'reply', queued: true };
				}
				return topics.reply(data);
			},
		},
		postQueue,
	};
	/** Content length rule of NodeBB (skipped for admins and queue acceptance). */
	function checkContent(data) {
		if (data.fromQueue || admins.has(data.uid)) {
			return;
		}
		const length = String(data.content || '').trim().length;
		if (length < meta.config.minimumPostLength) {
			throw new Error(`[[error:content-too-short, ${meta.config.minimumPostLength}]]`);
		}
		if (length > meta.config.maximumPostLength) {
			throw new Error(`[[error:content-too-long, ${meta.config.maximumPostLength}]]`);
		}
	}
	topics.reply = async function (dataIn) {
		const data = await plugins.hooks.fire('filter:topic.reply', dataIn);
		const topic = createdTopics.get(parseInt(data.tid, 10));
		if (!topic) {
			throw new Error('[[error:no-topic]]');
		}
		if (topic.locked && !admins.has(data.uid)) {
			throw new Error('[[error:topic-locked]]');
		}
		checkContent(data);
		if (options.failReplyAt && topic.replies.length + 2 === options.failReplyAt) {
			throw new Error('[[error:reply-failed-for-test]]');
		}
		if (!data.fromQueue && !admins.has(data.uid)) {
			const { shouldIgnoreDelays } = await plugins.hooks.fire('filter:user.posts.isReady', { shouldIgnoreDelays: false, user: { uid: data.uid }, cid: topic.cid });
			if (!shouldIgnoreDelays && lastPost.has(data.uid) && Date.now() - lastPost.get(data.uid) < 10000) {
				throw new Error('[[error:too-many-posts, 10]]');
			}
		}
		lastPost.set(data.uid, Date.now());
		const post = { pid: (topic.tid * 10) + topic.replies.length + 1, tid: topic.tid, uid: data.uid, content: data.content };
		topic.replies.push(post);
		await db.sortedSetAdd('topics:recent', Date.now(), topic.tid);
		await plugins.hooks.fire('action:topic.reply', { post: { ...post }, data });
		// Like NodeBB: the topic comes with the post.
		return { ...post, topic: { tid: topic.tid, mainPid: topic.mainPid } };
	};
	topics.post = async function (dataIn) {
		const data = await plugins.hooks.fire('filter:topic.post', dataIn);
		if (deniedCids.has(Number(data.cid))) {
			throw new Error('[[error:no-privileges]]');
		}
		const fields = categoryFields[data.cid] || {};
		if (fields.minTags && data.tags.length < fields.minTags) {
			throw new Error(`[[error:not-enough-tags, ${fields.minTags}]]`);
		}
		checkContent(data);
		// Like user.isReadyToPost: no delay for administrators.
		if (!data.fromQueue && !admins.has(data.uid)) {
			const { shouldIgnoreDelays } = await plugins.hooks.fire('filter:user.posts.isReady', { shouldIgnoreDelays: false, user: { uid: data.uid }, cid: data.cid });
			if (!shouldIgnoreDelays && lastPost.has(data.uid) && Date.now() - lastPost.get(data.uid) < 10000) {
				throw new Error('[[error:too-many-posts, 10]]');
			}
		}
		lastPost.set(data.uid, Date.now());
		nextTid += 1;
		const topic = {
			tid: nextTid, cid: Number(data.cid), title: data.title, content: data.content, tags: data.tags, uid: data.uid, timestamp: data.timestamp, mainPid: nextTid * 10,
		};
		Object.defineProperty(topic, 'replies', { value: [], enumerable: false });
		createdTopics.set(nextTid, topic);
		// Like NodeBB: the forum's and the category's index by creation time.
		await db.sortedSetAdd(`cid:${topic.cid}:tids:create`, topic.timestamp || Date.now(), nextTid);
		await db.sortedSetAdd('topics:recent', topic.timestamp || Date.now(), nextTid);
		await db.sortedSetAdd('topics:tid', topic.timestamp || Date.now(), nextTid);
		// Like nodebb-plugin-question-and-answer (filter:topic.create) for a category in question mode.
		if ((options.questionCids || []).includes(topic.cid)) {
			Object.assign(topic, { isQuestion: 1, isSolved: 0 });
			await db.sortedSetAdd('topics:unsolved', Date.now(), nextTid);
		}
		await plugins.hooks.fire('action:topic.post', { topic: { ...topic }, post: { pid: topic.mainPid }, data });
		return { ...topic };
	};
	/** Accepts a queued topic like a moderator would. */
	api.acceptQueued = async function (id) {
		const index = postQueue.findIndex(q => q.id === id);
		const [entry] = postQueue.splice(index, 1);
		const result = entry.type === 'reply' ?
			await topics.reply({ ...entry.data, fromQueue: true }) :
			await topics.post({ ...entry.data, fromQueue: true });
		await db.sortedSetRemove('post:queue', id);
		await plugins.hooks.fire('action:post-queue:removeFromQueue', { data: { ...entry } });
		return result;
	};
	/** Refuses a queued post. Like NodeBB, the hook gets the whole queue entry, not its data. */
	api.rejectQueued = async function (id) {
		const [entry] = postQueue.splice(postQueue.findIndex(q => q.id === id), 1);
		await db.sortedSetRemove('post:queue', id);
		await plugins.hooks.fire('action:post-queue:removeFromQueue', { data: { ...entry } });
	};
	/** Edits the first post of a topic like NodeBB does. */
	topics.editForTest = async function (tid, content) {
		const topic = createdTopics.get(tid);
		const oldContent = topic.content;
		topic.content = content;
		await plugins.hooks.fire('action:post.edit', {
			post: { pid: topic.mainPid, tid, content, oldContent, newContent: content, changed: content !== oldContent }, data: {}, uid: 1,
		});
	};
	/** Purges one reply like NodeBB does. */
	topics.purgeReplyForTest = async function (pid) {
		for (const topic of createdTopics.values()) {
			const index = topic.replies.findIndex(r => r.pid === pid);
			if (index !== -1) {
				const [post] = topic.replies.splice(index, 1);
				await plugins.hooks.fire('action:posts.purge', { posts: [post], uid: 1 });
			}
		}
	};
	/** Purges topics like NodeBB does (one hook call with the list). */
	topics.purgeForTest = async function (tids) {
		const list = tids.map(t => createdTopics.get(t)).filter(Boolean);
		tids.forEach(t => createdTopics.delete(t));
		await plugins.hooks.fire('action:posts.purge', {
			posts: list.flatMap(t => [{ pid: t.mainPid, tid: t.tid, uid: t.uid, content: t.content }, ...t.replies]), uid: 1,
		});
		await plugins.hooks.fire('action:topics.purge', { topics: list, uid: 1 });
	};

	const events = {
		logged: [],
		// Mirrors src/events.js: event hash + time, type and user indexes.
		async log(data) {
			this.logged.push(data);
			const eid = await db.incrObjectField('global', 'nextEid');
			await db.setObject(`event:${eid}`, { ...data });
			await db.sortedSetAdd('events:time', Date.now(), eid);
			await db.sortedSetAdd(`events:time:${data.type}`, Date.now(), eid);
			if (data.uid) {
				await db.sortedSetAdd(`events:time:uid:${data.uid}`, Date.now(), eid);
			}
		},
	};
	const cache = { deleted: [], del(key) { this.deleted.push(key); } };
	const categoryList = options.categories || [{ cid: 1, name: 'News' }, { cid: 2, name: 'Tech' }];
	const categories = {
		async exists(cid) { return categoryList.some(c => String(c.cid) === String(cid)); },
		async buildForSelectAll() { return categoryList.map(c => ({ ...c, depth: 0 })); },
		async getCategoriesFields(cids, fields) {
			return cids.map((cid) => {
				const data = { ...(categoryList.find(c => String(c.cid) === String(cid)) || {}), ...((options.categoryFields || {})[cid] || {}) };
				return fields && fields.length ? Object.fromEntries(fields.map(f => [f, data[f]])) : data;
			});
		},
		async getTagWhitelist(cids) { return cids.map(cid => ((options.tagWhitelists || {})[cid] || []).slice()); },
		async getCategoryFields(cid) { return { minTags: 0, maxTags: 5, ...((options.categoryFields || {})[cid] || {}) }; },
	};
	const notifications = {
		sent: [],
		async create(data) { return data; },
		async push(notification, uids) { this.sent.push({ notification, uids }); },
	};
	const nconfValues = { version: '4.16.2', runJobs: true, url: 'https://forum.example', ...(options.nconf || {}) };
	const silent = () => {};

	/*
	 * Uploads (options.uploads: a real temporary folder). Same rules as NodeBB
	 * 4.17: a file has an owner, and goes with its post only when that owner
	 * wrote the post. Without the option these functions are missing, like on
	 * a NodeBB that would have removed them.
	 */
	const uploads = options.uploads ? {
		owners: new Map(), // relative path -> uid
		full: relative => path.join(options.uploads, relative),
		async isOrphan(relative) {
			return ![...createdTopics.values()].some(t => [t, ...t.replies].some(p => String(p.content).includes(relative)));
		},
	} : null;
	const modules = {
		'./src/database': db,
		'./src/meta': meta,
		'./src/user': user,
		'./src/groups': groups,
		'./src/privileges': privileges,
		'./src/events': events,
		'./src/pubsub': pubsub,
		'./src/cache': cache,
		'./src/categories': categories,
		'./src/notifications': notifications,
		'./src/api': api,
		'./src/topics': topics,
		'./src/posts': {
			async exists(pids) {
				const all = new Set([...createdTopics.values()].flatMap(t => [t.mainPid, ...t.replies.map(r => r.pid)]));
				return pids.map(pid => all.has(parseInt(pid, 10)));
			},
			// Main posts and replies of the fake topics.
			async getPostsFields(pids) {
				return pids.map((pid) => {
					const n = parseInt(pid, 10);
					for (const topic of createdTopics.values()) {
						if (topic.mainPid === n) {
							return { pid: n, tid: topic.tid, content: topic.content };
						}
						const reply = topic.replies.find(r => r.pid === n);
						if (reply) {
							return { pid: n, tid: topic.tid, content: reply.content };
						}
					}
					return null;
				});
			},
		},
		'./src/plugins': plugins,
		'./src/utils': { cleanUpTag: (tag, max) => String(tag).toLowerCase().trim().slice(0, max || 15) },
		'./src/routes/helpers': {
			setupApiRoute() {},
			setupAdminPageRoute() {},
		},
		'./src/controllers/helpers': { formatApiResponse() {} },
		nconf: { get: key => nconfValues[key] },
		winston: { info: silent, warn: silent, error: silent, verbose: silent },
		semver: require('semver'),
	};
	if (uploads) {
		modules.uploads = uploads;
		modules['./src/file'] = {
			allowedExtensions: () => meta.config.allowedForTest || [],
			blockedExtensions: () => [],
			exists: async file => fs.existsSync(file),
			delete: async file => fs.rmSync(file, { force: true }),
			async saveFileToLocal(filename, folder, tempPath) {
				if (uploads.failForTest) {
					throw new Error('disk full');
				}
				const file = path.join(options.uploads, folder, filename);
				fs.mkdirSync(path.dirname(file), { recursive: true });
				fs.copyFileSync(tempPath, file);
				return { url: `/assets/uploads/${folder}/${filename}`, path: file };
			},
		};
		modules.sharp = require('sharp');
		user.associateUpload = async (uid, relative) => { uploads.owners.set(relative, uid); };
		user.deleteUpload = async (caller, uid, list) => {
			list.forEach((relative) => {
				if (uploads.owners.get(relative) !== caller) {
					throw new Error('[[error:no-privileges]]');
				}
				fs.rmSync(uploads.full(relative));
				uploads.owners.delete(relative);
			});
		};
		modules['./src/posts'].uploads = uploads;
		modules['./src/posts'].getQueuedPosts = async () => postQueue.map(entry => ({ ...entry }));
	}
	return modules;
}

module.exports = { createFakeCore };
