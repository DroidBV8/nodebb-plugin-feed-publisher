# nodebb-plugin-feed-publisher

NodeBB plugin that publishes the articles of RSS and Atom feeds as topics or replies: you choose in a queue what is published, or let a feed publish by itself. An account of the forum (a "bot") posts the article with its image and the link to its source.

> **Vibe coded with [Claude](https://claude.ai)**: the code is written by Claude, Anthropic's AI. DroidBV8 decides what the plugin does and tests each version on a NodeBB forum before it is released.

*Documentation en français : [README.fr.md](README.fr.md).*

## Requirements

- NodeBB 4.14 or newer (tested from 4.14.0 to 4.17.4). NodeBB 3.x and older are not supported.
- Node.js 22 or newer.
- The database of your forum: MongoDB, Redis or PostgreSQL. Tested with MongoDB and Redis; PostgreSQL has not been tested.
- One NodeBB process or several: nothing to set.

## Install

**From npm**: ACP > Extend > Plugins, or in the NodeBB folder:

```bash
npm install nodebb-plugin-feed-publisher
```

In the terminal, add `--omit=dev` if you do not want npm to install the development tools of NodeBB as well. The ACP already leaves them out.

**From GitHub**, in a folder outside NodeBB (npm 12 no longer installs directly from GitHub):

```bash
git clone https://github.com/DroidBV8/nodebb-plugin-feed-publisher.git
cd nodebb-plugin-feed-publisher
npm install --omit=dev
cd /path/to/nodebb
npm install /path/to/nodebb-plugin-feed-publisher
```

Then, in every case: ACP > **Extend > Plugins**, activate **Feed Publisher**, and in the NodeBB folder:

```bash
./nodebb build
./nodebb restart
```

The page of the plugin is in **Plugins > Feed Publisher**.

## First steps

1. **An account to publish with.** Create an ordinary account on the forum ("News", for example), never an administrator. In the **Settings** tab, card **Publishing accounts (bots)**, add it: the first one becomes the default bot.
2. **A feed.** **Feeds** tab > **Add a feed**: a name, the address of the feed (or of the site, the **Test** button finds its feeds), a category. **Test** shows what would be read, without saving anything.
3. **The queue.** **Queue** tab: **Preview** shows the exact post, **Publish** posts it, **Schedule** posts it later, **Skip** sets it aside for good.
4. **Trying without risk.** Dashboard > **Enable test mode**: everything is checked, nothing is published.

A new bot account without reputation may see its topics go to the forum's moderation queue when it is enabled. The bots card (**Settings** tab) says so before you publish: add a group of the bot to the groups exempt from the post queue in the forum settings, or have a moderator accept its first topics.

## Update

Install the new version the same way, then `./nodebb build` and `./nodebb restart`. From GitHub, first run `git pull`, then `npm install --omit=dev`, in the folder of the plugin: its dependencies may change. Settings, feeds and articles are kept.

## Features

### Feeds

- Add, edit, duplicate, drag and drop order, OPML import and export, dry-run test.
- You choose a number of days, the plugin finds the articles: a WordPress feed only gives its latest ones, so its previous pages are read too (manual feeds, with limits).
- Health of each feed ("3 min ago", "Next in 27 min") and counters: received, published, ignored, purged. A feed that fails too often is disabled, and administrators and Managers are told.
- Per feed: category, bot, tags, template, image, frequency, age and number of articles, manual or automatic mode.
- "Review removed articles" brings back the articles that no longer have a record and that the feed still carries.

### Queue

- One tab per state: new, held, scheduled, in moderation, published, failed, ignored. Search, filters by feed, category and dates; in "Scheduled", a filter between the drip and the articles scheduled by hand.
- On each card: destination, category, bot, tags. Exact preview, publication, scheduling, hold, bulk actions, catch-up over a period, keyboard shortcuts (H key).
- The tabs, the states and the actions stay on screen when you go down the list; a button brings the filters back.
- **Edit** opens the title and the Markdown text in the ACP, with formatting buttons (bold, link, list, table...) and Ctrl + B, I and K; "Back to the template" undoes the changes.
- **My account** opens the forum's composer, already filled in, to post with your own account.
- One decision per article, even with several people or several processes.
- Duplicate check (setting): a topic of the forum with the same link or the same title is reported before publishing; in automatic mode the article waits in the failed tab.

### Text of the articles

- Per feed: full article (text of the feed, or page of the article when it is clearly longer), text of the feed only, or excerpt. **Republishing a whole article normally needs its author's permission.**
- An article longer than one post is published in several numbered posts, never cut silently. The card says so before publishing.
- A YouTube, Vimeo or Dailymotion video becomes its address, alone on its line: your forum shows a player if one of its plugins does so (NodeBB's Link Preview, for instance), a link otherwise. Other videos and sounds become plain links. Tables stay tables, and a caption is on the line under its image.
- What is not the article goes: author box, Google's "preferred sources" button, tracking parameters of the links. "Elements to remove", in the feed, does the same for what is particular to a site.
- The source line of the built-in templates also gives the sources named at the end of the article. For a feed that relays other sites, it names the real site, then "via" the feed.

### New topic or existing topic

- An article can be a reply of the bot in an existing topic: always the same one for a feed, or chosen on the card.
- Too long for one post: the plugin asks, publishes the excerpt, or several replies, as set.
- Topic locked, deleted or closed to the bot: the article fails, it is never published elsewhere.
- As always in NodeBB, each reply notifies the members who follow the topic.

### Images

- Three modes, per feed or by default: none, remote checked, hosted on the forum.
- The check covers the real type, the weight, the dimensions and hotlink protection. With nobody there to choose, a setting decides: no image, the feed's fallback image, hosting, or failure.
- A hosted image is converted to WebP, without its EXIF data. It goes when its post is purged, unless another post shows it.
- Room is always kept on the disk for the server: 10%, between 10 and 50 GB, less on a small disk and never under 5 GB. Under it hosting stops, administrators are told, and it starts again by itself.

### Templates

- Built-in templates in French and English, for a topic and for a reply; custom templates with a live preview.
- Variables in English or French: `{title}`, `{link}`, `{source}`, `{domain}`, `{text}`, `{content}`, `{excerpt}`, `{image}`, `{date}`, `{author}`, `{tags}`, `{source_block}`, `{source_label}`, `{origins}`, `{site}`, `{relay}`. Conditions: `{if image}...{end}`.

### Publishing

- A topic of the plugin goes through the same checks as a topic posted by hand: rights, tags, moderation queue, notifications, federation.
- Drip: several articles published one after the other, from now or from a chosen date. When the interval changes, the plugin shows the new dates and asks before applying them.
- Hourly cap, daily cap per person.
- With the Question and Answer plugin, a news is never marked as a question.

### Backup and restore

- Export of the settings, feeds, templates and bots to a JSON file; import with a preview, part by part, never deleting anything.
- **Keep this file to yourself**: the address of a private feed may contain an access key.

## Access

Administrators have every right. The **Access** tab gives a level to a group:

| Level | Can |
| --- | --- |
| Publisher | sort the queue, publish, schedule, edit, read the log |
| Manager | also: feeds, templates, settings, pause, backup, and the bots already added |
| Administrator | also: adding a bot, access and "Erase all" |

They are real NodeBB privileges, also shown in ACP > Manage > Privileges. Everyone who has a level finds the **Feed Publisher** link in the menu of their avatar, on the forum (Harmony and Persona themes). With a theme whose menu is very different, the direct address is still `https://your-forum/admin/plugins/feed-publisher`.

Only an administrator adds a bot, also through the import of a configuration: the plugin then posts under the name of that account. Ask a member before using their account.

## Security

- **Internal addresses refused**, also after DNS resolution and after each redirect: the plugin cannot be used to read your network.
- **Content of the web cleaned** by an allow list, converted to Markdown, then cleaned once more by NodeBB.
- **Trapped pages and feeds** read in a separate thread, with limits on size, time, nesting and memory: they do not block the forum.
- **Rights checked again by the server** on every action. A scheduled publication uses the rights of the last person who changed it.
- A small script is loaded on the pages of the forum. It shows the link of the avatar menu only to the people the server names (this link gives no right), and serves the "My account" button: there, it does nothing without a valid token in the address, and removes it at once.

Found a vulnerability? Do not open a public issue: use "Report a vulnerability" in the Security tab of the GitHub repository.

## What is stored

Nothing is written to the database before a decision: the articles read stay in memory. The plugin then writes only keys that begin with `feed-publisher:` (state, log, feeds, records of the decided articles, templates, bots, registry of the hosted images), its settings (`settings:feed-publisher`, changed values only) and NodeBB's privilege groups `cid:0:privileges:...:admin:feed-publisher-*`. Every list is capped or has a retention time, both set in the ACP. The full table is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Clean uninstall

NodeBB does not load a deactivated plugin, so cleanup happens **before**:

1. ACP > Plugins > Feed Publisher > Settings > **Danger zone** > **Erase all** (type `nodebb-plugin-feed-publisher` to confirm). The remaining key count must be 0.
2. Deactivate the plugin.
3. Uninstall it.

## npm audit

`npm audit` reports 3 high alerts: `domutils`, through `htmlparser2`, through `linkedom`. The plugin is not concerned: `linkedom` only uses the parser of `htmlparser2`, never the `domutils` functions named by the alerts, and everything it reads goes through the separate thread and its limits. There is no fix for the branch `linkedom` uses; the alerts will go with a new version of `linkedom`. Do not run `npm audit fix --force`: it installs an unusable version of `linkedom`.

## Development

```bash
npm install
npm run lint     # ESLint, NodeBB's configuration
npm test         # automatic tests, and no em dash anywhere
```

Each file begins with a header in French; the comments of the code are in English. Every call into NodeBB core goes through `lib/nodebb.js`. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/UPGRADING.md](docs/UPGRADING.md).

## License

MIT, [DroidBV8](https://github.com/DroidBV8/nodebb-plugin-feed-publisher/commits?author=DroidBV8) / HDR-ONE.
