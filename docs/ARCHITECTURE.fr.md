# Architecture

[English version](ARCHITECTURE.md)

Comment le plugin est construit : ses principes, ses fichiers, ses clés en base, ses routes et ses mécanismes. À jour pour la version 1.0.10.

## Principes

- **Une seule porte vers NodeBB** : seul `lib/nodebb.js` fait `require.main.require()`. Il contrôle au démarrage la présence de chaque fonction du cœur utilisée (liste `CORE_DEPENDENCIES`, avec le fichier source NodeBB correspondant).
- **Toutes les clés en base sont fabriquées par `lib/keys.js`** et commencent par `feed-publisher:`. Les identifiants sont validés (entiers positifs) avant d'entrer dans un nom de clé.
- **Rien n'est écrit en base sans raison** : valeurs par défaut des réglages jamais stockées, état écrit au premier changement, journal plafonné.
- **Aucune valeur en dur** : plafonds, bornes et noms dans `lib/constants.js`, textes dans `languages/`.
- **Plusieurs process NodeBB** : la boucle planifiée ne tourne que sur le process `runJobs` ; pause, mode test, réglages et effacement sont propagés par `pubsub`.
- **Aucune fonction lente sur un texte piégé** : ce qui lit un texte du web dans le process du forum doit rester en temps borné (`test/bounded.test.js` essaie des motifs répétés). Pas de `+` ou `*` autour d'un choix qui se répète déjà, et des longueurs bornées dans les expressions régulières.
- **Une publication planifiée utilise les droits de la dernière personne qui l'a modifiée** (`takeOver()` et `deciderOf()` dans `lib/publisher.js`).

## Modules

