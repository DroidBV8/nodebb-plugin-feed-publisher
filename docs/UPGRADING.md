# Updating for a new version of NodeBB

[Version française](UPGRADING.fr.md)

Steps to follow for each new version of NodeBB (minor or major).

1. **Read the NodeBB changelog** for that version: renamed or deprecated hooks, changed core functions, changes in the ACP.
2. **Read `lib/nodebb.js` again**: each dependency of `CORE_DEPENDENCIES` is tied to a NodeBB source file. Compare with the source of the new version (`NodeBB/NodeBB` repository).
3. **Read the hooks of `plugin.json` again**, and those used in `lib/`, against the list of deprecated hooks (`src/plugins/hooks.js`, `_deprecated` object).
4. **Install the new version of NodeBB on a test forum** with the plugin, then:
   - `npm run lint` and `npm test` in the folder of the plugin;
   - check the NodeBB logs at startup: no `[feed-publisher]` warning, no deprecated hook;
   - go through the scenario: add a feed and test it, publish a short and a long article, publish in an existing topic, schedule, host an image, purge the topic (the image must go), publish with your own account, export then import the configuration, and "Erase all" (0 key left);
   - do it again with several NodeBB processes.
5. **Adjust the tested range**: `TESTED_NODEBB_RANGE` in `lib/constants.js`, and if needed `nbbpm.compatibility` in `package.json`.
6. **If the format of the data changes**: raise `SCHEMA_VERSION`, add a script in `upgrades/` and declare it in the `upgrades` array of `plugin.json` (run once by `./nodebb upgrade`). Careful: NodeBB refuses to start while a declared script has not been run.
7. **Uploads**: read `src/file.js`, `src/user/uploads.js` and `src/posts/uploads.js` again (hosted images). Since 4.17, a file is only removed with its post if its owner is the author of the post.
8. **Dependencies**: `npm outdated` and `npm audit`, and the changelog of those that read content from the web (`sanitize-html`, `htmlparser2`, `linkedom`, `rss-parser`, `image-size`).
9. **Publish**: version number (`package.json`), entry in `CHANGELOG.md`, commit and Git tag.
