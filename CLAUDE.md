# FuelTrajetMap / FuelMap — mémoire du projet pour Claude Code

Réponds et commente **en français**. Denis (pseudo Soaresden) développe seul ; il teste dans sa vraie voiture et renvoie
le journal de diagnostic (zip). Il n'est pas développeur Android de métier : explique les choix, pas de jargon gratuit.

## Ce que c'est

Carte des prix carburants (France + ES/PT/AD/IT) + optimiseur d'arrêts sur un trajet + appli Android (Capacitor) avec un
écran **Android Auto** maison. PWA statique servie par GitHub Pages (`https://soaresden.github.io/FuelTrajetMap/`),
données reconstruites toutes les 3 h par la GitHub Action (`tools/build-data.mjs` → `data/`). Aucun serveur à nous.

```
index.html, css/app.css, sw.js         page unique + service worker (cache « fuelmap-vNN », à incrémenter à chaque livraison)
js/config.js                           { dataBase, version }  ← version affichée (affichée en haut à droite sur le téléphone, en tête de colonne dans la voiture) = versionName Android
js/app.js                              cœur : carte Leaflet, données, trajet, proximité, alertes, thèmes, API interne window.__fuelmapAPI
js/car.js                              écran Android Auto (?aa=1) : rail + panneau, Stations / Trajet / Pénurie, guidage
js/fillup.js                           carnet de pleins (question au démarrage près d'une station, pavé, km, stats)
js/diag.js                             journal côté page (FM.log), export du zip de diagnostic
js/sources.js, js/optimizer.js         chargement/normalisation des données ; algorithme d'arrêts (testé : tests/optimizer.test.js)
js/safety.js                           zones de radar sur la carte = portions de route (data/radar-zones.json, 1.8.9) ; plus de limitation de vitesse
js/themes.js, js/update.js             14 thèmes (7 clairs, 7 sombres ; anciens noms → FUELMAP_THEME_ALIASES) + 2 « Perso » construits
                                       dans app.js (buildCustom) ; mise à jour obligatoire
js/cursors.js                          icônes du curseur de guidage (SVG maison vus de dessus, `car.icon`)
js/paints.js                           teintes constructeur approchées (couleur du curseur de la voiture)
tools/build-data.mjs                   génère data/<pays>.json, brands, hist, fr-habits.json (habitudes de mise à jour)
apk/                                   projet Capacitor ; apk/android = projet Gradle (Java) ; apk/dhu = écran de voiture virtuel
apk/android/app/src/main/java/fr/soaresden/fuelmap/
  MainActivity.java                    Capacitor + mise à jour in-app Play + plugins (FuelAlert, Diag)
  auto/FuelCarAppService.java          session Android Auto (catégorie NAVIGATION), permission localisation, NavigationManager
  auto/MapScreen.java                  MapWithContentTemplate (catégorie POI) : panneau de l'hôte (Naviguer, Mon trajet, Stations, Pénurie) + ma position ; sendPlan → appli GPS
  auto/NoteScreen.java                 bloc-notes : écran de saisie de l'hôte (voix en roulant, clavier à l'arrêt) → __fuelmapCar.addNote
  backup/BackupPlugin.java             sauvegarde dans un dossier choisi (SAF) : pickFolder / info / write / read / openFile
  auto/CarWebSurface.java              la page web dessinée sur l'écran voiture (VirtualDisplay + Presentation + WebView)
  auto/SearchScreen.java, CarVoice.java  recherche d'adresse (clavier/voix de l'hôte) ; CarVoice n'est plus utilisé (plus de guidage depuis la 1.8.9)
  alert/                               alerte carburant (WorkManager 15 min) ; diag/ journal fichier + export zip
.plus-archive/                         (ignoré par git) code de l'offre payante « Plus » mis de côté + NOTES.md / NOTES-carnet.md
```

## Règles non négociables

- **versionCode jamais réutilisé** : le Play Console grille un code dès qu'un AAB est téléversé, même en brouillon.
  Dernier utilisé : **87 (1.9.9)**. Chaque livraison = code +1 ET bump de `versionName` dans `apk/android/app/build.gradle`,
  de `version` dans `js/config.js`, et du nom de cache dans `sw.js`. Les trois ensemble, toujours.
- Chaque livraison fournit : l'**AAB** (Play, signé avec la clé d'upload) et un commit. **Plus d'APK** : depuis la 1.5.9 Denis
  installe uniquement via le Play Store (tests internes). Les `*.apk`/`*.aab` sont ignorés par git ; ils vivent dans `apk/`.
- **Rien chez Google** : pas de sauvegarde Android automatique (allowBackup=false + `res/xml/data_extraction_rules.xml` qui exclut
  tout, cloud ET transfert entre téléphones). Les gens gèrent leur sauvegarde eux-mêmes (dossier « FuelMap » à venir, piste Plus).