| Fichier | Rôle |
| --- | --- |
| `library.js` | Branche les hooks de `plugin.json` sur `lib/`, rien d'autre |
| `lib/nodebb.js` | Porte unique vers le cœur, journalisation, contrôle de compatibilité |
| `lib/constants.js` | Identifiants, privilèges, canaux pubsub, schéma des réglages |
| `lib/errors.js` | Erreur dont le message est une clé de traduction du plugin |
| `lib/keys.js` | Noms de toutes les clés en base, groupes de privilèges |
| `lib/settings.js` | Réglages globaux : conversion, bornes, enregistrement des seules valeurs modifiées |
| `lib/state.js` | Pause, mode test, drapeau « effacé » (mémoire seulement) |
| `lib/access.js` | Niveaux Publieur et Gestionnaire (privilèges admin NodeBB), onglet Accès, à qui montrer le lien du forum et le menu « Tableaux de bord » |
| `lib/audit.js` | Journal plafonné (sorted set) et journal d'événements NodeBB ; à l'affichage, titre retrouvé pour les anciennes entrées qui n'avaient que le numéro du sujet |
| `lib/scheduler.js` | Boucle unique (1 min), tâches enregistrées, pause respectée |
| `lib/housekeeping.js` | Mesure d'utilisation, ménage quotidien |
| `lib/lifecycle.js` | Démarrage, arrêt, « Tout effacer » |
| `lib/fetcher.js` | Téléchargement sécurisé : SSRF (DNS vérifié, connexion sur l'adresse vérifiée), redirections revérifiées, taille, bombe gzip, délai, ETag ; lecture partielle et Referer pour les images |
| `lib/images.js` | Image principale : vérification (https, 128 premiers Ko, type réel, poids annoncé, dimensions avec `image-size`, anti-hotlink avec Referer = forum), cache mémoire borné (1 h), choix de l'image publiée selon le mode et le comportement en cas d'échec ; rien en base |
| `lib/hosting.js` | Images hébergées : téléchargement à la publication, ré-encodage WebP (sharp de NodeBB), upload natif, registre, quota facultatif, suppression et contrôle quotidien |
| `lib/guard.js` | Refus d'un HTML piégé : balises et imbrication comptées au fil du texte, arrêt à la première limite dépassée |
| `lib/reader.js` | Lecture du HTML et du XML du web dans un fil séparé : file d'attente, délai, mémoire, reprise sans l'article qui bloque |
| `lib/reader-thread.js` | Code de ce fil : flux (`parser.js`), textes complets, page d'un article (Readability sur linkedom) avec son `og:image` |
| `lib/disk.js` | Espace libre du disque des uploads : place gardée pour le serveur, niveaux (ok, warning, stopped, unknown), notification par seuil franchi |
| `lib/parser.js` | Lecture RSS et Atom (`rss-parser`, `parseString` seulement) et normalisation d'un article ; appelé seulement dans le fil séparé |
| `lib/sanitize.js` | HTML vers Markdown sûr (liste blanche `sanitize-html` puis `turndown`), texte brut, première image ; identité d'une image quelle que soit sa variante (`imageKey`) et retrait de ses copies (`takeLeadImage`, qui rend sa légende) ; légendes sur la ligne sous leur image |
| `lib/cache.js` | Cache mémoire des articles lus, borné en nombre, par flux, en taille et en durée |
| `lib/history.js` | Pages plus anciennes d'un flux WordPress (`?paged=2`...), jusqu'à l'âge maximum : quels flux, quand, jusqu'où, une à la fois en arrière-plan |
| `lib/content.js` | Texte complet : modes (auto, flux, extrait), cache mémoire séparé et borné, page de l'article (lue par `reader.js`, une à la fois) avec son image, copie en base à la décision ; copies de l'image principale retirées du texte |
| `lib/strip.js` | Retire du HTML d'un article ce qui n'en fait pas partie : encadré de l'auteur, bouton « sources préférées » de Google, blocs de « Éléments à retirer » ; les anciennes légendes de WordPress deviennent de vraies légendes (dans le fil séparé) |
| `lib/tables.js` | Tableaux d'un article : tableau Markdown, liste, ou texte pour un tableau de mise en page (dans le fil séparé) |
| `lib/ending.js` | Texte d'un article avant le modèle : phrases et paragraphes de « Éléments à retirer », dernier paragraphe qui ne fait que renvoyer à l'article, sources données au modèle |
| `lib/links.js` | Adresses, sans aucune requête : paramètres de suivi retirés, comparaison, même site, flux qui relaie un autre site |
| `lib/videos.js` | Vidéos YouTube, Vimeo et Dailymotion : un lecteur normal ou chargé au clic devient l'adresse de la vidéo, une seule fois, en deux temps autour de Readability (`toFrames`, puis `toAddresses`) (dans le fil séparé) |
| `lib/media.js` | Vidéos et sons d'un article vers un simple lien, sans leur texte de secours (dans le fil séparé) |
| `lib/split.js` | Découpe un post trop long en premier message et réponses numérotées (fonction pure) |
| `lib/feeds.js` | Flux : création, modification, suppression, ordre, récupération, santé, flux morts, test à blanc |
| `lib/io.js` | Export et import OPML |
| `lib/config.js` | Export et import JSON de la configuration : comparaison avec le forum (rien d'écrit), puis écriture du même plan |
| `lib/items.js` | Articles de la file : mémoire et fiches en base, liste filtrée, mode persistant, ménage |
| `lib/publisher.js` | Décisions et publication (seul endroit qui crée un sujet ou une réponse), boucle des planifiés, hooks NodeBB |
| `lib/targets.js` | Où va un article : nouveau sujet ou sujet existant ; contrôles, recherche et description des sujets, vue du flux pour une réponse |
| `lib/duplicates.js` | Filet anti-doublon : sujet récent de la catégorie avec le même lien ou le même titre (lecture bornée, rien de stocké) |
| `lib/templates.js` | Modèles de post, rendu et aperçu |
| `lib/tags.js` | Tags selon les règles du forum |
| `lib/bots.js` | Comptes de publication autorisés |
| `lib/moderation.js` | File de modération du forum, pour l'affichage seulement : qui peut accepter un article en attente (lien ou simple texte), quels bots le forum retiendrait (demandé à NodeBB, rien de stocké) |
| `lib/controllers.js` | Rendu de la page ACP selon le niveau |
| `lib/api.js` | Routes `/api/v3/plugins/feed-publisher/...` |
| `public/admin.js` | Comportement de la page ACP (module AMD) |
| `public/bar.js` | Ce qui reste à l'écran quand on descend dans la page : hauteurs des barres fixes (données à `scss/admin.scss`), bouton « Filtres » de la file, bouton pour remonter en haut ; rien de stocké |
| `public/common.js` | Outils partagés de l'ACP (traduction, échappement, dates, champ de tags en pastilles avec autocomplétion) |
| `public/feeds.js` | Onglet Flux (dates relatives rafraîchies toutes les 30 s tant que l'onglet est affiché, rien de stocké ; la liste se relit seule quand un flux arrive à échéance, jamais pendant qu'on s'en sert) |
| `public/queue.js` | Onglet File d'attente, fenêtre « Éditer » ; valeurs des cartes non décidées gardées dans `sessionStorage` (jamais en base) |
| `public/markdown.js` | Barre de boutons Markdown de la fenêtre « Éditer » et ses raccourcis ; le changement est calculé à part de la page (`Markdown.edit`), puis écrit comme une frappe, pour que le navigateur sache l'annuler |
| `public/topics.js` | Choix d'un sujet existant (carte, éditeur, formulaire de flux) : champ et fenêtre de recherche |
| `public/config.js` | Carte « Sauvegarde et restauration » : export, aperçu et import |
| `public/templates.js` | Onglet Modèles et carte des bots |
| `public/forum.js` | Côté forum : lien « Feed Publisher » du menu de l'avatar (si `config.feedPublisher`), et composer pré-rempli quand l'adresse porte un jeton valide |
| `templates/admin/plugins/feed-publisher*.tpl` | Page ACP et un partiel par onglet |

## Clés en base

| Clé | Type | Contenu |
| --- | --- | --- |
| `feed-publisher:schema` | hash | `version`, `installedAt` |
| `feed-publisher:state` | hash | `paused`, `testMode` (`'1'`/`'0'`), `diskLevel` (dernier niveau annoncé, absent quand tout va bien) |
| `feed-publisher:counters` | hash | `audit` (dernière entrée du journal), `fid` (dernier flux créé), `uploadBytes` (total des images hébergées) |
| `feed-publisher:uploads` | hash | un champ par image hébergée (nom du fichier sans `.webp`, donc sans point) : `{ tid, uid, size, at }` ; `tid` = 0 tant qu'aucun sujet ne la montre |
| `feed-publisher:feeds` | sorted set | `fid`, score = ordre d'affichage |
| `feed-publisher:feeds:due` | sorted set | `fid` des flux actifs, score = prochaine récupération |
| `feed-publisher:feed:{fid}` | hash | réglages du flux et état (ETag, dernières récupération et erreur, articles écartés à la dernière lecture `lastRefusedCount`, échecs consécutifs, prochaine récupération, dates déjà comptées comme reçues `receivedFrom` et `receivedUntil`, date où une limite a arrêté la lecture `limitedTo`) |
| `feed-publisher:stats:{fid}` | hash | compteurs : récupérations, 304, erreurs, reçus, publiés, ignorés, échecs, supprimés |
| `feed-publisher:item:{iid}` | hash | fiche d'un article décidé (ou lu, en mode persistant) ; `imageChoice` = `none` (« sans image », 0.4.0) `host` (« Héberger l'image », 0.4.3) ou `remote` (image distante, hébergement arrêté, 0.5.2) ; `hostedFile` = image hébergée, `imageNote` = raison d'une image non publiée (0.4.3) ; `target`, `targetTid`, `textChoice` (complet ou extrait), `longChoice` (réponse à « trop long ») choisis sur la carte, `reply` = 1 pour une réponse, `longNote` = `excerpt` si l'extrait a remplacé l'article (0.5.3) ; `dripFrom` = départ choisi d'un goutte-à-goutte (1.0.10) |
| `feed-publisher:items:{statut}` | sorted set | `iid` par statut : queued, held, scheduled, moderation, published, failed, ignored |
| `feed-publisher:content:{iid}` | hash | texte complet d'un article décidé (`text`, `source` feed ou page, `image` = image de la page si le flux n'en a pas, 0.4.1), suites en attente de modération (`parts`), titre et texte écrits dans l'éditeur (`customTitle`, `customBody`, drapeau `custom` sur la fiche) ; effacé une fois le sujet publié |
| `feed-publisher:items:due`, `:items:all`, `:items:feed:{fid}` | sorted set | planifiés (score = date ; une minute pile = choisie à la main, sinon un créneau du goutte-à-goutte), tous, par flux |
| `feed-publisher:seen:{fid}` | sorted set | empreintes des articles décidés, score = date |
| `feed-publisher:hashes:{fid}` | hash | mode persistant : empreinte vers `iid` |
| `feed-publisher:topics` | sorted set | `tid` créés, score = `iid` |
| `feed-publisher:replies` | sorted set | `pid` des réponses dans un sujet existant (premier message de l'article), score = `iid` (0.5.3) |
| `feed-publisher:bots` | hash | `uid` vers niveau requis, champ `default` |
| `feed-publisher:templates`, `:template:{tplid}` | sorted set, hash | modèles personnalisés |
| `feed-publisher:lock:{iid}` | hash | verrou de publication (expire en 5 min) |
| `feed-publisher:lock:config` | hash | verrou d'import de la configuration (expire en 5 min) |
| `feed-publisher:claim:{fid}:{empreinte}` | hash | réservation de la première décision sur un article en mémoire, atomique (`incrObjectField`), commune à tous les process (expire en 10 min ; l'empreinte dans `seen` prend le relais) |
| `feed-publisher:daily:{uid}:{jour}` | hash | publications du jour d'une personne (expire en 2 jours) |
| `feed-publisher:compose:{uid}` | hash | composer ouvert, en attente du sujet ; empreinte SHA-256 du jeton de liaison (expire en 2 h) |
| `feed-publisher:compose-draft:{sha256}` | hash | brouillon du composer, nommé par l'empreinte du jeton (le jeton n'est jamais stocké), à usage unique (expire en 10 min) |
| `feed-publisher:audit` | sorted set | entrées JSON, score = date |
| `settings:feed-publisher` | hash (`meta.settings`) | réglages modifiés |
| `cid:0:privileges:admin:feed-publisher-publish` et `...-manage` | groupes NodeBB | accès accordés à des utilisateurs |
| `cid:0:privileges:groups:admin:feed-publisher-publish` et `...-manage` | groupes NodeBB | accès accordés à des groupes |

Le journal est un sorted set et non une liste : avec MongoDB, une liste NodeBB est un seul document relu et réécrit en entier à chaque ajout.

Le texte complet d'un article vit dans un cache mémoire séparé (`lib/content.js`), pour ne jamais chasser un article de la file. Il est copié en base (`content:{iid}`) seulement à la décision, borné par « Taille maximum d'un article complet », et effacé une fois le sujet publié.

Les articles lus dans les flux ne sont jamais écrits en base avant une décision (sauf en stockage persistant, une option) : ils vivent dans le cache mémoire de chaque process (`lib/cache.js`). Un redémarrage vide ce cache ; la récupération suivante retélécharge alors le flux en entier (pas d'en-têtes conditionnels quand le cache du flux est vide), sans compter deux fois les articles reçus (repère de date dans `receivedUntil`).

Les vérifications d'images vivent aussi en mémoire, par process (`lib/images.js`, une heure, nombre borné par un réglage) : un process qui n'a pas encore vérifié une image affiche « Image non vérifiée » sur la carte. Seul le choix « sans image » d'une personne est écrit, sur la fiche, avec sa décision.

Une notification NodeBB est envoyée quand un flux meurt. Elle est stockée par NodeBB (`notifications:...`), hors du préfixe du plugin, et supprimée par le ménage normal de NodeBB.

## Routes API

| Méthode | Chemin | Niveau |
| --- | --- | --- |
| GET | `/status` | Publieur |
| GET | `/audit` | Publieur |
| GET, PUT | `/settings` | Gestionnaire (PUT avec `respace` : `ask` rend, sans rien enregistrer, ce que donnerait un nouvel intervalle du goutte-à-goutte ; puis `yes` espace à nouveau les articles, `no` garde leurs dates) |
| POST | `/control` | Gestionnaire |
| GET, POST | `/feeds` | Gestionnaire |
| POST | `/feeds/test` | Gestionnaire (test à blanc, rien n'est écrit) |
| GET | `/feeds/opml/export` | Gestionnaire |
| POST | `/feeds/opml/check`, `/feeds/opml/import` | Gestionnaire (100 entrées par appel) |
| GET | `/config/export` | Gestionnaire |
| POST | `/config/check`, `/config/import` | Gestionnaire (1 Mo par appel, limite de NodeBB) |
| PUT | `/feeds/order` | Gestionnaire |
| GET, PUT, DELETE | `/feeds/:fid` | Gestionnaire |
| POST | `/feeds/:fid/fetch`, `/enable`, `/disable`, `/duplicate` | Gestionnaire |
| POST | `/feeds/:fid/review` | Gestionnaire (« Revoir les articles retirés » : empreintes sans fiche oubliées, puis téléchargement complet du flux) |
| GET | `/feeds/:fid/entries` | Gestionnaire |
| GET | `/queue/options`, `/items` | Publieur |
| POST | `/items/bulk`, `/items/catchup` | Publieur |
| GET | `/items/drip` | Publieur (première et dernière dates d'un goutte-à-goutte, `from` et `count`) |
| POST | `/items/clear` | Gestionnaire (vide Publiés, En échec ou Ignorés) |
| POST | `/compose/claim` | Publieur (script du forum : brouillon à usage unique, au compte qui l'a préparé) |
| GET | `/items/:key/preview` | Publieur |
| POST | `/items/:key/preview` | Publieur (aperçu avec le texte de l'éditeur, trop long pour une adresse) |
| GET | `/items/:key/image` | Publieur (adresse de l'image de la page, pour la carte d'un article dont le flux n'en donne pas ; rien n'est écrit) |
| POST | `/items/:key/image-check` | Publieur (« Vérifier » : vérifie l'image maintenant, rien n'est écrit ; `imageChoice=host` : comme image à héberger) |
| GET, POST | `/items/:key/length` | Publieur (nombre de messages qu'il faudra pour publier l'article ; POST avec le texte de l'éditeur) |
| GET | `/topics/search`, `/topics/info` | Publieur (choix d'un sujet existant : seulement ceux que la personne peut lire et où le bot peut répondre) |
| GET | `/items/:key/draft` | Publieur (contenu de l'éditeur, `reset=1` : version du modèle ; aucune vérification, la fenêtre sert à corriger) |
| PUT | `/items/:key` | Publieur |
| POST | `/items/:key/publish`, `/schedule`, `/hold`, `/skip`, `/requeue`, `/remove`, `/compose` | Publieur |
| GET, POST, PUT, DELETE | `/templates`, `/templates/:tplid` ; POST `/templates/preview` | Gestionnaire |
| GET, PUT, DELETE | `/bots`, `/bots/:uid` | Gestionnaire |
| POST | `/bots` | Administrateur (ajout d'un bot, contrôlé aussi dans `bots.add()`, donc pour l'import d'une configuration) |
| GET, PUT | `/access` | Administrateur (mot de passe redemandé par NodeBB si la session de l'ACP est trop ancienne) |
| POST | `/danger/wipe` | Administrateur (idem) |

## Hooks NodeBB utilisés

| Hook | Méthode |
| --- | --- |
| `static:app.load` | `init` : page ACP, démarrage |
| `static:api.routes` | `addRoutes` |
| `static:privileges.admin.init` | `declarePrivileges` |
| `filter:admin.header.build` | `addAdminNavigation` |
| `filter:config.get` | `addForumConfig` (lien du menu de l'avatar) |
| `filter:middleware.renderAdminHeader` | `markAdminPage` (cache « Tableaux de bord » aux membres du plugin) |
| `action:plugin.deactivate` | `onDeactivate` : arrêt propre |
| `filter:user.posts.isReady` | délai entre posts levé pour le bot, pendant une publication du plugin seulement |
| `filter:post.shouldQueue` | file de modération forcée pour les Publieurs non admins (option) ; tout marqueur inconnu est retiré |
| `filter:topic.post` | date de l'article comme date du sujet (option), seulement pour un marqueur vérifié |
| `action:topic.post` | sujet accepté en modération (puis ses suites), sujet posté via le composer |
| `action:topic.reply` | réponse acceptée en modération (puis ses suites), réponse postée via le composer |
| `action:post-queue:removeFromQueue` | publication refusée en modération (marqueur vérifié, dans `data.data` : NodeBB donne l'entrée de file entière) ; image hébergée supprimée |
| `action:topics.purge` | sujet purgé : fiche de l'article supprimée, ou remise au statut `queued` (réglage `republishAfterPurge`) ; compté dans « Purgés » |
| `action:post.edit` | image hébergée retirée d'un post : fichier et registre nettoyés aussitôt |
| `action:posts.purge` | même nettoyage pour les posts purgés, seuls ou avec leur sujet, même si la fiche a expiré ; réponse du plugin purgée : sa fiche part (ou revient dans Nouveaux), le sujet reste |

## Marqueur de publication (sécurité)

NodeBB recopie tout le corps d'une requête de création de sujet dans les données du sujet : n'importe quel membre peut donc y glisser `_feedPublisher`. Le marqueur du plugin ne porte qu'un jeton aléatoire (`{ n, iid }`). Il n'est reconnu que s'il est en cours de création dans le même process (Map en mémoire), ou, au retour de la file de modération, s'il correspond à l'empreinte SHA-256 enregistrée sur la fiche de l'article. Tout autre marqueur est retiré des données. Les réglages (date, modération forcée) ne viennent jamais du marqueur lui-même.

Côté forum, `filter:composer.topic.push` et `action:composer.submit` (composer-default) ajoutent le jeton de liaison au seul composer ouvert par le plugin. L'action et non le filtre `filter:composer.submit` : un autre plugin qui casse cette chaîne (écouteur qui ne renvoie rien) ne peut plus bloquer l'envoi ; les deux écouteurs sont protégés et ne lèvent jamais d'erreur. Après l'envoi de ce composer (`action:composer.topics.post`), un message `{ type: 'topic-posted' }` part sur le canal `BroadcastChannel('feed-publisher')` du navigateur (même site, jamais le jeton) ; la page ACP recharge alors sa file, comme quand son onglet redevient visible.

## Sujet existant

Destination : le sujet fixe du flux s'il en a un, sinon carte, puis fiche, puis flux (`targets.wanted()`). Un choix contraire au sujet fixe est refusé (`error.target-fixed`), jamais ignoré. Pour une réponse, `targets.shape()` donne au reste du code une vue du flux avec `asReply` (modèle « Réponse »), le mode de contenu de la carte, et `excerptOnly` quand l'extrait remplace tout, même `{contenu}`. Rien d'autre n'a besoin de savoir qu'il s'agit d'une réponse.

`targets.check()` est appelé à chaque publication : sujet lisible par la personne (sinon « introuvable », pour ne rien révéler), ni supprimé, ni programmé, ni verrouillé, bot autorisé (`topics:read`, `topics:reply`). Un refus met l'article en échec ; aucun sujet n'est créé à la place. La recherche (`targets.search()`) lit au plus les 2 000 sujets les plus récemment actifs (`topics:recent`), puis le moteur de recherche du forum s'il existe (`filter:search.query`), et applique les mêmes droits.

Trop long : `prepare()` rend l'article complet, compte les messages (`maximumPostLength`), puis applique la réponse de la personne, le choix du flux ou le réglage. `askLong()` répond `{ tooLong: { parts, canExcerpt, title } }` avant toute écriture ; l'ACP renvoie la décision avec `longChoice`. La carte est mesurée par `/items/:key/length` (cartes visibles, une à la fois, réponses gardées par la page).

Un sujet peut recevoir beaucoup d'articles et n'appartient pas au plugin : l'index se fait par message (`replies`), jamais dans `topics`. Seul le premier message compte ; les suites purgées seules ne changent rien. `checkReplies()` rattrape chaque jour les réponses purgées pendant que le plugin était arrêté.

## Image de la page sur les cartes

`items.list()` ne lit jamais de page : pour un article sans image, elle donne l'adresse déjà connue de ce process (`content.knownPageImage`) ou `imageWanted`. La page de l'ACP demande alors `/items/:key/image` pour les cartes visibles (`IntersectionObserver`), une à la fois, et ne redessine que l'image de la carte (une saisie en cours reste). Elle garde les réponses tant qu'elle est ouverte, car chaque process a sa propre mémoire. Une page lue remplit aussi le cache des textes, donc l'aperçu et la publication ne la relisent pas pendant une heure.

## Pages et flux piégés

Tout HTML ou XML venu du web est lu par `reader.js`, jamais dans le process du forum. `reader.js` ouvre un fil (`worker_threads`) qui exécute `reader-thread.js`. Ce fil n'est pas un process NodeBB : chaque process NodeBB a le sien, ouvert à la demande, fermé après 5 s sans travail et à l'arrêt du plugin.

1. `guard.check()` compte les balises et leur imbrication (200 niveaux, 50 000 balises) avant toute lecture complète. Seul, il ne suffit pas : une page juste sous les limites coûte encore plusieurs secondes.
2. Un minuteur arrête le fil au bout de 10 s par page ou par article (60 s pour un flux entier). Le fil envoie `{ id, step }` avant chaque article : si un article le bloque ou le fait tomber, la lecture reprend sans lui, 3 fois au plus.
3. La mémoire est bornée par `resourceLimits` et par une mesure toutes les 200 ms (`worker.getHeapStatistics()`), car `--max-old-space-size` annule la limite de Node.js.

Limites fixes dans `constants.js` (`READER`), pas de réglage : il ne pourrait qu'affaiblir la protection. Erreurs : `too-complex` et `too-slow` viennent du contenu (page réessayée après 10 minutes) ; `reader-busy` et `reader-unavailable` viennent du serveur (`reader.TEMPORARY`) et ne comptent pas comme un échec du flux. Un module chargé dans le fil ne doit jamais charger `nodebb.js`.

Les fonctions sur du Markdown appelées dans le process du forum (`textLength`, `dropLeadImage`) restent en temps borné sur un texte piégé (test dans `test/reader.test.js`).

## Pages plus anciennes d'un flux

Depuis la 1.0.8, un flux manuel est lu jusqu'à son âge maximum. La première page est lue comme avant ; `lib/history.js` lit ensuite les plus anciennes, pour les flux WordPress (reconnus à leur `generator` ou à leur adresse).

- En arrière-plan de chaque process, qui a sa propre mémoire : un flux et une page à la fois, 1 s entre deux pages. Ni la file ni la boucle n'attendent.
- Quand : après la première lecture du flux par le process, quand son adresse, son âge ou son nombre d'articles change, puis après 80 % de `cacheTtlHours` (jamais moins de 6 h), pour que les articles ne sortent pas de la mémoire. Un site sans page plus ancienne est interrogé de nouveau après 7 jours, une erreur après 1 h.
- Limites (`HISTORY` dans `constants.js`) : 10 pages, 2 minutes, `maxEntriesPerFetch` et `cacheMaxPerFeed` articles, 75 % du cache mémoire pour tous les flux. L'âge est aussi borné par `seenRetentionDays` : au-delà, un article décidé reviendrait comme nouveau.
- Récupérer de nouveau la première page n'arrête pas une lecture (`id` dans `history.js`). Elle s'arrête quand l'adresse, l'âge ou le nombre d'articles change, ou quand la copie du flux est oubliée, puis recommence ; et pendant une pause, puis reprend à la première récupération qui suit. La première page et les plus anciennes sont rangées l'une après l'autre (`inTurn()` dans `feeds.js`), pour que « Reçus » compte chaque article une fois.
- Une page sans article nouveau, ou pas plus ancienne que la précédente, arrête la lecture : certains sites ignorent `paged`.
- Les flux automatiques sont laissés de côté : tout ce qu'ils lisent est publié.

## Articles nettoyés

Depuis la 1.0.5, un article est nettoyé à deux endroits. Dans le fil séparé, `lib/strip.js` travaille sur le HTML, avant Readability et la liste blanche : les noms des blocs n'existent plus ensuite. Un bloc jamais fermé n'est jamais retiré, ni un « encadré d'auteur » de plus de 1 500 caractères. Dans le process du forum, `lib/ending.js` travaille sur le Markdown déjà sûr (les derniers paragraphes, et ce que demande « Éléments à retirer », où que ce soit), à chaque rendu d'un modèle (`templates.finish()`) : un changement de modèle ou des lignes de « Éléments à retirer » se voit tout de suite dans l'aperçu.

- Un paragraphe « Source : » ne sort du texte que s'il ne contient que des liens, et que si le modèle montre `{sources_origine}`. Une source n'est jamais perdue.
- `relay` (fiche de l'article) est la page de l'article sur le site du flux : son `guid`, sinon son `comments`. Il n'existe que si l'article est sur un autre site que le flux (`siteUrl`) ; les sous-domaines d'un site comptent comme le même site.
- Changer « Éléments à retirer » (`removeRules`) fait oublier les textes du flux dans tous les process, et ses articles quand le flux est activé : ils sont téléchargés à nouveau au prochain affichage de la file.
- L'empreinte d'un article est toujours calculée sur son adresse telle que le flux la donne, paramètres de suivi compris : aucun article ne revient après la mise à jour.

## Images hébergées

`publishStored()` appelle `hosting.store()` en tout dernier, après la pause, le mode test, le plafond, la catégorie, le bot, les tags et le filet anti-doublon, et seulement si le post montre l'image. Ordre dans `store()` : place disponible et extension acceptée, téléchargement protégé sans Referer, contrôle des octets et des dimensions, ré-encodage (une image à la fois par process), limite du forum, réservation du quota (`incrObjectFieldBy`, atomique), fichier temporaire, `file.saveFileToLocal`, registre, `user.associateUpload`. Toute erreur rend la place réservée et supprime les fichiers. Le post est ensuite rendu de nouveau avec l'adresse locale (dans un texte de l'éditeur, l'adresse d'origine est remplacée).

Propriétaire : depuis NodeBB 4.17, `posts.uploads.dissociate` ne supprime un fichier que si son propriétaire est l'auteur du post. `store()` reçoit donc l'`uid` qui publie. `hosting.release()` ne supprime qu'un fichier du registre, au nom contrôlé, que `posts.uploads.isOrphan` dit inutilisé. Le contrôle quotidien (`reconcile`) épargne les fichiers de moins de 24 h et ceux cités par la file de modération.

Post modifié ou purgé : `hosting.releaseFrom(ancien texte, nouveau texte)` relève les noms de fichiers du plugin dans le texte disparu et appelle `release()` pour chacun. Aucun parcours du registre, aucune lecture pour un post sans image hébergée. NodeBB a déjà mis à jour l'usage de ses fichiers quand ces hooks partent, donc `isOrphan` est juste. Une purge de sujet passe par `action:posts.purge` puis `action:topics.purge` : la Map `releasing` garantit une seule suppression par fichier, sinon le total baisserait deux fois. Le contrôle quotidien reste le filet de sécurité, aussi pour les fichiers que NodeBB conserve (`preserveOrphanedUploads`).

Pas de vignettes à part : NodeBB prend les images hébergées d'un sujet comme vignettes (`showPostUploadsAsThumbnails`). « Tout effacer » garde les images encore affichées par un post.

## Espace disque

`disk.measure()` lit le disque du dossier d'upload (`fs.statfs`) avant chaque image, par `hosting.unavailable()` ; délai de 5 s, sinon niveau `unknown`. Seuils dans `constants.js` (`DISK`). Les états `disk-low` et `disk-unknown` sont les seuls qui font passer à l'image distante (`images.remoteInstead()`), jamais `quota`. `disk.watch()` tourne chaque minute sur le process `runJobs` : il annonce un niveau pire que le dernier annoncé, et ne revient en arrière qu'avec 5 % de marge, pour ne pas répéter une notification autour d'un seuil. Tests : `disk._readWith()` remplace la lecture du disque.

## Une décision par article

Un article non décidé n'existe que dans la mémoire de chaque process. Avant toute action, le serveur vérifie en base que son empreinte n'est pas déjà dans `seen:{fid}` (sinon « déjà traité », et la copie mémoire du process est retirée). La création de la fiche passe par une réservation atomique `claim:{fid}:{empreinte}` (`incrObjectField`, sûr avec Redis et MongoDB, 10 minutes) : deux clics simultanés, deux personnes ou deux process, un seul gagne. Les articles déjà en base (de côté, planifiés...) sont protégés par le verrou de publication et leur statut.

## Revoir les articles retirés

`items.forgetRemoved(fid)` retire de `seen:{fid}` les empreintes qui n'ont plus aucune fiche (`itemsByFeed:{fid}`), sauf celles des 10 dernières minutes (une fiche peut être en cours de création), avec leurs réservations `claim`. Lectures par paquets de 500, rien d'autre n'est écrit. `feeds.reviewRemoved()` vérifie d'abord la pause et le délai d'une récupération manuelle, inscrit l'action au journal, prévient les autres process (pubsub `feed-publisher:feed-cache` : ils vident leur copie du flux et la retéléchargent à la prochaine liste, un process ignore son propre message), puis télécharge le flux en entier (`full` : sans en-têtes conditionnels). Un flux automatique programme les articles revenus, comme de nouveaux articles. Le compteur « Reçus » ne les compte pas une seconde fois (date de l'article sous la limite déjà vue).

## Filet anti-doublon

`lib/duplicates.js`, appelé avant chaque publication (réglage `duplicateCheck`, activé par défaut), sur tout le forum. Trois lectures bornées, rien n'est stocké : (1) les fiches « publié » du plugin (2 000 au plus, gardées 90 jours par défaut), dont le lien est connu même quand le sujet est découpé en suites ou porte la date de l'article ; (2) les titres des 500 derniers sujets du forum (`topics:tid`, 30 jours au plus), sans accents ni ponctuation, 12 caractères au moins ; (3) les premiers messages de ces sujets, par paquets de 25, à la recherche du lien, sans ceux des sujets du plugin (index `topics` : il sait de quel article ils viennent) (comparé sans protocole, sans `www.`, sans `/` final, ni ancre, ni paramètres de suivi). Sujets supprimés ignorés. Si la personne ne peut pas lire la catégorie du sujet trouvé (privilège `topics:read`), seule l'existence est signalée : ni titre, ni lien, ni catégorie ; en automatique, la fiche dit ce que peut lire un invité. À la main, l'API répond `{ duplicate: { tid, reason, hidden, title?, url?, category? } }` sans rien décider, et l'ACP demande confirmation (`allowDuplicate`). En automatique, la fiche passe en échec (`error.duplicate` ou `error.duplicate-hidden`, champ `duplicateTid`, effacé au statut suivant). Une erreur pendant la recherche ne bloque jamais une publication (avertissement dans les logs).

Raisons (`reason`) : `link` (sujet créé depuis cet article), `reply` (déjà publié en réponse, `url` = le message), `title`, `cited` (premier message d'un membre qui contient le lien).

## Plugin Question and Answer

`nodebb-plugin-question-and-answer` marque comme question chaque sujet créé dans une catégorie en mode question par défaut (`filter:topic.create` : champs `isQuestion`, `isSolved`, liste `topics:unsolved`), sans qu'on puisse le lui demander autrement. `markPublished()` retire ces champs (`isQuestion`, `isSolved`, `solvedPid`) et ces listes (`topics:unsolved`, `topics:solved`) des seuls sujets du plugin : publication directe, acceptée en modération, ou « Publier avec mon compte ». Aucune écriture si le sujet n'est pas marqué ; sans Q&A, rien ne se passe.

## Points d'extension

Hooks propres au plugin : `filter:feed-publisher.post.render` ({ title, content, item, feed }), `action:feed-publisher.published` ({ item, tid, pid }), `action:feed-publisher.skipped` ({ item }).
