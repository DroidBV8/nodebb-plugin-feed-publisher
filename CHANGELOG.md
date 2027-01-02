# Changelog

Format: one entry per published version, newest first. Versions follow semantic versioning (fix = x.y.Z, compatible addition = x.Y.0, breaking change = X.0.0 with a migration).

## 1.0.10 - 2027-01-02

The drip can start at a chosen date, a new drip interval can be applied to the articles already scheduled, and the list of the feeds follows the server by itself. Nothing changes in the fetching. No migration, and the server keeps nothing more in memory.

### Added
- Queue: "Publish with the drip" starts now, as before, or from a chosen date. The window shows the interval, and the dates of the first and last articles. A series planned for later does not hold back the articles started now.
- Settings: when the drip interval changes and articles of the drip would move, the plugin shows their dates before and after, and asks what to do before anything is saved: space them again, keep their dates, or cancel (nothing is saved, and the values typed stay in the page). The order does not change. The next article leaves at most one interval from now, a series planned from a date keeps its start, and a date chosen by hand never moves. When nothing can move, the message says that the scheduled articles keep their dates.
- Queue, Scheduled tab: each card tells whether the article comes from the drip or was scheduled by hand, and a filter shows only one of the two.
- "Pending" says in a bubble that the feed is fetched within a minute, or once the plugin resumes when it is paused.

### Fixed
- Drip: an article scheduled by hand far ahead no longer pushes back the articles published with the drip. They used to wait for it.
- Feeds tab: a new or enabled feed stayed "Pending" on the page, even once fetched, until "Fetch now" or a change of tab. The list now follows the fetches by itself: health, counters, last and next fetch. The page asks the server only when a feed is due, while the tab is shown, and waits when a menu or a bubble is open or a feed is being moved.
- Dashboard: the number of pending feeds follows in the same way.
- French: the text of a feed never fetched ("Jamais") no longer touches the counters, and "goutte-à-goutte" is written the same way everywhere.

### Changed
- Same cards in every tab: corners, shadow and background. The list of the feeds and the log are now in a card.
- A date chosen by hand always falls on a whole minute, and a slot of the drip never does: this is how the plugin tells them apart. Only the chosen start of a series is stored, with its articles.

## 1.0.9 - 2026-12-31

Easier to read and to scroll in the ACP: nothing changes in the publication, the feeds, the settings or the database.

### Added
- What is used all the time stays on screen when the page goes down: the tabs of the plugin and, in the queue, the statuses with their counters and the line of the actions. The filters scroll away; a "Filters" button, with the number of active filters, opens them again without losing the place in the list. On a phone or in a low window, only the title stays, as before.
- A button to go back to the top, shown after about one screen.

### Changed
- Feeds tab: the health column only shows the state and a few words (HTTP 403, Timeout, Bot check...). The whole message and the number of failures in a row are in a bubble: mouse, finger or keyboard. The columns have fixed widths, with more room for the name of the feed.
- Queue: the state of an article (scheduled, waiting for a moderator, published, failed) is in a coloured box, with the date in bold.
- Queue: clearer cards, with more air and their buttons on one line in most states. "Post with my account" becomes "My account" and "Change date" becomes "Schedule" (whole name on hover); nothing else changes in what they do.
- Queue: the actions on several articles come right after "Select the page", which shows how many are ticked. Choosing a category in the list is enough: it asks for the confirmation, without a second button.
- Queue: changing the status or the filters from the middle of the list goes back to its first article.
- French: "Dans 32 min" instead of "Prochaine dans 32 min" for the next fetch.

## 1.0.8 - 2026-12-31

The number of days is enough: the plugin finds the articles.

### Added
- Manual feeds of WordPress sites: their feed only gives the latest articles (10 in general). The plugin now also reads its previous pages, up to the maximum age of the feed or of the settings. After the update, the queue fills once with the articles of this period; those already published or ignored do not come back, and nothing is published by itself.
- These pages are read in the background, one at a time, when the feed is added, after a restart, when its age changes, then about once a day. Limits: 10 pages, the maximum number of articles, and three quarters of the memory of the queue. A page that fails loses nothing of what was read.
- Feeds tab: "limited to (date)" when a limit is reached before the maximum age. The "Test" button reads the previous pages too.

### Changed
- "Entries read per fetch" is now "Maximum articles read per feed", 100 by default instead of 20: it cut the longer feeds, whatever the maximum age. A number other than 20 does not change, nor does the one of a feed. A backup made with the old default value follows the new one.
- Automatic feeds do not change: first page only, 20 articles at most, since all they read is published.
- A feed blocked by the bot check of Cloudflare (`cf-mitigated: challenge`) says so, instead of an HTTP error 403: only the owner of the site can allow it, and the plugin does not try to get around it. The other errors 403 keep their message.
- After "Fetch now", the message counts as new the articles never received before, as the "Received" column does (before, a restart made all those of the first page look new), and gives the number of articles in memory. While the older pages are being read, it says so instead of a number that still grows.

### Fixed
- Backup and restore: the order of the feeds is restored, backups made before this version included. The feeds that the file does not hold come after. The preview tells when the order changes, even alone.
- With a full memory, the oldest articles of a feed leave first, no longer the first read.

## 1.0.7 - 2026-12-31

Videos. Topics already published do not change; the articles already decided (held, scheduled, failed) keep the text they were given.

### Changed
- A YouTube, Vimeo or Dailymotion video of an article is now the address of its page, alone in its paragraph: a forum that turns these addresses into players shows the video, the others show a link. It was the address of the player (`youtube.com/embed/...`), that forums do not recognise.
- A video is shown once. A link of the text to a video already shown keeps its words, without the link: some forums would put a second player in the middle of the sentence.

### Fixed
- Players loaded on click (Korben...): their thumbnail, button and notice about trackers were published as text, before the video. They are recognised even when the feed forgets to close their block.

## 1.0.6 - 2026-12-30

Comfort in the ACP: nothing changes in the publication, the feeds, the templates or the database.

### Added
- "Edit" window: a bar of Markdown buttons above the text (bold, italic, heading, link, image, list, quote, code, table), with Ctrl + B, Ctrl + I and Ctrl + K. A second click removes the formatting (except image and table), and Ctrl + Z undoes a button like any typing.

