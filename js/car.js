/*
 * Écran Android Auto (page ouverte avec ?aa=1). FuelMap est un RÉPERTOIRE de stations (catégorie POI) : il prépare, il ne guide pas.
 *   - Colonne étroite à gauche : ⛽ Stations, 🧭 Trajet, 🚨 Pénurie, 📝 Notes, 🚗 Ma voiture, 🎨 Thème, puis le zoom + / −.
 *   - Chaque mode est un petit parcours dont les étapes s'affichent en bulles en haut (Trajet : Destination › Réservoir › Arrêts).
 *     Une étape ouverte prend toute la place libre de l'écran (lisible d'un coup d'œil).
 *   - 🧭 Trajet : où s'arrêter, et combien mettre, pour un long trajet (arrêts optimisés).
 *   - « Naviguer » : chaque arrêt (ou le trajet complet) part vers la dernière appli GPS lancée (Google Maps, Waze…), qui guide.
 *     Depuis la 1.8.9, plus aucun guidage FuelMap (ni voix, ni vue tournée) : on ne concurrence pas Maps / Waze.
 *   - En roulant, trop de touchers d'affilée → écran bloqué 3 s (« les yeux sur la route »).
 * Pas de clavier dans la page : chercher une adresse passe par l'écran de recherche de l'hôte (🔍), qui rappelle setDest().
 */
