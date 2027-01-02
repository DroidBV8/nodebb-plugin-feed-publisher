# Architecture

[Version française](ARCHITECTURE.fr.md)

How the plugin is built: its principles, files, database keys, routes and mechanisms. Up to date for version 1.0.10.

## Principles

- **A single door to NodeBB**: only `lib/nodebb.js` calls `require.main.require()`. At startup it checks that every core function in use is there (`CORE_DEPENDENCIES` list, with the matching NodeBB source file).
- **Every database key is built by `lib/keys.js`** and begins with `feed-publisher:`. Ids are validated (positive integers) before they enter a key name.
- **Nothing is written to the database without a reason**: default values of the settings are never stored, the state is written at the first change, the log is capped.
- **No hard-coded value**: caps, bounds and names are in `lib/constants.js`, texts in `languages/`.
- **Several NodeBB processes**: the scheduling loop only runs on the `runJobs` process; pause, test mode, settings and erasure are shared through `pubsub`.
- **No slow function on a trapped text**: whatever reads a text of the web in the forum's process must take a bounded time (`test/bounded.test.js` tries repeated patterns). No `+` or `*` around a choice that already repeats, and bounded lengths in regular expressions.
- **A scheduled publication uses the rights of the last person who changed it** (`takeOver()` and `deciderOf()` in `lib/publisher.js`).

## Modules