### Changed
- The cards of the page of the plugin have a border and a background of their own, in dark mode (where they could not be told from the page) and in light mode. The other pages of the ACP do not change.

## 1.0.5 - 2026-12-30

Articles that need no touching up by hand. Topics already published do not change; the articles already decided (held, scheduled, failed) keep the text they were given.

### Added
- Source line: the sources named at the end of an article ("Source: Golem") join the source line of the template, which becomes "**Sources:** Golem - Korben". A last paragraph that only leads back to the article itself goes: the template already gives this link.
- Feeds that relay other sites (Journal du hacker...): the source line names the real site, then "via" the feed, with the page of the article on that feed. The name given by such a feed is often the member who shared the link: it is not shown as the author.
- Templates: `{origins}`, `{source_label}`, `{site}` and `{relay}` (in French `{sources_origine}`, `{libelle_source}`, `{site}`, `{relais}`), used by the built-in templates. Custom templates do not change: without `{origins}`, the "Source:" line stays in the text.
- Feeds: "Elements to remove", for what a site puts in each of its articles: a sentence (removed alone, anywhere), the first words of a paragraph, which goes as a whole (`Subscribe*`), or the name of a block (`.name` or `#name`). Empty by default, included in the backup.

### Changed
- The source line of the built-in templates is on two lines: the links, then the author and the date.
- Queue filters: the search, the feed and the category have the same width, so the name of a feed is no longer cut; the buttons have the same style and are next to the dates. The active field has one colour and a thinner ring.

### Fixed
- Tables are now real Markdown tables; the cells were published one under the other. A table too heavy for that becomes a list, and a table only used for the layout is published as text.
- Captions are in italics, on the line right under their image, including the one of the lead image.
- The author box at the end of a page (photo, biography) and Google's "preferred sources" button are no longer published with the article.
- Tracking parameters (`utm_source`...) are taken out of the link to the article and of the links in its text.
- Editor: an open preview follows every field of the window (destination, category, tags, title...), instead of keeping "Choose where to publish" once the choice is made.
- Errors of the plugin are shown in the language of the ACP, no longer in the one chosen for the forum.

## 1.0.4 - 2026-12-29

### Added
- Settings, bots card: a bot whose posts the forum would send to its moderation queue is now marked, with the way to avoid it. The plugin asks NodeBB itself, with the rules of the forum (reputation, exempt groups, links). Administrators get a link to the setting.

### Fixed
- Feeds tab: the menu of a disabled feed was see-through and passed under the next rows. Only the information of the feed is dimmed now.
- Queue, "In moderation": the link to the moderation queue of the forum is only shown to those who can accept the article there (administrators, global moderators, moderators of the category). The others read that a moderator must accept it, instead of opening an empty page.

### Changed
- After a publication sent to moderation, the message says that a moderator must accept it before it can be seen.
- The setting that sends publications to moderation has a clearer name: it applies to Publishers and Managers, even if the bot is exempt, and not to administrators. Its value does not change.

## 1.0.3 - 2026-12-29

Documentation only: the code of the plugin is the same as in 1.0.2.

### Added
- README: how to install from the terminal without the development tools of NodeBB (`--omit=dev`).
- `docs/ARCHITECTURE.md` and `docs/UPGRADING.md` in English; the French versions are now `ARCHITECTURE.fr.md` and `UPGRADING.fr.md`.

### Changed
- README: installing from GitHub now goes through `git clone`, since npm 12 no longer installs directly from a Git repository.

## 1.0.2 - 2026-12-29

### Added
- Forum: a "Feed Publisher" link in the menu of the avatar, in its own section before "Log out", for administrators and for members who have a level (Harmony and Persona, screen and phone). The server decides who gets it; it gives no right by itself.

### Fixed
- ACP: NodeBB shows "Dashboards" to everyone who enters the ACP, even without the right to open it. Members who come in through the plugin no longer see it; on the page of the plugin, a "Feed Publisher" link takes its place. Nothing changes for administrators, nor for people who were given the "Dashboard" privilege.

### Changed
- "Accès" tab: the step about the direct address now tells about the link.

## 1.0.1 - 2026-12-29

### Security
- Only an administrator can add a publishing account (bot). A Manager could choose any member who was neither an administrator, nor banned, nor given access to the plugin, and publish under their name. The rule also holds for the import of a configuration: for a Manager, the accounts that are not bots yet are shown as "not imported", with the reason. The bots already added do not change, and a Manager can still choose the default one, who may use it, or remove it.

## 1.0.0 - 2026-12-29

First stable version: feeds, queue, publication in new or existing topics, checked or hosted images, templates, bots, access levels, backup. The data of 0.5.9 is kept as it is. Before this version, the whole code was read again; what was found is below.

### Security
- An image address made on purpose (the same suffix repeated about thirty times) could freeze the forum for good, when the article was previewed or published. The suffixes are now read one at a time.
- An article holding thousands of `{if ` could block the forum for seconds, up to minutes; a post of a member with a very long address slowed the duplicate check. Both take a constant time now. A new test tries 50 repeated patterns on every function that reads a text of the web in the forum's process.
- Scheduled articles: a Publisher who changed an article scheduled by an administrator, a Manager or an automatic feed had it published with their rights (reserved bot, category, moderation). An article now goes out with the rights of the last person who changed it.
- "Accès" and "Tout effacer": the password is asked again when the ACP session is too old, as NodeBB does for its own pages.
- Internal addresses: the old IPv6 form of an IPv4 address (`[::127.0.0.1]`) is refused too, like everything outside the public range 2000::/3.
- `sanitize-html` 2.19.0 and `image-size` 2.4.0, which bring their own fixes.
- An error stored with an article is always shown as text, never as HTML.

### Fixed
- Two fetches of the same feed asked at the same moment downloaded it twice; a database error at the wrong moment left the feed "being fetched" until the next restart.
- Queue: a search for "amp" or "mark" showed pieces of HTML in the titles.
- An article that holds words between braces no longer gets the "unknown variable" warning meant for templates.
- "Publier avec mon compte" after two questions in a row (duplicate, then image): cancelling the second one no longer forgets the values of the card.
- Log: the filter offers every type (articles, templates and bots were missing).

### Changed
- Settings: the avatar of each bot is larger and centred.
- Dashboard: "À propos" describes the plugin instead of its development steps.
- Documentation written again by feature, in French and in English.

## 0.5.9 - 2026-12-29