(function () {
  'use strict';
  if (!/[?&]aa=1/.test(location.search)) return;
  var A = null, F = null, pane = document.getElementById('carPane'), timer = null;
  function el(id, tag) { var e = document.createElement(tag || 'div'); e.id = id; e.hidden = true; document.body.appendChild(e); return e; }
  var plusBox = el('carPlus'), rail = el('carRail', 'nav'), steps = el('carSteps'), chip = el('carChip', 'button'), lockBox = el('carLock'), alignBox = el('carAlign'), favBox = el('carFavs'), townBox = el('carTown'), refreshBox = el('carRefresh', 'button'), setBox = el('carSet', 'button'), northBox = el('carNorth', 'button');
  // 🎨 toujours accessible : coin en bas à DROITE, le seul que le panneau d'Android Auto ne recouvre jamais (1.9.4, écran du frère de Denis)
  setBox.setAttribute('aria-label', 'Thème et place de la colonne'); setBox.textContent = '🎨'; setBox.addEventListener('click', function () { openMode('theme'); });
  refreshBox.setAttribute('aria-label', 'Actualiser les prix'); refreshBox.innerHTML = '<svg viewBox="0 0 24 24" width="24" height="24"><path d="M21 12a9 9 0 1 1-2.64-6.36M21 3.5v5h-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><rect x="8.6" y="8" width="4.6" height="8" rx=".8" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="9.7" y="9.2" width="2.4" height="2" fill="currentColor"/><path d="M13.2 10l1.7 1.4v3.1a.7.7 0 0 0 1.4 0V11" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  refreshBox.addEventListener('click', function () { log('voiture : actualisation des prix'); A.refreshPrices().then(schedule); });
  function log(m) { try { window.FM && window.FM.log(m); } catch (e) { } }

  // colonne en trois groupes (4e valeur = début de groupe, trait au-dessus) : rouler · perso · appli
  var MODES = [['map', '⛽', 'Stations'], ['route', '🧭', 'Trajet'], ['shortage', '🚨', 'Pénurie'], ['notes', '📝', 'Notes', 1], ['car', '🚗', 'Ma voiture'], ['theme', '🎨', 'Thème', 1]];
  var FLOWS = {
    map: [['map', 'Carte'], ['list', 'Liste'], ['station', 'Station']],
    route: [['dest', 'Destination'], ['fuel', 'Réservoir'], ['stops', 'Arrêts']], // + 'map' (sans bulle) : le trajet sur la carte
    shortage: [['list', 'Autour de moi'], ['station', 'Station']],
    notes: [['notes', 'Notes']],
    car: [['setup', 'Réglages'], ['look', 'Position']],
    theme: [['pick', 'Couleurs']]
  };
  var mode = 'map', step = 'map', selected = null, sortAsc = true, dest = null, computing = false, routeErr = null, routeReady = false, wantRoute = false;
  var selMarker = null, listEl = null, scrollKeep = 0, lastX = -1;

  function ready() { A = window.__fuelmapAPI; F = window.__fuelmap; return !!(A && F); }
  function origin() { var f = A.fix; return f ? { lat: f.lat, lon: f.lon } : { lat: A.map.getCenter().lat, lon: A.map.getCenter().lng }; }
  function name(s) { return (s.id === 'dest' || s.id === 'ext') ? A.esc(s.ville) : A.brandName(s) + A.esc(A.titleCase(s.ville)); }
  function plainName(s) { return (s.brand ? s.brand + ' ' : '') + (s.id === 'dest' || s.id === 'ext' ? s.ville : A.titleCase(s.ville)); }
  function short(label) { return String(label).split(',')[0]; }
  function dot(level) { return '<i class="cdot c' + level + '"></i>'; }
  function dur(dm) { dm = Math.round(dm); return dm >= 60 ? Math.floor(dm / 60) + ' h ' + ('0' + dm % 60).slice(-2) : dm + ' min'; }
  function km(d) { return d < 1 ? Math.round(d * 1000 / 10) * 10 + ' m' : A.num(d, d < 10 ? 1 : 0) + ' km'; }
  function idx(st) { var fl = FLOWS[mode]; for (var i = 0; i < fl.length; i++) if (fl[i][0] === st) return i; return 0; }
  // Boutons de l'hôte en haut à droite. Catégorie POI (depuis la 1.8.0) : seulement « ma position » (~110 px) ; c'était ~430 px
  // avec la barre de l'ancien écran de navigation (Y aller, Arrêter…), d'où la colonne et les cadres qui commençaient au quart de l'écran.
  var HOSTBTN = 120;
  // taille des textes (🎨 Thème) : mémorisée pour la voiture seulement
  var FONTS = [1, 1.15, 1.3, 1.5], fontK = 1;
  try { fontK = +localStorage.getItem('fuelmap-carfont') || 1; } catch (e) { }
  function applyFont() { document.documentElement.style.setProperty('--cfs', fontK); }
  applyFont();
  function panelStep() { return step !== 'map'; } // étapes qui ont un panneau (toute la place libre de l'écran)

  // ---- stations de la zone affichée : ouvertes, sans rupture, colorées du vert (moins cher) au rouge (plus cher)
  function viewStations() {
    var c = A.car(), fis = A.fuelsFor(c.fuel), o = origin(), b = A.map.getBounds(), seen = window.__carSeen();
    var list = A.stationsInBounds(b.getSouth(), b.getWest(), b.getNorth(), b.getEast()).map(function (s) {
      if (seen && !seen(s)) return null;
      var k = A.pick(s, fis); if (k < 0) return null;
      var op = A.opening(s); if (op && !op.open) return null;
      return { s: s, k: k, p: s.p[k], d: A.haversine(o.lat, o.lon, s.lat, s.lon), conf: A.confidence(s, k), op: op };
    }).filter(Boolean);
    if (list.length > 40) { list.sort(function (a, b) { return a.d - b.d; }); list = list.slice(0, 40); } // zone trop large : les 40 plus proches
    var ps = list.map(function (x) { return x.p; }).sort(function (a, b) { return a - b; }), lo = ps[0] || 0, hi = ps[ps.length - 1] || 1;
    if (ps.length > 6) { lo = ps[Math.floor(ps.length * 0.05)]; hi = ps[Math.floor(ps.length * 0.95)]; }
    if (hi - lo < 0.02) { lo -= 0.01; hi += 0.01; }
    list.forEach(function (x) { x.t = (x.p - lo) / (hi - lo); });
    list.sort(function (a, b) { return (sortAsc ? a.p - b.p : b.p - a.p) || a.d - b.d; });
    return list;
  }
  // ---- pénurie : autour de la voiture (20 km), ouvertes, sans rupture déclarée, classées par la note (fraîcheur, proximité, prix)
  function shortageStations() {
    var c = A.car(), fis = A.fuelsFor(c.fuel), o = origin(), d = 20 / 111, dl = d / Math.cos(o.lat * Math.PI / 180);
    var list = A.stationsInBounds(o.lat - d, o.lon - dl, o.lat + d, o.lon + dl).map(function (s) {
      var k = A.pick(s, fis); if (k < 0) return null;
      var conf = A.confidence(s, k); if (!conf || conf.level < 0) return null;
      var op = A.opening(s); if (op && !op.open) return null;
      var dist = A.haversine(o.lat, o.lon, s.lat, s.lon); if (dist > 20) return null;
      var sc = A.score(s, fis, dist); if (!sc) return null;
      var auto = A.isAutoUpdate(s, k), fresh = auto ? Math.min(sc.fresh, 1.5) : sc.fresh; // poussé à heure fixe : ça ne dit rien de la cuve
      return { s: s, k: k, p: s.p[k], d: dist, conf: conf, op: op, auto: auto, sc: { total: Math.max(0, Math.min(10, fresh + sc.near + sc.price)), fresh: fresh, near: sc.near, price: sc.price } };
    }).filter(Boolean);
    list.sort(function (a, b) { return b.sc.total - a.sc.total || a.d - b.d; });
    return list.slice(0, 40);
  }
  function stationRow(x, extra, right, attr) {
    var s = x.s, k = x.k, fi = A.FUEL_INDEX[A.car().fuel], col = x.t == null ? '' : ' style="--pc:' + A.colorFor(x.t) + '"';
    return '<button class="crow' + (selected && String(selected.id) === String(s.id) ? ' on' : '') + (x.t != null ? ' tinted' : '') + '" ' + (attr || 'data-sid="' + s.id + '"') + col + '>' +
      '<div class="l1"><span class="nm">' + name(s) + '</span><span class="pr">' + A.price3(s.p[k]) + ' €</span></div>' +
      '<div class="l2"><span>' + (extra || A.num(x.d, 1) + ' km') + (k !== fi ? ' · ' + A.FUELS[k].label : '') + '</span><span>' + dot(x.conf.level) + (right || A.whenText(s, k)) + (x.op && x.op.until ? ' · 🕒 ' + x.op.until : x.op && x.op.a24 ? ' · 24/24' : '') + '</span></div></button>';
  }

  // ---- trajet : départ = la voiture, destination choisie ici (favoris, dernier trajet du téléphone, recherche de l'hôte)
  function destChoices() {
    var out = [], seen = {}, add = function (ico, label, p, tag) { var key = (+p.lat).toFixed(3) + ',' + (+p.lon).toFixed(3); if (seen[key]) return; seen[key] = 1; out.push({ ico: ico, label: label, p: p, tag: tag }); };
    var lr = A.state.lastRoute; if (lr && lr.to && Date.now() - lr.ts < 7 * 86400000) add('📱', lr.to.label, lr.to, 'Dernier trajet');
    (A.state.places || []).forEach(function (p) { if (!p.kind) add('⭐', p.name || p.label, p, p.label !== p.name ? p.label : ''); }); // maison / travail : en tête, à part
    return out;
  }
  // agenda du téléphone : rendez-vous des 7 prochains jours qui ont un lieu → destination en un toucher
  var agendaEv = [];
  function agendaRows() {
    if (!(window.AndroidAuto && window.AndroidAuto.agenda)) return '';
    var r = null; try { r = JSON.parse(window.AndroidAuto.agenda()); } catch (e) { }
    if (!r) return '';
    if (!r.perm) return '<button class="crow cchoice" data-askagenda><div class="l1"><span class="nm">📅 Mon agenda</span></div><div class="l2"><span>Toucher pour l\'autoriser (question sur le téléphone)</span></div></button>';
    agendaEv = r.events || [];
    return agendaEv.map(function (x, i) { return '<button class="crow cchoice" data-agenda="' + i + '"><div class="l1"><span class="nm">📅 ' + A.esc(x.title || 'Rendez-vous') + '</span></div><div class="l2"><span>' + A.esc(A.agendaWhen(x)) + ' · ' + A.esc(x.where) + '</span></div></button>'; }).join('');
  }
  function routeRows() {
    var R = A.route; if (!R || !R.plan) return null;
    var f = A.fix, pr = f ? A.progressKm(R, f) : null, out = [], passed = 0;
    if (pr && pr.off > 2) pr = null; // loin de la route (pas encore partie, détour) : l'avancement n'est pas fiable, on garde tous les arrêts
    R.plan.stops.forEach(function (st, i) {
      if (pr && st.pos <= pr.km + 0.5) { passed++; return; }
      var s = st.station.s, k = st.station.fi;
      out.push({ s: s, k: k, d: pr ? st.pos - pr.km : st.pos, conf: A.confidence(s, k), op: A.opening(s), st: st, idx: i });
    });
    return { list: out, passed: passed, total: R.plan.stops.length, R: R };
  }
  function keepPlace() {
    if (!dest || (A.state.places || []).some(function (x) { return Math.abs(x.lat - dest.lat) < 1e-3 && Math.abs(x.lon - dest.lon) < 1e-3; })) return '';
    return '<button class="csub ckeep" data-keep>⭐ Garder « ' + A.esc(short(dest.label)) + ' » dans mes lieux</button>';
  }
  function tripHead() { return '<span class="cfrom">📍 Ma position → ' + (dest ? '<b>' + A.esc(short(dest.label)) + '</b>' : '<span class="muted">destination ?</span>') + '</span>'; }
  function fuelBars() {
    var e = A.state.startE, c = A.car(), h = '<p class="cq">Il reste combien dans le réservoir ?</p><div class="cbars">';
    for (var i = 1; i <= 8; i++) h += '<button data-e="' + i + '" class="' + (i <= e ? 'on' + (e <= 2 ? ' low' : '') : '') + '" aria-label="' + i + '/8"></button>';
    return h + '</div><div class="cval"><span>vide</span><b>' + A.eighths(e) + ' · ≈ ' + A.num(c.tank * e / 8) + ' L</b><span>plein</span></div>';
  }

  var t0 = Date.now();
  function noGps() { return Date.now() - t0 < 12000 ? '<p class="cmsg">⏳ En attente du GPS…</p>' : '<p class="cmsg">📍 Pas de position.<br><small>Sur le téléphone, ouvre FuelMap et autorise la localisation (ou Paramètres → Applis → FuelMap → Autorisations), puis reviens ici.</small></p>'; }

  // ---- dessin : colonne, bulles d'étapes, carte flottante, bouton « N stations », bandeau du prochain arrêt
  function renderRail() {
    var P = window.__fuelmapPlus, pst = P ? P.status() : 'off';
    rail.innerHTML = '<div class="cbrand"><img src="icons/icon.svg" alt=""><b>FuelMap</b><small>v' + ((window.FUELMAP_CONFIG || {}).version || '') + '</small>' + (pst === 'trial' || pst === 'plus' ? P.badge() : '') + '</div>' + MODES.map(function (m) { return '<button class="' + (mode === m[0] ? 'on' : '') + (m[3] ? ' cgrp' : '') + '" data-rail="' + m[0] + '" aria-label="' + m[2] + '">' + m[1] + '</button>'; }).join('') +
      '<span class="sp"></span><button class="cz" data-rail="zin" aria-label="Zoomer">＋</button><button class="cz" data-rail="zout" aria-label="Dézoomer">−</button>';
  }
  // en haut à gauche : la commune, puis la taille de la zone affichée
  function renderTown(sc) {
    if (sc == null) sc = A.map ? viewSize() : '';
    townBox.hidden = !(town.name || sc) || panelStep();
    townBox.innerHTML = (town.name ? '<b>📍 ' + A.esc(town.name) + '</b>' : '') + (sc ? '<small><i class="crect"></i>' + sc + '</small>' : '');
  }
  function renderSteps() {
    var fl = FLOWS[mode], cur = idx(step), md = MODES.filter(function (m) { return m[0] === mode; })[0];
    steps.hidden = !panelStep(); if (steps.hidden) return;
    steps.innerHTML = '<span class="cmode">' + md[1] + ' ' + md[2] + '</span>' + (fl.length > 1 ? fl.map(function (f, i) {
      var can = i < cur;
      return (i ? '<i>›</i>' : '') + '<button class="cstep' + (i < cur ? ' done' : i === cur ? ' on' : '') + '"' + (can ? ' data-step="' + f[0] + '"' : ' disabled') + '>' + (i < cur ? '✓' : i + 1) + ' ' + f[1] + '</button>';
    }).join('') : '') + '<button class="cstx" data-step="close" aria-label="Fermer">✕</button>';
    // Les boutons de l'hôte, en haut à droite, prennent ≈ 430 px. Pas la place (écran partagé avec le lecteur) : version compacte
    // « ‹ 2/4 Réservoir ✕ » (le mode se voit dans la colonne) ; et seulement si même ça ne tient pas, les bulles passent dessous.
    var csr = getComputedStyle(document.documentElement), rgt = Math.max(parseFloat(csr.getPropertyValue('--stable-r')) || 0, parseFloat(csr.getPropertyValue('--safe-r')) || 0);
    var room = innerWidth - rgt - steps.getBoundingClientRect().left - HOSTBTN; // « Arrêter » + ma position (~300 px), au bord droit de la partie carte (pas de l'écran)
    if (steps.scrollWidth > room && fl.length > 1) steps.innerHTML = (cur > 0 ? '<button class="cstep cback" data-step="' + fl[cur - 1][0] + '" aria-label="Étape précédente">‹</button>' : '') +
      '<span class="cstep on">' + (cur + 1) + '/' + fl.length + ' ' + fl[cur][1] + '</span><button class="cstx" data-step="close" aria-label="Fermer">✕</button>';
    document.documentElement.classList.toggle('csteps-low', steps.scrollWidth > room);
  }
  function renderChip() {
    var tripMap = mode === 'route' && step === 'map';
    chip.hidden = !(step === 'map' && (mode === 'map' || tripMap)); refreshBox.hidden = !(mode === 'map' && step === 'map'); setBox.hidden = northBox.hidden = chip.hidden; drawNorth(); if (chip.hidden) return;
    chip.classList.remove('t1', 't2', 't3', 't4'); document.documentElement.classList.remove('cnarrow');
    chip.classList.toggle('ctrip', tripMap);
    if (tripMap) { var rq = routeReady ? routeRows() : null; chip.innerHTML = '🧭 ' + (dest ? A.esc(short(dest.label)) : 'Trajet') + (rq ? ' · ' + (rq.total ? rq.total + ' arrêt' + (rq.total > 1 ? 's' : '') : 'sans arrêt') : '') + ' <span class="ar">›</span>'; return; }
    if (!A.stations.length) { chip.innerHTML = '⏳ Chargement des prix…'; return; }
    var vs = viewStations(); if (!vs.length) { chip.innerHTML = '🔍 Aucune station ici · dézoome'; return; }
    var min = vs.reduce(function (a, b) { return b.p < a.p ? b : a; });
    var max = vs.reduce(function (a, b) { return b.p > a.p ? b : a; }), mean = vs.reduce(function (a, b) { return a + b.p; }, 0) / vs.length, fr = A.franceAvg();
    var old = A.staleDays();
    chip.innerHTML = (old >= 2 ? '<b class="mx">⚠️ ' + old + ' j</b> · ' : '') + (vs.length >= 40 ? '40+' : vs.length) + '<span class="cxd"> station' + (vs.length > 1 ? 's' : '') + '</span> · ▼ <b>' + A.price3(min.p) + ' €</b><span class="cxa"> · moy. ' + A.price3(mean) + ' €</span><span class="cxb"> · ▲ <b class="mx">' + A.price3(max.p) + ' €</b></span>' + (fr ? '<span class="cxc"> · <small>🇫🇷 ' + A.price3(fr) + ' €</small></span>' : '') + ' <span class="ar">›</span>';
    // pas la place (écran étroit, favorites à droite) : on retire 🇫🇷, puis la moyenne, puis le max — jamais le nombre ni le moins cher
    // en tout dernier : le mot « stations », puis le bouton 🔄 (les prix s'actualisent aussi depuis la fiche d'une station)
    ['t1', 't2', 't3', 't4', 'x'].some(function (t) { if (chip.scrollWidth <= chip.clientWidth + 1) return true; if (t === 'x') document.documentElement.classList.add('cnarrow'); else chip.classList.add(t); return false; });
  }
  // ---- stations favorites (⭐ sur le téléphone) : en bas à droite quand la carte est au repos, prix et heure de mise à jour
  function renderFavs() {
    var ids = A.state.favs || [], show = mode === 'map' && step === 'map' && ids.length && A.stations.length;
    favBox.hidden = !show; document.documentElement.classList.toggle('cfavs', !!show); if (!show) return;
    var fis = A.fuelsFor(A.car().fuel), o = origin(), want = {}; ids.forEach(function (id) { want[id] = 1; });
    var list = A.stations.filter(function (s) { return want[String(s.id)]; }).map(function (s) { var k = A.pick(s, fis); return { s: s, k: k, d: A.haversine(o.lat, o.lon, s.lat, s.lon) }; });
    list.sort(function (a, b) { return a.d - b.d; });
    // une ligne par favorite (nom, prix, âge du prix) ; repliable d'un toucher sur l'en-tête pour libérer la carte (choix mémorisé)
    var narrow = innerWidth < 600; // écran vraiment étroit : favorites repliées d'office
    var folded = favFolded || narrow;
    document.documentElement.classList.toggle('cfavs-up', narrow); // pas la place à côté du bouton du bas : les favorites passent au-dessus
    favBox.classList.toggle('folded', folded);
    favBox.innerHTML = '<button class="fh" data-favfold>⭐ Mes favorites' + (folded ? ' (' + list.length + ') ▸' : ' ▾') + '</button>' + (folded ? '' : list.slice(0, 3).map(function (x) {
      var s = x.s, k = x.k;
      return '<button data-fav="' + s.id + '"><span class="nm">' + name(s) + '</span>' + (k >= 0 ? '<span class="pr">' + A.price3(s.p[k]) + ' €</span><span class="wh">' + dot(A.confidence(s, k).level) + A.shortAge(A.ageHours(s, k)) + '</span>' : '<span class="pr">—</span><span class="wh"></span>') + '</button>';
    }).join(''));
  }
  var favFolded = false; try { favFolded = localStorage.getItem('fuelmap-carfavs') === '0'; } catch (e) { }
  favBox.addEventListener('click', function (e) { if (e.target.closest('[data-favfold]')) { favFolded = !favFolded; try { localStorage.setItem('fuelmap-carfavs', favFolded ? '0' : '1'); } catch (err) { } render(); return; } var b = e.target.closest('[data-fav]'); if (!b) return; var s = A.stations.filter(function (x) { return String(x.id) === b.getAttribute('data-fav'); })[0]; if (s) pick(s); });
  function render() {
    if (!ready() || pane.hidden && rail.hidden) return;
    if (listEl) scrollKeep = listEl.scrollTop;
    var all = mode !== 'route'; if (all !== !!window.__carShowAll) { window.__carShowAll = all; A.refreshMap(); } // hors trajet : toutes les stations sur la carte, pas seulement celles du trajet
    renderRail(); renderSteps(); renderFavs(); renderChip(); saveSession(); drawMe();
    if (!chip.hidden && !favBox.hidden) { // on mesure : si le bouton du bas touche les favorites, elles passent au-dessus (quelle que soit la largeur d'écran)
      var cr = chip.getBoundingClientRect(), fr = favBox.getBoundingClientRect();
      if (cr.right > fr.left - 6 && cr.bottom > fr.top + 2 && cr.top < fr.bottom - 2) { document.documentElement.classList.add('cfavs-up'); renderChip(); }
    }
    // en haut à gauche : la commune, puis la taille de la zone affichée (largeur ↔, hauteur ↕), puis les favorites dessous
    var sc = A.map ? viewSize() : '';
    renderTown(sc);
    if (!favBox.hidden) { // favorites juste sous la commune (colonne de gauche, stable, jamais sous les boutons de l'hôte)
      var tb = townBox.hidden ? null : townBox.getBoundingClientRect();
      favBox.style.top = Math.round((tb && tb.height ? tb.bottom : rail.getBoundingClientRect().top + 6) + 8) + 'px';
    }
    var show = panelStep(); pane.classList.toggle('open', show);
    var wide = show && !(step === 'setup' && wheel) && innerWidth >= 760; document.documentElement.classList.toggle('cpane-wide', wide); // panneau large : listes et réglages sur deux colonnes, tout tient sans défiler
    document.documentElement.classList.toggle('carpane-open', show);
    document.documentElement.classList.toggle('cpane-low', show); document.documentElement.classList.toggle('cpane-tight', wide && pane.getBoundingClientRect().width / fontK < 620); // panneau sur toute la largeur : il passe sous le bouton « ma position » de l'hôte
    if (!selected && selMarker) { try { selMarker.remove(); } catch (e) { } selMarker = null; window.__carSel = null; A.refreshMap(); } // plus de station choisie : plus de marqueur
    if (!show) { listEl = null; return; }
    var c = A.car(), head = '', body = '', foot = '', fit = false, fuelLabel = A.FUELS[A.FUEL_INDEX[c.fuel]].label;
    if (step === 'list' && mode === 'map') {
      var vs = viewStations();
      if (!A.stations.length) body = '<p class="cmsg">⏳ Chargement des prix…</p>';
      else if (!vs.length) body = '<p class="cmsg">Aucune station ' + fuelLabel + ' ouverte avec un prix récent dans la zone affichée.<br><small>Déplace ou dézoome la carte.</small></p>';
      else body = vs.map(function (x) { return stationRow(x); }).join('');
      head = '<span>' + (vs.length ? vs.length + ' station' + (vs.length > 1 ? 's' : '') + ' <small>dans la zone</small>' : '<small>Zone affichée</small>') + '</span><button class="csort" data-sort>' + (sortAsc ? '💶 Prix ↑' : '💶 Prix ↓') + '</button>';
    } else if (step === 'list') { // pénurie
      var sh = shortageStations();
      if (!A.stations.length) body = '<p class="cmsg">⏳ Chargement des prix…</p>';
      else if (!A.fix) body = noGps();
      else if (!sh.length) body = '<p class="cmsg">Aucune station ' + fuelLabel + ' ouverte sans rupture à moins de 20 km.</p>';
      else body = sh.map(function (x, i) { return stationRow(x, (i === 0 ? '👉 ' : '') + A.num(x.d, 1) + ' km · <b class="csc">' + A.num(x.sc.total, 1) + '/10</b>', (x.auto ? '🤖 màj auto ' : A.esc(x.conf.label) + ' · ') + A.whenText(x.s, x.k)); }).join('');
      head = '<span>Où il y a du carburant <small>fraîcheur · km · prix</small></span>';
    } else if (step === 'station' && selected) {
      var s = selected, k = A.pick(s, A.fuelsFor(c.fuel)), o = origin(), conf = k >= 0 ? A.confidence(s, k) : null, op = A.opening(s);
      head = '<span class="nm">' + name(s) + '</span>';
      body = '<div class="ccard"><div class="big">' + (k >= 0 ? A.price3(s.p[k]) + ' <small>€/L ' + A.FUELS[k].label + '</small>' + p98Side(s, k) : '—') + '</div>' + (k >= 0 ? fillLine(s, k) : '') +
        '<div class="ln"><i>📍</i><span>' + A.esc(A.titleCase(s.adr)) + ' · ' + km(A.haversine(o.lat, o.lon, s.lat, s.lon)) + '</span></div>' +
        (conf ? '<div class="ln"><i>' + dot(conf.level) + '</i><span>' + A.esc(conf.label) + ' · ' + A.whenText(s, k) + '</span></div>' : '') +
        (op ? '<div class="ln"><i>' + (op.open ? '🕒' : '🔒') + '</i><span>' + (!op.open ? 'fermée' : op.a24 ? '24/24' : op.until ? 'ouverte jusqu\'à ' + op.until : 'ouverte') + '</span></div>' : '') + '</div>' +
        sp98Tip(s, k) +
        (k >= 0 ? '<div class="cchart" data-chart="' + s.id + ':' + k + '">' + (charts[s.id + ':' + k] || '<small>⏳ historique des prix…</small>') + '</div>' : '');
      if (k >= 0 && !charts[s.id + ':' + k]) loadChart(s, k);
      // l'appli GPS de la voiture guide (la dernière lancée : Google Maps, Waze…) ; FuelMap n'a pas de guidage à lui
      foot = '<button class="cbig" data-go>🧭 Naviguer avec la dernière appli GPS lancée</button><button class="csub" data-refresh>🔄 Actualiser les prix</button>';
    } else if (step === 'dest') {
      var ch = destChoices();
      head = '<span>Où va-t-on ?</span>';
      var hw = ['home', 'work'].map(function (k) {
        var p = (A.state.places || []).filter(function (x) { return x.kind === k; })[0], nm = k === 'home' ? '🏠 Maison' : '💼 Travail';
        return p ? '<button class="crow cchoice" data-hw="' + k + '"><div class="l1"><span class="nm">' + nm + '</span></div><div class="l2"><span>' + A.esc(short(p.label)) + '</span></div></button>'
          : '<div class="crow cchoice off"><div class="l1"><span class="nm">' + nm + '</span></div><div class="l2"><span>À régler sur le téléphone</span></div></div>';
      }).join('');
      body = '<div class="chw">' + hw + '</div><button class="crow cchoice" data-search><div class="l1"><span class="nm">🔍 Chercher une adresse</span></div><div class="l2"><span>Clavier ou voix, via Android Auto</span></div></button>' + agendaRows() +
        ch.map(function (x, i) { return '<button class="crow cchoice" data-dest="' + i + '"><div class="l1"><span class="nm">' + x.ico + ' ' + A.esc(short(x.label)) + '</span></div><div class="l2"><span>' + A.esc(x.tag || x.label) + '</span></div></button>'; }).join('') +
        ((A.state.places || []).length ? '' : '<p class="cmsg"><small>Maison, travail, lieux habituels : sur le téléphone, Véhicules › 📍 Mes lieux. Ils apparaissent ici.</small></p>');
      pane._choices = ch;
    } else if (step === 'fuel') {
      head = tripHead(); body = fuelBars() + keepPlace();
      foot = '<button class="cbig" data-calc>⛽ Proposer mes arrêts</button>';
    } else if (step === 'stops') {
      head = tripHead();
      var rr = routeReady ? routeRows() : null;
      if (computing) body = '<p class="cmsg">⏳ Calcul du trajet et des arrêts…</p>';
      else if (routeErr) body = '<p class="cmsg">⚠️ ' + A.esc(routeErr) + '<br><small>Touche « Destination » en haut pour en choisir une autre.</small></p>';
      else if (!routeReady) body = !A.stations.length ? '<p class="cmsg">⏳ Chargement des prix…</p>' : noGps();
      else if (!rr) body = '<p class="cmsg">⛔ Trajet impossible avec ce niveau de carburant : aucune station atteignable à temps.<br><small>Touche « Réservoir » en haut pour corriger le niveau.</small></p>';
      else {
        var R = rr.R;
        body = '<div class="ctrip">🏁 ' + A.num(R.D) + ' km · ' + dur(R.durMin) + ' · ' + (rr.total ? rr.total + ' arrêt' + (rr.total > 1 ? 's' : '') : 'sans arrêt') + ' · arrivée ≈ ' + A.num(R.plan.arrivalL) + ' L</div>';
        if (!rr.list.length) body += '<p class="cmsg">' + (rr.total ? '🏁 Arrêts faits, plus rien de prévu.' : '✅ Pas besoin de s\'arrêter : le réservoir suffit.') + '</p>';
        // Chaque ligne envoie SON morceau à l'appli GPS (Maps remplace le trajet à chaque envoi : pas d'ajout d'étape)
        var n = 1, sendRow = function (v, t, sub) { return '<button class="crow cchoice" data-send="' + v + '"><div class="l1"><span class="nm">' + t + '</span></div><div class="l2"><span>' + sub + '</span></div></button>'; };
        body += '<div class="ctg">🧭 Naviguer avec la dernière appli GPS lancée (Google Maps, Waze…) :</div>';
        if (rr.list.length) body += sendRow('all', (n++) + ' · 🧭 Trajet complet', rr.list.length + ' arrêt' + (rr.list.length > 1 ? 's' : '') + ' puis 🏁 ' + A.esc(short(dest.label)) + ' · Waze : le 1er arrêt seulement');
        body += rr.list.map(function (x) { return stationRow(x, '<b>' + (n++) + ' · 🧭</b> km ' + A.num(x.st.pos) + ' · mets ' + A.num(x.st.buyL, x.st.buyL < 10 ? 1 : 0) + ' L', null, 'data-send="' + x.idx + '"'); }).join('');
        body += sendRow('dest', n + ' · 🏁 ' + A.esc(short(dest.label)), 'La destination seule');
        foot = '<button class="csub" data-tripview>🗺️ Voir le trajet et les arrêts sur la carte</button>';
      }
    } else if (step === 'setup') {
      var cars = A.state.cars, cc = A.car();
      if (!cars.length) body = '<p class="cmsg">Ajoute ton véhicule dans FuelMap sur le téléphone (onglet Véhicules) : il apparaîtra ici.</p>';
      else {
        var adj = function (label, val, key) { return '<div class="cadj"><span>' + label + '</span><button data-adj="' + key + '" data-d="-1" aria-label="Moins">−</button><b>' + val + '</b><button data-adj="' + key + '" data-d="1" aria-label="Plus">＋</button></div>'; };
        var custom = cc.color && !COLORS.some(function (p) { return p[1] === cc.color; });
        head = '<span>🚗 ' + A.esc(cc.name) + '</span>';
        var fills = (A.state.fillups || []).slice().sort(function (x, y) { return y.ts - x.ts; });
        var carnet = '<div class="ctg">📒 Carnet de pleins</div>' + (fills.length ? fills.slice(0, 3).map(function (x) { var d = new Date(x.ts); return '<div class="cfl"><span>' + d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) + ' · ' + A.esc(x.name) + '</span><b>' + A.num(x.paid) + ' €' + (x.liters ? ' <small>' + A.num(x.liters, 1) + ' L</small>' : '') + '</b></div>'; }).join('') : '<div class="cnote">Aucun plein noté.</div>') +
          '<button class="copt cfillnow" data-fillnow>➕ J’ai fait le plein</button>';
        body = '<div class="c2col"><div>' + (cars.length > 1 ? '<div class="ctg">Véhicule</div><div class="cgrid">' + cars.map(function (x) { return '<button class="copt' + (x.id === cc.id ? ' on' : '') + '" data-usecar="' + x.id + '">' + A.esc(x.name) + '</button>'; }).join('') + '</div>' : '') +
          '<div class="ctg">⛽ Carburant préféré</div><div class="cgrid">' + A.FUELS.map(function (f) { return '<button class="copt fuel' + (f.key === cc.fuel ? ' on' : '') + '" style="--fc:' + f.color + ';--fi:' + f.ink + '" data-cfuel="' + f.key + '">' + (f.short || f.label) + '</button>'; }).join('') + '</div>' +
          (A.fuelsFor(cc.fuel).indexOf(A.FUEL_INDEX.sp98) >= 0 && cc.fuel !== 'sp98' ? '<div class="ctg">Prendre le SP98 s’il coûte à peine plus</div><div class="cgrid">' + [[0, 'Non'], [0.02, '≤ 2 cts'], [0.05, '≤ 5 cts']].map(function (o) { return '<button class="copt' + ((+cc.prefer98 || 0) === o[0] ? ' on' : '') + '" data-p98="' + o[0] + '">' + o[1] + '</button>'; }).join('') + '</div>' : '') +
          carnet + '</div><div>' + '<div class="ctg">📏 Consommation</div><div class="cseg"><button class="copt' + (cc.consMode === 'km' ? '' : ' on') + '" data-consmode="l">Réservoir connu</button><button class="copt' + (cc.consMode === 'km' ? ' on' : '') + '" data-consmode="km">Autonomie</button></div>' +
          adj('Consommation', A.num(cc.cons, 1) + ' L/100', 'cons') +
          (cc.consMode === 'km' ? adj('Par plein ≈', A.num(Math.round((cc.tank - cc.reserve) * 100 / cc.cons / 10) * 10) + ' km', 'range') + '<div class="cnote">→ environ ' + A.num(cc.tank - cc.reserve) + ' L utilisés entre deux pleins</div>'
            : adj('Réservoir', A.num(cc.tank) + ' L', 'tank')) +
          '<div class="ctg">🎨 Ma position sur la carte</div><button class="copt clookbtn" data-look>' + FuelCursors.svg(cc.icon || 'arrow') + '<span>' + FuelCursors.label(cc.icon || 'arrow') + ' · changer ›</span></button><div class="ccols">' + COLORS.map(function (p) { return '<button class="ccol' + (p[1] === cc.color ? ' on' : '') + '" data-ccolor="' + p[1] + '" data-cname="' + A.esc(p[0]) + '" style="background:' + p[1] + '" aria-label="' + A.esc(p[0]) + '"></button>'; }).join('') +
          '<button class="ccol cperso' + (custom ? ' on' : '') + '" data-wheelopen aria-label="Couleur perso"' + (custom ? ' style="--cc:' + cc.color + '"' : '') + '></button></div></div></div>';
        if (wheel) { // roue chromatique : teinte et intensité sur la roue, clair / foncé sur la barre ; appliqué au curseur à chaque toucher
          var wx = 50 + 50 * wheel.s * Math.sin(wheel.h * Math.PI / 180), wy = 50 - 50 * wheel.s * Math.cos(wheel.h * Math.PI / 180), hx = hslHex(wheel.h, wheel.s, wheel.l);
          head = '<span>🎨 Couleur perso</span>';
          body = '<div class="cwheelbox"><div class="cwheel" data-wheel style="--wl:' + Math.round(wheel.l * 100) + '%"><i style="left:' + wx + '%;top:' + wy + '%;background:' + hx + '"></i></div>' +
            '<div class="cwside"><div class="ctg">Clair / foncé</div><div class="clight" data-light style="background:linear-gradient(90deg,' + hslHex(wheel.h, wheel.s, 0.12) + ',' + hslHex(wheel.h, wheel.s, 0.5) + ',' + hslHex(wheel.h, wheel.s, 0.88) + ')"><i style="left:' + ((wheel.l - 0.12) / 0.76 * 100) + '%"></i></div>' +
            '<div class="cwprev"><span style="background:' + hx + '"></span><b>' + hx + '</b></div></div></div>';
          foot = '<button class="cbig" data-wheelok>✓ Garder cette couleur</button>';
        }
      }
    } else if (step === 'look') { // icône de ma position sur la carte
      var ci = A.car().icon || 'arrow';
      head = '<span>Ma position sur la carte</span>';
      body = '<div class="cicons">' + FuelCursors.list.map(function (x) { return '<button class="' + (x[0] === ci ? 'on' : '') + '" data-icon="' + x[0] + '">' + FuelCursors.svg(x[0]) + '<span>' + x[1] + '</span></button>'; }).join('') + '</div>';
      foot = '<button class="cbig" data-lookok>✓ OK</button>';
    } else if (step === 'notes') {
      var ns = (A.state.notes || []).slice().sort(function (x, y) { return y.ts - x.ts; });
      head = '<span>' + (ns.length ? ns.length + ' note' + (ns.length > 1 ? 's' : '') + ' · la plus récente en haut' : 'Aucune note') + '</span>';
      if (!ns.length) body = '<p class="cmsg">Aucune note pour l’instant. « Dicter une note » : la voiture écoute, la note est rangée avec l’heure et la commune, et se relit sur le téléphone.</p>';
      else if (driving()) body = '<p class="cmsg">🚗 ' + ns.length + ' note' + (ns.length > 1 ? 's' : '') + ' : le texte s’affiche à l’arrêt (les yeux sur la route).</p>';
      else body = ns.slice(0, 8).map(function (n) {
        var d = new Date(n.ts), when = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        return '<div class="cnoteit"><div class="nw">' + A.esc(when) + (n.place ? ' · ' + A.esc(n.place) : '') + '</div><div class="nt">' + A.esc(n.text) + '</div></div>';
      }).join('') + (ns.length > 8 ? '<div class="cnote">… et ' + (ns.length - 8) + ' autres sur le téléphone (Véhicules).</div>' : '');
      foot = '<button class="cbig" data-dictate>🎤 Dicter une note</button>';
    } else if (step === 'pick') {
      var T = A.themes || {}, au = A.state.themeAuto || {}, auto = !!au.on, okP = A.plusThemes();
      // Statique : un thème ; Automatique : le clair touché sert le jour, le sombre touché la nuit (lever / coucher du soleil, tunnels)
      var thm = function (dark) { return '<div class="cthemes">' + Object.keys(T).filter(function (k2) { return !!T[k2].dark === dark && (!T[k2].perso || okP); }).map(function (k2) {
        var t = T[k2], on = auto ? k2 === (au.day || 'jour') || k2 === (au.night || 'nuit') : k2 === A.state.theme;
        return '<button class="cth' + (on ? ' on' : '') + '" data-theme="' + k2 + '" style="background:' + t.bg + ';color:' + t.text + ';border-color:' + (on ? t.accent : t.line) + '"><i style="background:' + t.accent + '"></i>' + '<span>' + t.emoji + ' ' + t.name + '</span></button>'; }).join('') + '</div>'; };
      var rz = A.state.radarZones !== false; fit = true;
      body = '<div class="ctop3"><div class="cfont"><button data-cfs="-1" aria-label="Textes plus petits">A−</button><b>' + Math.round(fontK * 100) + ' %</b><button data-cfs="1" aria-label="Textes plus grands">A+</button></div>' +
        '<div class="cmode2"><button class="copt' + (auto ? '' : ' on') + '" data-tmode="static">Statique</button><button class="copt' + (auto ? ' on' : '') + '" data-tmode="auto">🌗 Auto</button></div>' +
        '<button class="copt crz' + (rz ? ' on' : '') + '" data-rz="' + (rz ? 0 : 1) + '">🚨 Radars : ' + (rz ? 'oui' : 'non') + '</button>' +
        '<button class="copt" data-align>↔️ Aligner la colonne</button></div>' +
        '<div class="cth2"><div><div class="ctg">☀️ Clairs' + (auto ? ' · le jour' : '') + '</div>' + thm(false) + '</div><div><div class="ctg">🌙 Sombres' + (auto ? ' · la nuit' : '') + '</div>' + thm(true) + '</div></div>' +
        (okP ? '<div class="cnote ctip">✏️ Les couleurs de ✨ Perso clair et 🌟 Perso sombre se choisissent sur le téléphone : bouton 🎨 de la carte, puis ✏️ sur le thème.</div>' : '');
    }
    pane.innerHTML = (head ? '<div class="chead">' + head + '</div>' : '') + '<div class="clist' + (fit ? ' cfit' : '') + '">' + body + '</div>' + (foot ? '<div class="cfoot">' + foot + '</div>' : '');
    listEl = pane.querySelector('.clist'); listEl.scrollTop = scrollKeep;
    // écran très bas ou très étroit avec de gros textes : le contenu est réduit juste ce qu'il faut pour que tout reste visible
    if (fit) for (var zk = fontK; zk > 0.7 && listEl.scrollHeight > listEl.clientHeight + 1;) { zk -= 0.05; listEl.style.zoom = zk; }
  }

  // L'écran voiture est recréé quand sa taille change (passage en écran partagé avec le lecteur de musique…) : on mémorise
  // en continu le mode, l'étape, la destination et le guidage en cours, et la page reprend là où elle en était.
  var SESSION = 'fuelmap-carsession';
  function saveSession() {
    try { localStorage.setItem(SESSION, JSON.stringify({ t: Date.now(), mode: mode, step: step, dest: dest, wantStops: routeReady || computing || wantRoute, sel: selected ? selected.id : null })); } catch (e) { }
  }
  function restoreSession() { // vrai si un écran récent (< 10 min) a été repris
    var S = null; try { S = JSON.parse(localStorage.getItem(SESSION) || 'null'); } catch (e) { }
    if (!S || Date.now() - S.t > 10 * 60000 || !FLOWS[S.mode]) return false;
    mode = S.mode; dest = S.dest || null;
    step = S.step === 'map' || FLOWS[mode].some(function (f) { return f[0] === S.step; }) ? S.step : FLOWS[mode][0][0]; // (ancienne étape « Guidage » : début du parcours)
    if (S.sel != null) { var s = A.stations.filter(function (x) { return String(x.id) === String(S.sel); })[0]; if (s) select(s, false); else if (step === 'station') step = FLOWS[mode][0][0]; }
    if (dest && S.wantStops && (step === 'stops' || step === 'map' && mode === 'route')) wantRoute = true; // les arrêts sont recalculés depuis la position actuelle
    log('voiture : écran repris (' + mode + ' › ' + step + ')');
    return true;
  }
  // couleurs du curseur : les 9 teintes de voiture les plus courantes, puis la roue chromatique pour le reste
  var COLORS = [['Blanc', '#f2f2f0'], ['Noir', '#111214'], ['Gris', '#6f7477'], ['Argent', '#b8bbbd'], ['Rouge', '#c0151f'], ['Bleu', '#1f4fa3'], ['Bleu marine', '#1c2b4b'], ['Vert', '#2f7a43'], ['Jaune', '#f0c419']];
  var wheel = null; // { h: 0-360, s: 0-1, l: 0-1 } quand la roue est ouverte
  function hslHex(h, s, l) { var k = function (n) { return (n + h / 30) % 12; }, a = s * Math.min(l, 1 - l), f = function (n) { return l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); }; return '#' + [f(0), f(8), f(4)].map(function (v) { return ('0' + Math.round(v * 255).toString(16)).slice(-2); }).join(''); }
  function hexHsl(hx) {
    var r = parseInt(hx.slice(1, 3), 16) / 255, g = parseInt(hx.slice(3, 5), 16) / 255, b = parseInt(hx.slice(5, 7), 16) / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn, h = 0, s = 0;
    if (d) { s = d / (1 - Math.abs(2 * l - 1)); h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h = (h * 60 + 360) % 360; }
    return { h: h, s: Math.min(1, s), l: Math.max(0.12, Math.min(0.88, l)) };
  }
  // à droite du prix : le SP98 entre parenthèses, quand la voiture l'accepte et que la station en vend
  function p98Side(s, k) { var k98 = A.FUEL_INDEX.sp98; return k !== k98 && A.fuelsFor(A.car().fuel).indexOf(k98) >= 0 && s.p[k98] > 0 ? ' <small class="c98">(SP98 ' + A.price3(s.p[k98]) + ')</small>' : ''; }
  // ce que coûte le plein complet, et ce qu'il faut pour compléter d'après le niveau indiqué (Trajet › Réservoir)
  function fillLine(s, k) {
    var c = A.car(), left = c.tank * (A.state.startE || 0) / 8, need = Math.max(0, c.tank - left), p = s.p[k];
    return '<div class="ln cfill"><i>⛽</i><span>Plein ' + A.num(c.tank) + ' L ≈ <b>' + A.num(c.tank * p, 2) + ' €</b> · compléter ' + A.num(need) + ' L ≈ <b>' + A.num(need * p, 2) + ' €</b> <small>(reste ≈ ' + A.num(left) + ' L)</small></span></div>';
  }
  // SP98 comparé au carburant retenu, quand la voiture l'accepte : « à ce prix, tu peux prendre du 98 » (écart ≤ 3 cts)
  function sp98Tip(s, k) {
    var c = A.car(), k98 = A.FUEL_INDEX.sp98;
    if (k < 0 || k === k98 || A.fuelsFor(c.fuel).indexOf(k98) < 0 || !(s.p[k98] > 0) || A.ageHours(s, k98) > 24 * 7) return '';
    var d = s.p[k98] - s.p[k], liters = Math.max(10, c.tank * (1 - (A.state.startE || 0) / 8)), extra = d * liters;
    return '<div class="ln ctip"><i>💡</i><span>SP98 à ' + A.price3(s.p[k98]) + ' € : ' + (d >= 0 ? '+' : '−') + A.price3(Math.abs(d)) + ' €/L, soit ' + (d >= 0 ? '+' : '−') + A.num(Math.abs(extra), 2) + ' € sur ' + A.num(liters) + ' L' +
      (d <= 0.03 ? ' · <b>à ce prix, tu peux prendre du 98</b>' : '') + '</span></div>';
  }
  // ---- fiche station : 30 jours de prix — la station (couleur du texte), la moyenne à moins de 10 km (rouge), × = prix déclaré
  var charts = {};
  function loadChart(s, k) {
    var key = s.id + ':' + k; charts[key] = '<small>⏳ historique des prix…</small>';
    A.histSeries(s, k, 30).then(function (r) { charts[key] = r ? chartSvg(r) : '<small>Pas d’historique pour cette station.</small>'; }, function () { charts[key] = '<small>Historique indisponible.</small>'; })
      .then(function () { var el = pane.querySelector('[data-chart="' + key + '"]'); if (el) el.innerHTML = charts[key]; });
  }
  function chartSvg(r) {
    var W = 300, H = 92, L = 34, R = 6, T = 6, B = 14, vals = r.own.concat(r.avg).filter(function (v) { return v; });
    if (vals.length < 2) return '<small>Pas assez d’historique.</small>';
    var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), pad = Math.max(0.01, (hi - lo) * 0.15); lo -= pad; hi += pad;
    var n = r.own.length, x = function (i) { return L + (W - L - R) * i / (n - 1); }, y = function (v) { return T + (H - T - B) * (1 - (v - lo) / (hi - lo)); };
    var path = function (a) { var d = '', on = false; a.forEach(function (v, i) { if (v == null) { on = false; return; } d += (on ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); on = true; }); return d; };
    var marks = r.marks.map(function (p) { var X = x(p[0] - r.from), Y = y(p[1]); return '<path d="M' + (X - 3.5) + ' ' + (Y - 3.5) + 'L' + (X + 3.5) + ' ' + (Y + 3.5) + 'M' + (X + 3.5) + ' ' + (Y - 3.5) + 'L' + (X - 3.5) + ' ' + (Y + 3.5) + '" class="cx"/>'; }).join('');
    var last = r.own[n - 1], la = r.avg[n - 1], diff = last && la ? last - la : null;
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" class="csvg" role="img" aria-label="Prix sur 30 jours">' +
      '<text x="' + (L - 4) + '" y="' + (T + 8) + '" class="ax" text-anchor="end">' + A.price3(hi - pad) + '</text><text x="' + (L - 4) + '" y="' + (H - B) + '" class="ax" text-anchor="end">' + A.price3(lo + pad) + '</text>' +
      '<text x="' + L + '" y="' + (H - 2) + '" class="ax">il y a 30 j</text><text x="' + (W - R) + '" y="' + (H - 2) + '" class="ax" text-anchor="end">auj.</text>' +
      (r.n ? '<path d="' + path(r.avg) + '" class="avg"/>' : '') + '<path d="' + path(r.own) + '" class="own"/>' + marks + '</svg>' +
      '<div class="cleg"><span><i class="own"></i>cette station</span>' + (r.n ? '<span><i class="avg"></i>moy. ' + r.n + ' stations à 10 km</span>' : '') + '<span>× prix déclaré</span></div>' +
      (diff != null ? '<div class="cdiff">Aujourd’hui ' + A.price3(last) + ' € · alentour ' + A.price3(la) + ' € <b class="' + (diff > 0.005 ? 'up' : diff < -0.005 ? 'dn' : '') + '">(' + (diff >= 0 ? '+' : '−') + A.price3(Math.abs(diff)) + ' €)</b></div>' : '');
  }
  function setStep(st, m) {
    if (st !== 'setup') wheel = null;
    if (st === 'map' && (m || mode) === 'map') selected = null; // retour à la carte au repos : plus de station sélectionnée (ni son marqueur)
    if (m && m !== mode) { mode = m; scrollKeep = 0; }
    if (st !== step) scrollKeep = 0;
    step = st; render();
    log('voiture : ' + mode + ' › ' + step);
  }
  function startOf(m) { // où l'on arrive en touchant un bouton de la colonne
    if (m === 'map') return 'list';
    if (m === 'route') return !dest ? 'dest' : routeReady || computing ? 'stops' : 'fuel';
    return FLOWS[m][0][0];
  }
  function closeMode() { selected = null; setStep('map', 'map'); if (!track && spd.v > 10) resume('panneau fermé'); } // en roulant, on retrouve la carte qui suit

  // ---- station choisie : marqueur, cible du bouton « Y aller » de l'hôte, carte centrée à droite de la carte flottante
  function select(s, fly) {
    selected = s; window.__carSel = s; A.refreshMap(); // la station choisie a toujours sa pastille (son cadre ne doit pas entourer un point)
    try {
      if (!selMarker) selMarker = L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: '<div class="csel-marker"></div>', iconSize: [0, 0], iconAnchor: [0, 0] }), interactive: false, zIndexOffset: 1000 }).addTo(A.map);
      else selMarker.setLatLng([s.lat, s.lon]);
    } catch (e) { }
    try { if (window.AndroidAuto && window.AndroidAuto.setTarget) { var k = A.pick(s, A.fuelsFor(A.car().fuel)); window.AndroidAuto.setTarget(s.lat, s.lon, plainName(s) + (k >= 0 ? ' · ' + A.price3(s.p[k]) + ' €' : '')); } } catch (e) { }
    if (fly) { track = false; A.setFollow(false); var z = Math.max(A.map.getZoom(), 13); A.map.setView(shifted([s.lat, s.lon], z), z, { animate: false }); }
  }
  function pick(s) { // station touchée (ligne de liste ou pastille sur la carte)
    log('voiture : station choisie ' + s.id + ' ' + s.ville);
    if (mode === 'route' && step === 'stops') { select(s, true); render(); return; } // arrêt du trajet : on le montre, on reste dans le trajet
    if (mode !== 'shortage') mode = 'map';
    selected = s; setStep('station'); select(s, true);
  }
  // (avant la 1.8.9 le panneau ne couvrait que la gauche et l'on décalait le centre ; il prend maintenant toute la place libre)
  function shifted(ll) { return ll; }

  // ---- ma position : le curseur choisi (🚗 Ma voiture › Position ; flèche, citadine, scooter gratuits, les autres avec Plus),
  // tourné dans le sens de la marche. Si la carte tourne elle-même (sens de la route en haut), les deux rotations s'annulent : il
  // pointe toujours vers le haut de l'écran.
  var meMk = null, root = document.documentElement;
  function drawMe() {
    var f = A && A.fix; if (!f || !A.map || !window.FuelCursors) return;
    var k = A.car().icon || 'arrow', P = window.__fuelmapPlus; if (P && !P.has('icons') && !P.freeIcon(k)) k = 'arrow';
    var ic = function () { return L.divIcon({ className: '', html: '<div class="cme" style="transform:rotate(' + (hdg.v || 0) + 'deg)">' + FuelCursors.svg(k) + '</div>', iconSize: [0, 0], iconAnchor: [0, 0] }); };
    if (!meMk) meMk = L.marker([f.lat, f.lon], { icon: ic(), interactive: false, keyboard: false, zIndexOffset: 1200 }).addTo(A.map);
    else { meMk.setLatLng([f.lat, f.lon]); if (meMk._k !== k) meMk.setIcon(ic()); }
    meMk._k = k; var e = meMk.getElement(); if (e && e.firstChild) e.firstChild.style.transform = 'rotate(' + (hdg.v || 0) + 'deg)'; // même élément : il tourne en même temps que la carte
  }
  // ---- orientation (1.9.6, demande de Denis) : « cap » = la carte tourne, le sens de la route est en haut (d'office) ; « nord » = nord en
  // haut, seule la voiture tourne. Bouton rond au-dessus de 🎨 (flèche / N), choix mémorisé. C'est un simple affichage, pas un guidage.
  // La carte devient un grand carré (html.crot) dont le centre est la voiture, aux 2/3 de la hauteur : on voit plus loin devant.
  // flat = trajet entier affiché : nord en haut, sans rotation, jusqu'à ce que la carte suive de nouveau la voiture.
  var orient = 'cap'; try { orient = localStorage.getItem('fuelmap-carorient') === 'nord' ? 'nord' : 'cap'; } catch (e) { }
  var hdg = { v: null, map: 0, at: null }, box = null, flat = false; // v = cap de la voiture, map = rotation de la carte (degrés cumulés, sans tour complet)
  function turned() { return root.classList.contains('crot'); }
  function near180(d) { return ((d % 360) + 540) % 360 - 180; } // plus court chemin
  function heading(f) { // cap : celui du GPS ; à défaut, la direction entre deux positions. À l'arrêt il ne change pas.
    var h = null, p = hdg.at, d = p ? A.haversine(p.lat, p.lon, f.lat, f.lon) * 1000 : 0, kmh = f.speed != null && !isNaN(f.speed) ? f.speed * 3.6 : spd.v;
    if (kmh > 6 && f.heading != null && !isNaN(f.heading)) h = f.heading;
    else if (kmh > 6 && p && d > 12 && d < 500) { var r = Math.PI / 180, dl = (f.lon - p.lon) * r; h = Math.atan2(Math.sin(dl) * Math.cos(f.lat * r), Math.cos(p.lat * r) * Math.sin(f.lat * r) - Math.sin(p.lat * r) * Math.cos(f.lat * r) * Math.cos(dl)) / r; }
    if (!p || d > 12) hdg.at = { lat: f.lat, lon: f.lon };
    if (h == null) return;
    if (hdg.v == null) { hdg.v = near180(h); return; }
    var x = near180(h - hdg.v); if (Math.abs(x) >= 2) hdg.v += x; // sous 2°, c'est le GPS qui tremble
  }
  function turnMap(deg) {
    var d = near180(deg - hdg.map); if (Math.abs(d) < 0.5) return; hdg.map += d;
    root.style.setProperty('--nav-rot', -hdg.map + 'deg'); window.__mapRotation = hdg.map * Math.PI / 180;
    if (Math.abs(d) > 4) A.refreshMap(); // les prix et les noms se redessinent droits tout de suite
  }
  function geometry() {
    var px = function (v) { return parseFloat(getComputedStyle(root).getPropertyValue(v)) || 0; };
    var l = px('--stable-l') + px('--rail'), r = innerWidth - px('--stable-r'), h = innerHeight, cx = l + Math.max(0, r - l) / 2, cy = h * 0.66;
    var S = 2 * Math.ceil(Math.hypot(Math.max(cx - l, innerWidth - cx), Math.max(cy, h - cy))) + 8; // le carré couvre toute la partie libre, quel que soit l'angle
    box = { l: l, r: r, h: h, cx: cx, cy: cy, S: S };
    root.style.setProperty('--nav-s', S + 'px'); root.style.setProperty('--nav-x', Math.round(cx - S / 2) + 'px'); root.style.setProperty('--nav-y', Math.round(cy - S / 2) + 'px');
  }
  function layTurn() { // pose ou retire la carte tournée selon le choix ; le lieu montré ne change pas
    var want = orient === 'cap' && !flat; if (!A || !A.map) return; if (!want && !turned()) return;
    if (want) geometry(); else { hdg.map = 0; window.__mapRotation = 0; root.style.setProperty('--nav-rot', '0deg'); }
    root.classList.toggle('crot', want); A.map.invalidateSize({ animate: false });
  }
  function toScreen(cp) { // point de la carte → point de l'écran, rotation comprise
    var s = A.map.getSize(), x = cp.x - s.x / 2, y = cp.y - s.y / 2, a = hdg.map * Math.PI / 180, c = Math.cos(a), n = Math.sin(a);
    return { x: box.cx + x * c + y * n, y: box.cy - x * n + y * c };
  }
  // la carte tournée est plus grande que l'écran : « à l'écran » = dans la partie libre, pas dans les limites de Leaflet
  window.__carSeen = function () {
    if (!A || !turned() || !box) return null;
    return function (s) { var p = toScreen(A.map.latLngToContainerPoint([s.lat, s.lon])); return p.x >= box.l && p.x <= box.r && p.y >= 0 && p.y <= box.h; };
  };
  function drawNorth() { // montre l'orientation actuelle ; un toucher passe à l'autre
    var cap = orient === 'cap'; if (northBox._o === orient) return; northBox._o = orient;
    northBox.innerHTML = cap ? '<svg viewBox="0 0 24 24" width="30" height="30"><path d="M12 2.5 19.5 20.5 12 16.8 4.5 20.5Z" fill="var(--accent)" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>'
      : '<svg viewBox="0 0 24 24" width="32" height="32"><path d="M12 1 16 7.6H8Z" fill="#ff3b30"/><path d="M8 22V10.5L16 22V10.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    northBox.setAttribute('aria-label', cap ? 'Sens de la route en haut. Toucher pour mettre le nord en haut' : 'Nord en haut. Toucher pour mettre le sens de la route en haut');
  }
  northBox.addEventListener('click', function () {
    orient = orient === 'cap' ? 'nord' : 'cap'; try { localStorage.setItem('fuelmap-carorient', orient); } catch (e) { }
    log('voiture : orientation ' + orient); flat = false; layTurn(); if (A.fix) { track = true; followMe(true); } render();
    A.toast(orient === 'cap' ? '⬆️ Sens de la route en haut' : '🧭 Nord en haut');
  });
  // ---- la carte suit la voiture (1.9.1, demande de Denis) : d'office, et son zoom dépend de la vitesse (en ville on voit le quartier, sur
  // autoroute ~25 km). Déplacer la carte du doigt (ou toucher une station) la décroche ; en roulant, elle reprend toute seule après
  // 15 s sans toucher l'écran (30 s pour « Voir le trajet »), dès qu'on ferme un panneau, ou avec le bouton « ma position » de l'hôte.
  // Jusqu'à la 1.9.5 elle ne reprenait JAMAIS quand un trajet était affiché : plus de suivi ni de zoom de tout le voyage.
  var track = true, touched = 0, RESUME_MS = 15000;
  var spd = { v: 0, t: 0, at: null, moved: false, bias: 0, zt: 0 }; // v = vitesse lissée (km/h) ; bias = zoom choisi à la main, gardé en plus ou en moins
  var ZOOMS = [[25, 13.5], [50, 13], [80, 12.25], [110, 11.5], [130, 11]]; // assez large pour voir des prix, même en ville
  function speedIn(f) { // vitesse lissée sur ~6 s : un feu rouge ou un coup de frein ne fait pas bouger le zoom
    var now = Date.now(), dt = spd.t ? (now - spd.t) / 1000 : 0, x = f.speed != null && !isNaN(f.speed) ? f.speed * 3.6 : null;
    if (x == null) x = spd.at && dt > 0.3 && dt < 20 ? Math.min(200, A.haversine(f.lat, f.lon, spd.at.lat, spd.at.lon) / dt * 3600) : spd.v; // GPS sans vitesse : distance / temps
    spd.v += (x - spd.v) * (1 - Math.exp(-Math.min(dt, 10) / 6)); spd.t = now; spd.at = { lat: f.lat, lon: f.lon };
    if (spd.v > 10) spd.moved = true;
  }
  function speedZoom() {
    var v = spd.v, Z = ZOOMS, z = v <= Z[0][0] ? Z[0][1] : Z[Z.length - 1][1];
    for (var i = 1; i < Z.length; i++) if (v > Z[i - 1][0] && v <= Z[i][0]) z = Z[i - 1][1] + (v - Z[i - 1][0]) / (Z[i][0] - Z[i - 1][0]) * (Z[i][1] - Z[i - 1][1]);
    return Math.max(8, Math.min(17, Math.round((z + spd.bias) * 4) / 4));
  }
  function keepZoom(z) { if (track && spd.moved) { spd.bias = 0; spd.bias = Math.max(-3, Math.min(3, z - speedZoom())); } } // zoom à la main pendant le suivi : on garde l'écart
  function followMe(force) {
    var f = A.fix, m = A.map; if (!f || pz || m._animatingZoom) return; A.setFollow(false);
    if (turned() && hdg.v != null) turnMap(hdg.v);
    var now = Date.now(), cur = m.getZoom(), z = cur;
    if (spd.moved) { var w = speedZoom(); if (force || Math.abs(w - cur) >= 0.5 && now - spd.zt > 4000) { z = w; spd.zt = now; } } // par petits pas, au plus un toutes les 4 s
    else if (force) z = Math.max(13, cur);
    if (z !== cur) log('voiture : zoom ' + z + ' à ' + Math.round(spd.v) + ' km/h');
    if (force) m.setView([f.lat, f.lon], z, { animate: false });
    else if (z !== cur) m.setView([f.lat, f.lon], z, { animate: true });
    else m.panTo([f.lat, f.lon], { animate: true, duration: 0.9, easeLinearity: 1 });
  }
  function resume(why) { track = true; flat = false; layTurn(); log('voiture : la carte suit de nouveau la voiture (' + why + ')'); followMe(true); }
  function onFix() {
    var seen = step === 'map' || step === 'list' && mode === 'map'; // un panneau couvre la carte : inutile de la bouger
    if (!track && step === 'map' && !align && spd.v > 10 && Date.now() - touched > RESUME_MS) { resume('15 s sans toucher'); return; }
    if (track && seen) followMe(false);
  }
  function recenter() {
    track = true; flat = false; spd.bias = 0; A.setFollow(false); layTurn(); log('voiture : la carte suit la position');
    if (A.fix) followMe(true); else A.locate().then(function () { followMe(true); }).catch(function () { });
  }

  // ---- trajet : calcul depuis la position de la voiture, une fois la destination et le niveau de carburant donnés
  function compute() {
    var f = A.fix; wantRoute = true; routeReady = false; routeErr = null;
    if (!A.state.cars.length) { routeErr = 'Aucun véhicule : renseigne-le dans FuelMap sur le téléphone.'; render(); return; }
    if (!dest || !f || !A.stations.length) { render(); return; } // repris à l'arrivée du GPS ou des prix
    F.setPlace('from', { label: 'Ma position', lat: f.lat, lon: f.lon, gps: true }); F.setPlace('to', dest);
    computing = true; selected = null; render();
    F.compute();
  }
  function setDest(p) {
    log('voiture : destination ' + (p ? p.label + ' (' + p.lat + ',' + p.lon + ')' : 'effacée'));
    dest = p ? { label: p.label, lat: +p.lat, lon: +p.lon } : null; selected = null; routeErr = null; routeReady = false; wantRoute = false;
    setStep(dest ? 'fuel' : 'dest', 'route'); // avant de partir : le niveau du réservoir
  }

  pane.addEventListener('click', function (e) {
    var t;
    if (e.target.closest('[data-sort]')) { sortAsc = !sortAsc; scrollKeep = 0; render(); return; }
    if (e.target.closest('[data-look]')) { setStep('look'); return; }
    if (e.target.closest('[data-lookok]')) { setStep('setup'); return; }
    if ((t = e.target.closest('[data-icon]'))) { A.updateCar({ icon: t.getAttribute('data-icon') }); render(); return; }
    if (e.target.closest('[data-dictate]')) { try { if (window.AndroidAuto && window.AndroidAuto.note) window.AndroidAuto.note(); else A.toast('Dictée disponible dans la voiture'); } catch (err) { } return; }
    if ((t = e.target.closest('[data-hw]'))) { var hp = (A.state.places || []).filter(function (x) { return x.kind === t.getAttribute('data-hw'); })[0]; if (hp) setDest({ label: hp.label, lat: hp.lat, lon: hp.lon }); return; }
    if (e.target.closest('[data-keep]') && dest) { // garde la destination dans « Mes lieux » (partagé avec le téléphone)
      (A.state.places = A.state.places || []).push({ name: short(dest.label).slice(0, 18), label: dest.label, lat: dest.lat, lon: dest.lon }); A.save(); A.toast('⭐ ' + short(dest.label) + ' gardé dans tes lieux'); render(); return;
    }
    if (e.target.closest('[data-search]')) { try { if (window.AndroidAuto && window.AndroidAuto.search) window.AndroidAuto.search(); else A.toast('Recherche disponible dans la voiture'); } catch (err) { } return; }
    if (e.target.closest('[data-askagenda]')) { try { window.AndroidAuto.askAgenda(); } catch (err) { } return; }
    if ((t = e.target.closest('[data-agenda]'))) {
      var ev = agendaEv[+t.getAttribute('data-agenda')]; if (!ev) return; var l2 = t.querySelector('.l2 span'); l2.textContent = '⏳ Recherche du lieu…';
      A.findPlace(ev.where).then(function (p) { log('voiture : destination agenda ' + ev.where); setDest(p); }).catch(function (err) { l2.textContent = '⚠️ ' + err.message; });
      return;
    }
    if ((t = e.target.closest('[data-dest]'))) { var ch = pane._choices[+t.getAttribute('data-dest')]; if (ch) setDest(ch.p); return; }
    if ((t = e.target.closest('[data-e]'))) { var v = +t.getAttribute('data-e'); if (v === A.state.startE) v--; A.state.startE = Math.max(0, Math.min(8, v)); A.save(); render(); return; }
    if (e.target.closest('[data-calc]')) { setStep('stops'); compute(); return; }
    if ((t = e.target.closest('[data-send]'))) { // envoi à la dernière appli GPS lancée (Google Maps, Waze…)
      var v = t.getAttribute('data-send'), P = navPlan(), rr2 = routeRows();
      if (v === 'all') aaNav({ stops: P.stops, dest: P.dest, variant: FULL_TRIP });
      else if (v === 'dest') { if (P.dest) aaNav({ stops: [], dest: P.dest }); }
      else { var xs = rr2 && rr2.list.filter(function (x) { return x.idx === +v; })[0]; if (xs) aaNav({ stops: [navPt(xs.s)], dest: null }); }
      return;
    }
    if (e.target.closest('[data-tripview]')) { tripView(); return; }
    if (e.target.closest('[data-refresh]')) { // passé devant une station en rupture : on relit les prix publiés
      log('voiture : actualisation des prix (fiche station)'); A.toast('🔄 Actualisation des prix…');
      A.refreshPrices().then(function () { if (selected) { var s2 = A.stations.filter(function (x) { return String(x.id) === String(selected.id); })[0]; if (s2) select(s2, false); } render(); }).catch(function () { A.toast('⚠️ Prix injoignables'); });
      return;
    }
    if (e.target.closest('[data-go]')) { if (selected) aaNav({ stops: [navPt(selected)], dest: null }); return; }
    if ((t = e.target.closest('[data-usecar]'))) { A.useCar(t.getAttribute('data-usecar')); render(); return; }
    if (e.target.closest('[data-fillnow]')) { // plein noté depuis la voiture : la station la plus proche (moins de 2 km)
      var o2 = origin(), near = A.stations.map(function (x) { return { s: x, d: A.haversine(o2.lat, o2.lon, x.lat, x.lon) }; }).filter(function (x) { return x.d < 2; }).sort(function (x, y) { return x.d - y.d; })[0];
      if (near && window.__fuelmapFill) window.__fuelmapFill.open(near.s, false); else A.toast('Aucune station à moins de 2 km'); return;
    }
    if ((t = e.target.closest('[data-p98]'))) { A.updateCar({ prefer98: +t.getAttribute('data-p98') }); render(); return; }
    if ((t = e.target.closest('[data-consmode]'))) { A.updateCar({ consMode: t.getAttribute('data-consmode') }); render(); return; }
    if ((t = e.target.closest('[data-cfuel]'))) { A.updateCar({ fuel: t.getAttribute('data-cfuel') }); render(); return; }
    if ((t = e.target.closest('[data-adj]'))) {
      var cc = A.car(), d = +t.getAttribute('data-d'), key = t.getAttribute('data-adj');
      if (key === 'range') { var r0 = Math.round((cc.tank - cc.reserve) * 100 / cc.cons / 10) * 10, r1 = Math.max(100, Math.min(2500, r0 + d * 10)); A.updateCar({ tank: Math.round((r1 * cc.cons / 100 + cc.reserve) * 10) / 10 }); render(); return; } // km par plein → carburant utilisable → réservoir
      if (key === 'cons') A.updateCar({ cons: Math.round(Math.max(1, Math.min(40, cc.cons + d * 0.1)) * 10) / 10 });
      else A.updateCar({ tank: Math.max(5, Math.min(200, Math.round(cc.tank) + d)), reserve: Math.min(cc.reserve, (Math.round(cc.tank) + d) / 2) });
      render(); return;
    }
    if (e.target.closest('[data-wheelopen]')) { wheel = hexHsl(A.car().color || '#3b82f6'); render(); return; }
    if (e.target.closest('[data-wheelok]')) { wheel = null; render(); return; }
    if ((t = e.target.closest('[data-wheel]')) || (t = e.target.closest('[data-light]'))) {
      var r = t.getBoundingClientRect();
      if (t.hasAttribute('data-wheel')) { var dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2); wheel.h = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360; wheel.s = Math.min(1, Math.hypot(dx, dy) / (r.width / 2)); }
      else wheel.l = 0.12 + 0.76 * Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
      A.updateCar({ color: hslHex(wheel.h, wheel.s, wheel.l), paint: 'Couleur perso' }); render(); return;
    }
    if ((t = e.target.closest('[data-ccolor]'))) { A.updateCar({ color: t.getAttribute('data-ccolor'), paint: t.getAttribute('data-cname') }); render(); return; }
    if ((t = e.target.closest('button[data-theme]'))) { A.setTheme(t.getAttribute('data-theme')); render(); return; }
    if (e.target.closest('[data-align]')) { alignOpen(); return; }
    if ((t = e.target.closest('[data-cfs]'))) {
      var fi = FONTS.indexOf(fontK); if (fi < 0) fi = 0; fi = Math.max(0, Math.min(FONTS.length - 1, fi + +t.getAttribute('data-cfs')));
      fontK = FONTS[fi]; try { localStorage.setItem('fuelmap-carfont', String(fontK)); } catch (err) { } applyFont(); render(); return;
    }
    if ((t = e.target.closest('[data-rz]'))) { A.state.radarZones = t.getAttribute('data-rz') === '1'; A.save(); if (window.FuelSafety) FuelSafety.zonesOn(A.state.radarZones); render(); return; }
    if ((t = e.target.closest('[data-tmode]'))) { A.setThemeAuto(t.getAttribute('data-tmode') === 'auto'); render(); return; }
    if ((t = e.target.closest('[data-sid]'))) { var s = A.stations.filter(function (x) { return String(x.id) === t.getAttribute('data-sid'); })[0]; if (s) pick(s); }
  });
  steps.addEventListener('click', function (e) {
    var b = e.target.closest('[data-step]'); if (!b) return; var st = b.getAttribute('data-step');
    if (st === 'close') closeMode(); else setStep(st);
  });
  chip.addEventListener('click', function () { if (mode === 'route') { setStep('stops'); return; } if (A.stations.length && viewStations().length) setStep('list'); });
  rail.addEventListener('click', function (e) {
    var b = e.target.closest('[data-rail]'); if (!b) return; var m = b.getAttribute('data-rail');
    if (m === 'zin' || m === 'zout') { zoomBy(m === 'zin' ? 1 : -1); return; }
    if (m === mode && panelStep()) closeMode(); else setStep(startOf(m), m);
  });

  // ---- « les yeux sur la route » : en roulant, plus de 6 touchers ou gestes en 10 s → écran bloqué 3 s, avec une barre qui se vide
  var lock = { until: 0, hits: [], lastGesture: 0, test: false };
  function driving() { var f = A && A.fix; return lock.test || !!(f && f.speed != null && f.speed * 3.6 > 8); }
  function locked() { return Date.now() < lock.until; }
  function spend() { // compte une action ; false = refusée (écran bloqué)
    if (locked()) return false;
    if (!A || !driving()) return true;
    var now = Date.now(); lock.hits = lock.hits.filter(function (t) { return now - t < 10000; }); lock.hits.push(now);
    if (lock.hits.length > 6) { lock.hits = []; lock.until = now + 3000; lockShow(); return false; }
    return true;
  }
  function gesture() { touched = Date.now(); var now = touched, fresh = now - lock.lastGesture > 700; lock.lastGesture = now; return fresh ? spend() : !locked(); } // un glisser = une action, pas une par événement
  function lockShow() {
    log('voiture : écran bloqué 3 s (trop de touchers en roulant)');
    lockBox.innerHTML = '<div><b>🚗 Les yeux sur la route</b><small>L\'écran se débloque dans un instant</small><span class="bar"><i></i></span></div>'; lockBox.hidden = false;
    setTimeout(function () { lockBox.hidden = true; }, 3000);
  }
  document.addEventListener('click', function (e) { if (!spend()) { e.stopPropagation(); e.preventDefault(); } }, true);
  document.addEventListener('pointerdown', function (e) { // repère visuel du toucher : on voit tout de suite que l'écran a réagi
    lastX = e.clientX; touched = Date.now(); if (locked()) return;
    var r = document.createElement('i'); r.className = 'ctap'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px'; document.body.appendChild(r);
    setTimeout(function () { r.remove(); }, 450);
  }, true);

  // ---- toucher une pastille quand la carte est tournée : Leaflet ne sait pas défaire la rotation et viserait à côté. On place chaque
  // pastille à l'écran et on prend la plus proche du doigt.
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || !A || !A.map || !turned() || !box || !A.map.getContainer().contains(e.target)) return;
    e.stopPropagation(); e.preventDefault();
    var hs = A.stationHits ? A.stationHits() : [], best = null, bd = 44 * 44;
    hs.forEach(function (h) { var q = toScreen(A.map.layerPointToContainerPoint(L.point(h.x, h.y))), dx = q.x - e.clientX, dy = q.y - e.clientY, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = h.s; } });
    if (best) pick(best);
  }, true);

  // ---- gestes renvoyés par l'hôte Android Auto (CarWebSurface). L'hôte ne dit pas où le doigt est posé :
  // une liste est affichée → le glisser la fait défiler ; sinon il déplace la carte. Le pincer zoome toujours la carte.
  var pdx = 0, pdy = 0, panRaf = 0, panEnd = null;
  function panMap(dx, dy) {
    track = false; // déplacer la carte du doigt : on arrête de suivre la voiture
    if (turned()) { var a = hdg.map * Math.PI / 180, c = Math.cos(a), n = Math.sin(a), rx = dx * c - dy * n; dy = dx * n + dy * c; dx = rx; } // carte tournée : le geste est remis dans son repère
    pdx += dx; pdy += dy;
    if (!panRaf) panRaf = requestAnimationFrame(function () {
      panRaf = 0; var m = A.map, off = L.point(pdx, pdy); pdx = pdy = 0;
      A.setFollow(false);
      if (m._rawPanBy) { m._rawPanBy(off); m.fire('move'); } else m.panBy(off, { animate: false }); // un seul redessin complet, à la fin du geste
      clearTimeout(panEnd); panEnd = setTimeout(function () { m.fire('moveend'); }, 120);
    });
  }
  function scroller() {
    var fs = document.querySelector('#fillSheet:not([hidden]) .fs-card'); if (fs) return fs;
    return panelStep() && listEl && listEl.scrollHeight > listEl.clientHeight + 4 ? listEl : null;
  }
  function scroll(dx, dy) { if (!gesture()) return; if (align) { alignMove(-dx); return; } var e = scroller(); if (e) e.scrollTop += dy; else panMap(dx, dy); }
  function fling(vx, vy) { if (!gesture() || align) return; var e = scroller(); if (e) e.scrollBy({ top: -vy / 4, behavior: 'smooth' }); else panMap(-vx / 8, -vy / 8); }
  // ---- 🎨 Thème › « Aligner la colonne » (1.9.3, idée de Denis) : chacun pose la colonne où il veut. Android Auto ne dit pas où est le
  // doigt pendant un glisser : dans ce mode, TOUT glissement déplace donc la colonne. Un toucher la pose à cet endroit ; ◀ ▶ = réglage
  // fin ; Auto = juste après le panneau d'Android Auto. Enregistré tout de suite, pour cette taille d'écran (__fuelmap.carAlign).
  var align = null, alignT = null;
  function alignOpen() {
    setStep('map', 'map'); align = { x: __fuelmap.carAlign().left, down: null }; log('voiture : réglage de la colonne');
    alignBox.innerHTML = '<div class="cal"><b>↔️ Glisse la colonne où tu veux</b><small>ou touche l\'endroit voulu</small><div><button data-al="-8" aria-label="Vers la gauche">◀</button><button data-al="8" aria-label="Vers la droite">▶</button><button data-al="auto">Auto</button><button class="ok" data-al="ok">✓ OK</button></div></div>';
    alignBox.hidden = false; document.documentElement.classList.add('calign'); alignState();
  }
  function alignState() { var b = alignBox.querySelector('[data-al="auto"]'); if (b) b.classList.toggle('on', !__fuelmap.carAlign().manual); }
  function alignClamp(x) { var r = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--stable-r')) || 0; return Math.max(0, Math.min(Math.max(0, innerWidth - r - 310), x)); }
  function alignMove(dx) { // pendant le geste seule la colonne bouge (fluide) ; la carte se recale à la fin
    if (!align) return; align.x = alignClamp(align.x + dx);
    rail.style.transform = 'translateX(' + (align.x - rail.offsetLeft) + 'px)'; clearTimeout(alignT); alignT = setTimeout(alignSave, 200);
  }
  function alignSave() { clearTimeout(alignT); alignT = null; if (!align) return; rail.style.transform = ''; __fuelmap.carAlign(align.x); alignState(); render(); }
  function alignClose() {
    if (!align) return; if (alignT) alignSave(); var c = __fuelmap.carAlign(); align = null; alignBox.hidden = true; document.documentElement.classList.remove('calign'); render();
    log('voiture : colonne à ' + Math.round(c.left) + ' px (' + (c.manual ? 'à la main' : 'automatique') + ', hôte ' + Math.round(c.host) + ', écran ' + innerWidth + '×' + innerHeight + ')');
    A.toast(c.manual ? '✓ Place de la colonne enregistrée' : '✓ Colonne placée automatiquement');
  }
  alignBox.addEventListener('pointerdown', function (e) { if (align && !e.target.closest('.cal')) align.down = { x: e.clientX, moved: false }; });
  alignBox.addEventListener('pointermove', function (e) { // écran tactile direct (navigateur) : le doigt est connu
    if (!align || !align.down) return; var dx = e.clientX - align.down.x; if (!align.down.moved && Math.abs(dx) < 6) return;
    align.down.moved = true; align.down.x = e.clientX; alignMove(dx);
  });
  alignBox.addEventListener('click', function (e) {
    if (!align) return; var b = e.target.closest('[data-al]'), v = b && b.getAttribute('data-al'), d = align.down; align.down = null;
    if (v === 'ok') alignClose();
    else if (v === 'auto') { clearTimeout(alignT); alignT = null; rail.style.transform = ''; align.x = __fuelmap.carAlign(null).left; alignState(); render(); }
    else if (v) alignMove(+v);
    else if (!e.target.closest('.cal') && !(d && d.moved)) { align.x = alignClamp(e.clientX - rail.offsetWidth / 2); alignSave(); }
  });
  // Pincer continu, comme le pincer tactile de Leaflet : la carte suit le doigt image par image (map._move « pinch »),
  // puis se cale au quart de niveau à la fin du geste. Le point sous les doigts reste en place.
  var pz = null, pzRaf = 0, pzEnd = null;
  function zoom(scale, x, y) {
    if (align || !(scale > 0) || !gesture()) return;
    var m = A.map;
    if (!pz) {
      var dpr = window.devicePixelRatio || 1, r = m.getContainer().getBoundingClientRect();
      var p = track || turned() || x == null ? m.getSize().divideBy(2) : L.point(x / dpr - r.left, y / dpr - r.top); // carte tournée ou suivie : on zoome autour de la voiture
      pz = { z: m.getZoom(), p: p, ll: m.containerPointToLatLng(p) };
      A.setFollow(false); if (m._stop) m._stop(); m._moveStart(true, false);
    }
    pz.z = Math.max(m.getMinZoom(), Math.min(m.getMaxZoom(), pz.z + Math.log(scale) / Math.LN2));
    if (!pzRaf) pzRaf = requestAnimationFrame(function () {
      pzRaf = 0; if (!pz) return;
      var c = m.unproject(m.project(pz.ll, pz.z).subtract(pz.p.subtract(m.getSize().divideBy(2))), pz.z);
      m._move(c, pz.z, { pinch: true, round: false });
    });
    clearTimeout(pzEnd); pzEnd = setTimeout(endPinch, 220);
  }
  function endPinch() { if (!pz) return; var m = A.map, z = pz.z; pz = null; cancelAnimationFrame(pzRaf); pzRaf = 0; z = m._limitZoom(z); m._resetView(m.getCenter(), z); keepZoom(z); } // comme la fin d'un pincer Leaflet
  function zoomBy(d) { var m = A.map; A.setFollow(false); var z = m._limitZoom(Math.round(m.getZoom()) + d); m.setZoom(z); keepZoom(z); }

  // ---- la commune où l'on est (en haut à gauche de la carte) : pour se repérer d'un coup d'œil. Demandée au service d'adresses
  // tous les ~600 m (Géoplateforme IGN, puis l'ancienne API Adresse, puis Photon hors de France).
  var town = { name: '', at: null, t: 0, busy: false };
  function updateTown() {
    var f = A.fix; if (!f || town.busy) return;
    if (town.at && A.haversine(f.lat, f.lon, town.at.lat, town.at.lon) < 0.6 && Date.now() - town.t < 300000) return;
    town.busy = true; town.at = { lat: f.lat, lon: f.lon }; town.t = Date.now();
    var q = '?lon=' + f.lon.toFixed(5) + '&lat=' + f.lat.toFixed(5) + '&limit=1';
    var fr = function (base) { return fetch(base + q).then(function (r) { return r.json(); }).then(function (j) { var p = j.features && j.features[0] && j.features[0].properties; if (!p || !p.city) throw new Error('vide'); return p.city; }); };
    fr('https://data.geopf.fr/geocodage/reverse')
      .catch(function () { return fetch('https://photon.komoot.io/reverse' + q + '&lang=fr').then(function (r) { return r.json(); }).then(function (j) { var p = j.features && j.features[0] && j.features[0].properties; return p ? p.city || p.town || p.village || p.name || '' : ''; }); })
      .then(function (n) { if (n && n !== town.name) { town.name = n; log('voiture : commune ' + n); render(); } }, function () { })
      .then(function () { town.busy = false; });
  }
  function viewSize() { // « ↔ 25 km · ↕ 15 km » : ce que couvre la carte affichée
    if (turned() && box) { var kmpx = 40075.017 * Math.cos(A.map.getCenter().lat * Math.PI / 180) / 256 / Math.pow(2, A.map.getZoom()), g = function (d) { return A.num(d, d < 10 ? 1 : 0); }; return '↔ ' + g((box.r - box.l) * kmpx) + ' km · ↕ ' + g(box.h * kmpx) + ' km'; }
    var b = A.map.getBounds(), c = b.getCenter(), w = A.haversine(c.lat, b.getWest(), c.lat, b.getEast()), h = A.haversine(b.getNorth(), c.lng, b.getSouth(), c.lng);
    var f = function (d) { return d < 10 ? A.num(d, 1) : A.num(d, 0); };
    return '↔ ' + f(w) + ' km · ↕ ' + f(h) + ' km';
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(render, 150); }
  function start() {
    if (!ready()) { setTimeout(start, 200); return; }
    var m = A.map, root = document.documentElement;
    root.setAttribute('data-carui', '');
    m.options.zoomSnap = 0.25; // pincer : on garde le niveau choisi au quart près au lieu de sauter d'un niveau entier
    pane.hidden = false; rail.hidden = false;
    // Espace vide au démarrage : la page naît parfois avant que l'écran virtuel ait sa taille définitive, et la carte garde
    // l'ancienne taille. On la recale dès que son cadre change, quelle qu'en soit la cause.
    var sizes = 0;
    try { new ResizeObserver(function () { var c = m.getContainer(); if (sizes++ < 6) log('voiture : cadre carte ' + c.clientWidth + '×' + c.clientHeight + ' (fenêtre ' + innerWidth + '×' + innerHeight + ')'); m.invalidateSize({ animate: false }); }).observe(m.getContainer()); } catch (e) { }
    var centered = false, center = function () { // au premier point GPS : la carte sur la voiture
      if (centered) return; var f = A.fix;
      if (f) { centered = true; m.setView(shifted([f.lat, f.lon], 13), 13); }
    };
    layTurn(); center();
    ['fuelmap:insets', 'fuelmap:state'].forEach(function (n) { document.addEventListener(n, function () { if (turned()) layTurn(); }); }); window.addEventListener('resize', function () { if (turned()) layTurn(); });
    document.addEventListener('fuelmap:stations', function () { schedule(); if (wantRoute && !computing && !routeReady && !routeErr) compute(); });
    document.addEventListener('fuelmap:fix', function () {
      speedIn(A.fix); heading(A.fix); center(); drawMe(); onFix(); updateTown(); plusCheck();
      if (wantRoute && !computing && !routeReady && !routeErr) compute();
      else if (step === 'list' && (!listEl || listEl.scrollTop < 10)) schedule();
    });
    document.addEventListener('fuelmap:route', function (e) {
      if (computing) {
        computing = false; routeErr = e.detail && e.detail.error || null; routeReady = !routeErr; wantRoute = false; selected = null; render();
        var R = A.route; if (routeReady && R && R.bounds) fitTrip(false); // prêt pour « Voir le trajet » (le panneau des arrêts le recouvre d'ici là)
      }
      schedule();
    });
    m.on('moveend', function () { if (mode === 'map' && (step === 'map' || step === 'list')) schedule(); });
    window.addEventListener('resize', schedule);
    document.addEventListener('fuelmap:state', schedule); // réglages changés sur le téléphone (véhicule, couleur, thème…)
    setInterval(render, 60000); // les âges « il y a x h » vieillissent
    setTimeout(function () { if (!A.fix) render(); }, 12500);
    // trajet préparé sur le téléphone il y a peu : on le propose d'office, en commençant par le niveau du réservoir
    var lr = A.state.lastRoute;
    if (restoreSession()) { if (mode === 'route') track = false; if (wantRoute) compute(); }
    else if (lr && lr.to && Date.now() - lr.ts < 3 * 3600 * 1000) { dest = { label: lr.to.label, lat: +lr.to.lat, lon: +lr.to.lon }; mode = 'route'; step = 'fuel'; }
    render();
  }
  start();
  function state() { return { mode: mode, step: step, track: track, orient: orient, carteTournee: turned() ? Math.round(near180(hdg.map)) : null, cap: hdg.v == null ? null : Math.round((hdg.v % 360 + 360) % 360), kmh: Math.round(spd.v), zoomVitesse: A && A.map ? speedZoom() : null, dest: dest, selected: selected ? { id: selected.id, ville: selected.ville } : null, computing: computing, routeReady: routeReady, routeErr: routeErr, sortAsc: sortAsc, lastX: lastX, locked: locked(), listScroll: listEl ? listEl.scrollTop : null, rows: pane.querySelectorAll('.crow').length, zoom: A ? A.map.getZoom() : null, size: innerWidth + '×' + innerHeight }; }
  function dump() { try { log('écran voiture : ' + JSON.stringify(state()) + ' | carte zoom ' + A.map.getZoom() + ' centre ' + JSON.stringify(A.map.getCenter()) + ' taille ' + JSON.stringify(A.map.getSize()) + ' | GPS ' + JSON.stringify(A.fix)); } catch (e) { } }
  // Pour Android (catégorie POI) : arrêts carburant restants du trajet préparé + destination, à envoyer à Maps / Waze.
  function navPt(s) { var k = A.pick(s, A.fuelsFor(A.car().fuel)); return { lat: s.lat, lon: s.lon, label: plainName(s), price: k >= 0 ? A.price3(s.p[k]) + ' €' : '' }; }
  function navPlan() {
    var rr = mode === 'route' || !selected ? routeRows() : null, stops = rr ? rr.list.map(function (x) { return navPt(x.s); }) : [];
    if (!stops.length && selected) stops = [navPt(selected)];
    return { stops: stops, dest: dest && (mode === 'route' || !selected) ? { lat: dest.lat, lon: dest.lon, label: short(dest.label) } : null };
  }
  // Android Auto (catégorie POI) : c'est l'appli GPS de la voiture qui guide (la dernière lancée : Google Maps, Waze…). La page prépare, Android envoie.
  function aaNav(plan) {
    if (!(window.AndroidAuto && window.AndroidAuto.navPlan)) { A.toast('🧭 Dans la voiture, la dernière appli GPS lancée (Google Maps, Waze…) prend le relais'); return false; }
    try { log('voiture : envoi à l’appli GPS ' + JSON.stringify(plan)); window.AndroidAuto.navPlan(JSON.stringify(plan)); return true; } catch (e) { return false; }
  }
  // ligne « 🧭 Naviguer » du panneau de l'hôte : trajet prêt → 1er arrêt (sinon la destination) ; sinon la station choisie ; sinon la destination.
  function hostGo() {
    var rr = mode === 'route' || !selected ? routeRows() : null, dd = dest ? { lat: dest.lat, lon: dest.lon, label: short(dest.label) } : null;
    if (dest && routeReady && rr) { var x0 = rr.list[0]; aaNav(x0 ? { stops: [navPt(x0.s)], dest: null } : { stops: [], dest: dd }); return; }
    if (selected) { aaNav({ stops: [navPt(selected)], dest: null }); return; }
    if (dest) { aaNav({ stops: [], dest: dd }); return; }
    A.toast('Choisis d\'abord une station, ou prépare un trajet (🧭)');
  }
  var FULL_TRIP = 'E'; // façon d'envoyer arrêts + destination d'un coup : lien Google Maps « itinéraire » avec étapes (validé en 1.8.4)
  function openMode(m, st) { alignClose(); setStep(st || startOf(m), m); } // depuis le panneau de l'hôte
  // « Mon trajet » du panneau de l'hôte : le trajet entier et ses arrêts à l'écran (sinon l'étape qui manque : destination, réservoir)
  function tripView() {
    if (!dest || !routeReady || !A.route || !A.route.bounds) { setStep(startOf('route'), 'route'); return; }
    alignClose(); setStep('map', 'route'); fitTrip(true);
    log('voiture : vue du trajet entier');
  }
  function fitTrip(now) { // le trajet entier à droite de la colonne, au-dessus du bouton du bas
    var m = A.map, R = A.route; if (!R || !R.bounds) return; track = false; A.setFollow(false); flat = true; layTurn(); if (now) touched = Date.now() + 15000; // 30 s pour regarder le trajet, puis la carte suit de nouveau (si on roule)
    m.fitBounds(R.bounds, { paddingTopLeft: [Math.max(0, rail.getBoundingClientRect().right - m.getContainer().getBoundingClientRect().left) + 30, 70], paddingBottomRight: [40, 80], animate: !now });
  }
  function target() { // ce que « Y aller » doit viser : la station choisie, sinon la destination du trajet
    if (selected) { var k = A.pick(selected, A.fuelsFor(A.car().fuel)); return { lat: selected.lat, lon: selected.lon, label: plainName(selected) + (k >= 0 ? ' · ' + A.price3(selected.p[k]) + ' €' : '') }; }
    if (dest) return { lat: dest.lat, lon: dest.lon, label: short(dest.label) };
    return null;
  }
  // ---- FuelMap Plus : l'écran voiture est réservé aux abonnés (et à l'essai). Sans abonnement : 5 secondes d'aperçu, puis un
  // panneau plein écran « Fonctionnalité Plus » qu'on ne peut pas fermer ; « Acheter Plus » envoie une notification au téléphone
  // (pas de paiement possible sur l'écran de la voiture).
  var plusTimer = null;
  function plusLocked() { var P = window.__fuelmapPlus; return !!(P && P.status() === 'free'); }
  function plusCheck() {
    if (!plusLocked()) { clearTimeout(plusTimer); plusTimer = null; if (!plusBox.hidden) { plusBox.hidden = true; log('voiture : Plus actif, écran débloqué'); } return; }
    if (plusBox.hidden && !plusTimer) plusTimer = setTimeout(showPlus, 5000);
  }
  function showPlus() {
    plusTimer = null; if (!plusLocked()) return;
    plusBox.innerHTML = '<div class="cpl"><div class="cplpad">🔒</div><span class="pbadge big">Plus</span><h2>Fonctionnalité Plus</h2>' +
      '<p>La carte des prix et les arrêts de tes trajets sur l\'écran de la voiture font partie de <b>FuelMap Plus</b>.<br>7 jours d\'essai gratuit.</p>' +
      '<button class="cbig" data-buyplus>⭐ Acheter Plus</button><p class="cplsub" id="carPlusSub">Le paiement se fait sur le téléphone.</p></div>';
    plusBox.hidden = false; log('voiture : écran Plus (pas d\'abonnement)');
  }
  plusBox.addEventListener('click', function (e) {
    if (!e.target.closest('[data-buyplus]')) return;
    try { if (window.AndroidAuto && window.AndroidAuto.buyPlus) window.AndroidAuto.buyPlus(); } catch (err) { }
    var s = document.getElementById('carPlusSub'); if (s) s.textContent = '📱 Regarde ton téléphone : touche la notification « FuelMap Plus ».';
  });
  document.addEventListener('fuelmap:plus', function () { plusCheck(); if (ready()) render(); });
  function addNote(text) { // note dictée (bouton 📝 de l'hôte) : heure, position, commune
    if (!ready() || !A.addNote(text, town.name)) return;
    log('voiture : note dictée (' + String(text).length + ' caractères)'); A.toast('📝 Note enregistrée'); render();
  }
  window.__fuelmapCar = { render: render, select: select, pick: pick, setDest: setDest, scroll: scroll, fling: fling, zoom: zoom, state: state, dump: dump, setStep: setStep, target: target, navPlan: navPlan, hostGo: hostGo, openMode: openMode, tripView: tripView, goTo: function (lat, lon, label) { setDest({ lat: +lat, lon: +lon, label: label || 'Destination' }); }, recenter: recenter, addNote: addNote, lockTest: function (on) { lock.test = !!on; } };
})();