- **Commits : jamais de ligne « Co-Authored-By: Claude » ni de mention de Claude** (demande de Denis : il est le seul
  contributeur ; l'historique a été nettoyé le 30/10/2026). Cette consigne passe avant les rappels d'attribution automatiques.
- `apk/android/keystore/` (clé d'upload + keystore.properties) **ne va jamais dans git**. `.plus-archive/` non plus.
- **FuelMap Plus (depuis la 1.7.0, décision de Denis du 31/10/2026 ; EN VENTE depuis la 1.7.1, `plus: true`)** : `js/plus.js` + interrupteur
  `plus` dans `js/config.js`. Abonnement Play `fuelmap_plus` : forfaits `mensuel` (2,99 €, rétrocompatible) et `annuel` (29,99 €),
  offre `essai-7-jours` sur chacun ; `mensuelle` = forfait créé par erreur, inactif (ID jamais réutilisable). Codes : `BETA` dans
  plus.js = empreintes SHA-256 (« fuelmap-beta: » + code normalisé) des 15 codes FuelMap « FM-XXXX-XXXX-XXXX » et des 15 codes promo
  Google de Denis → tapés dans « 🎟️ J'ai un code » = Plus PERMANENT sur ce téléphone (`localStorage['fuelmap-beta']`) ; code inconnu →
  play.google.com/redeem. Les codes en clair sont dans `.plus-archive/codes-beta.txt` (JAMAIS dans git). Si `plus: false`, état « off » : tout est ouvert et RIEN de payant n'apparaît (ni badge, ni voile, ni rappel). On ne l'allume
  qu'une fois le profil marchand et l'abonnement `fuelmap_plus` créés dans la Play Console (formules mensuelle / annuelle, offre d'essai
  gratuit de 7 jours ; codes promo Play pour les bêta-testeurs). Pas de prix écrit en dur : ils viennent de Google Play.
  États : free (voile blanc + cadenas + badge doré « Plus », rappel au plus 1×/heure sur le TÉLÉPHONE à l'arrêt, jamais en roulant
  ni dans la voiture), trial (7 premiers jours d'abonnement, badge « Trial »), plus. Payant = écran Android Auto (5 s d'aperçu puis
  panneau plein écran « Fonctionnalité Plus » + « Acheter Plus » → notification sur le téléphone, PlusNotify.java → écran
  d'abonnement), 12 curseurs (gratuits : flèche, citadine, scooter), analyse du carnet (km, conso réelle, €/100 km). Gratuit : carte,
  trajet optimisé, Proximité, mode voiture du téléphone, carnet, notes, alerte, dossier de sauvegarde, thèmes.
  Mode test : 5 touchers sur la version (téléphone) → Gratuit / Trial / Plus / normal (`localStorage['fuelmap-plustest']`).
  L'état passe à l'écran voiture par `localStorage['fuelmap-plus']` et à Android par les Preferences « license ».
  Détails et idées (thèmes perso) : `.plus-archive/NOTES.md`.
- **FuelMap n'est PAS une appli de guidage (décision de Denis du 3/12/2026, 1.8.9)** : « il ne faut pas concurrencer Maps et Waze ».
  C'est un répertoire de stations (POI) qui sert à ANTICIPER un long trajet : où s'arrêter, combien mettre, de façon optimisée.
  Ensuite, l'appli GPS guide : bouton « 🧭 Naviguer avec la dernière appli GPS lancée » (voiture : `AndroidAuto.navPlan` →
  ACTION_NAVIGATE SANS appli précise, l'hôte prend la dernière lancée ; téléphone : lien geo:, et « Tout le trajet dans Google Maps »).
  Ne jamais réintroduire de guidage FuelMap (voix, manœuvres, compteur, bandeau d'arrêt…). Seule exception, demandée par Denis le 13/12 :
  la carte de la voiture TOURNE dans le sens de la route (1.9.6) ; c'est un simple affichage.
- README : exemples avec des lieux et un véhicule fictifs (« Ma 208 », Tours → Nantes), jamais les données perso de Denis.
- Heures publiées par l'État = heure de Paris, mais l'API ODS leur colle « +00:00 » à tort : on parse en local (`localMs`,
  `Europe/Paris` côté Java). Ne pas « corriger » ça.

## Construire / tester

- PC : `apk\construire-apk.bat` (Node + SDK Android 36 + JDK 21) → AAB seul (`gradlew.bat bundleRelease` ; le signing release
  s'active si `keystore/keystore.properties` existe). Sur le PC de Denis : SDK dans `D:\Android\sdk` (pas de local.properties, le .bat pose
  ANDROID_HOME) ; seul un JDK 17 est installé dans le PATH, or Capacitor 7 exige le **JDK 21** (le .bat prend `D:\Android\jdk-21` s'il existe).
- Tests d'écran dans le navigateur intégré : `.claude/launch.json` (« fuelmap », http-server sur le port 8137), page
  `index.html?car=1&aa=1` en 1193×480, puis dans la console : `__fuelmap.carStable(26,26,13,26); __fuelmap.carInsets(95,26,13,26);
  __fuelmap.fix={lat:47.394,lon:0.685,speed:0}; document.dispatchEvent(new CustomEvent('fuelmap:fix'))`. Les captures du panneau
  ont parfois une image de retard : vérifier l'état avec `__fuelmapCar.state()`.
- À la main : copier `index.html sw.js js css icons vendor manifest.webmanifest privacy.html version-min.json` dans `apk/www/`,
  `npx cap sync android`, puis Gradle. Le dossier `apk/www/` est ignoré par git.
- Données locales pour tester : `node tools/build-data.mjs` (cibles : fr es pt ad it brands hist).
- Test unitaire : `node tests/optimizer.test.js`.
- **Tests d'écran automatiques** (à lancer avant chaque livraison, sur le PC de Denis) : `cd tests && npm install` une fois, puis
  `node tests/ecrans.test.mjs`. Microsoft Edge installé (playwright-core, sans navigateur téléchargé), serveur local intégré ; voiture
  1193×480 / 850×480 / 780×715 (écran partagé) + téléphone 375×812 ; vérifie chevauchements, sorties d'écran, zone des boutons de l'hôte ;
  captures dans tests/captures/. Claude ne peut pas le lancer lui-même (Edge refusé dans son bac à sable) : il refait les mêmes contrôles
  dans le navigateur intégré.
- Workflow GitHub (`.github/workflows/pages.yml`) : toujours vérifier qu'il reste du YAML valide après modification
  (`python -c "import yaml; yaml.safe_load(open('.github/workflows/pages.yml', encoding='utf-8'))"`). Une ligne `run:` contenant « : »
  doit passer en bloc `run: |`, sinon tout le workflow meurt en 0 s (publication ET mise à jour des prix) — arrivé en 1.6.2.
- Pour Claude : écrire les scripts de modification dans un fichier (Write) plutôt qu'en heredoc bash — le shell mange les `\'`. Les tests d'écran se faisaient avec Playwright contre `index.html?car=1&aa=1`
  en 1193×480 (taille de l'écran de la voiture de Denis), insets hôte : visible Rect(26,95-1167,467), stable Rect(26,26-1167,467).
- Écran voiture virtuel : `apk\dhu\lancer-dhu-ma-voiture.bat` (1193×480) ou `lancer-dhu.bat` (1280×720). Téléphone en USB,
  débogage USB, Android Auto → paramètres développeur → « Démarrer le serveur de l'unité principale » (à refaire à chaque fois),
  « Sources inconnues » coché pour voir un APK installé à la main.
- Journal : sur le téléphone Véhicules → « Envoyer le journal de diagnostic » → zip (le bouton 🐞 de la voiture, qui posait un
  `MARQUEUR`, a été retiré en 1.6.0 à la demande de Denis ; `__fuelmapCar.dump()` reste appelable) (journal.txt = notre fichier tournant, logcat.txt, etat-appli.json, appareil.txt). C'est la source de vérité
  pour tout ce qui se passe dans la voiture ; lire `journal.txt` en filtrant `icons/brands` (bruit) et chercher `MARQUEUR`.

## Android Auto : ce qu'on a appris (ne pas refaire les mêmes erreurs)

- Catégorie **NAVIGATION** + `NavigationTemplate` : seul moyen d'avoir la carte plein écran sans la « vignette » de l'hôte.
  Conséquence : `startCarApp(ACTION_NAVIGATE)` nous est **renvoyé à nous-mêmes** (on est l'appli de nav courante), et lancer
  Google Maps sur le téléphone est soit refusé (BAL / display de la voiture), soit invisible dans la voiture. D'où le guidage
  maison : itinéraire OSRM avec `steps=true`, fiche de manœuvre et ETA fournis à l'hôte via `RoutingInfo`/`TravelEstimate`/
  `NavigationManager.updateTrip`, voix via `CarVoice` (TTS, canal guidage). Le bouton 📱 Maps reste en option.
- La page est dessinée dans un `VirtualDisplay` (flags PRESENTATION | OWN_CONTENT_ONLY, résolution exacte de la surface) +
  `Presentation` + `WebView`. Quand l'hôte retire la surface, **ne jamais déplacer la WebView** : on fait `display.setSurface(null)`
  puis `setSurface(nouvelle)` au retour. Déplacer la vue → petit carré en haut à gauche, reste noir. Fenêtre : fond sombre,
  `FLAG_HARDWARE_ACCELERATED`.
- Les gestes de l'hôte (`onScroll/onFling/onScale`) n'ont **pas de position** → tout passe par JS (`__fuelmapCar.scroll/fling/zoom`) :
  panneau ouvert = la liste défile, replié = la carte bouge ; jamais de faux MotionEvent pour un glisser (ça « clique au travers »).
  `onScale` envoie des facteurs minuscules : on les cumule jusqu'à un cran de zoom. Les taps restent des `onClick(x,y)` rejoués.
- Déplacement de carte fluide : `map._rawPanBy` + `fire('move')` groupés par rAF, un seul `moveend` 120 ms après la fin du geste
  (le canvas des pastilles se redessine sur `moveend`, c'est lui qui coûte).
- L'hôte cache ses boutons du haut après ~5 s et les ré-affiche au toucher : la zone **visible** change ; la colonne de gauche se
  cale sur la zone **stable** (`onStableAreaChanged` → `--stable-*`) et ne doit pas bouger. Seule la carte suit `--safe-*`.
- Contraintes du strip NAVIGATION : 4 actions max, 1 primaire (fond coloré uniquement sur FLAG_PRIMARY, sinon crash « erreur inattendue »).
- Permission localisation : après une (ré)installation elle est à zéro → la page n'a pas de GPS et tout paraît cassé. La session
  demande via `CarContext.requestPermissions` (invite sur le téléphone) ; le téléphone demande aussi à l'ouverture.
- `@JavascriptInterface` : le pont page→Android a déjà « perdu » des appels (cible Y aller périmée). Pour ce qui compte, Android
  **interroge la page** au moment voulu (`surface.eval(...)`) plutôt que de mémoriser.
- Les listes de l'hôte sont limitées (~6 lignes) : c'est pourquoi les listes sont dans la page, pas dans des templates.
- Pincer : on reproduit le pincer tactile de Leaflet (`map._move(c, z, {pinch:true})` image par image, puis `_resetView` calé au
  quart de niveau, `zoomSnap = 0.25` en voiture). Le canvas des stations suit via l'événement `zoom` (StationLayer._onZoom).
- L'hôte montre / cache ses boutons toutes les ~5 s → `carInsets` est rappelé : il ne doit **pas** recadrer le trajet en voiture
  (la carte sautait sous le doigt).
- La zone stable est un rectangle : les boutons de l'hôte en haut à DROITE lui font retirer toute la bande du haut. La colonne, les
  bulles et la carte flottante utilisent donc `--ctop` (petite marge) et non `--stable-t`, sinon un grand vide au-dessus d'elles.
- Pendant le guidage, l'hôte pose ses cartes (manœuvre, temps restant) à GAUCHE et la zone stable commence à leur droite
  (`--stable-l` ≈ 430 px) : la colonne se retrouvait au milieu de l'écran. En guidage (`html.carnav`) la colonne est masquée, la carte
  couvre tout l'écran, la flèche est centrée dans la partie libre ; `carStable`/`carInsets` émettent `fuelmap:insets` pour recalculer.
- La page peut naître avant que l'écran virtuel ait sa taille : un `ResizeObserver` sur la carte appelle `invalidateSize`, et
  `drawHeat` ignore une carte de taille nulle (sinon exception qui bloquait tout app.js).

## Écran voiture (js/car.js) — comportement attendu (refait en 1.5.9, façon Waze / Google Maps)

> **1.8.9 : TOUT LE GUIDAGE FuelMap A ÉTÉ RETIRÉ** (voir les règles). Les notes ci-dessous sur le guidage (étape « Guidage », voix et
> son réglage, vue 2D / 3D, N / Cap, flèche tournée `crot` / `carnav`, vue d'ensemble, voies, météo, bandeau `#carNext`, compteur
> `#carSpeed`, bandeau de zone `#carZone`, position estimée en tunnel, prix revérifiés à l'approche, « Remplacer l'arrêt »,
> deux boutons Maps / Waze et guidage muet) sont de l'HISTOIRE : ce code n'existe plus. Ce qui reste et vaut toujours : colonne,
> bulles, étapes, Stations / Trajet / Pénurie / Notes / Ma voiture / Thème, favorites, commune, verrou « yeux sur la route »,
> reprise de l'écran, gestes de l'hôte, panneau de l'hôte (lignes fixes).
> Depuis la 1.8.9 : parcours Stations = Carte › Liste › Station ; Trajet = Destination › Réservoir › Arrêts (+ étape « map » sans
> bulle = le trajet sur la carte, bouton du bas « 🧭 Nantes · 1 arrêt › » pour revenir) ; Pénurie = Autour de moi › Station.
> Une étape ouverte prend TOUTE la place libre (Denis : « pas tout riquiqui ») : `#carPane` de la colonne au bord droit, du haut en
> bas, textes plus grands, listes en grille (colonnes de 380 px × taille des textes), fiche station et historique côte à côte.
> Ma position = le curseur choisi (`drawMe`, Ma voiture › « Position » ; flèche / citadine / scooter gratuits, le reste Plus), tourné
> dans le sens de la marche, carte nord en haut (tournée depuis la 1.9.6) ; « ma position » de l'hôte = centrer + suivre (`track`), un glisser le décroche.

Denis veut un écran **épuré** : la carte d'abord, le reste **par étapes**. Colonne fine (60 px) à gauche : en tête l'icône de l'appli,
« FuelMap » et la version (pour savoir qu'on est dans l'appli), puis icônes seules ⛽ Stations, 🧭 Trajet, 🚨 Pénurie, 🚗 Ma voiture, 🎨 Thème, et
zoom ＋/− en bas (secours si le pincer n'arrive pas). En guidage : colonne compacte collée à gauche (voir 1.6.7). Carte au repos : **favorites** (⭐ du téléphone)
en bas à droite (`#carFavs`, 4 max, prix + heure de mise à jour, toucher = fiche station). Chaque mode est un parcours
(`FLOWS`) dont les étapes s'affichent en **bulles** en haut (`#carSteps`, ✓ = étape faite, touchable pour revenir) ; le contenu de
l'étape est une **carte flottante** à gauche (`#carPane`, 330 px, hauteur selon le contenu).
- ⛽ Stations : Carte › Liste › Station › Guidage. Étape Carte = rien d'ouvert, prix écrits sur la carte (pastilles plus grosses
  en voiture), bouton bas « 📋 N stations · dès x,xxx › » (`#carChip`) pour ouvrir la liste. Toucher une pastille = étape Station.
- 🧭 Trajet : Destination (🔍 hôte, 📅 agenda, favoris, dernier trajet) › Réservoir › Arrêts › Guidage. **Le niveau du réservoir est toujours demandé avant le calcul.**
  Dernier trajet du téléphone (< 3 h) repris d'office à l'étape Réservoir.
- 🚨 Pénurie : Autour de moi › Station › Guidage (note fraîcheur-distance-prix, pushs automatiques type Total 00:01 pénalisés).
- 🚗 Ma voiture (SP98 : `car.prefer98` 0 / 0,02 / 0,05 € — si le SP98 coûte à peine plus que le compatible le moins cher, `pick` le choisit,
  donc carte, listes et optimiseur) : tout au toucher (pas de clavier) — véhicule actif si plusieurs, carburant préféré, consommation (± 0,1) + soit le réservoir, soit (mode « Autonomie », `car.consMode='km'`, pour qui ne connaît pas
  son réservoir) les km faits d'habitude entre deux pleins → carburant utilisable = km × conso / 100, réservoir = utilisable + réserve
  (± 1 L), couleur du curseur : 9 teintes courantes + « perso » = roue chromatique (teinte/intensité sur la roue, clair/foncé sur la barre). Écrit dans la fiche véhicule partagée avec le téléphone (`__fuelmapAPI.updateCar/useCar`).
- Vue du guidage 2D / 3D (`#carView`, en bas à gauche de la partie libre) : 3D = carte inclinée (`--nav-tilt: 32deg`), 2D = à plat ;
  toujours tournée dans le sens de la marche ; choix mémorisé (`localStorage['fuelmap-car3d']`).
- 🎨 Thème : 7 clairs (Jour, GéMap clair, Wéyze clair, Sable, Menthe, Lavande, Contraste) et 7 sombres (Nuit, GéMap sombre, Wéyze sombre,
  Ardoise, Océan, Ambre, Nuit noire), sur deux colonnes, appliqués tout de suite (`__fuelmapAPI.setTheme`). « GéMap » / « Wéyze » : inspirés de Google Maps / Waze, jamais leur vrai nom (marques).
- Guidage FuelMap **multi-arrêts** : OSRM avec tous les points (arrêts carburant puis destination), instructions de toutes les
  étapes, « Arrêt carburant, X » à chaque arrêt, bandeau bas « Arrêt 1/2 · station · prix · km [⏭ Passer] » (`#carNext`),
  avancement sur l'itinéraire sans retour en arrière, recalcul si > 500 m hors route, arrêt auto 20 s après l'arrivée. Vue derrière
  la flèche inchangée. Plus de bouton 📱 Maps dans la voiture.
- « Les yeux sur la route » : en roulant (> 8 km/h), plus de 6 touchers/gestes en 10 s → écran bloqué 3 s avec une barre qui se
  vide (`#carLock`). Test : `__fuelmapCar.lockTest(true)`.
- Bouton bas « 📋 N stations · ▼ min · moy. · ▲ max · 🇫🇷 » avec 🔄 à sa gauche ; favorites à droite.
- Chaque toucher affiche un petit rond (`.ctap`) : on voit que l'écran a réagi.
- Hors mode Trajet, la carte montre toutes les stations (`window.__carShowAll`), pas seulement les candidates du trajet.
- Écran partagé (carte + lecteur de musique) : la page est plus étroite, les bulles passent en version compacte « ‹ 2/4 Réservoir ✕ »
  si elles ne tiennent pas à côté des boutons de l'hôte (≈ 430 px), et ne descendent dessous (`html.csteps-low`) qu'en dernier recours.
- **Reprise** : CarWebSurface recrée la page à chaque changement de taille (obligatoire : une `Presentation` se ferme si son écran
  virtuel change de taille). car.js mémorise donc en continu mode, étape, destination, station choisie et guidage (arrêts restants)
  dans `localStorage['fuelmap-carsession']` ; au démarrage, un écran de moins de 10 min est repris et le guidage relancé sans annonce.
- Étape ouverte pendant un guidage : bulles et carte flottante à droite des cartes de l'hôte (`left: --stable-l`), flèche à leur droite.
- 1.6.7 (retour voiture du 31/10, écran partagé) : colonne en 3 groupes séparés d'un trait — ⛽ 🧭 🚨 · 📝 Notes 🚗 · 🎨 (boutons 42 px,
  tout tient sur 480 px). **En guidage la colonne reste collée à GAUCHE** (marge = `--stable-r`, celle de l'hôte), compacte (36 px, sans
  logo ni zoom) et centrée en hauteur, entre la carte de manœuvre de l'hôte (haut gauche) et sa carte « temps restant » (bas gauche).
  Denis ne veut PAS qu'elle bouge : ni à droite des cartes de l'hôte (elle finissait au milieu en écran partagé), ni au bord droit.
  2D/3D au-dessus du bandeau d'arrêt ; bandeau en deux morceaux (`.nxa` nom coupé « … », `.nxb` prix + km + Passer toujours visibles).
- 📝 Notes : liste (texte masqué en roulant > 8 km/h) + « 🎤 Dicter une note » → `AndroidAuto.note()` → NoteScreen de l'hôte.
- Lieux : `state.places[].kind` = 'home' | 'work' (un seul de chaque) ou absent (autre lieu). Téléphone : Véhicules › 📍 Mes lieux
  (saisie avec suggestions, `wireSuggest('pl', savePlace)`) ; puces 🏠 / 💼 / ★ dans Trajet. Voiture : Destination = 🏠 Maison / 💼 Travail
  côte à côte en tête, puis 🔍, agenda, ⭐ lieux ; « ⭐ Garder ce lieu » à l'étape Réservoir.
- 1.6.9 : curseur du guidage au choix (`car.icon`, js/cursors.js) : Flèche (défaut), Citadine, Break, 4x4, Cabriolet, Décapotable
  (roadster type MX-5, sans logo), Formule 1, Moto de course, Scooter, Quad, Camion, Fusée, Paquebot, Souris, Géocoucou — SVG vus de
  dessus, avant en haut (la carte tourne, le curseur reste droit), carrosserie `--car`. Pas de personnages de dessins animés
  (Speedy / Bip Bip = marques Warner) : souris et géocoucou génériques. Choix : voiture Ma voiture › « Curseur du guidage » (étape
  « Curseur ») ; téléphone : fiche véhicule. La fiche véhicule du téléphone FUSIONNE avec l'existant (sinon elle effaçait SP98 / autonomie).
- 1.7.2 : thèmes PERSO (Plus) — ✨ Perso clair / 🌟 Perso sombre (`state.custom.light|dark` = fond, panneaux, texte, accent + fond de
  carte normale / douce / grise / sombre ; le reste est déduit), éditeur sur le téléphone (✏️ sur la carte du thème) avec aperçu EN DIRECT
  (`previewKey`), Annuler ou fermer = couleurs d'avant. Sélecteur « Statique | Automatique » (`state.themeAuto` {on, day, night}, gratuit) :
  en automatique, le thème clair touché sert le jour, le sombre la nuit ; bascule au lever / coucher du soleil calculés pour la position
  (ou le centre de la carte), vérifiée toutes les 2 min. Mêmes réglages dans la voiture (écran Thème). `custom` et `themeAuto` sont dans SHARED.
  Sans Plus, un thème perso choisi retombe sur Jour / Nuit.
- 1.7.3 (« la barre au milieu », compris par Denis le 1/11) : la carte « temps restant » de l'hôte (en bas à gauche, posée par
  `setDestinationTravelEstimate`) lui faisait réserver TOUTE la colonne de gauche → tout était poussé vers le milieu. Elle est retirée
  (MapScreen : seulement `setNavigationInfo` ; `updateTrip` garde l'ETA pour le tableau de bord). L'arrivée est écrite par la page dans
  `#carNext` (« 🏁 14:32 »). En guidage la colonne compacte est en bas à gauche (sous la fiche de manœuvre de l'hôte).
  Compteur `#carSpeed` (vitesse GPS + panneau de limitation, rouge si > limite + 2) en bas à droite, en guidage et quand on roule
  (30 s après l'arrêt). Limitation : `js/safety.js` → serveur Valhalla de FOSSGIS `/locate` (CORS ouvert, ~0,1 s), voie dans le sens de
  la marche, gardée tant qu'on reste à < 22 m de sa forme ; rien d'inventé si OSM n'a pas de `maxspeed`. Overpass écarté (trop lent / 502).
  OSRM ne donne PAS `maxspeed` (annotations=maxspeed refusé) ; `annotations=speed` sert à classer ville / route (~80 % de la limite).
  Radars : `node tools/build-data.mjs radars` → data/radars.json depuis radars.securite-routiere.gouv.fr/radars/all?_format=json
  (3 664). **Jamais l'emplacement exact d'un radar** (interdit en France depuis 2012) : « zones de danger » de 300 m (ville, feux,
  urbains, route ≤ 50), 2 km (route), 4 km (autoroute : ref « A n » ou ≥ 95 km/h OSRM), le radar placé entre 50 et 90 % de la zone
  (fraction fixe par radar). Guidage : zones peintes rouge plein + bleu pointillé (`FuelSafety.paint`), bandeau `#carZone` 800 m avant,
  voix ~400 m avant. Hors guidage : radar devant soi (±25°, < 80 m de côté), bandeau + voix, sans dessin. Écran partagé
  (`html.cnav-narrow`, partie libre < 520 px) : compteur et zone passent à gauche, au-dessus de 2D / 3D.
- 1.7.4 (demande de Denis) : la zone CLIGNOTE rouge ↔ bleu « comme un gyrophare » (toute la zone change de couleur toutes les 500 ms,
  `lit` + setInterval dans safety.js ; bandeau `@keyframes cgyro`) ; texte et voix « Zone de radar » (plus « zone de danger »).
  Suivi hors guidage : le bouton « ma position » de l'hôte → `trackOn()` : la carte suit la voiture (vue voiture = classe `crot`,
  le grand carré tourné, que le guidage utilise aussi avec `carnav`) ; glisser la carte ou toucher une station → `trackOff()`.
  Orientation `orient` 'cap' (sens de la marche en haut, défaut) / 'nord' (nord en haut, la flèche tourne), boutons N / Cap à côté
  de 2D / 3D (`#carView`), mémorisée dans `localStorage['fuelmap-carorient']`, valable en guidage et en suivi.
- 1.7.5 : LA VRAIE CAUSE de « la barre au milieu » en écran partagé : la colonne du guidage se calait sur `--stable-r` (marge DROITE
  de l'hôte), or avec le lecteur de musique l'hôte réserve ~540 px à droite → colonne à 540 px du bord gauche. Désormais `--edge-l`
  (posé par carStable = min(stable-l, stable-t) borné 8-40 px ≈ 26) pour la colonne et `--navleft`. Ne JAMAIS se servir d'une marge
  d'un côté pour l'autre côté. Colonne du guidage à la taille normale (Denis : « riquiqui »), sans logo ni zoom.
  Bouton « ⭐ Garder ce lieu » : `.csub` n'était stylé que dans `.cfoot` → bouton blanc du navigateur, texte illisible ; `.csub` partout.
  Thème automatique = aussi les TUNNELS (précision de Denis) : `tunnel.on` dans app.js = voie `tunnel` de Valhalla (car.js →
  `__fuelmapAPI.setTunnel`) OU GPS muet > 5 s alors qu'on roulait (> 5 m/s) ; sortie 8 s après ; le thème de nuit est pris pendant ce temps.
  BOGUE 1.7.2 corrigé : `sunTimes` partait de l'heure exacte → après midi UTC, lever du LENDEMAIN → thème de nuit tout l'après-midi.
  Il part maintenant de la date du jour à 0 h UTC.
- 1.7.6 : en guidage la colonne prend TOUTE la hauteur (logo, modes, zoom, comme au repos ; Denis la trouvait « petite »), collée au
  bord gauche (`--edge-l`). Vue voiture (`crot`, guidage ou suivi) : compteur + limitation au-dessus de 2D / 3D, zone de radar au-dessus
  du compteur, à gauche de la partie libre ; `cnav-narrow` supprimé (plus utile).
- 1.7.7 : en guidage, carte déplacée du doigt = la flèche ne reste plus au point fixe (on croyait que la voiture bougeait) : elle est
  posée sur la VRAIE position (`placeArrow` : repère Leaflet invisible `pin`, place lue par getBoundingClientRect, rotation et inclinaison
  comprises ; cachée hors écran), 15 s de liberté (`FREE_MS`) puis retour au suivi. Bouton `[data-ov]` dans `#carView` (guidage) :
  🗺️ = vue d'ensemble (`overview()` : trajet restant dans la partie libre, nord en haut, à plat, jusqu'au recentrage), 🎯 = recentrer
  (carte déplacée ou vue d'ensemble ; même effet que « ma position » de l'hôte). Écran Thème : ligne « couleurs perso sur le téléphone ».
- 1.7.8 : même contenu que la 1.7.7, première release du TEST FERMÉ (Play exige 12 testeurs pendant 14 jours avant la production).
  Testeurs : Google Group `fuelmapandroidfr@googlegroups.com` (rejoindre aussi par e-mail vide à `fuelmapandroidfr+subscribe@googlegroups.com`),
  lien Play https://play.google.com/apps/testing/fr.soaresden.fuelmap. Codes Plus envoyés tout seuls à chaque nouveau membre par un
  Google Apps Script sur le compte de Denis (`.plus-archive/envoi-codes.gs`, feuille (onglet « fuelmap ») importée de `.plus-archive/codes-testeurs.csv`,
  toutes les 5 min). Plus de codes → il faut en générer de nouveaux (empreintes dans `BETA` de plus.js) et une nouvelle version.
- 1.7.9 (premier vrai trajet de Denis en 1.7.7, photos) : BOGUE après 📝 Notes en guidage, 🧭 ramenait à « Réservoir » / « Arrêts » avec
  « Démarrer le guidage » alors que le guidage tournait → `startOf('route')` = 'stops' en guidage, et l'étape Arrêts en guidage montre
  ce qui reste + « 🧭 Retour au guidage » (`data-resume`). Bulles : place calculée jusqu'aux boutons de l'hôte au bord droit de NOTRE
  zone (`--stable-r`, lecteur de musique), ~320 px. Carte flottante ouverte (`html.cpanel`) : vitesse / zone de radar à droite.
  Tracé parcouru effacé (`g.lines` recoupées à chaque position, zones de radar dépassées retirées : `paint` renvoie [{b, l}]).
  Zones peintes SUR le trait (8 px, plus de bande sombre de 14 px) ; longueurs inchangées (300 m / 2 km / 4 km : les « zones de
  danger » officielles, plus court reviendrait à situer le radar). Avancement du trajet ENTIER `g.trip` {t0, done} gardé par les
  recalculs / arrêts / reprises → « 🚩 parti à 13:05 · 67 % » sous la commune + barre au pied de `#carNext` ; 🏁 destination sous la
  commune et sur la carte (`.cdest-marker`). Voies (OSRM `intersections[0].lanes`, `#carLanes`, < 1,5 km). Météo Open-Meteo (gratuit,
  sans clé, CORS) tous les ~25 km à l'heure de passage, trajets > 30 km, relue chaque heure, annonce ~10 km avant (pluie, neige,
  verglas, orage, brouillard). Voix : 🔊 dans `#carView` → `#carVoice` (Complet / Standard / Minimum / Alertes / Muet + volume 20-100 %,
  `localStorage['fuelmap-carvoice']`) ; catégories turn / pre / alert / info / extra (`voiceCat`) ; `AndroidAuto.speakAs(text, cat, vol)`
  → CarVoice : pendant un appel (MODE_IN_CALL / IN_COMMUNICATION) seulement turn / pre, à 40 %. Arrivée : « Vous êtes arrivé. »
  Toucher une pastille en vue tournée : Leaflet visait à côté (il ne défait pas la rotation CSS) → car.js projette les pastilles
  (`A.stationHits()` + DOMMatrix de la carte) et prend la plus proche. Fiche station : « 🔄 Actualiser les prix ». Question du plein :
  carte flottante (plus un panneau pleine hauteur) et retirée à plus de 100 m de la station.
  Trafic / routes fermées : toujours rien (piste Bison Futé DATEX II, chantier à part).
- 1.8.0 (19/11, ESSAI en test interne) : Google Play a refusé la catégorie NAVIGATION (« Catégorie non autorisée » : FuelMap = appli
  carburant ; critères Navigation non tenus : NF-2 rien d'autre que la carte sur la surface, NF-7 essai de conduite, NF-3/4). Passage en
  catégorie POI (« parking, charging, and fuel apps ») : MapWithContentTemplate = NOTRE carte sur la surface (permis aux POI) + un panneau
  de l'hôte ; plus de NavigationManager ni de permission NAVIGATION_TEMPLATES. Le panneau de l'essai propose 4 façons d'envoyer le trajet
  (`navPlan()` de car.js) à Maps / Waze par `startCarApp(ACTION_NAVIGATE, geo:…&intent=navigation|add_a_stop)`, 3 s entre deux envois :
  A station seule, B destination + arrêt station, C station + arrêt destination, D destination seule. Journal : lignes « ESSAI ».
  `assembleDebug` = « FuelMap essai » (`fr.soaresden.fuelmap.essai`, s'installe à côté).
  DHU : n'accepte que 800x480 / 1280x720 / 1920x1080 → config/ma_voiture.ini = 1280x720 − marges 87 × 240 = 1193×480 (surface 1193×400
  avec la barre du bas du DHU). Le panneau de l'hôte prend ~440 px à gauche (zone visible = stable = Rect(440, 92 - 1165, 388)).
- 1.8.1 (essai) : A envoyé et accepté (journal) ; colonne du guidage à `max(--stable-l, --edge-l)` (elle passait sous le panneau de
  l'hôte) ; `hostRouting()` = false (plus de fiche de manœuvre de l'hôte en POI → la page affiche la sienne et son ✕).
- 1.8.2 (essai) : api-adresse.data.gouv.fr FERMÉE (302 vers sorry.data.gouv.fr) → recherche voiture (SearchScreen.java), suggestions
  (app.js GEOCODERS) et commune (car.js) sur la Géoplateforme IGN `data.geopf.fr/geocodage/search|reverse` (même format).
  Décision de Denis (19/11) : HYBRIDE — téléphone = notre guidage + zones de radar gyrophare ; voiture (POI) = FuelMap prépare le trajet
  et les arrêts, Maps / Waze guide ; dans la voiture pas d'animation (SA-1 : zones en couleurs fixes) ni de voix de guidage (DD-1).
- 1.8.3 (essai) : BOGUE « bloqué, impossible de revenir à l'étape 1/4 » : en guidage, `--navleft` valait stable-l + 8 alors que la colonne est
  posée À stable-l (1.8.1) → bulles (‹) et carte flottante sous la colonne. Désormais max(stable-l, edge-l) + rail + 8.
  Panneau de l'hôte (obligatoire en POI) rendu utile : 6 lignes FIXES (🧭 Y aller avec Maps / Waze, 🗺️ Mon trajet, 🔍 Chercher, ⛽ Stations
  autour, 🚨 Pénurie, 🧪 Essai A-D dans un écran poussé). **L'hôte compte comme nouvel écran tout changement de titre / nombre de lignes /
  titre de ligne (5 au plus, puis il ferme l'appli)** : seuls les sous-titres changent (`hostPanel()` de car.js → `AndroidAuto.panel`,
  redessin au plus toutes les 1,5 s). « Y aller » de la page (fiche station, étape Arrêts) → `AndroidAuto.navPlan` → Maps / Waze
  (prochain arrêt, sinon destination ; après le plein, nouveau « Y aller » pour la suite). Captures de l'écran voiture sans le DHU :
  `adb exec-out screencap -p -d <id>` (id de « FuelMapCar » dans `dumpsys SurfaceFlinger --display-id`).
- 1.8.4 (essai) : essai B = Maps prend la destination puis le 2e envoi REMPLACE le trajet (`intent=add_a_stop` n'ajoute pas d'étape).
  Donc idée de Denis : étape Arrêts (voiture) = liste numérotée, chaque ligne envoie SON morceau à Maps : « 1 · Trajet complet »
  (`FULL_TRIP` de car.js, variante E en attendant les essais), « 2 · 1er arrêt », …, « N · 🏁 destination » (`data-send`).
  Essais du panneau 🧪 : E = lien https://www.google.com/maps/dir/?api=1&destination=…&waypoints=…&dir_action=navigate envoyé à l'hôte
  (ACTION_NAVIGATE), F = `google.navigation:q=…&waypoints=a|b`, G = le lien E ouvert sur le TÉLÉPHONE. Waze : aucune étape possible par
  lien. Panneau de l'hôte : 🧭 Y aller (prochain arrêt), 🗺️ Mon trajet (`tripView()` : trajet entier à l'écran), ⛽ Stations autour
  (▼ min · ▲ max de la vue), 🚨 Pénurie, 🧪 Essai ; « Chercher » retiré (déjà dans Trajet › Destination).
  Navigateur : la bande vide de 440 px à gauche (carStable/carInsets 440) SIMULE le panneau de l'hôte ; dans la voiture il la recouvre.
- 1.8.5 : Denis valide la 1.8.4 (« tout marche », Maps prend bien le relais). Colonne / bulles / carte flottante remontées en haut :
  `--ctop` = min(stable-t, 12 px) (l'ancienne formule suivait stable-l = 440 → 92 px) et `HOSTBTN` (car.js) = 120 px de boutons de l'hôte
  en haut à droite (POI : seulement « ma position » ; c'était 430 avec la barre de navigation) pour `cpane-low` et la place des bulles.
  🎨 Thème › « 🔠 Taille des textes » 100 / 115 / 130 / 150 % (`localStorage['fuelmap-carfont']` → `--cfs`) : `zoom` sur le CONTENU de
  #carPane, #carSteps, #carTown, #carFavs, #carNext, #fillSheet (jamais sur ces cadres positionnés), carte flottante élargie d'autant.
  BOGUE depuis la 1.5.9 : `<html data-theme="nuit">` → `closest('[data-theme]')` du clic de la carte flottante attrapait la racine pour
  TOUT toucher non reconnu avant lui (lignes de station des listes : rien ne se passait) → `closest('button[data-theme]')`. Ne jamais
  chercher par `closest('[data-x]')` un attribut que la racine porte (data-theme, data-dark, data-aa, data-plus, data-carui).
- 1.8.6 : (1) Voiture : deux boutons « 🗺️ Google Maps » / « 🚙 Waze » (fiche station ; étape Arrêts : choix en tête des lignes, mémorisé
  `localStorage['fuelmap-carnavapp']`). Chaque envoi lance AUSSI le guidage FuelMap muet (`guide.mute`, gardé par recalculs et reprise) :
  trajet, avancement, zones de radar à jour au retour sur FuelMap. Waze : pas d'étape par lien → « Trajet complet » = 1er arrêt.
  MapScreen vise `com.waze` / `com.google.android.apps.maps`, renvoi sans appli précise si l'hôte refuse. Question posée à Denis :
  clignotement des zones dans la voiture (SA-1, risque de refus) ou couleurs fixes dans la voiture seulement.
  (2) BELGIQUE : aucun prix par station en données ouvertes (Carbu.com / Fuelbay / Fuel Media Service = payant, CGU fermées). Source `be`
  (sources.js) = stations OpenStreetMap (Overpass, 3 serveurs, + communes `place` pour la ville manquante) + PRIX MAXIMUM officiel du jour
  Statbel (CC BY 4.0, vue 9e9cf394…, 95 E10 → e10, 98 E5 → sp98, Diesel B7 → gazole, LPG pompe → gplc). Stations marquées `mx: 1` :
  « ≤ » devant le prix, « max auj. », confiance « prix maximum officiel », fraîcheur du score = 1/5. Station sans détail OSM = gazole + 95 + 98.
  `live: false` → seulement via data/be.json (build-data `be`, ~3 000 stations, Overpass lent : 1 à 3 min). Une entrée de `urls`
  peut être une LISTE d'adresses (serveurs de secours essayés dans l'ordre, `country()` de build-data).
  Petromap (petromap.eu) et Carbu.com ont des prix par station mais INTERDISENT toute récupération automatique (CGU) : ne pas y toucher.
- 1.8.7 (décision de Denis du 21/11) : zones de radar TOUJOURS sur la carte, trajet ou pas, même dézoomée (`FuelSafety.mapZones`, pane
  `rzonePane` z 390, rendu SVG, dès le zoom 7, 1 500 max) : un disque par radar, diamètre = longueur de sa zone (300 m / 2 km), centre
  DÉCALÉ de 20 à 60 % du rayon dans une direction fixe propre au radar (jamais l'emplacement exact). Trop petit à l'écran → point de 6 px
  plein, bordé de blanc (`rzdot`). Téléphone : clignote rouge / bleu en CSS (`rzblink`). Android Auto (SA-1) : FIXE partout — disques
  rouges bord bleu pointillé, zones du trajet rouge plein + bleu pointillé (`paint` renvoie alors un layerGroup), bandeau `#carZone` fixe.
- 1.8.8 (« fais comme si on allait sortir l'appli ») : plus aucun texte de test visible — fiche Plus d'un code = « FuelMap Plus ·
  Débloqué par un code » (plus « bêta-testeur / merci de tester »), champ « Ton code (FuelMap ou Google Play) », ligne 🧪 Essai et
  EssaiScreen retirées du panneau Android Auto (variantes de `sendPlan` gardées : E sert au « Trajet complet »). Changement de téléphone
  (Denis a dû prendre un nouveau code) : l'empreinte du code (`fuelmap-beta`) part dans la sauvegarde (`plusCode`) et revient à la
  restauration. Rappel : un code FuelMap FM-… n'est PAS à usage unique (vérifié hors ligne) ; un code promo Google l'est, mais
  l'abonnement Google suit le compte Google.
- 1.8.9 (décision de Denis du 3/12) : guidage FuelMap retiré partout (car.js 1 310 → ~760 lignes ; MapScreen sans NavigationTemplate,
  RoutingInfo, voix). Un seul bouton « 🧭 Naviguer avec la dernière appli GPS lancée » (fiche station, lignes de l'étape Arrêts,
  1re ligne du panneau de l'hôte) : `aaNav(plan)` sans `app` → MapScreen.sendNav sans `setPackage` (l'hôte choisit). Variantes gardées
  dans sendPlan : A (un arrêt), D (destination), E (trajet complet = lien Google Maps avec étapes ; avec Waze par défaut, à vérifier).
  Zones de radar = PORTIONS DE ROUTE (plus de disques) : `node tools/build-data.mjs radarzones` (Valhalla /locate puis OSRM arrière →
  radar → avant, découpé à la longueur de la zone, radar à `frac` ; repli = la voie Valhalla recoupée), ~2 à 9 s par radar, incrémental
  (fichier publié + `tools/radar-zones-seed.json`, budget `RZ_BUDGET_MIN` = 20 min dans l'Action). Dessin : liseré blanc + trait rouge
  qui clignote rouge / bleu (téléphone) ; voiture : rouge fixe + bleu pointillé. Case « 🚨 Zones de radar sur la carte » (téléphone,
  Données ; voiture, Thème) = `state.radarZones` (SHARED) → `FuelSafety.zonesOn`. Téléphone : « 🧭 Tout le trajet dans Google Maps
  (N arrêts) » sous le résumé du trajet, « 🧭 Naviguer » par arrêt ; phrase d'intro de l'onglet Trajet (« où t'arrêter et combien mettre »).
  Plus perd le « guidage dans la voiture » ; garde l'écran voiture, les icônes de position, les thèmes perso, l'analyse du carnet.
- 1.9.0 (code 78) : R8 en release (code Android 12,3 → 2,1 Mo, exigence Play « DEX » de février 2027).
- 1.9.1 (demandes de Denis du 12/12) : (1) la carte SUIT la voiture d'office (`track` vrai au départ, nord en haut) et son zoom dépend de la
  vitesse lissée sur ~6 s (`ZOOMS` : 30 km/h → 14,5 ; 50 → 14 ; 80 → 13 ; 110 → 12 ; 130 → 11,5), par pas d'au moins un demi-niveau et au
  plus toutes les 4 s ; rien ne change tant qu'on n'a pas roulé. Zoom à la main pendant le suivi = écart gardé (`spd.bias`), remis à zéro
  par « ma position ». Glisser la carte / toucher une station décroche ; reprise seule après 25 s sans toucher en roulant (> 10 km/h,
  carte au repos), jamais sur « Voir le trajet ». Ce n'est PAS du guidage : pas de carte tournée. Voir `state().kmh / zoomVitesse`.
  (2) Colonne : tient toujours en entier, sans défiler (boutons qui se partagent la hauteur, en-tête allégé sous 520 / 430 px).
  (3) Écran Thème (`.clist.cfit`) : réglages sur une ligne, 8 + 8 thèmes qui se partagent la hauteur, tout visible de 100 à 150 % ;
  en dernier recours le contenu est réduit juste ce qu'il faut.
- 1.9.2 (photo de Denis du 13/12, écran de voiture plus dense) : grand VIDE entre le panneau de l'hôte et notre colonne. L'hôte donne ses
  zones (et les glissers) en pixels RÉELS, la page les lisait comme des pixels CSS : invisible sur l'écran 1193×480 (densité 1), faux d'un
  facteur 1,67 ici. `CarWebSurface.zone()` divise par `devicePixelRatio` ; `carStable` / `carInsets` reçoivent donc des pixels CSS.
  Écran de test : 1025×445 CSS, `carStable(77,16,12,487); carInsets(77,16,12,487)`. Journal : « écran voiture L×H css, densité d ».
  Listes du panneau : colonnes `min(100%, 380px)` (elles débordaient à partir de 115 % dans un panneau de 440 px).
- 1.9.3 (idée de Denis du 13/12) : 🎨 Thème › « ↔️ Aligner la colonne » : chacun pose la colonne où il veut (glisser, toucher l'endroit,
  ◀ ▶ de 8 px, Auto). L'hôte ne donne pas la position du doigt pendant un glisser → mode à part où TOUT glissement déplace la colonne
  (`align` dans car.js, couche `#carAlign`, commandes en bas à droite). Enregistré dans `localStorage['fuelmap-carleft']`
  = { « LxH » css : px } : un réglage par taille d'écran ; `placeRail()` (app.js) l'applique à `--stable-l`, sinon la marge de l'hôte.
  Toujours ≥ 250 px libres à droite de la colonne (310 en 1.9.3). Secours sur le téléphone (onglet Véhicules) si elle est cachée sous le panneau de l'hôte :
  `#carLeftBox` « ↺ La remettre en place ». Pas dans SHARED ni dans la sauvegarde : propre au téléphone et à l'écran de la voiture.
- 1.9.4 (photo du 13/12, boîtier Android Auto du frère de Denis, écran partagé avec Waze) : la colonne (≈ 267 px) est SOUS le panneau de
  l'hôte (≈ 380 px), seuls ＋ / − dépassent → 🎨 inaccessible, donc impossible d'aligner. Demande de Denis : bouton 🎨 (`#carSet`) en bas à
  DROITE à côté des prix, visible dès que la carte est au repos (il reste aussi dans la colonne). Bouton des prix : il rétrécit
  (`t4` = sans le mot « stations », puis `html.cnarrow` = sans 🔄). Marge de gauche = la plus grande des zones stable / visible.
  CAUSE NON CONNUE : la marge annoncée par l'hôte est plus petite que son panneau → demander le journal (« zone stable », « zone visible »,
  « écran voiture L×H css, densité d », `onSurfaceAvailable … dpi`). Simulation : 760×720, `carStable(26,12,12,267); carInsets(26,12,12,267)`
  + un cadre de 380 px par-dessus.
- 1.9.5 (code 83) : même contenu que la 1.9.4, dont le code 82 était déjà pris dans la Play Console.
- 1.9.6 (demandes de Denis du 13/12) : (1) Panneau de l'hôte : il fallait le faire défiler → 4 lignes de un ou deux mots, SANS sous-titre
  (🧭 Naviguer, 🗺️ Mon trajet, ⛽ Stations, 🚨 Pénurie) ; `AndroidAuto.panel` / `hostPanel` supprimés. Sa hauteur ne se vérifie qu'en voiture ;
  si ça ne suffit pas : retirer le titre « FuelMap » du `ListTemplate`. (2) Carte tournée dans le sens de la route (`orient` 'cap', d'office)
  ou nord en haut ('nord') : bouton rond `#carNorth` (flèche / N) au-dessus de 🎨, `localStorage['fuelmap-carorient']`. `html.crot` = `#map`
  est un grand carré tourné (`--nav-rot`), centré sur la voiture aux 2/3 de la hauteur (`geometry`, `layTurn`) ; `hdg.v` = cap (GPS, sinon
  direction entre deux positions ; figé à l'arrêt), `turnMap` ; `flat` = « Voir le trajet », nord en haut. Carte plus grande que l'écran :
  ne JAMAIS se servir de `map.getBounds()` pour « ce qui est à l'écran » → `window.__carSeen()` (chip, min / max, taille de la vue).
  Pastilles et noms : droits, et leurs chevauchements se calculent dans le sens de l'écran (`sx`, `sy`). Toucher : `toScreen` + `stationHits`.
  (3) Zoom selon la vitesse : il ne reprenait JAMAIS avec un trajet affiché (reprise réservée au mode Stations), donc pas de suivi ni de
  zoom du voyage. Reprise maintenant après 15 s sans toucher (30 s pour « Voir le trajet »), ou dès qu'on ferme un panneau en roulant.
  `ZOOMS` élargi : 25 km/h → 13,5 ; 50 → 13 ; 80 → 12,25 ; 110 → 11,5 ; 130 → 11 (à 14,5 on voyait « Aucune station ici » en ville).
  Journal : « voiture : zoom Z à N km/h », « la carte suit de nouveau la voiture (raison) ».
- 1.9.7 (code 85) : même contenu que la 1.9.6, dont le code 84 était déjà pris dans la Play Console.
- 1.9.8 (code 86, demande de Denis du 13/12) : case « 🔄 Échanger avec une autre appli par ce dossier » (Véhicules › 💾, éteinte au départ, visible une fois
  le dossier choisi). L'autre appli écrit `FuelMap-echange.json` dans le dossier et lit notre sauvegarde ; `js/synchro.js` réunit les deux : `state.sync` garde
  l'heure du dernier changement de chaque véhicule, plein, note, lieu et station favorite, le plus récent gagne, les suppressions suivent. Lecture à l'ouverture,
  au retour au premier plan et au choix du dossier (page du téléphone seulement). Ne jamais nommer l'autre appli dans ce dépôt ni dans l'appli, et garder l'option
  VISIBLE et écrite dans la fiche : le Play Store interdit les fonctions cachées. Changer `synchro.js` ou le format = prévenir Denis. Test : `node tests/synchro.test.js`.
- 1.9.9 (code 87, demande de Denis du 13/12 : « les options deviennent le bordel ») : l'onglet Véhicules ne montre plus que les voitures (`#carsHome`), puis une ligne par
  rubrique (`#subs`) avec son résumé : Mes lieux, Mes pleins, Mes notes, Sauvegarde, Carte et prix, Aide et sources. Chacune s'ouvre à la place (`section.rub[data-sub]`,
  `openSub(id)`, résumés dans `renderSubs()`), le bouton Retour du téléphone ramène aux voitures (une entrée d'historique). Nouvelle option = la ranger dans une rubrique.
- 14/12 (corrigé après la 1.9.9, pas encore dans un AAB) : `?aa=1` ouvert AILLEURS que dans notre Android Auto (une autre appli qui affiche le site)
  n'appelle jamais `carStable` / `carInsets` → `--stable-r` n'avait pas de valeur de départ : `right` invalide, boutons flèche / N et 🎨 cachés derrière
  la colonne. Toute marge `--stable-*` doit avoir sa valeur dans `:root` (app.css), et chaque nouveau bouton se teste AUSSI avec `/?aa=1` seul.
État et journalisation : `__fuelmapCar.state()/dump()`. Plein : question « tu viens de faire le plein ? » (fillup.js) à gauche.

## Téléphone

En-tête (disposition étroite) sur deux lignes : logo « FuelMap » + version, puis les 6 carburants sur toute la largeur (libellés courts
E10 / GPL via `FUELS[].short`). La voiture choisie est écrite dans l'onglet Véhicules (en bas à droite) ; plus de bouton véhicule en haut.
Barre sous l'en-tête : les prix d'abord — ▼ min, moy. (zone affichée), ▲ max, 🇫🇷 moyenne France (`franceAvg`) — puis Enseignes,
Pénurie ; sur téléphone elle passe à la ligne (jamais rien de caché sur le côté). Moins cher : cadre vert fluo animé bordé de noir
AUTOUR de la pastille (plus cher : cadre rouge fixe), le prix reste lisible. Bouton rond 🔄 = actualiser les prix (`refreshPrices`).
Carburants aux couleurs usuelles des pistolets (aucune norme) : Gazole jaune, SP95 vert, E10 vert clair, SP98 vert foncé, E85 bleu,
GPL rouge-orangé (`FUELS[].color/ink`).
Mode voiture du téléphone : le bandeau (`#hud`) reste au-dessus de la barre d'onglets, zoom / licence / boutons au-dessus du bandeau
(`--hud-h`, `--top-h` publiés par ResizeObserver). « Ma position » centre la carte et, en mode voiture, la suit (plus de bouton flèche).

## Agenda (destination sans rien écrire)

`agenda/Agenda.java` lit les rendez-vous des 7 prochains jours qui ont un lieu (permission READ_CALENDAR, demandée au premier usage) :
téléphone via le plugin Capacitor `Agenda.list()` (puce « 📅 Agenda » de l'onglet Trajet), voiture via `AndroidAuto.agenda()`
(synchrone) / `askAgenda()` (invite sur le téléphone). Le lieu touché est géocodé par `__fuelmapAPI.findPlace` (texte entier, puis
en retirant les morceaux du début : « Cabinet X, 10 rue Y, Tours » → l'adresse). Play Console : déclarer l'accès à l'agenda dans
la section « Sécurité des données » (lu sur l'appareil, seul le lieu choisi part au géocodeur ; privacy.html le dit).

## Fiabilité (1.6.2)

- Itinéraires : `OSRM_SERVERS` = démo OSRM puis FOSSGIS (routing.openstreetmap.de) en secours (12 s max chacun). Fond de carte :
  tuiles OSM (CARTO exige désormais une clé : « API KEY REQUIRED »). Solution durable = MapLibre + OpenFreeMap (piste 1b).
- Noms des villes : dessinés par l'appli (`drawTowns`) à partir des stations (ville + position moyenne), après les pastilles et sans
  jamais les recouvrir ; plus gros en voiture. Commune actuelle en voiture (`#carTown`) par géocodage inverse (~600 m).
- Réglages partagés téléphone ↔ voiture (`SHARED`) relus à chaque modification de l'autre écran (`storage`) et au retour au premier plan.
- Publication : `privacy.html` et `version-min.json` étaient ABSENTS du site (404 : politique de confidentialité du Play et mise à jour
  obligatoire cassées) → ajoutés au workflow. Dernière étape du workflow : échec (→ e-mail GitHub) si les prix français ont plus d'un
  jour ou le fichier plus de 12 h. Dans l'appli : pastille « ⚠️ prix d'il y a N j » (`staleDays`).
- `data/` n'est pas dans git : le 3/11 à 3 h, un HTTP 504 de l'État a publié le site SANS fr.json. Depuis, le workflow recopie d'abord
  les fichiers déjà en ligne (étape « Reprendre les données déjà publiées ») et `get()` fait 3 essais (20 s, 60 s).
- Le 13/12 à 21 h, le site s'est retrouvé SANS `data/` juste après un push : GitHub Pages était resté en mode « legacy » (Source = branche
  main), donc chaque push lançait AUSSI « pages build and deployment », qui publie le dépôt brut (sans les prix). D'habitude il finissait
  avant notre workflow ; ce soir-là, après. Réglé : Source = « GitHub Actions » (`gh api repos/soaresden/FuelTrajetMap/pages` →
  `build_type: workflow`). Après chaque push, vérifier que `data/fr.json` répond 200 ; sinon `gh workflow run pages.yml`.
- Italie : mimit.gov.it ne répond plus hors d'Italie depuis mi-octobre 2026 (ni GitHub, ni le PC de Denis) → `backup` de la source `it`
  (sources.js) = https://leixien.github.io/FuelFinder_DATA/stations.json (projet libre Apache-2.0 qui republie chaque jour les CSV du
  MIMIT depuis l'Italie), refusé s'il a plus de 4 jours ou moins de 15 000 stations. La source officielle reste essayée en premier.
- Tunnels : GPS muet > 4 s en roulant → position estimée sur l'itinéraire (vitesse connue, 2 min max), annonce « GPS perdu. N'oubliez
  pas : … » ; recalcul seulement après 3 positions hors route et jamais sur position imprécise (> 80 m) ou estimée.
- Instructions : numéro de sortie et directions des panneaux (`exits` / `destinations` d'OSRM) dans le texte et la voix.
- Fiche station (voiture) : historique 30 jours en SVG — station (couleur du texte), moyenne à 10 km (rouge pointillé), × = prix déclarés.
- Cadres moins cher / plus cher : seulement autour d'une vraie pastille (zoom ≥ 10,5, pastille effectivement placée) ; redressés en guidage.
- Favorites (voiture) : une ligne par station (nom, prix, âge) ; repliables.
- Guidage : la colonne reste visible, compacte, collée à GAUCHE (1.6.7) ; ce qui est à droite des cartes de l'hôte part de `--navleft`
  = max(cartes de l'hôte, colonne) + 8 px.
- Fiche station (voiture) : prix + « (SP98 x,xxx) » à droite si la voiture l'accepte ; « Plein N L ≈ … € · compléter M L ≈ … € » d'après
  le niveau Trajet › Réservoir (`state.startE`) ; ligne 💡 SP98 (« à ce prix, tu peux prendre du 98 » si écart ≤ 3 cts).
- Carnet (fillup.js) : le carburant reste modifiable sur l'écran du montant (montant conservé, litres recalculés) ; station sans prix
  connu → tous les carburants proposés, litres inconnus. Chaque plein garde date/heure, station (nom, adresse, position), carburant, prix, montant, litres, véhicule.
- Pendant un trajet guidé, la fiche station propose « ⛽ Remplacer l'arrêt X » (ou « Ajouter cet arrêt ») : la destination est gardée.
- À moins de 15 km d'un arrêt carburant : prix relus toutes les 5 min (`refreshQuiet`) ; rupture → alerte écran + voix ; prix changé → annoncé.
- En haut à gauche (carte au repos) : commune, taille de la vue « ↔ 25 km · ↕ 15 km », puis les favorites dessous (position calculée
  sous la commune, jamais à droite : Denis ne veut pas qu'elles bougent avec les boutons de l'hôte).
- Trafic / travaux : rien aujourd'hui. Travaux, fermetures, accidents = données ouvertes Bison Futé (DATEX II) récupérables par la
  GitHub Action (chantier séparé) ; trafic temps réel = services payants (TomTom, HERE), pas de source gratuite.
- Péages (à faire, chantier séparé) : grilles PDF des sociétés d'autoroute → script `tools/` → tableau entrée/sortie/prix + gares OSM.
  Les tarifs varient par tronçon (ex. A14 La Défense → A13 Rouen) : une estimation au km ne suffit pas.

## Couleur de la voiture (curseur)

Fiche véhicule (téléphone) : champ « Couleur ». Trois sources : table de teintes d'usine approchées (`js/paints.js`, ~140 entrées,
recherche tolérante FR/EN), **photo de sa voiture** (rien ne sort du téléphone), ou **photos du modèle sur Wikimedia Commons**
(API gratuite sans clé, images lisibles au pixel ; « mx5 » → « mx-5 », élargissement si trop peu de résultats). Sur la photo :
couleur dominante proposée (bas-centre de la photo, pixels presque noirs/blancs écartés sauf s'ils dominent), un toucher sur la
carrosserie l'ajuste. « 🔎 Trouver ma couleur » (ou Entrée) répond directement : sous chaque photo, sa couleur analysée et le nom
de la teinte tiré du titre Commons (« Vert Polo », « Gris Boréal »), et en tête une « couleur retenue » = moyenne du plus grand
groupe de photos concordantes (≥ 2 sur les 8 premières), sinon rien n'est affirmé. Aucune base ouverte de teintes OEM avec
hexadécimal n'existe (nuanciers des vendeurs de retouche = commerciaux, sans API). La table n'est PAS exhaustive (teintes récentes) : pour une
voiture ancienne, la photo est la bonne voie. Teintes très foncées (Vert Polo) : l'analyse auto reste approximative. Stockée dans `car.color` / `car.paint`, appliquée
via `--car` au point de position et à la flèche du guidage. Google Images écarté : clé payante exposée sans serveur, API fermée aux
nouveaux comptes, et les sites tiers interdisent la lecture des pixels.

## Play Store

Compte développeur vérifié, appli `fr.soaresden.fuelmap`, tests internes actifs (famille via lien). AAB signé avec la clé
d'upload (Play App Signing). Risque connu pour la production : la catégorie NAVIGATION est examinée de près par Google.
Le README décrit la publication.
`store/` : `fiche-play.md` (textes à copier-coller : titre, descriptions, notes de version, sécurité des données, classification,
Android Auto), `banniere.html` (image 1024×500), `release-vX.md` (texte de la release GitHub). Images HD : `node tests/captures-store.mjs`
(Edge, sur le PC de Denis) → `store/captures/` (ignoré par git). À chaque version : mettre à jour les notes de version de la fiche.

## Pistes en attente (par priorité ressentie)

1. Valider la 1.6.1 dans la voiture (et l'écran partagé avec le lecteur) : nouvel écran par étapes, colonne en haut, guidage plein écran, favorites, pincer, toucher, verrou 3 s, guidage multi-arrêts ; et toujours fiche de
   manœuvre acceptée par l'hôte, voix dans les enceintes, vue tournée fluide (sinon alléger la nappe de couleur).
1b. Piste technique proposée : passer la carte de Leaflet à **MapLibre GL** (WebGL, tuiles vectorielles OpenFreeMap gratuites) : rotation et
   inclinaison natives pour le guidage (au lieu du carré CSS tourné), zoom continu, rendu net. Gros chantier (toute la carte de app.js) :
   à faire à part, après validation de la 1.6.1.
1c. Choix de la voix du guidage : les voix de Waze / Google Maps sont inaccessibles (données privées de ces applis, sous licence) ;
   possible en revanche : proposer les voix françaises du moteur de synthèse du téléphone (`TextToSpeech.getVoices()` dans CarVoice).
1d. FAIT en 1.6.3 (à valider sur le téléphone / dans la voiture) : carnet dans 🚗 Ma voiture (3 derniers pleins, « ➕ J'ai fait le plein » =
   station la plus proche < 2 km) ; dossier de sauvegarde (Véhicules › 💾 : « FuelMap-sauvegarde.json », remis à jour 4 s après chaque
   changement et quand l'appli passe en arrière-plan ; restaurer depuis le dossier ou un fichier ; « J'ai déjà FuelMap : restaurer » à
   l'accueil ; depuis la 1.6.8 l'accueil a une étape « 💾 5 · Dossier de sauvegarde » (conseillée, facultative, appli Android seulement :
   `#obBk`, `renderObBackup`) — si le dossier contient déjà une sauvegarde, proposition de la restaurer ; navigateur = exporter / importer) ; bloc-notes (`state.notes`, bouton 📝 de l'hôte, liste dans Véhicules ; 5 styles : défaut `state.noteStyle`, ou par note `note.style`
   via 🎨 (post-it : couleur au choix, `note.color`) ; simple, bloc-notes ligné, post-it, cahier 24×32 Seyès, petits carreaux ; traits en filigrane, texte posé sur les lignes grâce
   à `--bl` mesuré dans chaque note, car le pied des lettres dépend de la police du téléphone) :
   à la voix toujours ; au clavier SEULEMENT à l'arrêt dans la voiture (règles Android Auto : pas de saisie en roulant, risque de refus
   au Store) — en roulant « Gare-toi pour écrire, ou dicte » ; sans limite sur le téléphone.
   Découpage futur gratuit / Plus : voir `.plus-archive/NOTES.md` (trajet optimisé et mode voiture du téléphone restent gratuits).
1e. Taille de vue « ↔ x km · ↕ y km » sous la commune : doit TOUJOURS être celle de l'écran visible, guidage compris. Aujourd'hui elle
   reste figée sur la valeur d'avant le guidage (192 km au lieu de quelques centaines de mètres). En guidage la carte est un carré
   tourné plus grand que l'écran : calculer depuis la zone visible (pas `map.getBounds()`), et rafraîchir en roulant.
2. Remontée utilisateur (« cette station est fermée / plus d'essence ») : nécessite un petit backend (Cloudflare Worker proposé), en attente du compte.
3. Carnet de pleins : export CSV, rappel kilométrage ; puis découpage gratuit / Plus (voir `.plus-archive`).
4. Statistiques de conduite (conso réelle déjà calculée entre deux relevés de compteur).
5. Historique GitHub : les commits d'avant la 1.2 mentionnant « Plus » existent encore sur le dépôt distant ; re-squash possible si Denis le souhaite.