Lot 5, after the checks: memory, bots, OPML.

### Changed
- Reading thread: its short-lived objects have a smaller space, the process that reads the feeds uses less memory at its peak.
- Settings: the avatar of each bot is shown beside its name (a letter on a colour when the account has no picture).
- OPML import: a help text says what it is for and how it differs from "Sauvegarde et restauration", and the other way round. The buttons are on the right, like everywhere else.

### Fixed
- OPML import: files in another encoding than UTF-8, addresses with a bare "&" and "feed://" addresses, all written by some readers, are read. Importing without any feed ticked says so, and a double click imports once.
- Phone: the buttons of the bots were cut in Settings.

## 0.5.8 - 2026-12-27

Lot 5, last step: checks before 1.0.0 (screens, full scenario on one and two processes, rights of every action, memory, repeated activations, update from 0.5.7, NodeBB 4.14 and 4.17). No new feature.

### Fixed
- NodeBB 4.14: the forum did not start with the plugin active. That version does not give the list of ACP pages to the plugin, which now takes it from the core.
- Catch-up: an article received after the list was loaded was skipped without having been shown. Only the articles shown and not ticked are skipped now. An article that cannot be scheduled (no destination chosen, for example) stays in the queue, and the reason is shown.
- Several NodeBB processes: a new article could stay invisible in the queue, for up to a day, when the page was served by another process than the one that had read the feed. "Récupérer maintenant" could answer "not modified" for the same reason.
- The loop of the plugin ran every other minute instead of every minute: scheduled articles left up to two minutes late.
- "Éditer": the tag field had a second frame around its input.
- Phone: the text and the buttons of a queue card take the whole width; the field to add a bot too.
- "Tout effacer": no more warning in the log about keys that expire by themselves.

### Changed
- The catch-up card can always be closed (cross in its title).
- "Sauvegarde de la configuration" is now called "Sauvegarde et restauration".

## 0.5.7 - 2026-12-27

Lot 5, eighth step: export and import of the configuration, number of messages announced.

### Added
- Settings, "Sauvegarde de la configuration" (Managers and administrators): exports the settings, feeds, templates and bots to a JSON file; imports such a file after a preview, part by part. Nothing is written before the confirmation, nothing is ever deleted, and the current configuration is downloaded just before. Added feeds stay disabled unless asked otherwise. On another forum, categories, topics, templates and bots are found by their name; what is missing is said and left empty. New files `lib/config.js` and `public/config.js`.
- A long article going to a new topic says so on its card ("Long : 3 messages") and in "Éditer" ("Publié en 3 messages"), before the preview.
- When the longest post length of NodeBB is too short to publish an article even in several posts, the plugin says it instead of letting NodeBB refuse.

## 0.5.6 - 2026-12-27

Lot 5, seventh step: numbers in a new topic, videos. The export and import of the configuration move to 0.5.7, the final checks to 0.5.8.

### Changed
- Long article in its own topic: every message starts with its number alone, "(1/3)", "(2/3)", "(3/3)"; the title is the one of the topic. In an existing topic nothing changes: title and number on every message.

### Fixed
- A video or a sound placed in an article (`<video>`, `<audio>`) published its fallback text ("Votre navigateur ne supporte pas..."), sometimes in a code block. It is now a link to the file, "Voir la vidéo" or "Écouter l'audio" (English on a forum in another language); without a usable address, nothing is left. New file `lib/media.js`, run in the separate thread.

## 0.5.5 - 2026-12-27

Lot 5, sixth step: layout. The export and import of the configuration move to 0.5.6, the final checks to 0.5.7.

### Changed
- Long article in several messages: the next messages have a real title, at the same level as the first one, instead of bold text. In a new topic, whose title is the topic's, the next messages start with "## Title (2/3)".
- "Enregistrer" and "Annuler" are always on the right, at the top and at the bottom of the feed form and of the settings, on a narrow screen too.
- Dashboard: "Utilisation" is on the left and "État" on the right (on a narrow screen, "État" stays first).
- Dashboard: the note about the full journal is under the one about the memory figures.

## 0.5.4 - 2026-12-27

Lot 5, fifth step: corrections after the tests of 0.5.3. The export and import of the configuration move to 0.5.5, the final checks to 0.5.6.

### Changed
- Feed with "Sujet existant, toujours le même": the topic is really fixed. The card and "Éditer" show it without any way to change it, the server refuses another destination, and the bulk "Changer la catégorie" leaves these articles alone and says so. With "Nouveau sujet" or "À choisir sur la carte", the card still decides.
- Long article in several messages: every message has its number, "(1/3)", "(2/3)", "(3/3)", in an existing topic as in a new one. The next messages repeat the title of the article.
- Excerpt: a line under it says so, with a link: "Extrait - Lire l'article complet sur site.fr" (French or English, from the template). A template that shows only {extrait} with its own link is left as written.
- Duplicate check: a link quoted in a topic published by the plugin no longer counts (it knows which article the topic comes from). A member's topic that links to the article is reported as such, and an article already published as a reply too, with a link to the message.
- Dashboard: a full journal no longer raises the storage alert. It always keeps the latest entries, the oldest one is replaced.

### Added
- "Enregistrer" also at the bottom of the settings, under the danger zone, and at the top of the feed form with "Annuler".

### Fixed
- A title or a site name that starts with a number and a dot ("10. ...") showed a backslash.

## 0.5.3 - 2026-12-27

Lot 5, fourth step: publish in an existing topic.

