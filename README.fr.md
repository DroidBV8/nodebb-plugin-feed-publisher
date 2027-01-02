# nodebb-plugin-feed-publisher

Plugin NodeBB qui publie des articles de flux RSS et Atom en sujets ou en réponses : vous choisissez dans une file ce qui est publié, ou vous laissez un flux publier seul. Un compte du forum (un « bot ») poste l'article avec son image et le lien vers sa source.

> **Vibe codé avec [Claude](https://claude.ai)** : le code est écrit par Claude, l'IA d'Anthropic. DroidBV8 décide de ce que fait le plugin et teste chaque version sur un forum NodeBB avant sa sortie.

*English documentation: [README.md](README.md).*

## Prérequis

- NodeBB 4.14 ou plus récent (testé de la 4.14.0 à la 4.17.4). Les versions 3.x et antérieures ne sont pas prises en charge.
- Node.js 22 ou plus récent.
- La base de données de votre forum : MongoDB, Redis ou PostgreSQL. Testé avec MongoDB et Redis ; PostgreSQL n'a pas été testé.
- Un seul process NodeBB ou plusieurs : rien à régler.

## Installation

**Depuis npm** : ACP > Extensions > Plugins, ou dans le dossier de NodeBB :

```bash
npm install nodebb-plugin-feed-publisher
```

Dans le terminal, ajoutez `--omit=dev` si vous ne voulez pas que npm installe aussi les outils de développement de NodeBB. L'ACP les laisse déjà de côté.

**Depuis GitHub**, dans un dossier hors de NodeBB (npm 12 n'installe plus directement depuis GitHub) :

```bash
git clone https://github.com/DroidBV8/nodebb-plugin-feed-publisher.git
cd nodebb-plugin-feed-publisher
npm install --omit=dev
cd /chemin/vers/nodebb
npm install /chemin/vers/nodebb-plugin-feed-publisher
```

Puis, dans tous les cas : ACP > **Extensions > Plugins**, activer **Feed Publisher**, et dans le dossier de NodeBB :

```bash
./nodebb build
./nodebb restart
```

La page du plugin est dans **Plugins > Feed Publisher**.

## Premiers pas

1. **Un compte pour publier.** Créez un compte ordinaire sur le forum (« Actualités », par exemple), jamais un administrateur. Dans l'onglet **Paramètres**, carte **Comptes de publication (bots)**, ajoutez-le : le premier devient le bot par défaut.
2. **Un flux.** Onglet **Flux** > **Ajouter un flux** : un nom, l'adresse du flux (ou celle du site, le bouton **Tester** trouve ses flux), une catégorie. **Tester** montre ce qui serait lu, sans rien enregistrer.
3. **La file.** Onglet **File d'attente** : **Aperçu** montre le message exact, **Publier** le poste, **Planifier** le poste plus tard, **Ignorer** l'écarte.
4. **Des essais sans risque.** Tableau de bord > **Activer le mode test** : tout est vérifié, rien n'est publié.

Un bot récent ou sans réputation peut voir ses sujets partir dans la file de modération du forum si elle est active. La carte des bots (onglet **Paramètres**) le signale avant de publier : ajoutez un groupe du bot aux « groupes exemptés de la file de modération » dans les réglages du forum, ou faites accepter ses premiers sujets par un modérateur.

## Mise à jour

Installez la nouvelle version de la même façon, puis `./nodebb build` et `./nodebb restart`. Depuis GitHub, faites d'abord `git pull` puis `npm install --omit=dev` dans le dossier du plugin : ses dépendances peuvent changer. Les réglages, les flux et les articles sont conservés.

## Fonctions

### Flux

- Ajout, modification, duplication, ordre par glisser-déposer, import et export OPML, test à blanc.
- Vous choisissez un nombre de jours, le plugin trouve les articles : un flux WordPress ne donne que les derniers, ses pages précédentes sont donc lues aussi (flux manuels, avec des limites).
- Santé de chaque flux (« Il y a 3 min », « Dans 27 min ») et compteurs : reçus, publiés, ignorés, purgés. Un flux qui échoue trop souvent est désactivé, et les administrateurs et Gestionnaires sont prévenus.
- Par flux : catégorie, bot, tags, modèle, image, fréquence, âge et nombre d'articles, mode manuel ou automatique.
- « Revoir les articles retirés » fait revenir les articles qui n'ont plus de fiche et que le flux contient encore.

### File d'attente

- Onglets par état : nouveaux, de côté, planifiés, en modération, publiés, en échec, ignorés. Recherche, filtres par flux, catégorie et dates ; dans « Planifiés », filtre entre le goutte-à-goutte et les articles planifiés à la main.
- Sur chaque carte : destination, catégorie, bot, tags. Aperçu exact, publication, planification, mise de côté, actions en masse, rattrapage sur une période, raccourcis clavier (touche H).
- Les onglets, les états et les actions restent à l'écran quand on descend dans la liste ; un bouton fait revenir les filtres.
- **Éditer** ouvre le titre et le texte Markdown dans l'ACP, avec des boutons de mise en forme (gras, lien, liste, tableau...) et Ctrl + B, I et K ; « Revenir au modèle » annule les changements.
- **Mon compte** ouvre le composer du forum, déjà rempli, pour publier avec votre propre compte.
- Une seule décision par article, même avec plusieurs personnes ou plusieurs process.
- Filet anti-doublon (réglage) : un sujet du forum avec le même lien ou le même titre est signalé avant de publier ; en automatique, l'article attend dans « En échec ».

### Texte des articles

- Par flux : article complet (texte du flux, ou page de l'article si elle est nettement plus longue), texte du flux seulement, ou extrait. **Republier un article entier demande en principe l'accord de son auteur.**
- Un article plus long qu'un message est publié en plusieurs messages numérotés, jamais coupé en silence. La carte l'annonce avant de publier.
- Une vidéo YouTube, Vimeo ou Dailymotion devient son adresse, seule sur sa ligne : votre forum affiche un lecteur si l'un de ses plugins le fait (Link Preview de NodeBB, par exemple), sinon un lien. Les autres vidéos et les sons deviennent de simples liens. Les tableaux restent des tableaux, et une légende est sur la ligne sous son image.
- Ce qui n'est pas l'article est retiré : encadré de l'auteur, bouton « sources préférées » de Google, paramètres de suivi des liens. « Éléments à retirer », dans le flux, fait de même pour ce qui est propre à un site.
- La ligne de source des modèles fournis donne aussi les sources citées à la fin de l'article. Pour un flux qui relaie d'autres sites, elle nomme le vrai site, puis « via » le flux.

### Nouveau sujet ou sujet existant

- Un article peut devenir une réponse du bot dans un sujet existant : toujours le même pour un flux, ou choisi sur la carte.
- Trop long pour un message : le plugin demande, publie l'extrait, ou plusieurs réponses, selon le réglage.
- Sujet verrouillé, supprimé ou fermé au bot : l'article passe en échec, il n'est jamais publié ailleurs.
- Comme toujours dans NodeBB, chaque réponse notifie les membres qui suivent le sujet.

### Images

- Trois modes, par flux ou par défaut : aucune, distante vérifiée, hébergée sur le forum.
- La vérification contrôle le type réel, le poids, les dimensions et la protection contre l'affichage depuis un autre site. Sans personne pour choisir, un réglage décide : sans image, image de secours du flux, hébergement ou échec.
- Une image hébergée est convertie en WebP, sans ses données EXIF. Elle disparaît quand son message est purgé, sauf si un autre message l'utilise.
- De la place est toujours gardée sur le disque pour le serveur : 10 %, entre 10 et 50 Go, moins sur un petit disque et jamais moins de 5 Go. En dessous, l'hébergement s'arrête, les administrateurs sont prévenus, et il reprend tout seul.

### Modèles

- Modèles fournis en français et en anglais, pour un sujet et pour une réponse ; modèles personnalisés avec aperçu en direct.
- Variables en français ou en anglais : `{titre}`, `{lien}`, `{source}`, `{domaine}`, `{texte}`, `{contenu}`, `{extrait}`, `{image}`, `{date}`, `{auteur}`, `{tags}`, `{bloc_source}`, `{libelle_source}`, `{sources_origine}`, `{site}`, `{relais}`. Conditions : `{si image}...{fin}`.

### Publication

- Un sujet du plugin passe par les mêmes contrôles qu'un sujet posté à la main : droits, tags, file de modération, notifications, fédération.
- Goutte-à-goutte : plusieurs articles publiés l'un après l'autre, à partir de maintenant ou d'une date choisie. Si l'intervalle change, le plugin montre les nouvelles dates et demande avant de les appliquer.
- Plafond par heure, plafond par jour et par personne.
- Avec le plugin Question and Answer, une news n'est jamais marquée comme une question.

### Sauvegarde et restauration

- Export des réglages, flux, modèles et bots dans un fichier JSON ; import avec aperçu, partie par partie, sans jamais rien supprimer.
- **Gardez ce fichier pour vous** : l'adresse d'un flux privé peut contenir une clé d'accès.

## Accès

Les administrateurs ont tous les droits. L'onglet **Accès** donne un niveau à un groupe :

| Niveau | Peut |
| --- | --- |
| Publieur | trier la file, publier, planifier, éditer, lire le journal |
| Gestionnaire | en plus : flux, modèles, réglages, pause, sauvegarde, et les bots déjà ajoutés |
| Administrateur | en plus : ajout d'un bot, accès et « Tout effacer » |

Ce sont de vrais privilèges NodeBB, visibles aussi dans ACP > Gérer > Privilèges. Toute personne qui a un niveau trouve le lien **Feed Publisher** dans le menu de son avatar, sur le forum (thèmes Harmony et Persona). Avec un thème dont le menu est très différent, l'adresse directe reste `https://votre-forum/admin/plugins/feed-publisher`.

Seul un administrateur ajoute un bot, même par l'import d'une configuration : le plugin publie ensuite sous le nom de ce compte. Demandez son accord à un membre avant de vous servir de son compte.

## Sécurité

- **Adresses internes refusées**, aussi après résolution DNS et après chaque redirection : le plugin ne peut pas servir à lire votre réseau.
- **Contenu du web nettoyé** par une liste blanche, converti en Markdown, puis nettoyé encore une fois par NodeBB.
- **Pages et flux piégés** lus dans un fil séparé, avec des limites de taille, de temps, d'imbrication et de mémoire : ils ne bloquent pas le forum.
- **Droits revérifiés par le serveur** à chaque action. Une publication planifiée utilise les droits de la dernière personne qui l'a modifiée.
- Un petit script est chargé sur les pages du forum. Il montre le lien du menu de l'avatar aux seules personnes que le serveur lui indique (ce lien ne donne aucun droit), et sert au bouton « Mon compte » : là, il ne fait rien sans un jeton valide dans l'adresse, et l'en retire aussitôt.

Une faille à signaler ? Ne créez pas de ticket public : utilisez « Report a vulnerability » dans l'onglet Security du dépôt GitHub.

## Ce qui est écrit en base

Uniquement :

| Clé | Contenu | Quand |
| --- | --- | --- |
| `feed-publisher:schema` | version du format des données | première installation |
| `feed-publisher:state` | pause, mode test | premier changement |
| `feed-publisher:audit` | journal (plafonné) | première action journalisée |
| `feed-publisher:counters` | compteurs du journal et des flux | première action journalisée, premier flux |
| `feed-publisher:feeds`, `feed-publisher:feeds:due` | liste et calendrier des flux | ajout d'un flux |
| `feed-publisher:feed:{fid}`, `feed-publisher:stats:{fid}` | réglages, état et statistiques d'un flux | ajout, récupération |
| `feed-publisher:item:{iid}` et `feed-publisher:items:*` | fiche d'un article décidé et ses index (fiche légère pour un article ignoré) | mise de côté, planification, publication, ignorer |
| `feed-publisher:content:{iid}` | texte complet d'un article décidé, titre et texte écrits dans l'éditeur ; effacé une fois le sujet publié | décision (mise de côté, planification, publication) |
| `feed-publisher:seen:{fid}` | empreintes des articles décidés | toute décision |
| `feed-publisher:topics`, `feed-publisher:replies` | sujets et réponses créés, reliés à leur article | publication |
| `feed-publisher:uploads` | images hébergées (fichier, taille, sujet) | hébergement d'une image |
| `feed-publisher:bots`, `feed-publisher:templates`, `feed-publisher:template:{tplid}` | bots et modèles | ajout |
| `feed-publisher:daily:*`, `feed-publisher:compose:*`, `feed-publisher:compose-draft:*`, `feed-publisher:lock:*`, `feed-publisher:claim:*` | compteurs du jour, composer en cours, brouillon à usage unique, verrous, réservations d'articles (expirent seuls, 10 minutes pour les réservations) | publication, Publier avec mon compte |
| `settings:feed-publisher` | réglages modifiés (hors valeurs par défaut) | premier enregistrement |
| `cid:0:privileges:...:admin:feed-publisher-*` | groupes de privilèges NodeBB | première attribution d'accès |

## Désinstallation propre

NodeBB ne charge plus un plugin désactivé : le nettoyage se fait donc **avant**.

1. ACP > Plugins > Feed Publisher > Paramètres > **Zone de danger** > **Tout effacer** (saisir `nodebb-plugin-feed-publisher` pour confirmer). Le résultat affiche le nombre de clés restantes, qui doit être 0.
2. Désactiver le plugin.
3. Le désinstaller.

Si le plugin a été désinstallé sans « Tout effacer », retirer d'abord les accès dans ACP > Gérer > Privilèges, puis dans le shell MongoDB :

```js
db.objects.deleteMany({ _key: { $regex: '^feed-publisher:' } })
db.objects.deleteMany({ _key: { $in: ['settings:feed-publisher', 'settings:feed-publisher:sorted-lists'] } })
```

Réinstaller ensuite repart de zéro. Réinstaller sans avoir effacé retrouve les données précédentes.

## npm audit

`npm audit` signale 3 alertes hautes : `domutils`, par `htmlparser2`, par `linkedom`. Le plugin n'est pas concerné : `linkedom` n'utilise que l'analyseur de `htmlparser2`, jamais les fonctions de `domutils` citées par les alertes, et tout ce qu'il lit passe par le fil séparé et ses limites. La branche utilisée par `linkedom` n'a pas de correctif ; les alertes partiront avec une nouvelle version de `linkedom`. Ne pas lancer `npm audit fix --force` : la commande installe une version inutilisable de `linkedom`.

## Développement

```bash
npm install
npm run lint     # ESLint, configuration de NodeBB
npm test         # tests automatiques et contrôle de l'absence de tiret quadratin
```

Chaque fichier commence par un en-tête en français ; les commentaires du code sont en anglais. Tout ce qui touche au cœur de NodeBB passe par `lib/nodebb.js`. Voir [docs/ARCHITECTURE.fr.md](docs/ARCHITECTURE.fr.md) et [docs/UPGRADING.fr.md](docs/UPGRADING.fr.md).

## Licence

MIT, [DroidBV8](https://github.com/DroidBV8/nodebb-plugin-feed-publisher/commits?author=DroidBV8) / HDR-ONE.