| File | Role |
| --- | --- |
| `library.js` | Connects the hooks of `plugin.json` to `lib/`, nothing else |
| `lib/nodebb.js` | Single door to the core, logging, compatibility check |
| `lib/constants.js` | Ids, privileges, pubsub channels, schema of the settings |
| `lib/errors.js` | Error whose message is a translation key of the plugin |
| `lib/keys.js` | Names of every database key, privilege groups |
| `lib/settings.js` | Global settings: conversion, bounds, only changed values are saved |
| `lib/state.js` | Pause, test mode, "erased" flag (memory only) |
| `lib/access.js` | Publisher and Manager levels (NodeBB admin privileges), Access tab, who sees the forum link and the "Dashboards" menu |
| `lib/audit.js` | Capped log (sorted set) and NodeBB event log; when shown, finds the title of older entries that only had the topic number |
| `lib/scheduler.js` | Single loop (1 min), registered tasks, pause respected |
| `lib/housekeeping.js` | Usage figures, daily cleaning |
| `lib/lifecycle.js` | Start, stop, "Erase all" |
| `lib/fetcher.js` | Protected download: SSRF (DNS checked, connection to the checked address), redirects checked again, size, gzip bomb, time limit, ETag; partial read and Referer for images |
| `lib/images.js` | Lead image: check (https, first 128 KB, real type, announced size, dimensions with `image-size`, hotlink protection with Referer = forum), bounded memory cache (1 h), choice of the published image from the mode and the behaviour on failure; nothing in the database |
| `lib/hosting.js` | Hosted images: download at publication, WebP re-encoding (NodeBB's sharp), native upload, registry, optional quota, removal and daily check |
| `lib/guard.js` | Refuses a trapped HTML: tags and nesting are counted along the text, it stops at the first limit exceeded |
| `lib/reader.js` | Reads the HTML and XML of the web in a separate thread: waiting list, time limit, memory, goes on without the article that blocks |
| `lib/reader-thread.js` | Code of this thread: feeds (`parser.js`), full texts, article page (Readability on linkedom) with its `og:image` |
| `lib/disk.js` | Free space on the disk of the uploads: room kept for the server, levels (ok, warning, stopped, unknown), one notification per threshold crossed |
| `lib/parser.js` | RSS and Atom reading (`rss-parser`, `parseString` only) and normalisation of an article; called only in the separate thread |
| `lib/sanitize.js` | HTML to safe Markdown (`sanitize-html` allow list, then `turndown`), plain text, first image; identity of an image whatever its variant (`imageKey`) and removal of its copies (`takeLeadImage`, which gives back its caption); captions on the line under their image |
| `lib/cache.js` | Memory cache of the articles read, bounded in number, per feed, in size and in time |
| `lib/history.js` | Older pages of a WordPress feed (`?paged=2`...), up to the maximum age: which feeds, when, how far, one at a time in the background |
| `lib/content.js` | Full text: modes (auto, feed, excerpt), separate bounded memory cache, article page (read by `reader.js`, one at a time) with its image, copy to the database at the decision; copies of the lead image removed from the text |
| `lib/strip.js` | Takes out of the HTML of an article what is not part of it: author box, Google's "preferred sources" button, blocks of "Elements to remove"; old WordPress captions become real ones (in the separate thread) |
| `lib/tables.js` | Tables of an article: Markdown table, list, or text for a layout table (in the separate thread) |
| `lib/ending.js` | Text of an article before the template: sentences and paragraphs of "Elements to remove", last paragraph that only leads back to the article, sources given to the template |
| `lib/links.js` | Addresses, without any request: tracking parameters removed, comparison, same site, feed that relays another site |
| `lib/videos.js` | YouTube, Vimeo and Dailymotion videos: ordinary players and players loaded on click become the address of the video, once, in two steps around Readability (`toFrames`, then `toAddresses`) (in the separate thread) |
| `lib/media.js` | Videos and sounds of an article turned into a simple link, without their fallback text (in the separate thread) |
| `lib/split.js` | Cuts a post that is too long into a first message and numbered replies (pure function) |
| `lib/feeds.js` | Feeds: creation, change, removal, order, fetching, health, dead feeds, dry-run test |
| `lib/io.js` | OPML export and import |
| `lib/config.js` | JSON export and import of the configuration: comparison with the forum (nothing written), then the same plan is written |
| `lib/items.js` | Articles of the queue: memory and database records, filtered list, persistent mode, cleaning |
| `lib/publisher.js` | Decisions and publication (the only place that creates a topic or a reply), loop of the scheduled articles, NodeBB hooks |
| `lib/targets.js` | Where an article goes: new or existing topic; checks, search and description of the topics, view of the feed for a reply |
| `lib/duplicates.js` | Duplicate check: recent topic with the same link or the same title (bounded read, nothing stored) |
| `lib/templates.js` | Post templates, rendering and preview |
| `lib/tags.js` | Tags, following the rules of the forum |
| `lib/bots.js` | Accounts allowed to publish |
| `lib/moderation.js` | Moderation queue of the forum, for display only: who may accept an article that waits (link or plain text), which bots the forum would hold back (asked to NodeBB, nothing stored) |
| `lib/controllers.js` | Renders the ACP page for the level of the person |
| `lib/api.js` | Routes `/api/v3/plugins/feed-publisher/...` |
| `public/admin.js` | Behaviour of the ACP page (AMD module) |
| `public/bar.js` | What stays on screen when the page goes down: heights of the fixed bars (given to `scss/admin.scss`), "Filters" button of the queue, button back to the top; nothing stored |
| `public/common.js` | Tools shared in the ACP (translation, escaping, dates, tag field as pills with autocompletion) |
| `public/feeds.js` | Feeds tab (relative dates refreshed every 30 s while the tab is shown, nothing stored; the list is read again by itself when a feed is due, never while someone uses it) |
| `public/queue.js` | Queue tab, "Edit" window; values of the undecided cards kept in `sessionStorage` (never in the database) |
| `public/markdown.js` | Bar of Markdown buttons of the "Edit" window and its shortcuts; the change is computed apart from the page (`Markdown.edit`), then written as if typed, so that the browser can undo it |
| `public/topics.js` | Choice of an existing topic (card, editor, feed form): field and search window |
| `public/config.js` | "Backup and restore" card: export, preview and import |
| `public/templates.js` | Templates tab and bots card |
| `public/forum.js` | Forum side: "Feed Publisher" link in the avatar menu (when `config.feedPublisher` is set), and filled-in composer when the address holds a valid token |
| `templates/admin/plugins/feed-publisher*.tpl` | ACP page and one partial per tab |

## Database keys

| Key | Type | Content |
| --- | --- | --- |
| `feed-publisher:schema` | hash | `version`, `installedAt` |
| `feed-publisher:state` | hash | `paused`, `testMode` (`'1'`/`'0'`), `diskLevel` (last level announced, absent while all is well) |
| `feed-publisher:counters` | hash | `audit` (last log entry), `fid` (last feed created), `uploadBytes` (total of the hosted images) |
| `feed-publisher:uploads` | hash | one field per hosted image (file name without `.webp`, so without a dot): `{ tid, uid, size, at }`; `tid` = 0 while no topic shows it |
| `feed-publisher:feeds` | sorted set | `fid`, score = display order |
| `feed-publisher:feeds:due` | sorted set | `fid` of the active feeds, score = next fetch |
| `feed-publisher:feed:{fid}` | hash | settings of the feed and its state (ETag, last fetch and last error, articles set aside at the last reading `lastRefusedCount`, consecutive failures, next fetch, dates already counted as received `receivedFrom` and `receivedUntil`, date where a limit stopped the reading `limitedTo`) |
| `feed-publisher:stats:{fid}` | hash | counters: fetches, 304, errors, received, published, ignored, failed, deleted |
| `feed-publisher:item:{iid}` | hash | record of a decided article (or of a read one, in persistent mode); `imageChoice` = `none` ("without image", 0.4.0), `host` ("Host the image", 0.4.3) or `remote` (remote image while hosting is stopped, 0.5.2); `hostedFile` = hosted image, `imageNote` = why an image was not published (0.4.3); `target`, `targetTid`, `textChoice` (full or excerpt), `longChoice` (answer to "too long") chosen on the card, `reply` = 1 for a reply, `longNote` = `excerpt` when the excerpt replaced the article (0.5.3); `dripFrom` = chosen start of a drip (1.0.10) |
| `feed-publisher:items:{status}` | sorted set | `iid` per status: queued, held, scheduled, moderation, published, failed, ignored |
| `feed-publisher:content:{iid}` | hash | full text of a decided article (`text`, `source` feed or page, `image` = image of the page when the feed has none, 0.4.1), continuations waiting for moderation (`parts`), title and text written in the editor (`customTitle`, `customBody`, `custom` flag on the record); erased once the topic is published |
| `feed-publisher:items:due`, `:items:all`, `:items:feed:{fid}` | sorted set | scheduled (score = date; a whole minute = chosen by hand, otherwise a slot of the drip), all, per feed |
| `feed-publisher:seen:{fid}` | sorted set | fingerprints of the decided articles, score = date |
| `feed-publisher:hashes:{fid}` | hash | persistent mode: fingerprint to `iid` |
| `feed-publisher:topics` | sorted set | `tid` created, score = `iid` |
| `feed-publisher:replies` | sorted set | `pid` of the replies in an existing topic (first message of the article), score = `iid` (0.5.3) |
| `feed-publisher:bots` | hash | `uid` to the level required, `default` field |
| `feed-publisher:templates`, `:template:{tplid}` | sorted set, hash | custom templates |
| `feed-publisher:lock:{iid}` | hash | publication lock (expires after 5 min) |
| `feed-publisher:lock:config` | hash | lock of the configuration import (expires after 5 min) |
| `feed-publisher:claim:{fid}:{fingerprint}` | hash | reservation of the first decision on an article held in memory, atomic (`incrObjectField`), shared by every process (expires after 10 min; the fingerprint in `seen` takes over) |
| `feed-publisher:daily:{uid}:{day}` | hash | publications of a person on that day (expires after 2 days) |
| `feed-publisher:compose:{uid}` | hash | composer opened, waiting for the topic; SHA-256 digest of the link token (expires after 2 h) |
| `feed-publisher:compose-draft:{sha256}` | hash | draft of the composer, named after the digest of the token (the token is never stored), used once (expires after 10 min) |
| `feed-publisher:audit` | sorted set | JSON entries, score = date |
| `settings:feed-publisher` | hash (`meta.settings`) | changed settings |
| `cid:0:privileges:admin:feed-publisher-publish` and `...-manage` | NodeBB groups | access granted to users |
| `cid:0:privileges:groups:admin:feed-publisher-publish` and `...-manage` | NodeBB groups | access granted to groups |

The log is a sorted set and not a list: with MongoDB, a NodeBB list is a single document, read and written again in full at every addition.

The full text of an article lives in a separate memory cache (`lib/content.js`), so that it never pushes an article out of the queue. It is copied to the database (`content:{iid}`) only at the decision, bounded by "Largest full article (KB)", and erased once the topic is published.

The articles read in the feeds are never written to the database before a decision (except with persistent storage, an option): they live in the memory cache of each process (`lib/cache.js`). A restart empties this cache; the next fetch then downloads the whole feed again (no conditional headers while the feed's cache is empty), without counting the received articles twice (date mark in `receivedUntil`).

Image checks live in memory too, per process (`lib/images.js`, one hour, number bounded by a setting): a process that has not checked an image yet shows "Image not checked" on the card. Only a person's choice of "without image" is written, on the record, with their decision.

A NodeBB notification is sent when a feed dies. NodeBB stores it (`notifications:...`), outside the prefix of the plugin, and removes it with its own cleaning.

## API routes

| Method | Path | Level |
| --- | --- | --- |
| GET | `/status` | Publisher |
| GET | `/audit` | Publisher |
| GET, PUT | `/settings` | Manager (PUT with `respace`: `ask` returns, without saving, what a new drip interval would give; then `yes` spaces the articles again, `no` keeps their dates) |
| POST | `/control` | Manager |
| GET, POST | `/feeds` | Manager |
| POST | `/feeds/test` | Manager (dry run, nothing is written) |
| GET | `/feeds/opml/export` | Manager |
| POST | `/feeds/opml/check`, `/feeds/opml/import` | Manager (100 entries per call) |
| GET | `/config/export` | Manager |
| POST | `/config/check`, `/config/import` | Manager (1 MB per call, limit of NodeBB) |
| PUT | `/feeds/order` | Manager |
| GET, PUT, DELETE | `/feeds/:fid` | Manager |
| POST | `/feeds/:fid/fetch`, `/enable`, `/disable`, `/duplicate` | Manager |
| POST | `/feeds/:fid/review` | Manager ("Review removed articles": fingerprints without a record are forgotten, then the feed is downloaded in full) |
| GET | `/feeds/:fid/entries` | Manager |
| GET | `/queue/options`, `/items` | Publisher |
| POST | `/items/bulk`, `/items/catchup` | Publisher |
| GET | `/items/drip` | Publisher (first and last dates of a drip, `from` and `count`) |
| POST | `/items/clear` | Manager (empties Published, Failed or Ignored) |
| POST | `/compose/claim` | Publisher (forum script: draft used once, by the account that prepared it) |
| GET | `/items/:key/preview` | Publisher |
| POST | `/items/:key/preview` | Publisher (preview with the text of the editor, too long for an address) |
| GET | `/items/:key/image` | Publisher (address of the image of the page, for the card of an article whose feed gives none; nothing is written) |
| POST | `/items/:key/image-check` | Publisher ("Check": checks the image now, nothing is written; `imageChoice=host`: as an image to host) |
| GET, POST | `/items/:key/length` | Publisher (number of messages needed to publish the article; POST with the text of the editor) |
| GET | `/topics/search`, `/topics/info` | Publisher (choice of an existing topic: only those the person can read and where the bot can reply) |
| GET | `/items/:key/draft` | Publisher (content of the editor, `reset=1`: version of the template; no check, the window is there to correct) |
| PUT | `/items/:key` | Publisher |
| POST | `/items/:key/publish`, `/schedule`, `/hold`, `/skip`, `/requeue`, `/remove`, `/compose` | Publisher |
| GET, POST, PUT, DELETE | `/templates`, `/templates/:tplid`; POST `/templates/preview` | Manager |
| GET, PUT, DELETE | `/bots`, `/bots/:uid` | Manager |
| POST | `/bots` | Administrator (adding a bot, also checked in `bots.add()`, so for the import of a configuration too) |
| GET, PUT | `/access` | Administrator (NodeBB asks for the password again when the ACP session is too old) |
| POST | `/danger/wipe` | Administrator (same) |

## NodeBB hooks in use

| Hook | Method |
| --- | --- |
| `static:app.load` | `init`: ACP page, start |
| `static:api.routes` | `addRoutes` |
| `static:privileges.admin.init` | `declarePrivileges` |
| `filter:admin.header.build` | `addAdminNavigation` |
| `filter:config.get` | `addForumConfig` (link of the avatar menu) |
| `filter:middleware.renderAdminHeader` | `markAdminPage` (hides "Dashboards" from the members of the plugin) |
| `action:plugin.deactivate` | `onDeactivate`: clean stop |
| `filter:user.posts.isReady` | delay between posts lifted for the bot, during a publication of the plugin only |
| `filter:post.shouldQueue` | moderation queue forced for the Publishers who are not administrators (option); any unknown marker is removed |
| `filter:topic.post` | date of the article as date of the topic (option), only for a checked marker |
| `action:topic.post` | topic accepted by a moderator (then its continuations), topic posted with the composer |
| `action:topic.reply` | reply accepted by a moderator (then its continuations), reply posted with the composer |
| `action:post-queue:removeFromQueue` | publication refused by a moderator (checked marker, in `data.data`: NodeBB gives the whole queue entry); hosted image removed |
| `action:topics.purge` | purged topic: record of the article removed, or back to the `queued` status (setting `republishAfterPurge`); counted in "Purged" |
| `action:post.edit` | hosted image taken out of a post: file and registry cleaned at once |
| `action:posts.purge` | same cleaning for purged posts, alone or with their topic, even when the record has expired; purged reply of the plugin: its record goes (or comes back to New), the topic stays |

## Publication marker (security)

NodeBB copies the whole body of a topic creation request into the data of the topic: any member can therefore slip `_feedPublisher` into it. The marker of the plugin only carries a random token (`{ n, iid }`). It is recognised only while it is being created in the same process (Map in memory) or, back from the moderation queue, when it matches the SHA-256 digest saved on the record of the article. Any other marker is removed from the data. The settings (date, forced moderation) never come from the marker itself.

On the forum side, `filter:composer.topic.push` and `action:composer.submit` (composer-default) add the link token only to the composer opened by the plugin. The action and not the `filter:composer.submit` filter: another plugin that breaks this chain (a listener that returns nothing) can no longer block the submission; both listeners are guarded and never throw. Once this composer has posted (`action:composer.topics.post`), a message `{ type: 'topic-posted' }` goes on the browser's `BroadcastChannel('feed-publisher')` (same site, never the token); the ACP page then reloads its queue, as it does when its tab is shown again.

## Existing topic

Destination: the fixed topic of the feed if it has one, otherwise the card, then the record, then the feed (`targets.wanted()`). A choice that goes against the fixed topic is refused (`error.target-fixed`), never ignored. For a reply, `targets.shape()` gives the rest of the code a view of the feed with `asReply` ("Reply" template), the content mode of the card, and `excerptOnly` when the excerpt replaces everything, even `{content}`. Nothing else needs to know that it is a reply.

`targets.check()` is called at every publication: topic readable by the person (otherwise "not found", so as to reveal nothing), not deleted, not scheduled, not locked, bot allowed (`topics:read`, `topics:reply`). A refusal marks the article as failed; no topic is created instead. The search (`targets.search()`) reads at most the 2,000 most recently active topics (`topics:recent`), then the search engine of the forum if there is one (`filter:search.query`), and applies the same rights.

Too long: `prepare()` renders the full article, counts the messages (`maximumPostLength`), then applies the answer of the person, the choice of the feed or the setting. `askLong()` answers `{ tooLong: { parts, canExcerpt, title } }` before anything is written; the ACP sends the decision back with `longChoice`. The card is measured by `/items/:key/length` (visible cards, one at a time, answers kept by the page).

A topic can receive many articles and does not belong to the plugin: the index is per message (`replies`), never in `topics`. Only the first message counts; continuations purged alone change nothing. Every day, `checkReplies()` catches up with the replies purged while the plugin was stopped.

## Image of the page on the cards

`items.list()` never reads a page: for an article without image, it gives the address this process already knows (`content.knownPageImage`) or `imageWanted`. The ACP page then asks `/items/:key/image` for the visible cards (`IntersectionObserver`), one at a time, and only draws the image of the card again (what is being typed stays). It keeps the answers while it is open, because each process has its own memory. A page that was read also fills the cache of the texts, so the preview and the publication do not read it again for an hour.

## Trapped pages and feeds

All HTML or XML from the web is read by `reader.js`, never in the forum's process. `reader.js` opens a thread (`worker_threads`) that runs `reader-thread.js`. This thread is not a NodeBB process: each NodeBB process has its own, opened on demand, closed after 5 s without work and when the plugin stops.

1. `guard.check()` counts the tags and their nesting (200 levels, 50,000 tags) before any full reading. Alone, it is not enough: a page just under the limits still costs several seconds.
2. A timer stops the thread after 10 s for a page or an article (60 s for a whole feed). The thread sends `{ id, step }` before each article: if one blocks it or crashes it, the reading goes on without it, 3 times at most.
3. Memory is bounded by `resourceLimits` and by a measure every 200 ms (`worker.getHeapStatistics()`), because `--max-old-space-size` cancels the limit of Node.js.

These limits are fixed in `constants.js` (`READER`), with no setting: it could only weaken the protection. Errors: `too-complex` and `too-slow` come from the content (page tried again after 10 minutes); `reader-busy` and `reader-unavailable` come from the server (`reader.TEMPORARY`) and do not count as a failure of the feed. A module loaded in the thread must never load `nodebb.js`.

The functions on Markdown called in the forum's process (`textLength`, `dropLeadImage`) take a bounded time on a trapped text (test in `test/reader.test.js`).

## Older pages of a feed

Since 1.0.8, a manual feed is read up to its maximum age. The first page is read as before; `lib/history.js` then reads the older ones, for the feeds of WordPress (recognised by their `generator` or their address).

- In the background of each process, which has its own memory: one feed and one page at a time, 1 s between two pages. Neither the queue nor the loop waits for it.
- When: after the first reading of the feed by the process, when its address, age or number of articles changes, then after 80 % of `cacheTtlHours` (never under 6 h), so that the articles do not leave the memory. A site that gives no older page is asked again after 7 days, an error after 1 h.
- Limits (`HISTORY` in `constants.js`): 10 pages, 2 minutes, `maxEntriesPerFetch` and `cacheMaxPerFeed` articles, 75 % of the memory cache for all the feeds. The age is also limited by `seenRetentionDays`: beyond, a decided article would come back as a new one.
- Fetching the first page again does not stop a reading (`id` in `history.js`). It stops when the address, the age or the number of articles changes, or when the copy of the feed is forgotten, then starts again; and during a pause, then goes on with the first fetch after it. The first page and the older ones are stored one after the other (`inTurn()` in `feeds.js`), so that "Received" counts each article once.
- A page without a new article, or not older than the one before, ends the reading: some sites ignore `paged`.
- Automatic feeds are left out: everything they read is published.

## Tidied articles

Since 1.0.5, an article is tidied in two places. In the separate thread, `lib/strip.js` works on the HTML, before Readability and the allow list: the names of the blocks no longer exist afterwards. An unclosed block is never removed, nor an "author box" of more than 1,500 characters. In the process of the forum, `lib/ending.js` works on the safe Markdown (the last paragraphs, and what "Elements to remove" asks for, wherever it is), each time a template is rendered (`templates.finish()`): changing the template or the lines of "Elements to remove" is seen at once in the preview.

- A "Source:" paragraph is taken out of the text only when it holds nothing but links, and only when the template shows `{origins}`. A source is never lost.
- `relay` (record of the article) is the page of the article on the site of the feed: its `guid`, else its `comments`. It exists only when the article is on another site than the feed (`siteUrl`); the subdomains of a site count as the same site.
- Changing "Elements to remove" (`removeRules`) forgets the texts of the feed in every process, and its articles when the feed is enabled: they are downloaded again when the queue is next shown.
- The fingerprint of an article is still computed from its address as the feed gives it, tracking parameters included: no article comes back after the update.

## Hosted images

`publishStored()` calls `hosting.store()` last, after the pause, the test mode, the cap, the category, the bot, the tags and the duplicate check, and only if the post shows the image. Order in `store()`: room available and extension accepted, protected download without Referer, check of the bytes and the dimensions, re-encoding (one image at a time per process), limit of the forum, quota reservation (`incrObjectFieldBy`, atomic), temporary file, `file.saveFileToLocal`, registry, `user.associateUpload`. Any error gives the reserved room back and removes the files. The post is then rendered again with the local address (in a text of the editor, the original address is replaced).

Owner: since NodeBB 4.17, `posts.uploads.dissociate` only removes a file if its owner is the author of the post. `store()` is therefore given the `uid` that publishes. `hosting.release()` only removes a file of the registry, with a checked name, that `posts.uploads.isOrphan` says is unused. The daily check (`reconcile`) spares the files under 24 h old and those quoted by the moderation queue.

Edited or purged post: `hosting.releaseFrom(old text, new text)` finds the names of the plugin's files in the text that is gone and calls `release()` for each. The registry is never walked through, and nothing is read for a post without a hosted image. NodeBB has already updated the usage of its files when these hooks fire, so `isOrphan` is right. A topic purge goes through `action:posts.purge` then `action:topics.purge`: the `releasing` Map guarantees a single removal per file, otherwise the total would be lowered twice. The daily check stays as a safety net, also for the files NodeBB keeps (`preserveOrphanedUploads`).

No separate thumbnails: NodeBB uses the hosted images of a topic as thumbnails (`showPostUploadsAsThumbnails`). "Erase all" keeps the images a post still shows.

## Disk space

`disk.measure()` reads the disk of the upload folder (`fs.statfs`) before each image, through `hosting.unavailable()`; 5 s at most, otherwise the level is `unknown`. Thresholds are in `constants.js` (`DISK`). The `disk-low` and `disk-unknown` states are the only ones that switch to the remote image (`images.remoteInstead()`), never `quota`. `disk.watch()` runs every minute on the `runJobs` process: it announces a level worse than the last one announced, and only goes back with a 5% margin, so that a notification is not repeated around a threshold. Tests: `disk._readWith()` replaces the reading of the disk.

## One decision per article

An undecided article exists only in the memory of each process. Before any action, the server checks in the database that its fingerprint is not already in `seen:{fid}` (otherwise "already handled", and the memory copy of the process is removed). Creating the record goes through an atomic reservation `claim:{fid}:{fingerprint}` (`incrObjectField`, safe with Redis and MongoDB, 10 minutes): with two clicks at once, two people or two processes, only one wins. The articles already in the database (held, scheduled...) are protected by the publication lock and their status.

## Reviewing removed articles

`items.forgetRemoved(fid)` takes out of `seen:{fid}` the fingerprints that no longer have any record (`itemsByFeed:{fid}`), except those of the last 10 minutes (a record may be under creation), with their `claim` reservations. Reads go in batches of 500, nothing else is written. `feeds.reviewRemoved()` first checks the pause and the delay of a manual fetch, writes the action to the log, tells the other processes (pubsub `feed-publisher:feed-cache`: they empty their copy of the feed and download it again at the next list; a process ignores its own message), then downloads the whole feed (`full`: without conditional headers). An automatic feed schedules the articles that came back, like new ones. The "Received" counter does not count them a second time (date of the article under the mark already seen).

## Duplicate check

`lib/duplicates.js`, called before each publication (setting `duplicateCheck`, on by default), over the whole forum. Three bounded reads, nothing is stored: (1) the plugin's "published" records (2,000 at most, kept 90 days by default), whose link is known even when the topic is split or carries the date of the article; (2) the titles of the last 500 topics of the forum (`topics:tid`, 30 days at most), without accents or punctuation, 12 characters at least; (3) the first messages of these topics, in batches of 25, looking for the link (compared without protocol, `www.`, final `/`, anchor or tracking parameters), except those of the plugin's own topics (`topics` index: it knows which article they come from). Deleted topics are ignored. If the person cannot read the category of the topic found (`topics:read` privilege), only its existence is reported: no title, link or category; for an automatic publication, the record says what a guest can read. By hand, the API answers `{ duplicate: { tid, reason, hidden, title?, url?, category? } }` without deciding anything, and the ACP asks for a confirmation (`allowDuplicate`). Automatically, the record is marked as failed (`error.duplicate` or `error.duplicate-hidden`, `duplicateTid` field, erased at the next status). An error during the search never blocks a publication (warning in the logs).

Reasons (`reason`): `link` (topic created from this article), `reply` (already published as a reply, `url` = the message), `title`, `cited` (first message of a member that holds the link).

## Question and Answer plugin

`nodebb-plugin-question-and-answer` marks as a question every topic created in a category in question mode by default (`filter:topic.create`: `isQuestion`, `isSolved` fields, `topics:unsolved` list), with no way to ask it otherwise. `markPublished()` removes these fields (`isQuestion`, `isSolved`, `solvedPid`) and these lists (`topics:unsolved`, `topics:solved`) from the plugin's topics only: published directly, accepted by a moderator, or through "Post with my account". Nothing is written if the topic is not marked; without Q&A, nothing happens.

## Extension points

Hooks of the plugin: `filter:feed-publisher.post.render` ({ title, content, item, feed }), `action:feed-publisher.published` ({ item, tid, pid }), `action:feed-publisher.skipped` ({ item }).
