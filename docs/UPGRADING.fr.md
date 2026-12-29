# Mettre à jour pour une nouvelle version de NodeBB

[English version](UPGRADING.md)

Procédure à suivre à chaque nouvelle version de NodeBB (mineure ou majeure).

1. **Lire le changelog de NodeBB** pour la version visée : hooks renommés ou dépréciés, fonctions du cœur modifiées, changements de l'ACP.
2. **Relire `lib/nodebb.js`** : chaque dépendance de `CORE_DEPENDENCIES` est associée à un fichier source NodeBB. Comparer avec le source de la nouvelle version (dépôt `NodeBB/NodeBB`).
3. **Relire les hooks de `plugin.json`** et les hooks utilisés dans `lib/` contre la liste des hooks dépréciés (`src/plugins/hooks.js`, objet `_deprecated`).
4. **Installer sur un forum de test** la nouvelle version de NodeBB avec le plugin, puis :
   - `npm run lint` et `npm test` dans le dossier du plugin ;
   - vérifier les logs NodeBB au démarrage : aucun avertissement `[feed-publisher]` ni de hook déprécié ;
   - dérouler le scénario : ajouter un flux et le tester, publier un article court et un article long, publier dans un sujet existant, planifier, héberger une image, purger le sujet (l'image doit disparaître), publier avec son compte, exporter puis importer la configuration, et « Tout effacer » (0 clé restante) ;
   - refaire ce scénario avec plusieurs process NodeBB.
5. **Ajuster la plage testée** : `TESTED_NODEBB_RANGE` dans `lib/constants.js`, et si besoin `nbbpm.compatibility` dans `package.json`.
6. **Si le format des données change** : augmenter `SCHEMA_VERSION`, ajouter un script dans `upgrades/` et le déclarer dans le tableau `upgrades` de `plugin.json` (exécuté une fois par `./nodebb upgrade`). Attention : NodeBB refuse de démarrer tant qu'un script déclaré n'a pas été exécuté.
7. **Uploads** : relire `src/file.js`, `src/user/uploads.js` et `src/posts/uploads.js` (images hébergées). Depuis la 4.17, un fichier n'est supprimé avec son post que si son propriétaire est l'auteur du post.
8. **Dépendances** : `npm outdated` et `npm audit`, lire le changelog de celles qui lisent le contenu du web (`sanitize-html`, `htmlparser2`, `linkedom`, `rss-parser`, `image-size`).
9. **Publier** : numéro de version (`package.json`), entrée dans `CHANGELOG.md`, commit et étiquette Git.