### Added
- Feed setting "Où publier": new topic (as before), existing topic chosen in advance, or to choose on the card of each article (not for an automatic feed). The card and the "Éditer" window can always change it. Existing feeds do not change.
- In an existing topic, the article becomes a reply of the bot, with a real title, the image, the text and the source. The title and tags of the topic do not change. Built-in "Réponse" templates in French and English, to duplicate; template of the replies per feed.
- Topic search, by title or by pasted address: only the topics the person can read and where the bot can reply.
- Full article or excerpt, on the card (default: the feed's content).
- Reply too long for one message (limit set in NodeBB): setting "Demander" (default), "Publier l'extrait" or "Publier en plusieurs réponses", and the same choice per feed. "Demander" opens a window before anything is decided; with nobody there, the excerpt is published. An answer given when scheduling is kept. The card and the preview announce it, the record says when the excerpt was published. A text written by hand is never replaced by the excerpt. New topics are not concerned.
- "Publier avec mon compte" opens the composer as a reply in the chosen topic.

### Protections
- Same as for a topic: caps, duplicate check, moderation queue, image. Topic locked, deleted, not published yet, or closed to the bot: the article goes to "En échec" with the reason, a topic is never created elsewhere.
- Purged reply: only its record and its hosted image go; the topic stays. The setting "Article republiable" applies to replies too.
- A card without destination is refused at once, nothing is stored.

### Changed
- Cards: destination, category (or text) and bot on one line, tags (or topic) below.

### Database
- New key `feed-publisher:replies` (post id, score = article id), removed by "Tout effacer". New fields: `target`, `targetTid`, `replyTemplateId`, `longReply` on feeds; `target`, `targetTid`, `textChoice`, `longChoice`, `longNote`, `reply` on article records. No migration needed.

## 0.5.2 - 2026-12-27

Lot 5, third step: storage of the hosted images.

### Changed
- No limit by default on the hosted images: the quota is optional (0 = no limit). A quota you had saved stays.
- Room is kept for the server (system, NodeBB, database...) on the disk of the uploads: 10% of the disk, between 10 and 50 GB; on a small disk 20%, never less than 5 GB. Measured before each image. Under it, no new image is hosted; hosting starts again by itself. Nothing is ever removed to make room.

### Added
- Setting "Espace à garder libre sur le disque (Go)": can only ask for more than this calculation.
- Alert at 1.5 times this space, then when hosting stops: banner in the ACP, and one notification to the administrators per threshold. No alert on a forum that hosts no image.
- While hosting is stopped: "Héberger l'image" is greyed with the reason; a person is offered the remote image when it shows; with nobody there, the remote image is published when it shows, else "Quand l'image ne peut pas s'afficher" applies. The record says it. A full quota never falls back to the remote image.
- Dashboard: free disk space, space kept free, state of the hosting.
- Free space unreadable: nothing is hosted, and it is said.

### Database
- `diskLevel` in `feed-publisher:state`, only while the disk is not fine; `imageChoice` = `remote` and `imageNote` = `remote-...` on article records.

## 0.5.1 - 2026-12-27

Lot 5, second step: interface. The storage of the images moves to 0.5.2.

### Changed
- Every card of the plugin has the same title and the same border ("Général" and the other settings had a larger title, drawn over their border).
- Feed form: four cards, as in the settings (feed, fetching, publishing, images).
- Access tab: step by step guide, with buttons to the groups and to the "Admin" view of the privileges, where the plugin's rights are (they do not show in the "Global" view).
- Rights renamed in ACP > Manage > Privileges: "Feed Publisher plugin: Publisher" and "Feed Publisher plugin: Manager". Only the names change, what was granted stays.
- Access tab: no group is chosen beforehand in the lists, "Add" stays disabled until one is. The tab is read again each time it is shown.

### Added
- A group that only has Manager, ticked by hand in NodeBB's privileges page, cannot open the plugin: the Access tab says so and adds the missing right in one click.

## 0.5.0 - 2026-12-27

Lot 5 (finishing touches), first step: trapped pages and feeds can no longer block the forum.

### Security
- The HTML and XML that come from the web are now read in a separate thread (Node.js `worker_threads`, `lib/reader.js` and `lib/reader-thread.js`), stopped after 10 seconds for a page or an article, 60 for a feed, or above 256 MB. Before, a 300 KB page made of nested tags blocked the whole NodeBB process for about 9 seconds, a 2 MB one for more than 30. The thread is not a NodeBB process: it works the same with one process or several, with nothing to set up.
- Before that, more than 200 nested levels or 50,000 tags are refused (`lib/guard.js`). On 130 varied real pages, the heaviest have 38 levels and 9,888 tags, and their text is the same as with 0.4.7.
- The memory of the thread is also watched by the plugin: Node.js ignores its own limit when the forum runs with `--max-old-space-size`.
- One reading at a time per process, 50 waiting at most; the thread is closed after 5 seconds without work, and when the plugin stops.
- Measuring a text and looking for copies of the lead image take a bounded time, whatever the text.

### Fixed
- One trapped article put its whole feed in error. It is now set aside alone and the others are read. The Feeds tab and "Tester" say how many were set aside.

### Added
- A refused page is said in the preview, and the feed's text is used, as for any page that cannot be read. It is tried again after 10 minutes.
- When the server cannot open the thread (short of memory), nothing is read in the forum's process: the feed is tried again at the next fetch and this does not count as a failure of the feed.

### Dependencies
- `htmlparser2` 12.0.0 is now declared (already installed with `sanitize-html`).
- `npm audit` still shows 3 high alerts about `domutils`, bundled by `linkedom`: the plugin calls none of the functions concerned (see README). Never run `npm audit fix --force`.

### Database
- `lastRefusedCount` on feeds.

## 0.4.7 - 2026-12-27

Lot 4 (images), last step: end of the files' life cycle.

### Changed
- Hosted image taken out of a post (edited on the forum): file, registry and "Images hébergées" total are cleaned up at once, instead of at the daily check. Same thing when a post or a topic is purged, also when the record of the article has expired ("Fiches des articles publiés conservées"). An image still shown by another post always stays. Hooks `action:post.edit` and `action:posts.purge`.
- An expired record changes nothing on the forum: the topic and its image stay.

### Fixed
- With NodeBB's option that keeps unused uploads, a hosted image no post shows any more stayed on the disk for ever. The plugin now removes it (at once, or at the daily check after 24 hours).
- Two removals of the same image at the same time can no longer lower the total twice.

### Removed
- Setting "Largeur des vignettes", never active: NodeBB already uses the hosted images as topic thumbnails. A saved value is ignored.

## 0.4.6 - 2026-12-27

### Added
- "Éditer" window: box "Héberger l'image sur le forum", ticked when it was chosen on the card, locked when the feed or the settings ask for it. An image that only shows once hosted (http, blocked by its site) is put at the top of the text when the box is ticked.

### Fixed
- Back from the forum, the queue is read again by itself: when that happened during a click on a card, the card was drawn again under the pointer and the click was lost ("Héberger l'image" without effect, then a topic with the remote image). An automatic reload now waits for the end of the click, and draws nothing again when the list has not changed.

### Changed
- Thumbnails and the end of the files' life cycle move to 0.4.7.

## 0.4.5 - 2026-12-27

### Fixed
- "Héberger l'image" could be lost: when the ACP page was read again while the server was still looking for the image of the article page, publishing (or changing the category) at that moment dropped the choice, and the topic got the remote image. The choice is now kept whatever the state of the image, and its badge shows during the search.
- An article whose image comes from its page and whose text was written in the editor was published with the remote image, neither checked nor hosted. Its image now follows the same rules as the others.
- "Héberger l'image" chosen, but the page gives no image any more: the person is asked before publishing without image.

### Changed
- Thumbnails and the end of the files' life cycle move to 0.4.6.

## 0.4.4 - 2026-12-26

### Added
- Cards of a feed that gives no image: the image of the article page (`og:image`) shows on the card, with "Vérifier" and "Héberger l'image". The page is read when the card comes on screen, one at a time, then used again by the preview and the publication. Only its address is kept, in memory (2,000 per process at most, kept as long as "Durée de vie d'un article en cache" says; a page that cannot be read is tried again after 10 minutes): the browser loads the picture from its site, nothing goes to the database or the disk.
- No page read when the plugin is paused, when the feed has no image mode, or when the page text is not used (content mode, template, hand-written text).
- Route `GET /api/v3/plugins/feed-publisher/items/:key/image` (Publishers).

### Changed
- Queue filters apply at once (feed, category, sort); search and dates half a second after the last change, or with Enter. The "Filtrer" button is gone.
- "Vérifier" also works on the image of the article page.
- Thumbnails and the end of the files' life cycle move to 0.4.5.

## 0.4.3 - 2026-12-26

Lot 4 (images), third step: images hosted on the forum. Tested on NodeBB 4.17.3.

### Added
- Hosted images (`lib/hosting.js`), through NodeBB's own upload system (`uploads/files/`, timestamped name, owner, usage tracking). Modes "Hébergée sur le forum" (settings, feed) and "Héberger l'image sur le forum" (automatic publications) are now active.
- At publication only, once every check passed: protected download without Referer (http accepted, hotlink protection does not matter), real type, 40 million pixels at most, then NodeBB's sharp: upright, 1280 px wide by default, WebP, no EXIF data, first frame of an animation. "Taille maximum d'une image" applies to the source, the forum's `maximumFileSize` to the result, and the forum must accept `.webp`. Temporary file always removed.
- Disk quota reserved in one atomic step before writing (every process). Dashboard: "Images hébergées", included in the usage alert.
- Cards: "Héberger l'image" / "Ne pas héberger"; undecided cards keep the choice in the browser tab, like the category. The question "Image indisponible" offers "Héberger l'image" when that solves the problem.
- The file goes when the topic is not created, is refused by a moderator, or is purged; kept while any other post shows it. "Publier avec mon compte": uploaded for the person when the composer opens, removed after 24 h if nothing was posted.
- Hosting fails at the last moment: a person gets the article in "En échec" with the reason; with nobody there, "Quand l'image ne peut pas s'afficher" applies, and the record says why the image is missing.
- Daily check: unused files, files gone from the disk, total recounted.
- "Tout effacer" removes the hosted images no topic shows; the others stay as ordinary forum files.

### Fixed
- An article refused by a moderator stayed "En modération" for ever: NodeBB gives the whole queue entry to `action:post-queue:removeFromQueue`, the plugin looked for its marker one level too high. Records already stuck go to "En échec" with the daily check (also run at startup).

### Changed
- Tested range: NodeBB 4.14 to 4.17. The compatibility banner now says either "not tested yet, every feature is present" or which features are missing.

### Database
- `feed-publisher:uploads` (hash, one field per file: `tid`, `uid`, `size`, `at`), `uploadBytes` in `feed-publisher:counters`; `hostedFile`, `imageNote` and `imageChoice` = `host` on article records.

## 0.4.2 - 2026-12-08

### Fixed
- Two images were still shown at the top for some sites: those built with Hugo, whose resized copies are named `…-1_hu_dba5a8d2078dbcd9.webp` for `…-1.png` in the feed. Hugo names are now recognised (`_hu_` and a hash; older `_hu` + hash + size and options).
- More general, for other sites: before the article's first words only, an image named after the lead image followed by `-`, `_` or `.` (`…-1-thumb`, `…-1_large`) is a copy too; `…-10` never is. Further down, only the same image (same name once extension and size suffixes are set aside) goes.
- Same rules in the ACP editor's text.

### Changed
- Hosting moves to 0.4.3, thumbnails to 0.4.4 (settings marked accordingly).

## 0.4.1 - 2026-12-07

Lot 4 (images), second step: the article's lead image. Hosting moves to 0.4.2, thumbnails to 0.4.3.

### Fixed
- Two images at the top of a post: the template shows the feed's image (`...-1.png`) and the article page starts with the same image under another address (`...-1.jpg`, a cropped `...-1-800x450.webp`). The text now loses the copies of the lead image recognised whatever their variant: same site and file name, without extension, size suffix (`-1024x570`, `-scaled`, `@2x`), query or Jetpack proxy. Removed: every such image before the article's first words (headings aside, and at the start of a figure, its caption kept), else its first copy further down. The article's other images stay.

### Added
- No image at all: when the feed gives no image and the page is read anyway for the full text (content mode "auto", template using the text), the page's own image (`og:image`, else `twitter:image`) becomes the lead image, then goes through the usual check. No extra request; kept with the page text of a decided article (`image` field of `content:{iid}`), so another process does not read the page again. The preview says "Image prise sur la page de l'article". Feeds in "texte du flux" or "extrait" mode never read the page: unchanged (the optional search of `og:image` stays planned for v1.2).

### Changed
- Settings of hosted images now say "à partir de la version 0.4.2", thumbnails "0.4.3".

## 0.4.0 - 2026-12-07

Lot 4 (images), first step: checked remote images. Hosting comes with 0.4.1, thumbnails with 0.4.2.

### Added
- Image check (`lib/images.js`): https only; only the first 128 KB are read, through the protected download of the feeds (SSRF, delay, ports); real type from the bytes (JPEG, PNG, GIF, WebP, AVIF; SVG, pages and the rest refused), size announced by the site, dimensions (`image-size`, spy pixels and icons out); hotlink protection: a second short read with the forum's address as Referer, refused or answered with other bytes (replacement picture) = "bloquée par son site". Results kept one hour in memory per process (bounded by "Vérifications d'images gardées en mémoire"), nothing in the database.
- When: preview, scheduling, before a publication, and the card's "Vérifier" button. Never for every article read or every card shown.
- Cards: image line with what this process knows ("Image OK (800 x 450)", "bloquée par son site", "introuvable", "trop petite", "trop lourde", "pas une image valide", "non sécurisée (http)", "injoignable", or "non vérifiée"), "Vérifier", "Publier sans image".
- A person who publishes, schedules one card, uses the editor or the composer is asked first when the image will not show: "Continuer sans image ?". Nothing is decided before the answer; the choice is kept on the record ("Sans image (choisi)", "Remettre l'image").
- Nobody there (scheduled, drip, automatic feeds): the setting "Quand l'image ne peut pas s'afficher" applies: publish without image (default), the feed's fallback image, or keep the article in "En échec" with the reason. "Héberger" works from 0.4.1 (without image until then).
- Feed fallback image: https image checked when the feed is saved (refused otherwise).
- Preview: says when the post will go out without its image, and why.
- Route `POST /api/v3/plugins/feed-publisher/items/:key/image-check` (Publishers).
- Dependency: `image-size` 2.3.0 (pure JavaScript, no native code).

### Changed
- `{image}` in templates is now the checked image only (before: any image of the feed, not checked, even in http). The article's own copy of the image is still removed from the text; a text written in the editor loses that image when it is not shown.
- Image mode "Aucune" (feed or settings): no image, nothing downloaded.
- Settings: the images section is active, except "Largeur maximum des images hébergées" and "Quota disque" (0.4.1) and "Largeur des vignettes" (0.4.2), marked with their version. "Hébergée" (mode) and "Héberger" (failure) say they work from 0.4.1.
- Fetcher: optional partial read, Referer header and any content type (for images); feeds unchanged.

### Database
- One field on article records: `imageChoice` (`none` when a person chose "sans image"). No new key.

## 0.3.8 - 2026-12-07

### Fixed
- Text with "&", "<", ">", quotes or an apostrophe could show as "&amp;" in the ACP: the journal (category of a probable duplicate, "Logiciel &amp; Software"), the "Sujet semblable trouvé" window, card notes, previews and messages. NodeBB's translator already escapes the values it inserts and the plugin escaped them a second time. Translated text is now taken as plain text and escaped once, everywhere (also the feed name in "Supprimer" and "Revoir les articles retirés", the feed title of a dry-run test).
- Journal: "Publié via le composer" and "Accepté en modération" showed only the topic number. New entries keep the title; older ones get it when the journal is shown (topic title, or the article's record if the topic is gone; one bounded read per page, nothing written).
- Journal: "Remis en file" becomes "Remis dans Nouveaux", like everywhere else since 0.3.3 (older entries too). English: "article back in New" instead of "article back in Nouveaux".

## 0.3.7 - 2026-12-07

### Changed
- Feeds tab, easier to read: 6 columns instead of 8. "Intervalle" and "Dernière récupération" become one "Récupération" column in relative time ("Il y a 3 min", "Toutes les 30 min", "Prochaine dans 27 min"; hours and minutes under 6 h), exact dates in a tooltip, refreshed every 30 s while the tab is shown (the timer stops once the page is left).
- Statistics: four aligned counters (Reçus, Publiés, Ignorés, Purgés) with a tooltip each, a bar for the published and ignored shares, then "43 % publiés · 16 en mémoire". "Supprimés" becomes "Purgés", so it is not mixed up with "Revoir les articles retirés". The block's tooltip also shows fetches, 304 answers, fetch errors and publication failures (already counted, never shown).
- "En mémoire" is no longer a column: the "N en mémoire" link opens the list of articles held in memory.
- The feed shows its domain only (the link and the tooltip keep the full address); "Récupérer maintenant" has its own button next to the menu.

### Fixed
- Large empty space above the tabs: the hidden banners and the extra margins added to the spacing of the ACP page container.

Display only: no new route, no new database key.

## 0.3.6 - 2026-12-07

### Changed
- Feeds: the statistics read "Reçus · Publiés / Ignorés · Supprimés" with a tooltip; "Supprimés" (topics purged from the forum) was counted but not shown. The rate is now the share of received articles that became topics ("Publiés sur reçus", capped at 100 %), instead of published over published plus ignored (always 100 % when nothing was ignored).
- "Article republiable après la purge de son sujet": the article is back in "Nouveaux" at once, with its record (every process, even if the feed no longer carries it), instead of maybe coming back at a later full download.

### Added
- "Revoir les articles retirés" in a feed's menu (Managers): the articles that no longer have a record (topic purged, removed from a list, expired ignored record) are forgotten, then the feed is downloaded in full; those it still carries come back to "Nouveaux" (an automatic feed schedules them). Held, scheduled, published and ignored articles stay as they are. The other processes drop their copy of the feed and download it again. Confirmation, journal entry, once a minute at most.

## 0.3.5 - 2026-12-04

### Changed
- Duplicate check on the whole forum, not only in the target category: the plugin's own published records (90 days, the link is known even when the topic is split into parts or carries the article date), then the titles of the forum's last 500 topics over 30 days, then their first posts for the link. Nothing stored. The warning names the category of the topic found.
- A topic of a category the person cannot read is reported without title, link or category; for an automatic publication, what a guest could read.

### Fixed
- Question and Answer plugin: in a category in question mode, the topics published by the plugin showed "Non résolu". The question mark (`isQuestion`, `isSolved`, `solvedPid`, `topics:unsolved`, `topics:solved`) is taken back from the plugin's topics only: direct, accepted from moderation, or "Publier avec mon compte". Members' topics are left alone. Tested with nodebb-plugin-question-and-answer 2.0.5.

## 0.3.4 - 2026-12-04

### Fixed
- An article could be published twice with several NodeBB processes (or two tabs, two people, a double click). Undecided articles live in the memory of each process; a card left open could reach a process that still held the article and create a second record, hence a second topic. Every action now checks the article's fingerprint in the database first ("Article déjà traité", the list reloads), and the first decision is reserved atomically (`claim:{fid}:{fingerprint}`, 10 minutes, Redis and MongoDB). Reproduced on 2 processes with 0.3.3, gone in 0.3.4.
- After "Publier avec mon compte", the ACP still showed the article in "Nouveaux" and the counters did not move until "Actualiser": the forum tab now tells the ACP tabs of the same browser (BroadcastChannel, nothing sent to the server) and the ACP also reloads when its tab is shown again. Overlapping reloads keep the latest one.

### Added
- Duplicate check (setting, on by default): before publishing, looks in the category for a recent topic with the same link or the same title (last 100 topics, 30 days, nothing stored). By hand, "Publier quand même ?" with a link to that topic, and nothing is decided until confirmed (cards, editor, composer). Automatically (scheduled, drip, auto feeds), the article goes to "En échec" as a probable duplicate, with "Voir le sujet existant".

## 0.3.3 - 2026-12-04

### Added
- "Éditer" now opens an editor inside the ACP: category, bot, tags, title and Markdown text, with a "Écrire / Aperçu" switch (same rendering as the forum). The topic is published by the bot. A text changed by hand replaces the template for that article only ("texte modifié" badge); "Revenir au modèle" brings the template back. Undecided articles: nothing is stored until "De côté", "Planifier" or "Publier". Text limited to the configured maximum (900 KB at most), control characters removed. Before publishing or scheduling, the same checks as a publication run and the window stays open on a problem.
- "Publier avec mon compte": the forum's usual composer, filled in, posted under the signed-in account (the former "Éditer").
- Cards show the title the topic will get (hand-written) or got (published, with prefix or composer title), and the feed title below.
- Tag pills with autocompletion in the feed form too (shared component); suggestions come faster (preloaded library, 80 ms delay).
- Values changed on undecided cards are kept by the browser tab (sessionStorage): they survive F5 and go when the tab is closed. Never in the database.
- Log: bot entries name the bot and its level (older entries get the name too).
- Bots card: a message for each change, a confirmation before removing a bot, and a note that these changes are saved at once (the "Enregistrer" button is for the settings below).

### Changed
- "Remettre en file" / "Remettre en attente" become "Remettre dans Nouveaux" everywhere.
- Help: "? (avec Maj) / H". Key E opens the editor.
- The title prefix and suffix are separated from the title by a space.

### Fixed
- "Publier avec mon compte" (0.3.2 "Éditer"): the composer's "Envoyer" button stayed greyed out when another plugin broke the `filter:composer.submit` chain (it handed over nothing and our listener stopped there). The link token is now added through `action:composer.submit`, guarded: nothing in the plugin can block the submission.

### New routes
- `GET /api/v3/plugins/feed-publisher/items/:key/draft` (editor content, `reset=1` for the template's version) and `POST .../items/:key/preview` (preview with the editor's text).

## 0.3.2 - 2026-12-04

### Security
- The `_feedPublisher` marker could be forged: NodeBB copies the whole request body into the topic data, so any member could add it to backdate a topic, or make a publication waiting in moderation fail. The marker now carries only a random token, recognised only while this process creates the topic, or when it comes back from the moderation queue with the token recorded on the item (only its SHA-256 is stored). Any other marker is removed.
- Composer drafts: one-time token after "#" in the address (never sent to a server), stored only as its SHA-256, bound to the account, valid 10 minutes, claimed once even by two simultaneous requests.

### Added
- Full article (setting and per feed: full from the feed or the article page, full from the feed only, excerpt; full by default). Page extraction with Mozilla Readability on linkedom (no script ever runs), through the same protected download as feeds, 2 MB at most, one at a time per process. Separate bounded memory cache for full texts; the text of a decided item is stored until its topic is published. Above the configured maximum size, the article is refused with a message, never cut.
- Long articles are published whole: first post, then "(suite 2/3)" replies by the bot (`lib/split.js`: cuts between paragraphs, then lines, then words; code blocks closed and reopened; balanced parts). In moderation, the replies follow once the topic is accepted. A refused reply is shown on the card and in the log.
- Template variables `{texte}`/`{text}` (full article or excerpt, per feed) and `{contenu}`/`{content}` (always full); built-in templates use `{texte}`.
- "Ignorés" tab: light record (bounded in time and number), back to "Nouveaux" one by one or in bulk.
- "Remettre dans Nouveaux" keeps the record (status "queued"): every process sees it, even when the feed no longer lists the article.
- "Retirer de la liste" (published, failed, ignored) and "Vider l'onglet" (Managers); fingerprints stay, topics stay on the forum.
- Bulk actions fitted to each tab (back to New, remove).
- "Éditer" opens the forum's usual composer filled in with category, title, text and tags (forum script `public/forum.js`); the posted topic is linked by a token, whatever its title.
- Tags as pills with autocompletion (NodeBB tag search, or the category's allowed tags).
- Template deletion names the feeds that use it; they go back to the default template.
- Same pager everywhere (queue, log).

### Fixed
- "Voir le sujet" was plain text (relative address refused by the link filter).
- Tags or category changed on an undecided card were lost after "Actualiser"; they now stay in the page (not stored before a decision), with a "modifié" badge and a warning before leaving the browser page.
- Bulk "Changer la catégorie" set the articles aside; it now only changes their cards (stored items are edited in place).
- A scheduled publication failing for an unexpected reason was retried every minute without telling anyone; it now goes to "En échec" with the reason. The Scheduled tab refreshes itself.
- Help shortcut: "?" works on every keyboard layout, "H" too; the button reads "Aide".
- Messages with an apostrophe showed "&#x27;" (double escaping).
- Relative links and images in feed texts are made absolute from the article address, or dropped (they pointed to the forum).

### Dependencies
- Added `@mozilla/readability` 0.6.0 and `linkedom` 0.18.15 (run `npm install --omit=dev` in the plugin folder).

## 0.3.1 - 2026-12-04

### Fixed
- Queue: any click inside an article card (category or bot list, tags field, buttons) reloaded the list, so the lists closed at once and the tags field could not be filled. The status tabs and the cards shared the same `data-status` attribute; the tabs now use `data-queue-status` and the cards `data-item-status`.

### Changed
- Bots card: the username field suggests forum accounts while typing (NodeBB user search, same as the core Admins & Mods page); Enter adds the bot; password managers no longer offer to fill it.

## 0.3.0 - 2026-12-04 (lot 3: queue and publishing)

### Added
- Queue tab: statuses with counters, search (all words, no case, no accents), feed, category and date filters, sort, pagination; cards with editable category, bot and tags; publish, schedule (date or next drip slot), edit in the forum composer, exact preview (NodeBB Markdown), hold, skip, back to queue; selection of a page or of the whole filter and bulk actions (drip publishing, hold, skip, category); catch-up over a period grouped by feed and day; keyboard shortcuts.
- Publication (`lib/publisher.js`): lock per article; checks (pause, test mode, category, bot, category rights for non-admins); template rendering; NodeBB tag rules applied beforehand (removed tags reported, missing tags block); titles and posts fitted to the forum limits; `api.topics.create` under the bot. Post delay lifted through `filter:user.posts.isReady` for the bot during the plugin's publications only. Hourly cap, daily cap per non-admin, optional forced moderation (`filter:post.shouldQueue`), optional article date (`filter:topic.post`), moderation accepted or refused followed, purged topics cleaned (`action:topics.purge` and a daily check).
- Scheduling loop on the jobs process, drip interval, automatic mode per feed.
- Composer: the forum's `/compose` page opens with category, title and body; the topic posted by the person is linked to the article.
- Templates: built-in FR and EN, custom templates, default and per-feed template, French or English variables, conditional blocks, Markdown escaping, live preview.
- Bots: registry of publishing accounts, default bot, bots reserved to Managers; administrators, banned accounts and accounts with plugin access refused.
- Persistent queue mode with caps, retention cleanup of records and fingerprints.
- Own hooks: `filter:feed-publisher.post.render`, `action:feed-publisher.published`, `action:feed-publisher.skipped`.
- Dashboard queue counters. 18 new tests.

### Changed
- Feeds: the bot must be registered in Settings; template and "categories as tags" per feed; deleting a feed removes its article records (topics stay).
- Fetcher: a trailing dot in the host name ("localhost.") is removed before the address checks.

No data migration: lot 3 only adds new keys.

## 0.2.1 - 2026-12-04 (lot 2: ACP fixes)

### Fixed
- Feeds tab: the actions menu of a row was cut by the scrolling table; it now opens above the page.
- Previews (test and articles in memory) show readable text instead of raw Markdown (link text without its address, no ** markers or escaping backslashes). The excerpt itself is unchanged.

## 0.2.0 - 2026-12-04 (lot 2: feeds)

### Added
- Secure fetcher (`lib/fetcher.js`): http(s) only, no credentials, allowed ports; DNS resolved by the plugin and every address checked (private, loopback, link-local and cloud metadata, carrier-grade NAT, multicast, reserved, IPv4 hidden in IPv6, 6to4, NAT64...), connection made on the checked address; disguised IPv4 (decimal, octal, hex) refused; up to 3 redirects, each one checked again; time limit, size limit counted after decompression (gzip bomb safe); ETag and Last-Modified; charset from header, XML declaration or BOM.
- RSS and Atom reading (`rss-parser`, string parsing only) and normalisation: SHA-256 fingerprint, clean title and author, safe Markdown excerpt cut to a byte budget, http(s) links, image candidate (media:content, media:thumbnail, enclosure, first image), categories. Entity expansion and external entities are not resolved.
- Content cleaning (`lib/sanitize.js`): allow list (paragraphs, bold, italic, lists, quotes, links, code) then Markdown; scripts, frames, styles, event handlers, `javascript:` and `data:` removed; control and bidi characters stripped.
- Bounded memory cache (`lib/cache.js`): total, per feed, estimated size and lifetime limits, oldest out first; emptied on pause, deactivation and "Erase all".
- Feeds (`lib/feeds.js`): create, edit, delete with their data, duplicate, enable, disable, display order; fetch loop on the jobs process with the configured parallelism and random spread; manual fetch (one minute minimum between two); health (pending, OK, failing, dead, disabled) and statistics; dead feed after N consecutive failures, disabled with a notification to administrators and Managers; dry-run test that also finds the feeds announced by a web page.
- OPML export, and import in two steps (check, then import the chosen entries) read in the browser and sent in batches of 100.
- Feeds tab in the ACP; dashboard card with the feeds per health state; usage now shows feeds and the memory cache.
- Tests: fetcher (SSRF, disguised addresses, redirects, size, gzip bomb, timeout, 304, sockets closed), content (sanitising, RSS, Atom, entities, encodings), cache, feeds end to end (including a fetch ending after a deletion and five erase cycles with zero keys left), endurance.

### Changed
- Runtime dependencies (pinned): `rss-parser` 3.13.0, `sanitize-html` 2.18.2, `turndown` 7.2.5, `ipaddr.js` 2.5.0. Run `npm install --omit=dev` in the plugin folder after each update.
- Journal: feed entries show the feed name, the changed fields and the error reason.

No data migration: lot 2 only adds new keys.

## 0.1.1 - 2026-12-03 (lot 1: ACP fixes)

### Fixed
- The Usage card kept showing old figures after "Erase all" or after an action elsewhere; it is now refreshed after a wipe, after each control action and every time the Dashboard tab is shown. The Log tab is also refreshed each time it is shown.

### Changed
- Dashboard: one button per switch (Pause or Resume, Enable or Disable test mode), matching the current state; buttons are hidden after a wipe.
- Log: settings changes now record old and new values and are shown as "Label : old -> new"; access changes show the group and level. Older entries still display.
- Compact tabs: they fit on a single line on a normal screen and wrap, never hide, when the ACP column is narrow.

No data migration: nothing changes in the database layout.

## 0.1.0 - 2026-12-03 (lot 1: base)

### Added
- Plugin skeleton for NodeBB 4.14+ (`plugin.json`, `library.js`, single entry point to NodeBB core in `lib/nodebb.js` with a startup compatibility check).
- ACP page with seven tabs; visible tabs depend on the access level.
- Global settings with defaults and server-side bounds; only changed values are stored.
- Two access levels (Publisher, Manager) declared as NodeBB admin privileges, managed per group from the Access tab.
- Global pause and test mode, shared by every NodeBB process through pubsub.
- Capped log (sorted set) with type filter and pagination; sensitive actions also go to NodeBB's event log.
- "Erase all": removes every plugin key, settings and privilege groups, then counts what is left.
- English and French translations.
- Unit tests (settings, access, keys, lifecycle with five install/erase cycles) and em dash check.
