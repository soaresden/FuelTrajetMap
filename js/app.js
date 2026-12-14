/* FuelMap PWA — carte des prix + optimiseur de pleins. Aucun backend : tout tourne dans le navigateur. */
(function () {
  'use strict';

  // ------------------------------------------------------------------ constantes
  var FUELS = [
    { key: 'gazole', label: 'Gazole', gov: 'Gazole', color: '#f5c518', ink: '#2a2100' },
    { key: 'sp95', label: 'SP95', gov: 'SP95', color: '#2e9d4f', ink: '#ffffff' },
    { key: 'e10', label: 'SP95-E10', gov: 'E10', short: 'E10', color: '#8cc63f', ink: '#1a2a06' },
    { key: 'sp98', label: 'SP98', gov: 'SP98', color: '#17633a', ink: '#ffffff' },
    { key: 'e85', label: 'E85', gov: 'E85', color: '#2f80d1', ink: '#ffffff' },
    { key: 'gplc', label: 'GPLc', gov: 'GPLc', short: 'GPL', color: '#e4572e', ink: '#ffffff' }
  ]; // couleurs : l'usage le plus courant des pistolets en station (aucune norme officielle) — jaune gazole, verts essence, bleu E85, rouge GPL
  var FUEL_INDEX = {}; FUELS.forEach(function (f, i) { FUEL_INDEX[f.key] = i; });
  // Qui peut le plus peut le moins : un moteur prévu pour le SP95-E10 accepte aussi SP95 et SP98 ; un moteur SP95 accepte le SP98.
  var COMPAT = { e10: ['e10', 'sp95', 'sp98'], sp95: ['sp95', 'sp98'], sp98: ['sp98'], gazole: ['gazole'], e85: ['e85'], gplc: ['gplc'] };
  function fuelsFor(key) { return COMPAT[key].map(function (k) { return FUEL_INDEX[k]; }); }
  // Calcul d'itinéraire : serveur de démonstration OSRM, puis celui de FOSSGIS (association qui héberge l'infrastructure OSM) en secours.
  var OSRM_SERVERS = ['https://router.project-osrm.org/route/v1/driving/', 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'];
  var PHOTON = 'https://photon.komoot.io/api/';
  var GEOCODERS = ['https://data.geopf.fr/geocodage/search']; // api-adresse.data.gouv.fr fermée (redirige vers sorry.data.gouv.fr)
  var DATA_TTL_MS = 10 * 60 * 1000;
  var DETOUR_FACTOR = 1.35;      // route réelle vs vol d'oiseau
  var EXIT_OVERHEAD_KM = 1.0;    // sortie / retour sur l'axe pour une station hors autoroute
  var DAY = 86400000;

  var $ = function (id) { return document.getElementById(id); };
  var isWide = function () { return document.documentElement.classList.contains('wide'); };
  // Disposition « grand écran » (colonne à gauche) : largeur ≥ 900 px, ou zone visible ≥ 900 px sur Android Auto (voir carInsets)
  var safe = { t: 0, r: 0, b: 0, l: 0 }, wideMQ = window.matchMedia('(min-width: 900px)');
  function applyLayout() {
    var wide = (innerWidth - safe.l - safe.r) >= 900 && (wideMQ.matches || safe.l + safe.r > 0);
    var was = isWide(); document.documentElement.classList.toggle('wide', wide);
    if (was !== wide && window.__fuelmapLayoutChanged) window.__fuelmapLayoutChanged(wide);
  }
  applyLayout(); wideMQ.addEventListener ? wideMQ.addEventListener('change', applyLayout) : wideMQ.addListener(applyLayout);

  // ------------------------------------------------------------------ état persistant
  var STORE_KEY = 'fuelmap.v1', STATE_VERSION = 2;
  var state = {
    cars: [], activeCar: null, fuel: 'e10', theme: 'nuit', places: [],
    v: STATE_VERSION, favs: [], brand: '', neighbours: true, radarZones: true, startE: 4, arrivalE: 2, arrivalAny: true, corridor: 15, shortage: false, alert: null, stopCost: 2, maxAge: 7, only24: false,
    view: { lat: 46.6, lon: 2.4, zoom: 6 }
  };
  try {
    var saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      // nouvelle version des réglages par défaut : on garde véhicules, lieux, thème et vue, on réinitialise le reste
      var keep = saved.v === STATE_VERSION ? Object.keys(saved) : ['cars', 'activeCar', 'fuel', 'theme', 'places', 'view', 'neighbours', 'favs', 'brand'];
      keep.forEach(function (k) { if (saved[k] !== undefined) state[k] = saved[k]; });
      state.v = STATE_VERSION;
    }
  } catch (e) { /* stockage indisponible : on garde les valeurs par défaut */ }
  // Synchronisation avec une autre appli par le dossier de sauvegarde (js/synchro.js) : save() note l'heure de ce qui a changé depuis la dernière photo
  var SY = window.FuelSynchro, syncBase = SY ? SY.photo(state) : null;
  function save() { if (SY) { try { SY.marquer(syncBase, state, Date.now()); syncBase = SY.photo(state); } catch (e) { } } persist(); }
  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { }
    // APK : l'écran Android Auto (Java) lit le véhicule actif dans les préférences natives
    try { var P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Preferences; if (P) P.set({ key: 'car', value: JSON.stringify(car()) }); } catch (e) { }
    if (typeof scheduleBackup === 'function') scheduleBackup(); // dossier de sauvegarde choisi : copie à jour quelques secondes après
  }
  var NO_CAR = { id: null, name: '—', fuel: 'e10', tank: 50, cons: 7, reserve: 5 };
  function startPct() { return state.startE * 12.5; }
  function car() { return state.cars.filter(function (c) { return c.id === state.activeCar; })[0] || state.cars[0] || NO_CAR; }

  // ------------------------------------------------------------------ petit cache IndexedDB
  var idb = {
    open: function () {
      return new Promise(function (res, rej) {
        if (!window.indexedDB) return rej(new Error('no idb'));
        var r = indexedDB.open('fuelmap', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
        r.onsuccess = function () { res(r.result); };
        r.onerror = function () { rej(r.error); };
      });
    },
    get: function (key) {
      return idb.open().then(function (db) {
        return new Promise(function (res, rej) {
          var q = db.transaction('kv').objectStore('kv').get(key);
          q.onsuccess = function () { res(q.result); }; q.onerror = function () { rej(q.error); };
        });
      }).catch(function () { return null; });
    },
    set: function (key, val) {
      return idb.open().then(function (db) {
        return new Promise(function (res) {
          var tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(val, key);
          tx.oncomplete = res; tx.onerror = res;
        });
      }).catch(function () { });
    }
  };

  // ------------------------------------------------------------------ utilitaires
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function titleCase(s) { return String(s || '').toLowerCase().replace(/(^|[\s\-'’])([a-zà-ÿ])/g, function (m, a, b) { return a + b.toUpperCase(); }); }
  function eur(v, d) { return v.toLocaleString('fr-FR', { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }) + ' €'; }
  function num(v, d) { return v.toLocaleString('fr-FR', { minimumFractionDigits: d || 0, maximumFractionDigits: d || 0 }); }
  function price3(p) { return p.toFixed(3).replace('.', ','); }
  function haversine(aLat, aLon, bLat, bLon) {
    var R = 6371, dLat = (bLat - aLat) * Math.PI / 180, dLon = (bLon - aLon) * Math.PI / 180;
    var h = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(aLat * Math.PI / 180) * Math.cos(bLat * Math.PI / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  // Indice de confiance « il y a du carburant ? » : la seule donnée officielle est l'heure du dernier prix déclaré par le gérant.
  // Un prix tout frais = un gérant actif qui vend ; une rupture déclarée = à sec. Entre les deux, on ne sait pas.
  function ageHours(s, fi) { return s.t && s.t[fi] ? Math.max(0, (Date.now() / 60000 - s.t[fi]) / 60) : ageDays(s, fi) * 24; }
  var CONF = [ // seuil (heures), libellé, teinte 0 (vert) → 1 (rouge)
    { h: 6, label: 'très probable', short: '🟢 prix mis à jour il y a moins de 6 h', t: 0 },
    { h: 24, label: 'probable', short: '🟡 prix mis à jour aujourd\'hui', t: 0.35 },
    { h: 72, label: 'incertain', short: '🟠 dernier prix il y a 1 à 3 jours', t: 0.65 },
    { h: Infinity, label: 'inconnu', short: '⚪ pas de nouvelle depuis plus de 3 jours', t: 0.85 }
  ];
  function confidence(s, fi) {
    if (s.r & (1 << fi)) return { level: -1, label: 'rupture déclarée', short: '⊘ rupture déclarée par la station', t: 1 };
    // Belgique : pas de prix par station en données ouvertes, seulement le prix MAXIMUM officiel du jour (le même partout)
    if (s.mx) return { level: 0, label: 'prix maximum officiel', short: '🇧🇪 prix maximum officiel du jour (Statbel) : la station est souvent moins chère', t: 0.65, mx: true };
    var h = ageHours(s, fi), auto = isAutoUpdate(s, fi);
    for (var i = 0; i < CONF.length; i++) if (h <= CONF[i].h) {
      var c = { level: 3 - i, label: CONF[i].label, short: CONF[i].short, t: CONF[i].t, hours: h, auto: auto };
      if (auto && c.level >= 2) { c.level = 2; c.label = 'probable (màj automatique)'; c.short = '🤖 prix poussé automatiquement à heure fixe'; c.t = Math.max(c.t, 0.35); }
      return c;
    }
  }
  // Boutons « Naviguer » : FuelMap ne guide pas (1.8.9), il passe la main à l'appli GPS. Android (appli ou navigateur) : un seul
  // bouton, un lien geo: — le téléphone ouvre l'appli GPS par défaut ou propose Waze / Google Maps / autre.
  // Ailleurs (PC, iPhone) : les deux liens web.
  var ONE_NAV = document.documentElement.hasAttribute('data-aa') || /Android/i.test(navigator.userAgent);
  function navLinks(s, cls) { // cls : classe du bouton principal ('primary') ou '' pour la liste de liens
    var label = (s.brand ? s.brand + ' ' : '') + titleCase(s.ville), ll = s.lat + ',' + s.lon;
    if (ONE_NAV) return '<a class="' + cls + '" href="' + (document.documentElement.hasAttribute('data-aa') ? 'https://waze.com/ul?ll=' + ll + '&navigate=yes' : 'geo:' + ll + '?q=' + ll + '(' + encodeURIComponent(label) + ')') + '">🧭 Naviguer</a>';
    return '<a class="' + cls + '" target="_blank" rel="noopener" href="https://waze.com/ul?ll=' + ll + '&navigate=yes">' + (cls ? '🚗 ' : '') + 'Waze</a>' +
      '<a class="' + (cls ? 'secondary' : '') + '" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + ll + '">' + (cls ? 'Maps' : 'Google Maps') + '</a>';
  }
  // Date + heure exacte du dernier prix (France : à la minute ; ailleurs : le jour)
  function whenText(s, fi, long) {
    if (s.mx) { var am = ageDays(s, fi); return long ? 'prix maximum officiel ' + (am === 0 ? 'du jour' : am === 1 ? "d'hier" : "d'il y a " + am + ' j') : 'max ' + ageLabel(am); }
    if (!(s.t && s.t[fi])) { var a = ageDays(s, fi); return long ? ageText(a) : ageLabel(a); }
    var d = new Date(s.t[fi] * 60000), now = new Date(), hm = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    var sameDay = d.toDateString() === now.toDateString(), yest = new Date(now - DAY).toDateString() === d.toDateString();
    var day = sameDay ? (long ? "aujourd'hui" : 'auj.') : yest ? 'hier' : (long ? 'le ' : '') + d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
    return day + (long ? ' à ' : ' ') + hm;
  }
  // Ouverture : { open, text } d'après les horaires déclarés (s.oh, lundi → dimanche) ; automate 24/24 = toujours ouvert pour le paiement CB
  function opening(s, when) {
    if (s.a24) return { open: true, text: '24h/24 (automate)', a24: true };
    if (!s.oh) return null;
    var d = when || new Date(), day = (d.getDay() + 6) % 7, now = d.getHours() * 60 + d.getMinutes();
    var toMin = function (t) { return +t.slice(0, 2) * 60 + +t.slice(3, 5); };
    var ranges = (s.oh[day] || '').split('|').filter(Boolean).map(function (r) { return r.split('-'); });
    for (var i = 0; i < ranges.length; i++) { var a = toMin(ranges[i][0]), b = toMin(ranges[i][1]); if (b <= a) b += 1440; if (now >= a && now < b) return { open: true, text: 'ouverte jusqu\'à ' + ranges[i][1], until: ranges[i][1] }; }
    // prochaine ouverture : aujourd'hui plus tard, sinon les jours suivants
    for (var k = 0; k < 7; k++) { var rs = (s.oh[(day + k) % 7] || '').split('|').filter(Boolean); for (var j = 0; j < rs.length; j++) { var o = rs[j].split('-')[0]; if (k > 0 || toMin(o) > now) return { open: false, text: 'fermée · ouvre ' + (k === 0 ? 'à ' : k === 1 ? 'demain à ' : DAY_NAMES[(day + k) % 7] + ' à ') + o, opens: o }; } }
    return { open: false, text: 'fermée (horaires non renseignés)' };
  }
  var DAY_NAMES = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
  function openingBadge(s) { var o = opening(s); return !o ? '' : o.a24 ? '<span class="badge">24/24</span>' : o.open ? '<span class="badge ok">🕒 ' + esc(o.text) + '</span>' : '<span class="badge bad">🔒 ' + esc(o.text) + '</span>'; }
  function shortAge(h) { return h < 1 ? '<1 h' : h < 24 ? Math.round(h) + ' h' : h < 48 ? 'hier' : Math.round(h / 24) + ' j'; }
  function agoText(h) { return h < 1 ? "il y a moins d'une heure" : h < 24 ? 'il y a ' + Math.round(h) + ' h' : h < 48 ? 'hier' : 'il y a ' + Math.round(h / 24) + ' j'; }
  function ageDays(s, fi) { return s.m[fi] ? Math.max(0, Math.floor(Date.now() / DAY) - s.m[fi]) : 9999; }
  function ageText(d) { return d === 0 ? 'prix du jour' : d === 1 ? "prix d'hier" : "prix d'il y a " + d + ' j'; }
  function ageLabel(d) { return d === 0 ? "auj." : d === 1 ? 'hier' : d > 999 ? '—' : d + ' j'; }
  function inRupture(s, fis) { var any = false; for (var i = 0; i < fis.length; i++) { if (usable(s, fis[i])) return false; if (s.r & (1 << fis[i])) any = true; } return any; } // rupture déclarée et rien d'autre de compatible
  function usable(s, fi) { return s.p[fi] > 0 && !(s.r & (1 << fi)) && ageDays(s, fi) <= state.maxAge && (!state.brand || s.brand === state.brand); }
  function pickAny(s, fis) { var keep = state.brand, k; state.brand = ''; k = pick(s, fis); state.brand = keep; return k; } // sans le filtre d'enseigne
  function pick(s, fis) { // carburant compatible le moins cher ; option du véhicule : le SP98 s'il coûte à peine plus (écart ≤ prefer98 €)
    var best = -1; for (var i = 0; i < fis.length; i++) if (usable(s, fis[i]) && (best < 0 || s.p[fis[i]] < s.p[best])) best = fis[i];
    var p98 = best >= 0 && fis.length > 1 ? +(car().prefer98 || 0) : 0, k98 = FUEL_INDEX.sp98;
    if (p98 > 0 && best !== k98 && fis.indexOf(k98) >= 0 && usable(s, k98) && s.p[k98] - s.p[best] <= p98 + 1e-9) best = k98;
    return best;
  }
  function displayFuels() { return state.fuel === car().fuel && state.cars.length ? fuelsFor(state.fuel) : [FUEL_INDEX[state.fuel]]; }
  function hmin(min) { var h = Math.floor(min / 60), m = Math.round(min % 60); return h ? h + ' h ' + (m < 10 ? '0' : '') + m : m + ' min'; }
  var toastTimer;
  function toast(msg) { var t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.hidden = true; }, 3500); }
  var loaderTimer;
  function loader(text, kind, retry) { // kind : undefined = en cours, 'err' = échec (reste affiché, bouton Réessayer), 'ok' = succès bref
    var el = $('loader'); clearTimeout(loaderTimer);
    el.hidden = !text; el.className = kind || ''; if (!text) return;
    $('loaderText').textContent = text; $('loaderSpin').hidden = !!kind;
    $('loaderRetry').hidden = !retry; $('loaderRetry').onclick = retry || null;
    if (kind === 'ok') loaderTimer = setTimeout(function () { el.hidden = true; }, 2500);
  }
  function debounce(fn, ms) { var t; return function () { var a = arguments, c = this; clearTimeout(t); t = setTimeout(function () { fn.apply(c, a); }, ms); }; }

  // ------------------------------------------------------------------ données stations
  var stations = [], grid = new Map(), dataTs = 0;
  function cellKey(lat, lon) { return Math.floor(lat * 10) * 10000 + Math.floor((lon + 20) * 10); }

  var byCountry = {}, countryState = {}; // countryState[cc] = 'loading' | 'ok' | 'none'
  var brandMap = null;
  function loadBrands() { // les données de l'État n'ont pas l'enseigne : table id → enseigne tirée d'OpenStreetMap par tools/build-data.mjs
    var bases = [(window.FUELMAP_CONFIG || {}).dataBase, ''].filter(function (b, i) { return b || i === 1; });
    var tryBase = function (i) { return fetch(bases[i] + 'data/fr-brands.json').then(function (r) { if (!r.ok) throw new Error('absent'); return r.json(); }).catch(function (e) { if (i + 1 < bases.length) return tryBase(i + 1); throw e; }); };
    return idb.get('brands').then(function (c) {
      if (c && c.map) { brandMap = c.map; if (byCountry.fr) setStations(byCountry.fr, dataTs); if (Date.now() - c.saved < 7 * DAY) return; }
      return tryBase(0).then(function (j) { brandMap = j.map; idb.set('brands', { map: j.map, saved: Date.now() }); if (byCountry.fr) setStations(byCountry.fr, dataTs); });
    }).catch(function () { });
  }
  // Habitudes de mise à jour (data/fr-habits.json, construit depuis l'archive annuelle) : [n sur 90 j, 'HH:MM' la plus fréquente, part %, profil 24 h]
  var habitMap = null;
  function loadHabits() {
    var bases = [(window.FUELMAP_CONFIG || {}).dataBase, ''].filter(function (b, i) { return b || i === 1; });
    var tryBase = function (i) { return fetch(bases[i] + 'data/fr-habits.json').then(function (r) { if (!r.ok) throw new Error('absent'); return r.json(); }).catch(function (e) { if (i + 1 < bases.length) return tryBase(i + 1); throw e; }); };
    return idb.get('habits').then(function (c) {
      if (c && c.map) { habitMap = c.map; if (Date.now() - c.saved < 7 * DAY) return; }
      return tryBase(0).then(function (j) { habitMap = j.map; idb.set('habits', { map: j.map, saved: Date.now() }); refreshMap(); });
    }).catch(function () { });
  }
  function habit(s) { // { n, time, share, auto, hours[24] (0..35) }
    var h = habitMap && habitMap[s.id]; if (!h) return null;
    return { n: h[0], time: h[1], share: h[2], auto: h[0] >= 10 && h[2] >= 60, hours: h[3].split('').map(function (c) { return parseInt(c, 36); }), perMonth: Math.round(h[0] / 3) };
  }
  function habitText(hb) {
    if (!hb) return '';
    if (hb.auto) return '🤖 Mise à jour automatique à ' + hb.time + ' (' + hb.share + ' % des ' + hb.n + ' mises à jour sur 90 j)' + (hb.n >= 80 ? ', chaque jour' : '') + ' : elle ne prouve pas qu\'il y a du carburant.';
    var best = 0, bi = 0; for (var i = 0; i < 24; i++) { var w = hb.hours[i] + (hb.hours[(i + 1) % 24] || 0); if (w > best) { best = w; bi = i; } }
    return '🙋 Mise à jour manuelle, surtout entre ' + bi + ' h et ' + ((bi + 2) % 24) + ' h, environ ' + hb.perMonth + ' fois par mois.';
  }
  function habitBars(hb) { return hb ? '<span class="hbars" title="Répartition des mises à jour par heure (0 h → 23 h)">' + hb.hours.map(function (v, i) { return '<i style="height:' + Math.max(2, Math.round(v / 35 * 16)) + 'px" title="' + i + ' h"></i>'; }).join('') + '</span>' : ''; }
  // La dernière mise à jour est-elle le passage automatique habituel ? (même minute que l'habitude à heure fixe)
  function isAutoUpdate(s, fi) { var hb = habit(s); if (!hb || !hb.auto || !(s.t && s.t[fi])) return false; var d = new Date(s.t[fi] * 60000); return (d.getHours() < 10 ? '0' : '') + d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes() === hb.time; }
  function setStations(frList, ts) { frList.forEach(function (x) { x.cc = 'fr'; x.brand = (brandMap && brandMap[x.id]) || ''; }); byCountry.fr = frList; dataTs = ts; rebuild(); }
  function rebuild() {
    var list = []; Object.keys(byCountry).forEach(function (cc) { if (cc === 'fr' || state.neighbours) list = list.concat(byCountry[cc]); });
    stations = list; grid = new Map();
    for (var i = 0; i < list.length; i++) {
      var k = cellKey(list[i].lat, list[i].lon), c = grid.get(k);
      if (c) c.push(list[i]); else grid.set(k, [list[i]]);
    }
    updateDataInfo(); refreshMap(); if (typeof updateHud === 'function') updateHud(); document.dispatchEvent(new CustomEvent('fuelmap:stations'));
  }
  function stationsInBounds(s, w, n, e) {
    var out = [], cells = (Math.floor(n * 10) - Math.floor(s * 10) + 1) * (Math.floor(e * 10) - Math.floor(w * 10) + 1), i;
    if (cells > 2500) {
      for (i = 0; i < stations.length; i++) { var t = stations[i]; if (t.lat >= s && t.lat <= n && t.lon >= w && t.lon <= e) out.push(t); }
      return out;
    }
    for (var cy = Math.floor(s * 10); cy <= Math.floor(n * 10); cy++) for (var cx = Math.floor((w + 20) * 10); cx <= Math.floor((e + 20) * 10); cx++) {
      var c = grid.get(cy * 10000 + cx); if (!c) continue;
      for (i = 0; i < c.length; i++) { var u = c[i]; if (u.lat >= s && u.lat <= n && u.lon >= w && u.lon <= e) out.push(u); }
    }
    return out;
  }
  // Pays voisins : chargés seulement quand la carte ou un trajet les touche. D'abord data/<cc>.json (préparé par
  // la GitHub Action, léger), sinon l'API officielle en direct quand elle autorise le navigateur (ES, PT, AD).
  var FOREIGN_TTL = 3 * 3600 * 1000, PREBUILT_MAX_AGE = 26 * 3600 * 1000;
  function adopt(cc, list) {
    list.forEach(function (x) { x.brand = FuelSources.normBrand(x.brand); });
    byCountry[cc] = list; countryState[cc] = 'ok'; rebuild();
  }
  function loadCountry(cc) {
    if (countryState[cc]) return countryState[cc] === 'loading' ? countryState[cc + 'P'] : Promise.resolve();
    var src = FuelSources[cc]; countryState[cc] = 'loading'; loader('⏳ Prix ' + src.name + '…');
    var p = idb.get('cc:' + cc).then(function (c) {
      if (c && c.list && Date.now() - c.saved < FOREIGN_TTL) return c;
      var bases = [(window.FUELMAP_CONFIG || {}).dataBase, ''].filter(function (b, i) { return b || i === 1; });
      var tryBase = function (i) { return fetch(bases[i] + 'data/' + cc + '.json').then(function (r) { if (!r.ok) throw new Error('absent'); return r.json(); }).catch(function (e) { if (i + 1 < bases.length) return tryBase(i + 1); throw e; }); };
      return tryBase(0)
        .then(function (j) { if (src.live && Date.now() - j.ts > PREBUILT_MAX_AGE) throw new Error('périmé'); return j; })
        .catch(function () {
          if (!src.live) throw new Error('données ' + src.name + ' non publiées (voir README : GitHub Action)');
          return Promise.all(src.urls.map(function (u) { return fetch(u).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return src.text ? r.text() : r.json(); }); }))
            .then(function (payloads) { return { ts: Date.now(), list: src.parse.apply(null, payloads) }; });
        })
        .then(function (j) { j.saved = Date.now(); idb.set('cc:' + cc, { ts: j.ts, saved: j.saved, list: j.list }); return j; })
        .catch(function (err) { if (c && c.list) return c; throw err; }); // à défaut : vieux cache
    }).then(function (j) { adopt(cc, j.list); loader(null); if (nearActive()) renderNear(); })
      .catch(function (err) { countryState[cc] = 'none'; loader(null); toast(src.name + ' : ' + err.message); });
    countryState[cc + 'P'] = p; return p;
  }
  function ensureCountries(south, west, north, east) {
    if (!state.neighbours) return Promise.resolve();
    return Promise.all(Object.keys(FuelSources).filter(function (cc) { if (cc === 'fr' || !FuelSources[cc].bbox) return false; var b = FuelSources[cc].bbox; return b[0] < north && b[2] > south && b[1] < east && b[3] > west; }).map(loadCountry));
  }

  function fetchJsonProgress(url, label, silent) { // lit le flux pour afficher les Ko reçus
    var ctrl = new AbortController(), timer = setTimeout(function () { ctrl.abort(); }, 60000);
    return fetch(url, { signal: ctrl.signal }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (!r.body || !r.body.getReader || !window.TextDecoder) return r.json();
      var reader = r.body.getReader(), dec = new TextDecoder(), text = '', got = 0;
      return (function pump() {
        return reader.read().then(function (c) {
          if (c.done) return JSON.parse(text + dec.decode());
          got += c.value.length; text += dec.decode(c.value, { stream: true });
          if (!silent) loader('⏳ ' + label + ' ' + num(got / 1024) + ' Ko');
          return pump();
        });
      })();
    }).then(function (j) { clearTimeout(timer); return j; }, function (e) { clearTimeout(timer); throw e.name === 'AbortError' ? new Error('délai dépassé') : e; });
  }
  function fetchData(silent) {
    if (!silent) loader('⏳ Chargement des prix…');
    var src = FuelSources.fr, bases = [(window.FUELMAP_CONFIG || {}).dataBase, ''].filter(function (b, i) { return b || i === 1; });
    function fallback(i, firstErr) { // data/fr.json : copie publiée par la GitHub Action, puis copie embarquée
      if (i >= bases.length) throw firstErr;
      return fetch(bases[i] + 'data/fr.json').then(function (r) { if (!r.ok) throw new Error('absent'); return r.json(); })
        .then(function (j) { return { list: j.list, ts: j.ts, stale: true }; }, function () { return fallback(i + 1, firstErr); });
    }
    return fetchJsonProgress(src.urls[0], 'Chargement des prix…', silent)
      .then(function (rows) { return { list: src.parse(rows), ts: Date.now() }; })
      .catch(function (err) { return fallback(0, err); })
      .then(function (d) {
        if (d.stale && stations.length && dataTs >= d.ts) throw new Error('source officielle injoignable');
        setStations(d.list, d.ts); idb.set('stations', { ts: d.stale ? 0 : d.ts, list: d.list });
        if (d.stale) loader('⚠️ Source officielle injoignable — prix du ' + new Date(d.ts).toLocaleDateString('fr-FR'), 'err', function () { fetchData(false); });
        else if (!silent) loader('✅ ' + num(d.list.length) + ' stations chargées', 'ok'); else loader(null);
        if (nearActive()) renderNear();
      })
      .catch(function (err) {
        if (stations.length) { loader(null); if (!silent) toast('Actualisation impossible (' + err.message + ') — prix en cache affichés'); }
        else loader('⚠️ Impossible de charger les prix : ' + err.message, 'err', function () { fetchData(false); });
      });
  }
  function updateDataInfo() {
    if (!dataTs) return;
    var fi = FUEL_INDEX[state.fuel], n = 0; stations.forEach(function (s) { if (s.p[fi] > 0) n++; });
    var abroad = Object.keys(byCountry).filter(function (cc) { return cc !== 'fr'; }).map(function (cc) { return FuelSources[cc].name + ' ' + num(byCountry[cc].length); }).join(', ');
    $('dataInfo').textContent = 'FuelMap ' + ((window.FUELMAP_CONFIG || {}).version || '') + ' · ' + (abroad ? 'Pays voisins chargés : ' + abroad + '. ' : '') + num(stations.length) + ' stations, dont ' + num(n) + ' en ' + FUELS[fi].label + '. Dernière actualisation : ' + new Date(dataTs).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) + '.';
  }

  // ------------------------------------------------------------------ carte
  var map = L.map('map', { zoomControl: false, preferCanvas: true, minZoom: 5, maxZoom: 18 })
    .setView([state.view.lat, state.view.lon], state.view.zoom);
  L.control.zoom({ position: 'bottomleft' }).addTo(map);
  var tiles = null;
  var THEMES = window.FUELMAP_THEMES || {};
  // ---- thèmes perso (FuelMap Plus) : un clair et un sombre, 4 couleurs choisies + traitement de la carte, le reste en est déduit.
  // Mode « Automatique » (state.themeAuto) : un thème de jour et un thème de nuit, bascule au lever / coucher du soleil, ici.
  var CUSTOM_DEF = { light: { bg: '#f4f6f8', panel: '#ffffff', text: '#16202a', accent: '#e0571d', map: 'douce' }, dark: { bg: '#10141a', panel: '#1a2029', text: '#e9eef4', accent: '#f5a524', map: 'sombre' } };
  var MAP_LOOKS = [['normale', 'Normale'], ['douce', 'Douce'], ['grise', 'Grise'], ['sombre', 'Sombre']];
  var MAP_FILTERS = { normale: 'none', douce: 'saturate(.55) brightness(1.04) contrast(.94)', grise: 'grayscale(1) brightness(1.03) contrast(.9)', sombre: 'invert(1) hue-rotate(185deg) brightness(.82) contrast(.9) saturate(.45)' };
  function hexRgb(h) { h = String(h || '#000').replace('#', ''); if (h.length === 3) h = h.replace(/./g, '$&$&'); var n = parseInt(h, 16) || 0; return [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  function mixHex(a, b, t) { var x = hexRgb(a), y = hexRgb(b); return '#' + [0, 1, 2].map(function (i) { return ('0' + Math.round(x[i] + (y[i] - x[i]) * t).toString(16)).slice(-2); }).join(''); }
  function lum(h) { var c = hexRgb(h).map(function (v) { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; }
  function customOf(side) { var c = (state.custom || {})[side] || {}, d = CUSTOM_DEF[side]; return { bg: c.bg || d.bg, panel: c.panel || d.panel, text: c.text || d.text, accent: c.accent || d.accent, map: c.map || d.map }; }
  function buildCustom() {
    ['light', 'dark'].forEach(function (side) {
      var c = customOf(side), dark = side === 'dark';
      THEMES[dark ? 'persosombre' : 'persoclair'] = { name: dark ? 'Perso sombre' : 'Perso clair', emoji: dark ? '🌟' : '✨', dark: dark, perso: true,
        bg: c.bg, panel: c.panel, panel2: mixHex(c.panel, c.text, dark ? .07 : .05), line: mixHex(c.panel, c.text, dark ? .18 : .14), text: c.text, muted: mixHex(c.text, c.bg, .42),
        accent: c.accent, accent2: mixHex(c.accent, dark ? '#ffffff' : '#000000', .18), ink: lum(c.accent) > .45 ? '#111111' : '#ffffff',
        warn: dark ? '#ffb547' : '#c26a00', bad: dark ? '#ff5f6d' : '#d93025', mapBg: c.bg, tiles: MAP_FILTERS[c.map] || 'none' };
    });
  }
  function plusThemes() { var P = window.__fuelmapPlus; return !P || P.has('themes'); }
  // lever / coucher du soleil (équation du lever de soleil, précision ± 2 min), pour la position actuelle ou le centre de la carte
  var sunCache = {};
  function sunTimes(lat, lon, now) {
    var key = lat.toFixed(1) + ',' + lon.toFixed(1) + ',' + new Date(now).toDateString(); if (sunCache.k === key) return sunCache.v;
    // jour julien de la date du jour à 0 h UTC : avec l'heure exacte, la formule passait au LENDEMAIN après midi UTC (le jour julien
    // change à midi) → lever du lendemain → « nuit » tout l'après-midi (bogue de la 1.7.2)
    var d0 = new Date(now), r = Math.PI / 180, J = Date.UTC(d0.getFullYear(), d0.getMonth(), d0.getDate()) / 864e5 + 2440587.5, n = Math.ceil(J - 2451545.0 + 0.0008), Js = n - lon / 360;
    var M = (357.5291 + 0.98560028 * Js) % 360, C = 1.9148 * Math.sin(M * r) + 0.02 * Math.sin(2 * M * r) + 0.0003 * Math.sin(3 * M * r);
    var L = (M + C + 180 + 102.9372) % 360, Jt = 2451545.0 + Js + 0.0053 * Math.sin(M * r) - 0.0069 * Math.sin(2 * L * r);
    var sd = Math.sin(L * r) * Math.sin(23.4397 * r), cd = Math.cos(Math.asin(sd));
    var cw = (Math.sin(-0.833 * r) - Math.sin(lat * r) * sd) / (Math.cos(lat * r) * cd);
    var v = cw <= -1 ? { rise: -Infinity, set: Infinity } : cw >= 1 ? { rise: Infinity, set: -Infinity } : (function () { var w = Math.acos(cw) / r / 360; return { rise: (Jt - w - 2440587.5) * 864e5, set: (Jt + w - 2440587.5) * 864e5 }; })();
    sunCache = { k: key, v: v }; return v;
  }
  function here() { var f = lastFix || mePos; return f ? { lat: f.lat, lon: f.lon } : { lat: state.view.lat, lon: state.view.lon }; }
  function isNightNow() { var p = here(), s = sunTimes(p.lat, p.lon, Date.now()), t = Date.now(); return t < s.rise || t > s.set; }
  var previewKey = null, themeEdit = null, appliedKey = null;
  var tunnel = { osm: false, on: false, offAt: 0 }, lastFixAt = 0; // tunnel : voir plus bas (thème automatique)
  function themeKey() {
    if (previewKey) return previewKey;
    var k = state.theme, a = state.themeAuto; if (a && a.on) k = isNightNow() || tunnel.on ? a.night || 'nuit' : a.day || 'jour';
    if (THEMES[k] && THEMES[k].perso && !plusThemes()) k = THEMES[k].dark ? 'nuit' : 'jour'; // thème perso sans Plus : le thème de base
    return THEMES[k] ? k : 'nuit';
  }
  function theme() { return THEMES[themeKey()] || THEMES.nuit; }
  function isDark() { return !!theme().dark; }
  function applyTheme() {
    buildCustom();
    var alias = window.FUELMAP_THEME_ALIASES || {}; if (!THEMES[state.theme] && alias[state.theme]) state.theme = alias[state.theme]; if (!THEMES[state.theme]) state.theme = 'nuit';
    var t = theme(), st = document.documentElement.style, vars = { bg: '--bg', panel: '--panel', panel2: '--panel2', line: '--line', text: '--text', muted: '--muted', accent: '--accent', accent2: '--accent2', ink: '--accent-ink', warn: '--warn', bad: '--bad', mapBg: '--map-bg' };
    Object.keys(vars).forEach(function (k) { st.setProperty(vars[k], t[k]); });
    st.setProperty('--tile-filter', t.tiles || 'none'); st.setProperty('--shadow', t.dark ? '0 8px 30px rgba(0,0,0,.45)' : '0 8px 30px rgba(20,30,50,.18)');
    appliedKey = themeKey(); document.documentElement.setAttribute('data-theme', appliedKey); document.documentElement.setAttribute('data-dark', t.dark ? '1' : '0');
    document.querySelector('meta[name=theme-color]').setAttribute('content', t.bg);
    if (!tiles) useTiles(0);
    applyCarColor();
  }
  setInterval(function () { if (state.themeAuto && state.themeAuto.on && !previewKey && themeKey() !== appliedKey) { applyTheme(); refreshMap(); } }, 120000); // lever / coucher du soleil
  // Tunnel : en automatique, le thème de nuit aussi sous un tunnel — voie marquée « tunnel » dans OpenStreetMap (signalée par l'écran
  // voiture, setTunnel) ou GPS muet depuis plus de 5 s alors qu'on roulait. Retour au thème de jour 8 s après la sortie (pas de clignotement).
  setInterval(function () {
    var dt = Date.now() - lastFixAt, lost = !!lastFix && lastFixAt > 0 && dt > 5000 && dt < 180000 && (lastFix.speed || 0) > 5 && document.visibilityState === 'visible';
    var t = tunnel.osm || lost, was = tunnel.on;
    if (t) { tunnel.offAt = 0; tunnel.on = true; } else if (tunnel.on) { if (!tunnel.offAt) tunnel.offAt = Date.now() + 8000; else if (Date.now() >= tunnel.offAt) tunnel.on = false; }
    if (tunnel.on !== was) {
      try { window.FM && window.FM.log('thème : ' + (tunnel.on ? 'entrée dans un tunnel' + (tunnel.osm ? '' : ' (GPS muet)') : 'sortie du tunnel')); } catch (e) { }
      if (state.themeAuto && state.themeAuto.on && !previewKey && themeKey() !== appliedKey) { applyTheme(); refreshMap(); }
    }
  }, 1000);
  document.addEventListener('fuelmap:plus', function () { if (themeKey() !== appliedKey) { applyTheme(); refreshMap(); } });
  function applyCarColor() { document.documentElement.style.setProperty('--car', car().color || '#3b82f6'); } // curseur (point de position, téléphone et voiture) à la couleur de la voiture
  function hhmm(t) { return isFinite(t) ? new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '—'; }
  function openThemePicker() {
    buildCustom();
    var a = state.themeAuto || {}, auto = !!a.on, P = window.__fuelmapPlus, pst = P ? P.status() : 'off', cur = auto ? null : state.theme;
    var card = function (k) {
      var t = THEMES[k], locked = t.perso && !plusThemes(), on = k === cur || (auto && (k === (a.day || 'jour') || k === (a.night || 'nuit')));
      return '<div class="tcwrap"><button class="theme-card' + (on ? ' on' : '') + (locked ? ' plocked' : '') + '" data-theme-pick="' + k + '" style="background:' + t.bg + ';color:' + t.text + ';border-color:' + (on ? t.accent : t.line) + '"><span class="sw" style="background:' + t.panel + ';border-color:' + t.line + '"><i style="background:' + t.accent + '"></i><i style="background:' + t.accent2 + '"></i><i style="background:' + t.bad + '"></i></span><b>' + t.emoji + ' ' + t.name + '</b>' +
        (auto && k === (a.day || 'jour') ? '<small class="tauto">☀️ le jour</small>' : auto && k === (a.night || 'nuit') ? '<small class="tauto">🌙 la nuit</small>' : '') + (locked && P ? P.veil() : '') + '</button>' +
        (t.perso && !locked ? '<button class="tedit" data-theme-edit="' + k + '" title="Modifier les couleurs">✏️</button>' : '') + '</div>';
    };
    var keys = Object.keys(THEMES), group = function (dark) { return '<div class="themes">' + keys.filter(function (k) { return !!THEMES[k].dark === dark; }).map(card).join('') + '</div>'; };
    var p = here(), s = sunTimes(p.lat, p.lon, Date.now());
    openModal('<h2>🎨 Thème</h2><p class="hint">Couleurs de l\'appli et du fond de carte. Les couleurs des prix (vert = pas cher, rouge = cher) ne changent pas.</p>' +
      '<div class="tmode"><button class="' + (auto ? '' : 'on') + '" data-theme-mode="static">Statique</button><button class="' + (auto ? 'on' : '') + '" data-theme-mode="auto">Automatique</button></div>' +
      '<p class="hint">' + (auto ? '🌗 Touche un thème clair pour le jour et un thème sombre pour la nuit. Bascule au lever (' + hhmm(s.rise) + ') et au coucher du soleil (' + hhmm(s.set) + ') là où tu es, et sous les tunnels.' : 'Le thème choisi reste affiché jour et nuit.') + '</p>' +
      '<h3 class="tgrp">☀️ Clairs</h3>' + group(false) + '<h3 class="tgrp">🌙 Sombres</h3>' + group(true) +
      (pst !== 'off' ? '<p class="hint">' + (P ? P.badge() : '') + ' Les thèmes ✨ Perso clair et 🌟 Perso sombre : tes couleurs, avec ✏️.</p>' : ''));
  }
  // éditeur d'un thème perso : chaque couleur change l'appli en direct ; Annuler (ou fermer la fenêtre) remet les couleurs d'avant
  function openThemeEditor(key) {
    var side = key === 'persosombre' ? 'dark' : 'light', c = customOf(side);
    if (!themeEdit) themeEdit = { key: key, side: side, before: JSON.stringify(state.custom || null) };
    previewKey = key; applyTheme(); refreshMap();
    var row = function (k, lbl) { return '<label class="tcol"><span>' + lbl + '</span><input type="color" data-tc="' + k + '" value="' + c[k] + '"></label>'; };
    openModal('<h2>' + THEMES[key].emoji + ' ' + THEMES[key].name + '</h2><p class="hint">Touche une couleur : l\'appli change en direct.</p><div class="tcols">' + row('bg', 'Fond') + row('panel', 'Panneaux') + row('text', 'Texte') + row('accent', 'Boutons et accents') + '</div>' +
      '<h3 class="tgrp">🗺️ Fond de carte</h3><div class="chips wrap">' + MAP_LOOKS.map(function (m) { return '<button class="chip' + (c.map === m[0] ? ' on' : '') + '" data-tmap="' + m[0] + '">' + m[1] + '</button>'; }).join('') + '</div>' +
      '<div class="row tbtns"><button class="primary" data-tsave>✓ Utiliser ce thème</button><button class="secondary" data-tcancel>Annuler</button></div><button class="linkbtn" data-treset>↺ Couleurs de départ</button>');
  }
  function setCustom(k, v) { var side = themeEdit.side; state.custom = state.custom || {}; state.custom[side] = Object.assign(customOf(side), state.custom[side] || {}); state.custom[side][k] = v; applyTheme(); }
  function themeCancel() { if (!themeEdit) return; state.custom = JSON.parse(themeEdit.before); themeEdit = null; previewKey = null; applyTheme(); refreshMap(); }
  $('modalBody').addEventListener('input', function (e) { var t = e.target; if (themeEdit && t.matches && t.matches('[data-tc]')) setCustom(t.getAttribute('data-tc'), t.value); });
  $('modalBody').addEventListener('click', function (e) {
    var b;
    if ((b = e.target.closest('[data-theme-mode]'))) { var on = b.getAttribute('data-theme-mode') === 'auto'; state.themeAuto = Object.assign({ day: THEMES[state.theme] && !THEMES[state.theme].dark ? state.theme : 'jour', night: THEMES[state.theme] && THEMES[state.theme].dark ? state.theme : 'nuit' }, state.themeAuto || {}, { on: on }); save(); applyTheme(); refreshMap(); openThemePicker(); return; }
    if ((b = e.target.closest('[data-theme-edit]'))) { var ek = b.getAttribute('data-theme-edit'); window.__fuelmapPlus ? window.__fuelmapPlus.require('themes', function () { openThemeEditor(ek); }) : openThemeEditor(ek); return; }
    if ((b = e.target.closest('[data-tmap]'))) { setCustom('map', b.getAttribute('data-tmap')); refreshMap(); openThemeEditor(themeEdit.key); return; }
    if (e.target.closest('[data-tsave]')) { var k = themeEdit.key; themeEdit = null; previewKey = null; if (state.themeAuto && state.themeAuto.on) state.themeAuto[THEMES[k].dark ? 'night' : 'day'] = k; else state.theme = k; save(); applyTheme(); refreshMap(); openThemePicker(); return; }
    if (e.target.closest('[data-tcancel]')) { themeCancel(); openThemePicker(); return; }
    if (e.target.closest('[data-treset]')) { state.custom = state.custom || {}; delete state.custom[themeEdit.side]; applyTheme(); refreshMap(); openThemeEditor(themeEdit.key); return; }
    if (!(b = e.target.closest('[data-theme-pick]'))) return;
    var key = b.getAttribute('data-theme-pick'), pick = function () {
      if (state.themeAuto && state.themeAuto.on) state.themeAuto[THEMES[key].dark ? 'night' : 'day'] = key; else state.theme = key;
      save(); applyTheme(); refreshMap(); openThemePicker();
    };
    if (THEMES[key].perso && window.__fuelmapPlus) window.__fuelmapPlus.require('themes', pick); else pick();
  });
  var TILE_SOURCES = [
    { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', att: '© contributeurs OpenStreetMap' },
    { url: 'https://{s}.tile.openstreetmap.fr/osmfr/{z}/{x}/{y}.png', att: '© contributeurs OpenStreetMap · OSM France', sub: 'abc' },
    { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', att: 'Tiles © Esri' }
  ];
  function useTiles(i) { // si un fournisseur refuse les tuiles (erreurs sans aucun succès), on passe au suivant
    if (tiles) map.removeLayer(tiles);
    var src = TILE_SOURCES[i], ok = 0, ko = 0;
    tiles = L.tileLayer(src.url, { maxZoom: 19, subdomains: src.sub || 'abc', className: 'base-tiles', attribution: src.att + ' · prix : sources officielles FR · ES · PT · AD · IT' }).addTo(map);
    tiles.on('tileload', function () { ok++; });
    tiles.on('tileerror', function () { if (++ko >= 6 && !ok && i + 1 < TILE_SOURCES.length) useTiles(i + 1); });
  }
  applyTheme();

  function carUi() { return document.documentElement.hasAttribute('data-carui'); }
  function colorFor(t) { t = Math.max(0, Math.min(1, t)); return 'hsl(' + Math.round(140 - 140 * t) + ',78%,' + (isDark() ? 48 : 40) + '%)'; }

  // Couche canvas maison : un seul <canvas>, redessiné à chaque fin de déplacement. 10 000 stations ≈ quelques ms.
  // Deux calques : la nappe de prix (heatPane, sous les tracés) et, au-dessus, pastilles de prix + noms des villes (overlayPane).
  map.createPane('heatPane').style.zIndex = 380;
  if (window.FuelSafety) { FuelSafety.mapZones(map); FuelSafety.zonesOn(state.radarZones !== false); } // zones de radar sur la carte (js/safety.js), sauf si décoché
  var StationLayer = L.Layer.extend({
    onAdd: function (m) {
      this._canvas = L.DomUtil.create('canvas', 'station-canvas leaflet-zoom-animated');
      this._heat = L.DomUtil.create('canvas', 'station-canvas leaflet-zoom-animated');
      m.getPane('overlayPane').appendChild(this._canvas); m.getPane('heatPane').appendChild(this._heat);
      m.on('moveend resize', this.redraw, this); m.on('zoomanim', this._anim, this); m.on('zoom', this._onZoom, this);
      this.redraw();
    },
    onRemove: function (m) { L.DomUtil.remove(this._canvas); L.DomUtil.remove(this._heat); m.off('moveend resize', this.redraw, this); m.off('zoomanim', this._anim, this); m.off('zoom', this._onZoom, this); },
    _onZoom: function () { var m = this._map; this._anim({ zoom: m.getZoom(), center: m.getCenter() }); }, // pincer continu (écran voiture) : le canvas suit la carte jusqu'au redessin
    _anim: function (e) {
      if (!this._bounds) return;
      var scale = this._map.getZoomScale(e.zoom, this._zoom);
      var offset = this._map._latLngBoundsToNewLayerBounds(this._bounds, e.zoom, e.center).min;
      L.DomUtil.setTransform(this._canvas, offset, scale); L.DomUtil.setTransform(this._heat, offset, scale);
    },
    redraw: function () {
      var m = this._map; if (!m) return;
      var size = m.getSize(), pad = size.multiplyBy(0.15).round();
      var tl = m.containerPointToLayerPoint([0, 0]).subtract(pad), full = size.add(pad.multiplyBy(2));
      var dpr = Math.min(window.devicePixelRatio || 1, 2), c = this._canvas;
      [c, this._heat].forEach(function (cv) { cv.width = full.x * dpr; cv.height = full.y * dpr; cv.style.width = full.x + 'px'; cv.style.height = full.y + 'px'; L.DomUtil.setPosition(cv, tl); });
      this._zoom = m.getZoom();
      this._bounds = L.latLngBounds(m.layerPointToLatLng(tl), m.layerPointToLatLng(tl.add(full)));
      var ctx = c.getContext('2d'), hctx = this._heat.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); hctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this._hits = drawStations(ctx, m, tl, full, this._bounds, this._zoom, hctx);
    },
    hit: function (layerPoint) {
      var r = carUi() ? 34 : 22, best = null, bd = r * r, h = this._hits || []; // écran voiture : doigt moins précis, cible plus large
      for (var i = 0; i < h.length; i++) { var dx = h[i].x - layerPoint.x, dy = h[i].y - layerPoint.y, d = dx * dx + dy * dy; if (d < bd) { bd = d; best = h[i].s; } }
      return best;
    }
  });

  // Heatmap de PRIX (pas de densité) : moyenne pondérée gaussienne des prix voisins, calculée sur une
  // grille grossière puis agrandie avec lissage. Vert fluo = pas cher, rouge = cher.
  var HEAT_LUT = (function () {
    var stops = [[0, 57, 255, 20], [0.28, 170, 255, 0], [0.5, 255, 225, 0], [0.75, 255, 130, 0], [1, 255, 20, 20]], lut = new Uint8Array(256 * 3);
    for (var i = 0; i < 256; i++) {
      var t = i / 255, k = 1; while (k < stops.length - 1 && stops[k][0] < t) k++;
      var a = stops[k - 1], b = stops[k], u = (t - a[0]) / (b[0] - a[0]);
      for (var c = 0; c < 3; c++) lut[i * 3 + c] = Math.round(a[c + 1] + (b[c + 1] - a[c + 1]) * u);
    }
    return lut;
  })();
  var heatCanvas = document.createElement('canvas');
  function drawHeat(ctx, pts, full, zoom) {
    var cell = 6, gw = Math.ceil(full.x / cell), gh = Math.ceil(full.y / cell);
    if (!(gw > 0 && gh > 0)) return; // carte pas encore dimensionnée (écran voiture au démarrage) : rien à dessiner
    var R = Math.max(26, Math.min(120, 22 + (zoom - 5) * 11)), rc = Math.ceil(R / cell), sigma2 = 2 * Math.pow(R / cell / 2.3, 2);
    var size = 2 * rc + 1, kernel = new Float32Array(size * size), x, y;
    for (y = -rc; y <= rc; y++) for (x = -rc; x <= rc; x++) { var d2 = x * x + y * y; kernel[(y + rc) * size + x + rc] = d2 > rc * rc ? 0 : Math.exp(-d2 / sigma2); }
    var sw = new Float32Array(gw * gh), swt = new Float32Array(gw * gh);
    for (var i = 0; i < pts.length; i++) {
      var cx = Math.round(pts[i].x / cell), cy = Math.round(pts[i].y / cell), t = pts[i].t;
      if (cx < -rc || cy < -rc || cx >= gw + rc || cy >= gh + rc) continue;
      for (y = -rc; y <= rc; y++) { var gy = cy + y; if (gy < 0 || gy >= gh) continue;
        for (x = -rc; x <= rc; x++) { var gx = cx + x; if (gx < 0 || gx >= gw) continue;
          var w = kernel[(y + rc) * size + x + rc]; if (!w) continue; var idx = gy * gw + gx; sw[idx] += w; swt[idx] += w * t; } }
    }
    var boost = zoom < 8 ? 2.1 : zoom < 10 ? 1.7 : 1.35;
    heatCanvas.width = gw; heatCanvas.height = gh;
    var hctx = heatCanvas.getContext('2d'), img = hctx.createImageData(gw, gh), px = img.data, maxA = (isDark() ? 175 : 150) * (routeCtx ? 0.5 : 1); // plus discret sous un trajet
    for (i = 0; i < gw * gh; i++) {
      if (sw[i] < 0.03) continue;
      var li = Math.max(0, Math.min(255, Math.round((0.5 + (swt[i] / sw[i] - 0.5) * boost) * 255))) * 3; // contraste renforcé : la moyenne écrase les écarts
      px[i * 4] = HEAT_LUT[li]; px[i * 4 + 1] = HEAT_LUT[li + 1]; px[i * 4 + 2] = HEAT_LUT[li + 2];
      px[i * 4 + 3] = Math.min(1, sw[i] / 0.55) * maxA;
    }
    hctx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(heatCanvas, 0, 0, gw * cell, gh * cell);
  }
  function lutColor(t) { var li = Math.max(0, Math.min(255, Math.round(t * 255))) * 3; return 'rgb(' + HEAT_LUT[li] + ',' + HEAT_LUT[li + 1] + ',' + HEAT_LUT[li + 2] + ')'; }

  var routeCtx = null; // trajet courant : { candidates:Set, ... }
  var viewStats = null;

  function drawStations(ctx, m, tl, full, bounds, zoom, hctx) {
    var fi = FUEL_INDEX[state.fuel], fis = displayFuels(), hits = [];
    var list = routeCtx && !window.__carShowAll ? routeCtx.candidateStations : stationsInBounds(bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast());
    // statistiques sur la zone réellement visible
    var vb = m.getBounds(), good = [], stale = [], rupt = [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i], k = pick(s, fis);
      if (k >= 0) { s._p = s.p[k]; good.push(s); continue; }
      if (state.brand && s.brand !== state.brand) continue;
      if (inRupture(s, fis)) rupt.push(s); else if (fis.some(function (f) { return s.p[f] > 0; })) stale.push(s); // prix trop ancien
    }
    var seen = window.__carSeen && window.__carSeen() || function (s) { return vb.contains([s.lat, s.lon]); }; // voiture, carte tournée : seulement ce qui est vraiment à l'écran
    var inView = good.filter(seen);
    var prices = inView.map(function (s) { return s._p; }).sort(function (a, b) { return a - b; });
    var lo = 0, hi = 1, med = 0.5;
    if (prices.length) {
      med = prices[Math.floor(prices.length / 2)];
      lo = prices[Math.floor(prices.length * 0.05)]; hi = prices[Math.min(prices.length - 1, Math.floor(prices.length * 0.95))];
      if (med - lo < 0.01) lo = med - 0.01;
      if (hi - med < 0.01) hi = med + 0.01;
      var minS = inView[0], maxS = inView[0];
      inView.forEach(function (s) { if (s._p < minS._p) minS = s; if (s._p > maxS._p) maxS = s; });
      viewStats = { n: inView.length, min: minS, max: maxS, med: med, mean: prices.reduce(function (a, b) { return a + b; }, 0) / prices.length };
    } else viewStats = { n: 0 };
    viewStats.rupt = rupt.filter(seen).length;
    viewStats.fresh = inView.filter(function (s) { return ageHours(s, pick(s, fis)) <= 6; }).length;
    renderStats();

    function tone(p) { return p <= med ? 0.5 * (p - lo) / (med - lo) : 0.5 + 0.5 * (p - med) / (hi - med); }
    function pt(s) { var p = m.latLngToLayerPoint([s.lat, s.lon]); return { x: p.x - tl.x, y: p.y - tl.y, lx: p.x, ly: p.y }; }
    ctx.clearRect(0, 0, full.x, full.y);

    if (zoom >= 10) {
      ctx.strokeStyle = isDark() ? 'rgba(160,170,185,.7)' : 'rgba(90,100,115,.7)'; ctx.lineWidth = 1.5;
      stale.forEach(function (s) { var p = pt(s); ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, 6.2832); ctx.stroke(); hits.push({ x: p.lx, y: p.ly, s: s }); });
    }
    if (zoom >= 9) { // ⊘ rouge : rupture déclarée sur le carburant (toujours visible : c'est l'info qui compte quand ça manque)
      var rr = zoom < 11 ? 5 : 7;
      rupt.forEach(function (s) {
        var p = pt(s); hits.push({ x: p.lx, y: p.ly, s: s });
        ctx.beginPath(); ctx.arc(p.x, p.y, rr, 0, 6.2832); ctx.moveTo(p.x - rr * 0.7, p.y + rr * 0.7); ctx.lineTo(p.x + rr * 0.7, p.y - rr * 0.7);
        ctx.strokeStyle = 'rgba(0,0,0,.8)'; ctx.lineWidth = 4.5; ctx.stroke(); ctx.strokeStyle = '#ff5d5d'; ctx.lineWidth = 2.2; ctx.stroke();
      });
    }
    good.sort(function (a, b) { return a._p - b._p; });
    // le moins cher et le plus cher de la zone affichée ont toujours leur pastille (leur cadre ne doit jamais entourer un simple point)
    [viewStats && viewStats.max, viewStats && viewStats.min, window.__carSel].forEach(function (x) { /* + la station choisie dans la voiture */ var ix = x ? good.indexOf(x) : -1; if (ix > 0) { good.splice(ix, 1); good.unshift(x); } });
    var big = carUi(), PW = big ? 68 : 52, PH = big ? 26 : 21; // écran voiture : pastilles de prix plus grosses, lisibles d'un coup d'œil
    var pills = [], dots = [], usePills = zoom >= 10.5, occ = {}, heatPts = [];
    var shortage = state.shortage, rot = window.__mapRotation || 0, rc = Math.cos(rot), rs = Math.sin(rot); // carte tournée (voiture) : pastilles et noms restent droits, et leurs places se comparent dans le sens de l'écran
    good.forEach(function (s) {
      var p = pt(s); p.s = s; p.t = shortage ? confidence(s, pick(s, fis)).t : Math.max(0, Math.min(1, tone(s._p))); hits.push({ x: p.lx, y: p.ly, s: s }); heatPts.push(p);
      if (usePills) {
        p.sx = p.x * rc + p.y * rs; p.sy = p.y * rc - p.x * rs;
        var gx = Math.floor(p.sx / (PW + 2)), gy = Math.floor(p.sy / (PH + 3)), free = true, a, b;
        for (a = -1; a <= 1 && free; a++) for (b = -1; b <= 1; b++) { var o = occ[(gx + a) + ':' + (gy + b)]; if (o && Math.abs(o.sx - p.sx) < PW + 2 && Math.abs(o.sy - p.sy) < PH + 1) { free = false; break; } }
        if (free) { occ[gx + ':' + gy] = p; pills.push(p); return; }
      }
      dots.push(p);
    });
    // un cadre (moins cher / plus cher) seulement autour d'une vraie pastille : stations collées → seule la première a la sienne
    ['min', 'max'].forEach(function (kd) { var x = viewStats && viewStats[kd]; if (pulse[kd] && x && !pills.some(function (q) { return q.s === x; })) setPulse(kd, null); });
    drawHeat(hctx || ctx, heatPts, full, zoom); syncFresh(good, fis, zoom);
    var dark = isDark();
    if (zoom >= 8) { // points discrets : la couleur est portée par la heatmap
      var r = zoom < 9.5 ? 2 : zoom < 10.5 ? 3 : 4;
      for (i = dots.length - 1; i >= 0; i--) {
        var d = dots[i]; ctx.beginPath(); ctx.arc(d.x, d.y, r, 0, 6.2832);
        ctx.fillStyle = dark ? 'rgba(255,255,255,.92)' : 'rgba(20,25,35,.9)'; ctx.fill();
        ctx.strokeStyle = dark ? 'rgba(0,0,0,.7)' : 'rgba(255,255,255,.9)'; ctx.lineWidth = 1; ctx.stroke();
      }
    }
    if (state.favs.length) { // ★ au-dessus des stations favorites
      ctx.font = '700 17px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineWidth = 3;
      good.concat(stale, rupt).forEach(function (s) { if (!isFav(s)) return; var p = pt(s); ctx.save(); ctx.translate(p.x, p.y); if (rot) ctx.rotate(rot); ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.strokeText('★', 0, -17); ctx.fillStyle = '#ffd60a'; ctx.fillText('★', 0, -17); ctx.restore(); });
    }
    ctx.font = '700 ' + (big ? 15 : 12) + 'px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (i = pills.length - 1; i >= 0; i--) {
      var q = pills[i], w = PW, h = PH;
      ctx.save(); ctx.translate(q.x, q.y); if (rot) ctx.rotate(rot);
      ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(-w / 2, -h / 2, w, h, h / 2); else ctx.rect(-w / 2, -h / 2, w, h);
      ctx.fillStyle = dark ? 'rgba(12,15,20,.92)' : 'rgba(255,255,255,.96)'; ctx.fill();
      ctx.strokeStyle = lutColor(q.t); ctx.lineWidth = 2.2; ctx.stroke();
      ctx.fillStyle = dark ? '#fff' : '#15202b'; ctx.fillText(shortage ? shortAge(ageHours(q.s, pick(q.s, fis))) : price3(q.s._p) + '€', 0, 0.5);
      ctx.restore();
    }
    drawTowns(ctx, m, tl, full, zoom, pills, PW, PH);
    return hits;
  }

  // Noms des communes, dessinés par l'appli : chaque commune est placée au milieu de ses stations (on connaît ville + position de
  // ~10 000 stations). Les plus grosses d'abord ; jamais sur une pastille de prix ni sur un autre nom. Plus gros dans la voiture.
  var towns = { key: '', list: [] };
  function townList() {
    var key = stations.length + '|' + dataTs; if (towns.key === key) return towns.list;
    var acc = {};
    stations.forEach(function (s) { if (!s.ville) return; var k = s.cc + '|' + String(s.ville).toUpperCase(), o = acc[k] || (acc[k] = { name: titleCase(s.ville), lat: 0, lon: 0, n: 0 }); o.lat += s.lat; o.lon += s.lon; o.n++; });
    towns = { key: key, list: Object.keys(acc).map(function (k) { var o = acc[k]; return { name: o.name, lat: o.lat / o.n, lon: o.lon / o.n, n: o.n }; }).sort(function (a, b) { return b.n - a.n; }) };
    return towns.list;
  }
  function drawTowns(ctx, m, tl, full, zoom, pills, PW, PH) {
    if (zoom < 8) return;
    var big = carUi(), fs = big ? (zoom < 10 ? 17 : 19) : (zoom < 10 ? 12 : 14), minN = zoom < 9 ? 8 : zoom < 10 ? 4 : zoom < 11.5 ? 2 : 1, dark = isDark(), rot = window.__mapRotation || 0, rc = Math.cos(rot), rs = Math.sin(rot);
    var b = m.getBounds().pad(0.1), boxes = pills.map(function (q) { return [q.sx - PW / 2 - 2, q.sy - PH / 2 - 2, q.sx + PW / 2 + 2, q.sy + PH / 2 + 2]; }), drawn = 0;
    ctx.font = '800 ' + fs + 'px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
    var free = function (r) { for (var i = 0; i < boxes.length; i++) { var o = boxes[i]; if (r[0] < o[2] && r[2] > o[0] && r[1] < o[3] && r[3] > o[1]) return false; } return true; };
    var list = townList();
    for (var i = 0; i < list.length && drawn < 60; i++) {
      var t = list[i]; if (t.n < minN) break; if (!b.contains([t.lat, t.lon])) continue;
      var p = m.latLngToLayerPoint([t.lat, t.lon]), ux = p.x - tl.x, uy = p.y - tl.y, x = ux * rc + uy * rs, y = uy * rc - ux * rs, w = ctx.measureText(t.name).width + 8, h = fs + 6, spot = null;
      var tries = [[0, 0], [0, -(PH + h) / 2 - 4], [0, (PH + h) / 2 + 4], [-(PW + w) / 2 - 4, 0], [(PW + w) / 2 + 4, 0]];
      if (t.n >= 6) tries = tries.concat([[0, -PH - h - 10], [0, PH + h + 10], [-(PW + w) / 2 - 4, -PH - 6], [(PW + w) / 2 + 4, -PH - 6], [-(PW + w) / 2 - 4, PH + 6], [(PW + w) / 2 + 4, PH + 6], [0, -2 * PH - h - 16]]); // grande ville : on cherche plus loin
      tries.some(function (d) { var r = [x + d[0] - w / 2, y + d[1] - h / 2, x + d[0] + w / 2, y + d[1] + h / 2]; if (free(r)) { spot = [x + d[0], y + d[1], r]; return true; } return false; });
      if (!spot) continue;
      boxes.push(spot[2]); drawn++;
      ctx.save(); ctx.translate(spot[0] * rc - spot[1] * rs, spot[0] * rs + spot[1] * rc); if (rot) ctx.rotate(rot);
      ctx.lineWidth = big ? 5 : 4; ctx.strokeStyle = dark ? 'rgba(0,0,0,.85)' : 'rgba(255,255,255,.92)'; ctx.strokeText(t.name, 0, 0);
      ctx.fillStyle = dark ? '#ffffff' : '#111418'; ctx.fillText(t.name, 0, 0);
      ctx.restore();
    }
  }

  var freshLayer = L.layerGroup().addTo(map), freshShown = '';
  function syncFresh(list, fis, zoom) { // halo animé sur les prix tout frais (≤ 2 h) : visibles d'un coup d'œil
    var vb = map.getBounds(), c = map.getCenter(), skip = viewStats && viewStats.n > 1 && !routeCtx ? [viewStats.min, viewStats.max] : [];
    var fresh = zoom >= 9 ? list.filter(function (s) { var k = pick(s, fis); return k >= 0 && skip.indexOf(s) < 0 && ageHours(s, k) <= 2 && !isAutoUpdate(s, k) && vb.contains([s.lat, s.lon]); }) : [];
    fresh.sort(function (a, b) { return Math.hypot(a.lat - c.lat, a.lon - c.lng) - Math.hypot(b.lat - c.lat, b.lon - c.lng); }); fresh = fresh.slice(0, 80);
    var key = fresh.map(function (s) { return s.id; }).join(','); if (key === freshShown) return; freshShown = key;
    freshLayer.clearLayers();
    fresh.forEach(function (s) { freshLayer.addLayer(L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: '<div class="fresh-ring"></div>', iconSize: [0, 0], iconAnchor: [0, 0] }), interactive: false, zIndexOffset: -100 })); });
  }
  var pulse = { min: null, max: null };
  function setPulse(kind, s) {
    if (!s) { if (pulse[kind]) { map.removeLayer(pulse[kind]); pulse[kind] = null; } return; }
    if (!pulse[kind]) pulse[kind] = L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: '<div class="pulse ' + kind + '"></div>', iconSize: [0, 0], iconAnchor: [0, 0] }), zIndexOffset: kind === 'min' ? 600 : 500 }) // cadre autour de la pastille de prix (le prix reste lisible)
      .on('click', function () { if (viewStats && viewStats[kind]) openStation(viewStats[kind], false); }).addTo(map);
    else pulse[kind].setLatLng([s.lat, s.lon]);
  }
  function brandPill() { return '<span class="stat brand' + (state.brand ? ' on' : '') + '" data-brandpick>🏷️ ' + esc(state.brand || 'Enseignes') + '</span>'; }
  var frAvg = { key: '', v: 0 };
  function franceAvg() { // prix moyen en France pour le carburant affiché (recalculé seulement quand les données ou le carburant changent)
    var fis = displayFuels(), key = fis.join(',') + '|' + stations.length + '|' + dataTs + '|' + state.brand;
    if (frAvg.key !== key) { var s = 0, n = 0; stations.forEach(function (x) { if (x.cc !== 'fr') return; var k = pick(x, fis); if (k >= 0) { s += x.p[k]; n++; } }); frAvg = { key: key, v: n ? s / n : 0 }; }
    return frAvg.v;
  }
  var newest = { key: '', days: 0 };
  function staleDays() { // âge (jours) du prix le plus récent chargé : si la source officielle ne publie plus, on le dit
    var key = stations.length + '|' + dataTs; if (newest.key !== key) { var d = 0; stations.forEach(function (x) { if (x.cc !== 'fr') return; (x.m || []).forEach(function (v) { if (v > d) d = v; }); }); newest = { key: key, days: d ? Math.floor(Date.now() / DAY) - d : 0 }; }
    return newest.days;
  }
  function stalePill() { var d = staleDays(); return d >= 2 ? '<span class="stat stale" title="Les prix chargés sont anciens : la source officielle ne publie plus, ou pas de réseau">⚠️ prix d’il y a ' + d + ' j</span>' : ''; }
  function renderStats() {
    var el = $('statbar'), v = viewStats, fi = FUEL_INDEX[state.fuel];
    var pz = map.getZoom() >= 10.5; // cadres seulement quand les prix sont écrits sur la carte (sinon ils entoureraient un simple point)
    setPulse('min', pz && v && v.n > 1 && !routeCtx ? v.min : null); setPulse('max', pz && v && v.n > 1 && !routeCtx && v.max._p > v.min._p + 0.0005 ? v.max : null);
    var ruptPill = v && v.rupt ? '<span class="stat rupt" title="Ruptures déclarées par les stations (prix-carburants.gouv.fr)">⊘ <b>' + num(v.rupt) + '</b> en rupture</span>' : '';
    var modePill = '<span class="stat mode' + (state.shortage ? ' on' : '') + '" data-shortage title="Colorer la carte selon la fraîcheur des prix plutôt que leur niveau">' + (state.shortage ? '⛽ Pénurie : fraîcheur' : '⛽ Pénurie ?') + '</span>';
    if (!v || !v.n) { el.innerHTML = stations.length ? '<span class="stat">Aucun prix ' + (FUELS[fi].short || FUELS[fi].label) + ' ici</span>' + brandPill() + modePill + ruptPill : ''; return; }
    if (state.shortage) { el.innerHTML = brandPill() + modePill + '<span class="stat min">🟢 <b>' + num(v.fresh) + '</b> mise' + (v.fresh > 1 ? 's' : '') + ' à jour < 6 h<span class="wide-only"> · ' + num(v.n) + ' stations</span></span>' + ruptPill; return; }
    var fr = franceAvg();
    el.innerHTML = stalePill() + '<span class="stat min" data-go="min" title="Le moins cher de la zone affichée">▼ <b>' + price3(v.min._p) + ' €</b><span class="wide-only"> ' + esc(titleCase(v.min.ville)) + '</span></span>' +
      '<span class="stat" title="Prix moyen dans la zone affichée">moy. <b>' + price3(v.mean) + ' €</b><span class="wide-only"> · ' + num(v.n) + ' stations</span></span>' +
      '<span class="stat max" data-go="max" title="Le plus cher de la zone affichée">▲ <b>' + price3(v.max._p) + ' €</b></span>' +
      (fr ? '<span class="stat" title="Prix moyen en France">🇫🇷 <b>' + price3(fr) + ' €</b></span>' : '') + brandPill() + modePill + ruptPill;
  }
  $('statbar').addEventListener('click', function (e) {
    if (e.target.closest('[data-brandpick]')) return; // géré plus bas
    if (e.target.closest('[data-shortage]')) { state.shortage = !state.shortage; save(); refreshMap(); toast(state.shortage ? 'Carte colorée par fraîcheur du prix : vert = mis à jour il y a moins de 6 h, rouge = ancien ou rupture' : 'Carte colorée par prix'); if (currentTab === 'near') renderNear(); if (typeof updateHud === 'function') updateHud(); return; }
    var t = e.target.closest('[data-go]'); if (!t || !viewStats || !viewStats.n) return;
    openStation(viewStats[t.getAttribute('data-go')], true);
  });

  var layer = new StationLayer().addTo(map);
  function refreshMap() { layer.redraw(); }
  map.on('moveend', debounce(function () { if (map.getZoom() >= 7) { var b = map.getBounds(); ensureCountries(b.getSouth(), b.getWest(), b.getNorth(), b.getEast()); } }, 400));
  map.on('click', function (e) { var s = layer.hit(e.layerPoint); if (s) openStation(s, false); else if (!isWide() && !$('panel').classList.contains('hidden')) $('panel').classList.add('collapsed'); });
  map.on('moveend', debounce(function () { var c = map.getCenter(); state.view = { lat: +c.lat.toFixed(4), lon: +c.lng.toFixed(4), zoom: map.getZoom() }; save(); }, 800));

  function fillInfo(s, fi) {
    var c = car(), liters = Math.max(0, c.tank * (1 - startPct() / 100));
    return { liters: liters, cost: liters * s.p[fi] };
  }
  function openStation(s, fly) {
    if (carUi() && window.__fuelmapCar) { window.__fuelmapCar.pick(s); return; } // écran voiture : pas de bulle, la carte flottante de gauche
    var cfi = pick(s, displayFuels()), rows = ''; if (cfi < 0) cfi = FUEL_INDEX[state.fuel];
    var order = FUELS.map(function (f, i) { return i; }).sort(function (a, b) { return (s.t && s.t[b] || s.m[b] * 1440 || 0) - (s.t && s.t[a] || s.m[a] * 1440 || 0); }); // prix le plus récent en premier
    order.forEach(function (i) { var f = FUELS[i];
      var a = ageDays(s, i), rupt = s.r & (1 << i);
      if (!(s.p[i] > 0) && !rupt) return;
      if (i === FUEL_INDEX.e10 && s.e5) return; // prix repris du SP95-E5 : déjà affiché sur sa ligne
      var rd = rupt && s.rd && s.rd[i] ? Math.max(0, Math.floor(Date.now() / DAY) - s.rd[i]) : -1;
      rows += '<tr class="' + (i === cfi || (s.e5 && cfi === FUEL_INDEX.e10 && i === FUEL_INDEX.sp95) ? 'sel' : '') + (rupt ? ' rupt' : '') + '"><td>' + f.label + (rupt ? ' <span class="badge bad">⊘ rupture' + (rd >= 0 ? (rd === 0 ? " depuis auj." : rd === 1 ? ' depuis hier' : ' depuis ' + rd + ' j') : '') + '</span>' : '') + '</td><td>' + (s.p[i] > 0 ? (s.mx ? '≤ ' : '') + price3(s.p[i]) + ' €' : '—') + '</td><td' + (a > 14 ? ' style="color:var(--warn)"' : '') + '>' + (s.p[i] > 0 ? whenText(s, i) : ageLabel(a)) + '</td></tr>';
    });
    var sc = score(s, displayFuels(), mePos ? haversine(mePos.lat, mePos.lon, s.lat, s.lon) : null), conf = cfi >= 0 && s.p[cfi] > 0 ? confidence(s, cfi) : null;
    var html = '<div class="pop"><h3>' + brandName(s) + esc(titleCase(s.ville)) + (s.hw ? '<span class="badge">Autoroute</span>' : '') + openingBadge(s) + '</h3>' +
      '<div class="addr">' + [[titleCase(s.adr), s.cp].filter(Boolean).join(', '), s.cc !== 'fr' ? FuelSources[s.cc].name : ''].filter(Boolean).map(esc).join(' · ') + '</div>' +
      (sc ? '<div class="scoreline">' + scoreBadge(sc) + '<span>' + scoreDetail(sc) + '</span></div>' : '') +
      (conf ? '<div class="conf c' + conf.level + '">' + (conf.hours != null ? conf.short.slice(0, 2) + ' ' + FUELS[cfi].label + ' mis à jour <b>' + whenText(s, cfi, true) + '</b> (' + agoText(conf.hours) + (conf.level === 3 ? ', moins de 6 h' : conf.auto ? ', passage automatique' : '') + ')' : conf.short) + (conf.mx ? '' : ' · carburant <b>' + conf.label + '</b>') + '</div>' : '') +
      (habit(s) ? '<div class="habit">' + habitText(habit(s)) + ' ' + habitBars(habit(s)) + '</div>' : '') + '<table>' + rows + '</table>';
    var carFi = FUEL_INDEX[car().fuel];
    if (s.p[carFi] > 0) { var fi2 = fillInfo(s, carFi); html += '<div class="fill">' + esc(car().name) + ' : ' + num(fi2.liters) + ' L de ' + FUELS[carFi].label + ' pour faire le plein ≈ <b>' + eur(fi2.cost) + '</b></div>'; }
    html += '<div class="links"><button data-fav="' + s.id + '">' + (isFav(s) ? '★ Favori' : '☆ Favori') + '</button><button data-fill="' + s.id + '">📒 J\'ai fait le plein ici</button>' + (s.cc === 'fr' ? '<button data-hist="' + s.id + '">📈 Historique</button>' : '') + navLinks(s, '') +
      (routeCtx && routeCtx.plan
        ? (routeCtx.plan.stops.some(function (st) { return st.station.s === s; }) ? '<button data-stop="' + s.id + '">🗑️ Ne plus m\'arrêter ici</button>'
          : routeCtx.cands.some(function (cd) { return cd.s === s; }) ? '<button data-stop="' + s.id + '">➕ M\'arrêter ici</button>' : '')
        : '<button data-dest="' + s.id + '">🏁 Trajet jusqu\'ici</button>') + '</div></div>';
    if (fly) map.setView([s.lat, s.lon], Math.max(map.getZoom(), 13));
    L.popup({ offset: [0, -6], maxWidth: 300, autoPanPaddingTopLeft: [10, 130 + safe.t], autoPanPaddingBottomRight: [10, popupBottomPad()] }).setLatLng([s.lat, s.lon]).setContent(html).openOn(map);
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-dest]'); if (!b) return;
    var s = stations.filter(function (x) { return String(x.id) === b.getAttribute('data-dest'); })[0]; if (!s) return;
    setPlace('to', { label: titleCase(s.adr) + ', ' + titleCase(s.ville), lat: s.lat, lon: s.lon }); map.closePopup(); showTab('route');
  });

  // ------------------------------------------------------------------ carburant, véhicule, thème
  function renderFuelChips() {
    $('fuelChips').innerHTML = FUELS.map(function (f) { return '<button class="chip fuel' + (f.key === state.fuel ? ' on' : '') + '" style="--fc:' + f.color + ';--fi:' + f.ink + '" role="tab" data-fuel="' + f.key + '" title="' + f.label + '"><span class="lg">' + f.label + '</span><span class="sh">' + (f.short || f.label) + '</span></button>'; }).join('');
    var c = car(); $('vehicleBtn').textContent = '🚗 ' + c.name;
    var tab = document.querySelector('#tabs [data-tab=cars] span'); if (tab) tab.textContent = state.cars.length ? c.name : 'Véhicules'; // téléphone : la voiture choisie, en bas à droite
    var on = $('fuelChips').querySelector('.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'center' });
  }
  $('fuelChips').addEventListener('click', function (e) {
    var b = e.target.closest('[data-fuel]'); if (!b) return;
    state.fuel = b.getAttribute('data-fuel'); save(); renderFuelChips(); updateDataInfo();
    if (routeCtx) clearRoute(true);
    refreshMap(); if (nearActive()) renderNear();
  });
  $('vehicleBtn').addEventListener('click', function () { showTab('cars'); });
  $('themeBtn').addEventListener('click', openThemePicker);

  // ------------------------------------------------------------------ géolocalisation
  var meMarker = null, mePos = null;
  function locate() {
    return new Promise(function (res, rej) {
      if (!navigator.geolocation) return rej(new Error('Géolocalisation indisponible'));
      navigator.geolocation.getCurrentPosition(function (p) {
        mePos = { lat: p.coords.latitude, lon: p.coords.longitude };
        if (!meMarker) meMarker = L.marker([mePos.lat, mePos.lon], { icon: L.divIcon({ className: '', html: '<div class="me-marker"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false }).addTo(map);
        else meMarker.setLatLng([mePos.lat, mePos.lon]);
        if (!lastFix) document.dispatchEvent(new CustomEvent('fuelmap:fix'));
        res(mePos);
      }, function (err) { rej(new Error(err.code === 1 ? 'Position refusée par le navigateur' : 'Position introuvable')); }, { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 });
    });
  }
  $('locateBtn').addEventListener('click', function () { locate().then(function (p) { map.setView([p.lat, p.lon], Math.max(map.getZoom(), 12)); if (carMode) setFollow(true); }).catch(function (e) { toast(e.message); }); }); // mode voiture : la carte suit ensuite la position, jusqu'à ce qu'on la déplace

  // ------------------------------------------------------------------ mode voiture : gros contrôles, suivi GPS, prochaine station
  var carMode = false, follow = false, watchId = null, lastFix = null, hudTimer = null;
  function setCarMode(on, silent) {
    carMode = on; document.documentElement.toggleAttribute('data-car', on);
    $('carBtn').style.borderColor = on ? 'var(--accent)' : ''; $('hud').hidden = !on;
    if (on) { startWatch(); setFollow(true); updateHud(); if (!silent) toast('🚗 Mode voiture : suivi GPS et prochaine station en bas de la carte'); }
    else { setFollow(false); stopWatch(); }
    setTimeout(function () { map.invalidateSize(); refreshMap(); }, 250);
  }
  try { // en-tête sur deux lignes au téléphone, bandeau du mode voiture de hauteur variable : on publie leur vraie hauteur
    new ResizeObserver(function () { var st = document.documentElement.style; st.setProperty('--top-h', $('topbar').offsetHeight + 'px'); st.setProperty('--hud-h', ($('hud').hidden ? 0 : $('hud').offsetHeight) + 'px'); }).observe($('topbar'));
    new ResizeObserver(function () { document.documentElement.style.setProperty('--hud-h', ($('hud').hidden ? 0 : $('hud').offsetHeight) + 'px'); }).observe($('hud'));
  } catch (e) { }
  function setFollow(on) { follow = on; $('locateBtn').style.borderColor = on ? 'var(--accent)' : ''; if (on && lastFix) map.setView([lastFix.lat, lastFix.lon], Math.max(map.getZoom(), 12)); }
  function startWatch() {
    if (watchId != null || !navigator.geolocation) return;
    watchId = navigator.geolocation.watchPosition(function (p) {
      lastFix = mePos = { lat: p.coords.latitude, lon: p.coords.longitude, speed: p.coords.speed, heading: p.coords.heading, acc: p.coords.accuracy }; lastFixAt = Date.now();
      if (!meMarker) meMarker = L.marker([mePos.lat, mePos.lon], { icon: L.divIcon({ className: '', html: '<div class="me-marker"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false }).addTo(map);
      else meMarker.setLatLng([mePos.lat, mePos.lon]);
      if (follow) map.panTo([mePos.lat, mePos.lon], { animate: true });
      clearTimeout(hudTimer); hudTimer = setTimeout(updateHud, 300); document.dispatchEvent(new CustomEvent('fuelmap:fix'));
    }, function () { }, { enableHighAccuracy: true, maximumAge: 5000 });
  }
  function stopWatch() { if (watchId != null && navigator.geolocation) navigator.geolocation.clearWatch(watchId); watchId = null; }
  function progressKm(R, p) { // avancement du GPS le long du trajet planifié (projection sur le point le plus proche)
    var best = Infinity, km = 0;
    for (var i = 0; i < R.pts.length; i += 2) { var d = haversine(p.lat, p.lon, R.pts[i][0], R.pts[i][1]); if (d < best) { best = d; km = R.cum[i]; } }
    return { km: km, off: best };
  }
  function updateHud() {
    if (!carMode) return;
    var el = $('hud'), c = car(), fis = fuelsFor(c.fuel), fi = FUEL_INDEX[c.fuel], html = '';
    if (!lastFix) { el.innerHTML = '<div class="k">🛰️ En attente du GPS…</div><div class="d">Autorise la position pour voir la prochaine station.</div>'; return; }
    var s = null, k = -1, why = '', dist = 0, R = routeCtx;
    if (R && R.plan && R.plan.stops.length) {
      var pr = progressKm(R, lastFix), st = null;
      for (var i = 0; i < R.plan.stops.length; i++) if (R.plan.stops[i].pos > pr.km + 0.5) { st = R.plan.stops[i]; break; }
      if (st) { s = st.station.s; k = st.station.fi; dist = st.pos - pr.km; why = '⛽ Prochain arrêt prévu · km ' + num(st.pos) + ' · mets ' + num(st.buyL, st.buyL < 10 ? 1 : 0) + ' L'; }
      else if (pr.off < 5) why = '🏁 Plus d\'arrêt prévu jusqu\'à l\'arrivée';
    }
    if (!s) {
      var liters = Math.max(5, c.tank * (1 - startPct() / 100)), d = 15 / 111, dl = d / Math.cos(lastFix.lat * Math.PI / 180), best = null;
      stationsInBounds(lastFix.lat - d, lastFix.lon - dl, lastFix.lat + d, lastFix.lon + dl).forEach(function (x) {
        var kk = pick(x, fis); if (kk < 0) return; var oo = opening(x); if (oo && !oo.open) return; var dd = haversine(lastFix.lat, lastFix.lon, x.lat, x.lon); if (dd > 15) return;
        var real = (liters + 2 * dd * DETOUR_FACTOR * c.cons / 100) * x.p[kk]; if (!best || real < best.real) best = { s: x, k: kk, d: dd, real: real };
      });
      if (best) { s = best.s; k = best.k; dist = best.d * DETOUR_FACTOR; why = why || '💰 Meilleur plein à moins de 15 km (' + num(liters) + ' L)'; }
    }
    if (!s) { el.innerHTML = '<div class="k">' + (why || '⛽ Aucune station ' + FUELS[fi].label + ' à moins de 15 km') + '</div>'; return; }
    html = '<div class="k">' + why + '</div><div class="t">' + brandName(s) + esc(titleCase(s.ville)) + '</div>' +
      '<div class="p">' + price3(s.p[k]) + ' <small>€/L ' + FUELS[k].label + ' · ' + whenText(s, k) + '</small></div>' +
      '<div class="d conf c' + confidence(s, k).level + '">' + confidence(s, k).short + (opening(s) ? ' · ' + (opening(s).open ? '🕒 ' : '🔒 ') + opening(s).text : '') + '</div>' +
      '<div class="d">📍 ' + esc(titleCase(s.adr)) + ' · ≈ ' + num(dist) + ' km' + (lastFix.speed > 1 ? ' · ' + num(lastFix.speed * 3.6) + ' km/h' : '') + '</div>' +
      '<div class="row">' + navLinks(s, 'primary') +
      '<button class="secondary" data-hudshow="' + s.id + '">🗺️</button></div>';
    el.innerHTML = html;
    try { if (window.AndroidAuto && window.AndroidAuto.setTarget) window.AndroidAuto.setTarget(s.lat, s.lon, (s.brand ? s.brand + ' ' : '') + titleCase(s.ville) + ' · ' + price3(s.p[k]) + ' €'); } catch (e) { }
  }
  // Gestes relayés par Android Auto (écran de la voiture) et zone visible hors bandeaux de l'hôte
  function carPan(dx, dy) { setFollow(false); map.panBy([dx, dy], { animate: false }); }
  function carZoom(scale, fx, fy) { setFollow(false); map.setZoomAround(L.point(fx, fy), map.getZoom() + Math.log(scale) / Math.LN2, { animate: false }); }
  // Place de la colonne de la voiture réglée à la main (🎨 Thème › Aligner la colonne) : une valeur par taille d'écran (plein écran,
  // écran partagé, autre voiture…), gardée sur ce téléphone. Sans réglage : juste après le panneau d'Android Auto.
  var CARLEFT = 'fuelmap-carleft', hostL = 0, hostR = 0, stL = 0, visL = 0; // marge de gauche : la plus grande des deux zones annoncées par l'hôte
  function carLefts() { try { return JSON.parse(localStorage.getItem(CARLEFT) || '{}') || {}; } catch (e) { return {}; } }
  function placeRail() {
    var v = carLefts()[innerWidth + 'x' + innerHeight], l = typeof v === 'number' ? Math.max(0, Math.min(Math.max(0, innerWidth - hostR - 310), v)) : hostL; // toujours ≥ 250 px à droite de la colonne
    document.documentElement.style.setProperty('--stable-l', l + 'px'); return l;
  }
  function carAlign(px) { // px = bord gauche de la colonne ; null = automatique ; sans argument = seulement lire
    if (px !== undefined) {
      var o = carLefts(), k = innerWidth + 'x' + innerHeight; if (px === null) delete o[k]; else o[k] = Math.round(px);
      try { if (Object.keys(o).length) localStorage.setItem(CARLEFT, JSON.stringify(o)); else localStorage.removeItem(CARLEFT); } catch (e) { }
    }
    var l = placeRail(); if (px !== undefined) { map.invalidateSize({ animate: false }); document.dispatchEvent(new CustomEvent('fuelmap:insets')); }
    return { left: l, host: hostL, manual: typeof carLefts()[innerWidth + 'x' + innerHeight] === 'number' };
  }
  function carStable(t, r, b, l) { // zone JAMAIS couverte par l'hôte : la colonne de gauche s'y cale, sans bouger quand les boutons de l'hôte apparaissent
    var st = document.documentElement.style; st.setProperty('--stable-t', t + 'px'); st.setProperty('--stable-b', b + 'px'); stL = l; hostL = Math.max(stL, visL); hostR = r; placeRail(); st.setProperty('--stable-r', r + 'px');
    // marge du bord gauche de l'écran (coins arrondis, ~26 px) : ni la colonne des cartes de l'hôte en guidage (stable-l ≈ 430), ni la
    // place du lecteur de musique en écran partagé (stable-r ≈ 540 : c'est elle qui mettait la colonne au milieu)
    st.setProperty('--edge-l', Math.max(8, Math.min(40, l, t)) + 'px');
    document.dispatchEvent(new CustomEvent('fuelmap:insets'));
  }
  function carInsets(t, r, b, l) { // zone de la page non couverte par l'hôte Android Auto (sa carte d'infos, ses boutons)
    safe = { t: t, r: r, b: b, l: l }; var st = document.documentElement.style; visL = l; if (stL && hostL !== Math.max(stL, visL)) { hostL = Math.max(stL, visL); placeRail(); }
    st.setProperty('--safe-t', t + 'px'); st.setProperty('--safe-b', b + 'px'); st.setProperty('--safe-l', l + 'px'); st.setProperty('--safe-r', r + 'px');
    document.dispatchEvent(new CustomEvent('fuelmap:insets')); applyLayout(); map.invalidateSize(); if (routeCtx && routeCtx.bounds && !carUi()) setTimeout(fitRoute, 100); // voiture : l'hôte cache / montre ses boutons toutes les 5 s, la carte ne doit pas sauter
  }
  $('hud').addEventListener('click', function (e) { var b = e.target.closest('[data-hudshow]'); if (!b) return; var s = stations.filter(function (x) { return String(x.id) === b.getAttribute('data-hudshow'); })[0]; if (s) { setFollow(false); openStation(s, true); } });
  $('carBtn').addEventListener('click', function () { state.carMode = !carMode; save(); setCarMode(!carMode); });
  $('followBtn').addEventListener('click', function () { setFollow(!follow); if (follow && !lastFix) locate().then(function (p) { lastFix = p; setFollow(true); }).catch(function (e) { toast(e.message); }); });
  map.on('dragstart', function () { if (follow) setFollow(false); });

  // ------------------------------------------------------------------ onglets / panneau
  var currentTab = 'map';
  function showTab(name) {
    currentTab = name; document.dispatchEvent(new CustomEvent('fuelmap:tab', { detail: name }));
    document.querySelectorAll('#tabs button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-tab') === name); });
    var p = $('panel');
    if (name === 'map') { p.classList.add('hidden'); p.classList.remove('collapsed'); if (isWide()) { showTab('route'); } return; }
    p.classList.remove('hidden', 'collapsed');
    document.querySelectorAll('#panel .tab').forEach(function (t) { t.hidden = t.getAttribute('data-tab') !== name; });
    if (name === 'near') renderNear();
    if (name === 'cars') { renderCars(); openSub(''); }
    $('panelBody').scrollTop = 0;
  }
  // Onglet Véhicules : les voitures, puis une ligne par rubrique (lieux, pleins, notes…) qui s'ouvre à la place. « Retour » du téléphone = revenir aux voitures.
  function openSub(id) {
    $('carsHome').hidden = !!id; document.querySelectorAll('#panel .rub').forEach(function (s) { s.hidden = s.getAttribute('data-sub') !== id; });
    $('panelBody').scrollTop = 0; if (!id) renderSubs();
  }
  function renderSubs() {
    var n = function (l, un, des) { l = (l || []).length; return l ? l + ' ' + (l > 1 ? des : un) : ''; }, paid = (state.fillups || []).reduce(function (s, x) { return s + (x.paid || 0); }, 0);
    var r = { places: n(state.places, 'lieu', 'lieux') || 'Maison, travail, lieux habituels', fills: (state.fillups || []).length ? n(state.fillups, 'plein', 'pleins') + ' · ' + num(paid) + ' €' : 'Aucun plein noté',
      notes: n(state.notes, 'note', 'notes') || 'Aucune note', backup: !BK() ? 'Exporter ou importer' : backupFolder ? 'Dossier « ' + backupFolder + ' »' : 'Dossier à choisir', data: $('carLeftBox').hidden ? 'Pays voisins, radars, actualiser les prix' : 'Pays voisins, radars, colonne de la voiture', help: 'Envoyer le journal, origine des prix' };
    document.querySelectorAll('#subs [data-opensub]').forEach(function (b) { b.querySelector('small').textContent = r[b.getAttribute('data-opensub')]; });
  }
  $('subs').addEventListener('click', function (e) {
    var b = e.target.closest('[data-opensub]'); if (!b) return; var id = b.getAttribute('data-opensub');
    try { if (history.state && history.state.sub) history.replaceState({ sub: id }, ''); else history.pushState({ sub: id }, ''); } catch (x) { }
    openSub(id);
  });
  document.querySelectorAll('.subback').forEach(function (b) { b.addEventListener('click', function () { if (history.state && history.state.sub) history.back(); else openSub(''); }); });
  window.addEventListener('popstate', function () { if ($('carsHome').hidden) openSub(''); });
  function nearActive() { return currentTab === 'near'; }
  $('tabs').addEventListener('click', function (e) { var b = e.target.closest('button'); if (b) showTab(b.getAttribute('data-tab')); });
  (function () {
    var panel = $('panel'), handle = $('panelHandle'), startY = null, base = 0, moved = false;
    function closedOffset() { return panel.offsetHeight - 34; }
    function down(ev) { if (isWide()) return; startY = (ev.touches ? ev.touches[0] : ev).clientY; base = panel.classList.contains('collapsed') ? closedOffset() : 0; moved = false; panel.classList.add('dragging'); }
    function move(ev) {
      if (startY == null) return; var dy = (ev.touches ? ev.touches[0] : ev).clientY - startY; if (Math.abs(dy) > 6) moved = true;
      panel.style.transform = 'translateY(' + Math.max(0, Math.min(closedOffset(), base + dy)) + 'px)'; if (ev.cancelable) ev.preventDefault();
    }
    function up(ev) {
      if (startY == null) return; var dy = ((ev.changedTouches ? ev.changedTouches[0] : ev).clientY) - startY; startY = null;
      panel.classList.remove('dragging'); panel.style.transform = '';
      var collapse = moved ? (dy > 40 ? true : dy < -40 ? false : panel.classList.contains('collapsed')) : !panel.classList.contains('collapsed'); // simple toucher = bascule
      panel.classList.toggle('collapsed', collapse); fitRoute();
    }
    // Pointer Events : un seul flux pour le doigt et la souris (pas de double déclenchement toucher + clic émulé)
    handle.addEventListener('pointerdown', function (ev) { try { handle.setPointerCapture(ev.pointerId); } catch (e) { } down(ev); });
    handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', up); handle.addEventListener('pointercancel', up);
  })();
  function popupBottomPad() { var h = $('hud'); return (carMode && h && !h.hidden ? h.offsetHeight + 30 : 80) + safe.b; }
  function fitRoute() { if (routeCtx && routeCtx.bounds) map.fitBounds(routeCtx.bounds, panelPadding()); }
  function panelPadding() {
    if (isWide()) return { paddingTopLeft: [30, 110 + safe.t], paddingBottomRight: [30, 30 + safe.b] }; // la carte commence après la colonne
    var p = $('panel'), open = !p.classList.contains('hidden') && !p.classList.contains('collapsed');
    return { paddingTopLeft: [30, 120 + safe.t], paddingBottomRight: [30, (open ? p.offsetHeight : 26) + 70 + safe.b] };
  }

  // ------------------------------------------------------------------ pastille d'enseigne, favoris, note
  // Pas de logos de marques (ils appartiennent aux enseignes) : une pastille à initiales, couleur tirée du nom.
  // Un fichier icons/brands/<slug>.png|svg|webp déposé par l'utilisateur remplace la pastille (l'appli ne fournit aucun logo).
  // Couleurs dominantes des enseignes [fond, texte] ; à défaut, une teinte tirée du nom.
  var BRAND_COLORS = { 'totalenergies': ['#E30613', '#fff'], 'intermarche': ['#C8102E', '#fff'], 'carrefour': ['#004E9F', '#fff'], 'systeme-u': ['#003B7A', '#fff'], 'e-leclerc': ['#0066B3', '#F7941D'],
    'esso': ['#0033A0', '#fff'], 'avia': ['#D2001C', '#fff'], 'auchan': ['#E0001A', '#fff'], 'eni': ['#FFD200', '#111'], 'netto': ['#FFD500', '#D4001A'], 'bp': ['#009B3A', '#FFE600'], 'dyneff': ['#003DA5', '#fff'],
    'shell': ['#FBCE07', '#DD1D21'], 'elan': ['#0072BC', '#fff'], 'vito': ['#00843D', '#fff'], 'casino': ['#00693E', '#fff'], 'cora': ['#E30613', '#fff'], 'repsol': ['#FF8200', '#fff'], 'cepsa': ['#D50032', '#fff'],
    'galp': ['#F36F21', '#fff'], 'q8': ['#003A70', '#FFD100'], 'ip': ['#003DA5', '#FFD100'], 'tamoil': ['#003DA5', '#fff'], 'prio': ['#E4002B', '#fff'], 'ballenoil': ['#00A3E0', '#fff'], 'plenergy': ['#78BE20', '#fff'],
    'petroprix': ['#E4002B', '#fff'], 'alcampo': ['#E0001A', '#fff'], 'eroski': ['#E30613', '#fff'] };
  var logoState = {}; // slug → 'png' | 'svg' | 'webp' | false | 'probing'
  function brandSlug(name) { return name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
  function probeLogo(slug, exts) {
    if (!exts.length) { logoState[slug] = false; return; }
    var img = new Image();
    img.onload = function () { logoState[slug] = exts[0]; document.querySelectorAll('.bb[data-slug="' + slug + '"]').forEach(function (el) { el.outerHTML = logoImg(slug); }); };
    img.onerror = function () { probeLogo(slug, exts.slice(1)); };
    img.src = 'icons/brands/' + slug + '.' + exts[0];
  }
  function logoImg(slug) { return '<img class="bl" src="icons/brands/' + slug + '.' + logoState[slug] + '" alt="">'; }
  function brandBadge(name) {
    if (!name) return '';
    var slug = brandSlug(name);
    if (logoState[slug] === undefined) { logoState[slug] = 'probing'; probeLogo(slug, ['png', 'svg', 'webp']); }
    else if (logoState[slug] && logoState[slug] !== 'probing') return logoImg(slug);
    var w = name.replace(/[^A-Za-zÀ-ÿ0-9 ]/g, ' ').trim().split(/\s+/), ini = (w.length > 1 ? w[0][0] + w[1][0] : name.replace(/[^A-Za-zÀ-ÿ0-9]/g, '').slice(0, 2)).toUpperCase(), h = 0;
    for (var i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
    var col = BRAND_COLORS[slug];
    return '<span class="bb" data-slug="' + slug + '" style="background:' + (col ? col[0] + ';color:' + col[1] : 'hsl(' + h + ',52%,36%)') + '" aria-hidden="true">' + esc(ini) + '</span>';
  }
  function brandName(s) { return s.brand ? brandBadge(s.brand) + esc(s.brand) + ' · ' : ''; }
  function isFav(s) { return state.favs.indexOf(String(s.id)) >= 0; }
  function toggleFav(s) { var id = String(s.id), i = state.favs.indexOf(id); if (i >= 0) state.favs.splice(i, 1); else state.favs.push(id); save(); refreshMap(); if (nearActive()) renderNear(); return i < 0; }

  // Note /10 : d'abord l'heure du dernier prix (5 pts), puis la proximité (2 pts, quand on connaît la distance), puis le prix (3 pts).
  function score(s, fis, distKm) {
    var k = pickAny(s, fis); if (k < 0) return null;
    var p = s.p[k], d = 25 / 111, dl = d / Math.cos(s.lat * Math.PI / 180), cheaper = 0, same = 0, n = 0;
    stationsInBounds(s.lat - d, s.lon - dl, s.lat + d, s.lon + dl).forEach(function (o) { var ko = pickAny(o, fis); if (ko < 0) return; n++; if (o.p[ko] > p + 0.0005) cheaper++; else if (Math.abs(o.p[ko] - p) <= 0.0005) same++; });
    var price = n >= 4 ? 3 * (cheaper + 0.5 * (same - 1)) / Math.max(1, n - 1) : 1.5;          // part des voisines plus chères
    var h = ageHours(s, k), fresh = h < 1 ? 5 : h <= 6 ? 4.5 : h <= 12 ? 3.5 : h <= 24 ? 2.5 : h <= 48 ? 1.5 : h <= 72 ? 0.8 : Math.max(0, 0.5 * (1 - h / 24 / 10));
    var mask = 0; fis.forEach(function (f) { if (s.p[f] > 0) mask |= (1 << f); }); if (s.r & mask) fresh = Math.min(fresh, 1); // rupture déclarée sur un carburant compatible
    if (isAutoUpdate(s, k)) fresh = Math.min(fresh, 3); // passage automatique à heure fixe : ne prouve rien sur la cuve
    if (s.mx) fresh = 1; // Belgique : prix maximum officiel, rien ne dit que la station vend ni à quel prix
    var near = distKm == null ? null : 2 * Math.max(0, 1 - Math.max(0, distKm - 1) / 14);       // 2 pts à moins d'1 km, 0 à 15 km
    var total = near == null ? (fresh + price) * 10 / 8 : fresh + price + near;
    return { total: Math.max(0, Math.min(10, total)), price: price, fresh: fresh, near: near, hours: h, n: n, k: k };
  }
  function scoreDetail(sc) { return 'fraîcheur ' + num(sc.fresh, 1) + '/5' + (sc.near != null ? ' · proximité ' + num(sc.near, 1) + '/2' : '') + ' · prix ' + num(sc.price, 1) + '/3'; }
  function scoreBadge(sc) { if (!sc) return ''; var t = sc.total, col = t >= 7 ? 'var(--accent)' : t >= 4.5 ? 'var(--warn)' : 'var(--bad)'; return '<span class="score" style="border-color:' + col + '">' + (t >= 7 ? '👍' : t >= 4.5 ? '👌' : '👎') + ' ' + num(t, 1) + '<small>/10</small></span>'; }

  // ------------------------------------------------------------------ fenêtre modale
  function openModal(html) { $('modalBody').innerHTML = html; $('modal').hidden = false; $('modal').querySelector('.sheet').scrollTop = 0; }
  function closeModal() { if (themeEdit) themeCancel(); $('modal').hidden = true; $('modalBody').innerHTML = ''; } // éditeur de thème fermé sans « Utiliser » : on remet les couleurs
  $('modalClose').addEventListener('click', closeModal);
  $('modal').addEventListener('click', function (e) { if (e.target === this) closeModal(); });

  // ------------------------------------------------------------------ filtre par enseigne
  var brandSort = 'avg';
  function openBrandPicker() {
    var fis = displayFuels(), agg = {};
    stations.forEach(function (s) { if (!s.brand) return; var k = pickAny(s, fis); if (k < 0) return; var a = agg[s.brand] || (agg[s.brand] = { n: 0, sum: 0, min: Infinity }); a.n++; a.sum += s.p[k]; if (s.p[k] < a.min) a.min = s.p[k]; });
    var names = Object.keys(agg).filter(function (n) { return agg[n].n >= 3; });
    names.sort(brandSort === 'avg' ? function (a, b) { return agg[a].sum / agg[a].n - agg[b].sum / agg[b].n; } : brandSort === 'min' ? function (a, b) { return agg[a].min - agg[b].min; } : function (a, b) { return agg[b].n - agg[a].n; });
    openModal('<h3>🏷️ Filtrer par enseigne</h3><p class="hint">' + FUELS[FUEL_INDEX[state.fuel]].label + ' · prix récents, toutes zones chargées. Le filtre s\'applique à la carte, à « Proximité » et aux arrêts d\'un trajet. ' + (brandMap ? '' : 'Les enseignes françaises ne sont pas encore chargées. ') + 'Enseignes françaises : OpenStreetMap.</p>' +
      '<div class="seg"><button data-bsort="avg" class="' + (brandSort === 'avg' ? 'on' : '') + '">Prix moyen</button><button data-bsort="min" class="' + (brandSort === 'min' ? 'on' : '') + '">Prix mini</button><button data-bsort="n" class="' + (brandSort === 'n' ? 'on' : '') + '">Nb de stations</button></div>' +
      '<div class="brand-list"><button data-brand="" class="' + (state.brand ? '' : 'on') + '"><span>Toutes les enseignes</span></button>' +
      names.slice(0, 60).map(function (n) { var a = agg[n]; return '<div class="brow"><button data-brand="' + esc(n) + '" class="' + (n === state.brand ? 'on' : '') + '"><span>' + brandBadge(n) + esc(n) + '<small> · ' + num(a.n) + '</small></span><span class="bp">min <b>' + price3(a.min) + '</b> · moy <b>' + price3(a.sum / a.n) + '</b></span></button></div>'; }).join('') + '</div>');
  }
  function setBrand(b) {
    state.brand = b; save(); closeModal(); $('brandBtn2').textContent = b ? '🏷️ ' + b + ' uniquement' : 'Toutes les enseignes';
    if (routeCtx) { clearRoute(true); toast('Filtre modifié — relance « Proposer mes arrêts »'); }
    refreshMap(); if (nearActive()) renderNear();
  }
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-brandpick]')) { openBrandPicker(); return; }
    var bs = e.target.closest('[data-bsort]'); if (bs) { brandSort = bs.getAttribute('data-bsort'); openBrandPicker(); return; }
    var b = e.target.closest('[data-brand]'); if (b) { setBrand(b.getAttribute('data-brand')); return; }
    var h = e.target.closest('[data-help]'); if (h) { e.preventDefault(); openFuelHelp(); return; }
    var fb = e.target.closest('[data-fav]'); if (fb) { var fs = stations.filter(function (x) { return String(x.id) === fb.getAttribute('data-fav'); })[0]; if (fs) { var on = toggleFav(fs); fb.textContent = on ? '★ Favori' : '☆ Favori'; toast(on ? '★ Ajoutée aux favoris (onglet Proximité → Favoris)' : 'Retirée des favoris'); } return; }
    var hb = e.target.closest('[data-hist]'); if (hb) { var st = stations.filter(function (x) { return String(x.id) === hb.getAttribute('data-hist'); })[0]; if (st) openHistory(st); }
  });

  // ------------------------------------------------------------------ historique des prix d'une station (France)
  var histCache = {};
  function loadHistory(dep) {
    if (histCache[dep]) return histCache[dep];
    var bases = [(window.FUELMAP_CONFIG || {}).dataBase, ''].filter(function (b, i) { return b || i === 1; });
    var tryBase = function (i) { return fetch(bases[i] + 'data/hist/' + dep + '.json').then(function (r) { if (!r.ok) throw new Error('absent'); return r.json(); }).catch(function (e) { if (i + 1 < bases.length) return tryBase(i + 1); throw e; }); };
    return (histCache[dep] = tryBase(0).catch(function (e) { delete histCache[dep]; throw e; }));
  }
  // Historique sur `days` jours pour l'écran voiture : prix de la station jour par jour, moyenne des stations à moins de 10 km
  // (même département : l'historique est rangé par département), et les jours où la station a déclaré un prix.
  var byIdCache = { n: -1, map: {} };
  function stationById(id) { if (byIdCache.n !== stations.length) { var m = {}; stations.forEach(function (x) { m[x.id] = x; }); byIdCache = { n: stations.length, map: m }; } return byIdCache.map[id]; }
  function histSeries(s, fi, days) {
    return loadHistory(String(s.cp).slice(0, 2)).then(function (shard) {
      var today = Math.floor(Date.now() / DAY), from = today - days;
      var series = function (id, live) {
        var h = shard.s[id] && shard.s[id][fi]; if (!h) return null;
        var pts = []; for (var i = 0; i < h.length; i += 2) pts.push([h[i], h[i + 1] / 1000]);
        if (live && live.p[fi] > 0 && live.m[fi] && (!pts.length || live.m[fi] > pts[pts.length - 1][0])) pts.push([live.m[fi], live.p[fi]]); // prix du jour, plus récent que l'archive
        var out = [], v = null, j = 0; for (var d = from; d <= today; d++) { while (j < pts.length && pts[j][0] <= d) { v = pts[j][1]; j++; } out.push(v); }
        return { days: out, marks: pts.filter(function (p) { return p[0] >= from; }) };
      };
      var own = series(s.id, s); if (!own) return null;
      var nb = Object.keys(shard.s).filter(function (id) { if (String(id) === String(s.id)) return false; var o = stationById(+id); return o && haversine(s.lat, s.lon, o.lat, o.lon) <= 10; }).map(function (id) { return series(id, stationById(+id)); }).filter(Boolean);
      var avg = own.days.map(function (_, i) { var t = 0, n = 0; nb.forEach(function (x) { if (x.days[i]) { t += x.days[i]; n++; } }); return n ? t / n : null; });
      return { own: own.days, marks: own.marks, avg: avg, from: from, n: nb.length };
    });
  }
  // Historique sur `days` jours pour l'écran voiture : prix de la station jour par jour, moyenne des stations à moins de 10 km
  // (même département : l'historique est rangé par département), et les jours où la station a déclaré un prix.
  var byIdCache = { n: -1, map: {} };
  function stationById(id) { if (byIdCache.n !== stations.length) { var m = {}; stations.forEach(function (x) { m[x.id] = x; }); byIdCache = { n: stations.length, map: m }; } return byIdCache.map[id]; }
  function histSeries(s, fi, days) {
    return loadHistory(String(s.cp).slice(0, 2)).then(function (shard) {
      var today = Math.floor(Date.now() / DAY), from = today - days;
      var series = function (id, live) {
        var h = shard.s[id] && shard.s[id][fi]; if (!h) return null;
        var pts = []; for (var i = 0; i < h.length; i += 2) pts.push([h[i], h[i + 1] / 1000]);
        if (live && live.p[fi] > 0 && live.m[fi] && (!pts.length || live.m[fi] > pts[pts.length - 1][0])) pts.push([live.m[fi], live.p[fi]]); // prix du jour, plus récent que l'archive
        var out = [], v = null, j = 0; for (var d = from; d <= today; d++) { while (j < pts.length && pts[j][0] <= d) { v = pts[j][1]; j++; } out.push(v); }
        return { days: out, marks: pts.filter(function (p) { return p[0] >= from; }) };
      };
      var own = series(s.id, s); if (!own) return null;
      var nb = Object.keys(shard.s).filter(function (id) { if (String(id) === String(s.id)) return false; var o = stationById(+id); return o && haversine(s.lat, s.lon, o.lat, o.lon) <= 10; }).map(function (id) { return series(id, stationById(+id)); }).filter(Boolean);
      var avg = own.days.map(function (_, i) { var t = 0, n = 0; nb.forEach(function (x) { if (x.days[i]) { t += x.days[i]; n++; } }); return n ? t / n : null; });
      return { own: own.days, marks: own.marks, avg: avg, from: from, n: nb.length };
    });
  }
  function openHistory(s) {
    openModal('<h3>📈 ' + brandName(s) + esc(titleCase(s.ville)) + '</h3><p class="hint">' + esc(titleCase(s.adr)) + '</p><div class="hist" id="histBox"><p class="hint">⏳ Chargement de l\'historique…</p></div>');
    loadHistory(String(s.cp).slice(0, 2)).then(function (shard) {
      var h = shard.s[s.id]; if (!$('histBox')) return;
      if (!h) { $('histBox').innerHTML = '<p class="hint">Pas d\'historique pour cette station.</p>'; return; }
      var fuels = Object.keys(h).map(Number).sort(), cur = displayFuels().filter(function (k) { return h[k]; })[0]; if (cur == null) cur = fuels[0];
      (function show(fi) {
        $('histBox').innerHTML = '<div class="hist-tabs">' + fuels.map(function (k) { return '<button class="chip' + (k === fi ? ' on' : '') + '" data-hf="' + k + '">' + FUELS[k].label + '</button>'; }).join('') + '</div>' + historyChart(s, fi, h[fi], shard);
        $('histBox').querySelectorAll('[data-hf]').forEach(function (b) { b.addEventListener('click', function () { show(+b.getAttribute('data-hf')); }); });
        wireHistoryHover();
      })(cur);
    }).catch(function () { if ($('histBox')) $('histBox').innerHTML = '<p class="hint">Historique indisponible : il est préparé par la mise à jour automatique du site (voir README).</p>'; });
  }
  var histPts = null;
  function historyChart(s, fi, flat, shard) {
    var today = Math.floor(Date.now() / DAY), from = today - (shard.days || 180), pts = [];
    for (var i = 0; i < flat.length; i += 2) pts.push({ d: Math.max(flat[i], from), v: flat[i + 1] / 1000 });
    if (s.p[fi] > 0 && s.m[fi] && Math.abs(s.p[fi] - pts[pts.length - 1].v) > 0.0005) pts.push({ d: s.m[fi], v: s.p[fi] }); // prix en direct, plus récent que l'archive
    var lo = Infinity, hi = -Infinity; pts.forEach(function (p) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; });
    var pad = Math.max(0.01, (hi - lo) * 0.12), y0 = lo - pad, y1 = hi + pad, W = 600, H = 200, L = 46, R = 8, T = 8, B = 22;
    var x = function (d) { return L + (d - from) / (today - from) * (W - L - R); }, y = function (v) { return T + (y1 - v) / (y1 - y0) * (H - T - B); };
    var path = '', k; for (k = 0; k < pts.length; k++) path += (k ? 'H' + x(pts[k].d).toFixed(1) + 'V' : 'M' + x(pts[k].d).toFixed(1) + ' ') + y(pts[k].v).toFixed(1); // courbe en escalier : un prix vaut jusqu'au changement suivant
    path += 'H' + x(today).toFixed(1);
    var grid = '', ticks = 4; for (k = 0; k <= ticks; k++) { var v = y0 + (y1 - y0) * k / ticks; grid += '<line class="grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '"/><text class="axis" x="' + (L - 6) + '" y="' + (y(v) + 4) + '" text-anchor="end">' + v.toFixed(2).replace('.', ',') + '</text>'; }
    var months = ''; for (var d = from; d <= today; d++) { var dt = new Date(d * DAY); if (dt.getUTCDate() === 1) months += '<text class="axis" x="' + x(d) + '" y="' + (H - 6) + '" text-anchor="middle">' + dt.toLocaleDateString('fr-FR', { month: 'short', timeZone: 'UTC' }) + '</text>'; }
    histPts = { pts: pts, x: x, y: y, from: from, today: today, W: W, L: L, R: R, T: T, H: H, B: B };
    var last = pts[pts.length - 1].v, first = pts[0].v, avg = 0, span = 0;
    for (k = 0; k < pts.length; k++) { var w = (k + 1 < pts.length ? pts[k + 1].d : today + 1) - pts[k].d; avg += pts[k].v * w; span += w; } avg /= span || 1;
    var rows = pts.slice().reverse().slice(0, 40).map(function (p) { return '<tr><td>' + new Date(p.d * DAY).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) + '</td><td>' + price3(p.v) + ' €</td></tr>'; }).join('');
    return '<div class="tip" id="histTip">' + FUELS[fi].label + ' · aujourd\'hui <b>' + price3(last) + ' €</b> · touche la courbe pour lire un jour</div>' +
      '<svg id="histSvg" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="Prix du ' + FUELS[fi].label + ' sur 6 mois">' + grid + months +
      '<path class="area" d="' + path + 'V' + (H - B) + 'H' + x(pts[0].d).toFixed(1) + 'Z"/><path class="line" d="' + path + '" vector-effect="non-scaling-stroke"/>' +
      '<line class="cross" id="histCross" y1="' + T + '" y2="' + (H - B) + '" x1="-9" x2="-9"/><circle class="pt" id="histDot" r="5" cx="-9" cy="-9"/></svg>' +
      '<div class="kpis"><div>Plus bas<b>' + price3(lo) + ' €</b></div><div>Moyenne<b>' + price3(avg) + ' €</b></div><div>Plus haut<b>' + price3(hi) + ' €</b></div></div>' +
      '<p class="hint">Sur 6 mois : ' + (last > first ? '🔺 +' : '🔻 −') + num(Math.abs(last - first) * 100, 1) + ' centimes · ' + (pts.length - 1) + ' changements de prix. Source : archives prix-carburants.gouv.fr.</p>' +
      '<details><summary>Voir les valeurs</summary><table>' + rows + '</table></details>';
  }
  function wireHistoryHover() {
    var svg = $('histSvg'), P = histPts; if (!svg || !P) return;
    var move = function (ev) {
      var r = svg.getBoundingClientRect(), cx = (ev.touches ? ev.touches[0] : ev).clientX, px = (cx - r.left) / r.width * P.W;
      var d = Math.round(P.from + (px - P.L) / (P.W - P.L - P.R) * (P.today - P.from)); d = Math.max(P.pts[0].d, Math.min(P.today, d));
      var cur = P.pts[0]; P.pts.forEach(function (p) { if (p.d <= d) cur = p; });
      $('histCross').setAttribute('x1', P.x(d)); $('histCross').setAttribute('x2', P.x(d)); $('histDot').setAttribute('cx', P.x(d)); $('histDot').setAttribute('cy', P.y(cur.v));
      $('histTip').innerHTML = new Date(d * DAY).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' }) + ' · <b>' + price3(cur.v) + ' €</b>';
    };
    svg.addEventListener('mousemove', move); svg.addEventListener('touchstart', move, { passive: true }); svg.addEventListener('touchmove', move, { passive: true });
  }

  // ------------------------------------------------------------------ aide : quel carburant ?
  function openFuelHelp() {
    var med = FUELS.map(function (f, i) { var a = []; (byCountry.fr || []).forEach(function (s) { if (s.p[i] > 0 && ageDays(s, i) <= 7) a.push(s.p[i]); }); a.sort(function (x, y) { return x - y; }); return a.length ? a[Math.floor(a.length / 2)] : 0; });
    var pr = function (k) { var v = med[FUEL_INDEX[k]]; return v ? ' <span class="badge">médiane ' + price3(v) + ' €</span>' : ''; };
    openModal('<h3>⛽ Quel carburant choisir ?</h3><p>Regarde l\'étiquette dans la trappe à carburant ou le manuel : c\'est elle qui fait foi.</p><ul>' +
      '<li><b>SP95-E10</b>' + pr('e10') + ' — essence avec jusqu\'à 10 % d\'éthanol. Accepté par presque toutes les voitures essence depuis 2000. En général le moins cher des sans-plomb ; consomme à peine plus (≈ 1 à 2 %).</li>' +
      '<li><b>SP95</b> (E5)' + pr('sp95') + ' — même indice d\'octane (95), 5 % d\'éthanol maximum. Pour les moteurs non compatibles E10 (anciennes, certaines motos).</li>' +
      '<li><b>SP98</b> (E5)' + pr('sp98') + ' — indice d\'octane 98. Utile seulement si le constructeur le demande (moteurs sportifs, certaines turbo). Sinon tu paies plus cher pour rien.</li>' +
      '<li><b>E85</b>' + pr('e85') + ' — 65 à 85 % d\'éthanol. Seulement pour les voitures flexfuel ou équipées d\'un boîtier homologué. Consomme ≈ 20 à 25 % de plus, mais reste nettement moins cher au kilomètre.</li>' +
      '<li><b>Gazole</b> (B7)' + pr('gazole') + ' — moteurs diesel uniquement.</li><li><b>GPLc</b>' + pr('gplc') + ' — voitures équipées GPL uniquement.</li></ul>' +
      '<p><b>Dans l\'appli :</b> choisis le carburant le plus « bas » que ta voiture accepte. Si tu choisis SP95-E10, les trajets te proposeront aussi du SP95 ou du SP98 quand ils sont moins chers ou les seuls disponibles (à l\'étranger par exemple) ; l\'inverse n\'est jamais fait.</p>' +
      '<p><b>⊘ Ruptures :</b> une station qui déclare ne plus avoir ton carburant apparaît barrée en rouge sur la carte et dans les listes, et n\'est jamais proposée sur un trajet. Cette information vient des gérants eux-mêmes (prix-carburants.gouv.fr) : en période de pénurie, tous ne la mettent pas à jour, une station non barrée peut donc quand même être à sec. Un prix mis à jour aujourd\'hui est le meilleur indice qu\'il y a du carburant — sauf quand c\'est un <b>passage automatique</b> : certaines enseignes (TotalEnergies à 00:01, Shell à 09:30, Dyneff à 14:00…) renvoient leur prix chaque jour à heure fixe, même inchangé ; l\'appli le repère (🤖) et ne le compte pas comme une preuve. La fiche de chaque station montre son habitude : automatique ou manuelle, et à quelles heures.</p>');
  }

  // ------------------------------------------------------------------ véhicules
  function renderCars() {
    $('carList').innerHTML = state.cars.map(function (c) {
      var active = c.id === state.activeCar, range = Math.round((c.tank - c.reserve) / c.cons * 100);
      return '<div class="card car' + (active ? ' active' : '') + '"><div><div class="name">' + esc(c.name) + '</div><div class="sub">' + FUELS[FUEL_INDEX[c.fuel]].label + ' · ' + num(c.tank) + ' L · ' + num(c.cons, 1) + ' L/100 · réserve ' + num(c.reserve, 1) + ' L · ≈ ' + num(range) + ' km utiles</div></div>' +
        '<div class="btns">' + (active ? '' : '<button class="use" data-use="' + c.id + '">Utiliser</button>') + '<button data-edit="' + c.id + '">Modifier</button>' + (state.cars.length > 1 ? '<button data-del="' + c.id + '">✕</button>' : '') + '</div></div>';
    }).join('');
  }
  function useCar(id) { state.activeCar = id; state.fuel = car().fuel; save(); applyCarColor(); renderFuelChips(); renderCars(); updateSliders(); updateDataInfo(); if (routeCtx) clearRoute(true); refreshMap(); }
  function openCarForm(c) {
    $('carForm').hidden = false; $('carId').value = c ? c.id : '';
    $('carName').value = c ? c.name : ''; $('carFuel').value = c ? c.fuel : state.fuel;
    $('carTank').value = c ? c.tank : 50; $('carCons').value = c ? c.cons : 6.5; $('carReserve').value = c ? c.reserve : 5;
    $('carPaint').value = c && c.paint || ''; $('carColor').value = c && c.color || '#3b82f6'; $('paintSug').innerHTML = '';
    $('carIcon').value = c && c.icon || 'arrow'; renderCarIcons();
    $('carName').focus();
  }
  function renderCarIcons() { // ma position sur l'écran de la voiture : aperçu à la couleur choisie
    var box = $('carIcons'); if (!box || !window.FuelCursors) return; var cur = $('carIcon').value || 'arrow';
    box.style.setProperty('--car', $('carColor').value || '#3b82f6');
    var P = window.__fuelmapPlus, open = function (k) { return !P || P.has('icons') || P.freeIcon(k); }, st = P ? P.status() : 'off'; // Plus : voile + cadenas sur les curseurs payants
    if ($('carIconsTag')) $('carIconsTag').innerHTML = P && st !== 'off' ? P.badge() : '';
    box.innerHTML = FuelCursors.list.map(function (x) { return '<button type="button" class="' + (x[0] === cur ? 'on' : '') + (open(x[0]) ? '' : ' plocked') + '" data-icon="' + x[0] + '">' + FuelCursors.svg(x[0]) + '<span>' + x[1] + '</span>' + (open(x[0]) ? '' : P.veil()) + '</button>'; }).join('');
  }
  document.addEventListener('fuelmap:plus', function () { if (!$('carForm').hidden) renderCarIcons(); });
  $('carIcons').addEventListener('click', function (e) { var b = e.target.closest('[data-icon]'); if (!b) return; if (b.classList.contains('plocked')) { window.__fuelmapPlus.require('icons'); return; } $('carIcon').value = b.getAttribute('data-icon'); renderCarIcons(); });
  $('carColor').addEventListener('input', renderCarIcons);
  $('carFuel').innerHTML = FUELS.map(function (f) { return '<option value="' + f.key + '">' + f.label + '</option>'; }).join('');
  $('carList').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var id = b.getAttribute('data-use') || b.getAttribute('data-edit') || b.getAttribute('data-del');
    if (b.hasAttribute('data-use')) { useCar(id); toast('Véhicule actif : ' + car().name); }
    else if (b.hasAttribute('data-edit')) openCarForm(state.cars.filter(function (c) { return c.id === id; })[0]);
    else if (b.hasAttribute('data-del')) { state.cars = state.cars.filter(function (c) { return c.id !== id; }); if (state.activeCar === id) useCar(state.cars[0].id); save(); renderCars(); }
  });
  $('addCar').addEventListener('click', function () { openCarForm(null); });
  $('carCancel').addEventListener('click', function () { $('carForm').hidden = true; });
  $('carForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var tank = +$('carTank').value, c = { id: $('carId').value || 'c' + Date.now(), name: $('carName').value.trim() || 'Véhicule', fuel: $('carFuel').value, tank: tank, cons: +$('carCons').value, reserve: Math.min(+$('carReserve').value || 0, tank / 2), color: $('carColor').value, paint: $('carPaint').value.trim(), icon: $('carIcon').value };
    var idx = state.cars.map(function (x) { return x.id; }).indexOf(c.id);
    if (idx >= 0) state.cars[idx] = Object.assign({}, state.cars[idx], c); else state.cars.push(c); // garde les réglages faits dans la voiture (SP98, autonomie…)
    $('carForm').hidden = true; useCar(c.id);
  });

  // Couleur de la voiture : teinte d'usine (table js/paints.js), photo de SA voiture, ou photos du modèle (Wikimedia Commons,
  // gratuit, sans clé, et qui autorise la lecture des pixels). Sur la photo : couleur dominante proposée, un toucher sur la carrosserie l'ajuste.
  function paintChips(list) { return list.map(function (p) { return '<button type="button" class="chip" data-paint="' + p.color + '" data-label="' + esc(p.label) + '"><i style="background:' + p.color + '"></i>' + esc(p.label) + '</button>'; }).join(''); }
  $('carPaint').addEventListener('input', function () { $('paintSug').innerHTML = paintChips(window.FuelPaints ? FuelPaints.search(this.value + ' ' + $('carName').value, 6) : []); });
  $('paintSug').addEventListener('click', function (e) { var b = e.target.closest('[data-paint]'); if (!b) return; $('carColor').value = b.getAttribute('data-paint'); $('carPaint').value = b.getAttribute('data-label'); this.innerHTML = ''; });
  $('paintPhoto').addEventListener('click', function () { $('paintFile').click(); });
  $('paintFile').addEventListener('change', function () { var f = this.files && this.files[0]; this.value = ''; if (f) { var u = URL.createObjectURL(f); paintPicker(u, function () { URL.revokeObjectURL(u); }); } });
  $('carPaint').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); searchPaintPhotos(this.value.trim()); } }); // Entrée = « Trouver ma couleur »
  $('paintWeb').addEventListener('click', function () { searchPaintPhotos(($('carPaint').value || $('carName').value || '').trim()); });
  function searchPaintPhotos(q) {
    if (!q) { toast('Tape d\'abord le modèle et la couleur, ex. « Mazda MX-5 bleu »'); return; }
    openModal('<h2>🔎 ' + esc(q) + '</h2><p class="hint">⏳ Recherche de photos…</p>');
    // « mx5 » → « mx-5 » (nom des fichiers Commons), puis on élargit en retirant les derniers mots tant qu'il y a trop peu de photos
    var words = q.replace(/([a-z])(\d)/gi, '$1-$2').split(/\s+/), tries = [q], imgs = [];
    for (var n = words.length; n >= 2; n--) tries.push(words.slice(0, n).join(' '));
    if (words.length > 2) tries.push(words.slice(0, 2).join(' ') + ' ' + words[words.length - 1]); // marque modèle + couleur
    var next = function () {
      var t = tries.shift(); if (!t || imgs.length >= 9) return Promise.resolve(imgs);
      return fetch('https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*&generator=search&gsrnamespace=6&gsrlimit=18&gsrsearch=' + encodeURIComponent(t + ' filetype:bitmap') + '&prop=imageinfo&iiprop=url&iiurlwidth=360')
        .then(function (r) { return r.json(); }).then(function (j) {
          var pages = j.query && j.query.pages ? Object.keys(j.query.pages).map(function (k) { return j.query.pages[k]; }).sort(function (a, b) { return a.index - b.index; }) : [];
          pages.forEach(function (p) { var u = p.imageinfo && p.imageinfo[0] && p.imageinfo[0].thumburl; if (u && !imgs.some(function (x) { return x.u === u; }) && imgs.length < 18) imgs.push({ u: u, t: p.title || '' }); });
          return next();
        });
    };
    return next().then(function (imgs) {
        // Réponse directe : sous chaque photo, sa couleur analysée et le nom de la teinte quand le titre le donne (« Vert Polo », « Gris Boréal »).
        // Toucher la pastille = couleur choisie ; toucher la photo = l'ouvrir pour pointer la carrosserie soi-même.
        $('modalBody').innerHTML = '<h2>🔎 ' + esc(q) + '</h2>' + (imgs.length ? '<div id="pgBest" class="pgbest" hidden></div><p class="hint">Ou touche la pastille de la voiture qui ressemble à la tienne (ou la photo, pour viser la carrosserie toi-même).</p><div class="paintgrid">' + imgs.map(function (x, i) {
          var nm = paintName(x.t);
          return '<div class="pgi"><img src="' + esc(x.u) + '" data-paintimg="' + esc(x.u) + '" alt="" loading="lazy"><button type="button" class="pgc" id="pgc' + i + '" disabled><i></i><span>' + (nm ? esc(nm) : '…') + '</span></button></div>';
        }).join('') + '</div>' : '<p class="hint">Aucune photo trouvée. Essaie « marque modèle couleur », ex. « Peugeot 406 vert ».</p>') + '<p class="hint">Photos : Wikimedia Commons.</p>';
        var found = []; // couleurs analysées des photos les plus pertinentes (les 8 premières)
        imgs.forEach(function (x, i) { // analyse de chaque vignette, à mesure qu'elles arrivent
          var im = new Image(); im.crossOrigin = 'anonymous';
          im.onload = function () {
            var b = $('pgc' + i); if (!b) return;
            try {
              var w = 160, h = Math.max(1, Math.round(im.height * 160 / im.width)), cv = document.createElement('canvas'); cv.width = w; cv.height = h;
              var cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(im, 0, 0, w, h); var c = dominant(cx, w, h);
              if (i < 8) { found.push({ c: c, name: paintName(x.t) }); consensus(found, q); }
              b.disabled = false; b.setAttribute('data-paintuse', c); b.setAttribute('data-paintname', paintName(x.t) || ''); b.querySelector('i').style.background = c; if (!paintName(x.t)) b.querySelector('span').textContent = c;
            } catch (e) { b.querySelector('span').textContent = '—'; }
          };
          im.src = x.u;
        });
        return imgs;
      }).catch(function () { $('modalBody').innerHTML = '<p class="hint">⚠️ Recherche impossible (pas de réseau ?)</p>'; return []; });
  }
  $('modalBody').addEventListener('click', function (e) {
    var im = e.target.closest('[data-paintimg]'); if (im) { paintPicker(im.getAttribute('data-paintimg')); return; }
    var use = e.target.closest('[data-paintuse]'); if (use) { $('carColor').value = use.getAttribute('data-paintuse'); var pn = use.getAttribute('data-paintname'); if (pn) $('carPaint').value = pn; else if (!$('carPaint').value) $('carPaint').value = 'Couleur de ma photo'; closeModal(); toast('🎨 Couleur du curseur choisie'); }
  });
  // Couleur retenue : les photos d'une même teinte varient avec la lumière (métallisé, nacré). On garde le plus grand groupe de couleurs
  // proches entre elles (écarte vitres, détails, autres voitures) et on en fait la moyenne ; il faut au moins 2 photos d'accord.
  function consensus(found, q) {
    var rgb = function (h) { return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]; }, P = found.map(function (f) { return rgb(f.c); });
    var near = function (a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 48; }, best = [];
    P.forEach(function (a) { var g = []; P.forEach(function (b, j) { if (near(a, b)) g.push(j); }); if (g.length > best.length) best = g; });
    var el = $('pgBest'); if (!el) return;
    if (best.length < 2) { el.hidden = true; return; }
    var m = [0, 0, 0]; best.forEach(function (j) { m[0] += P[j][0]; m[1] += P[j][1]; m[2] += P[j][2]; });
    var c = hex(m[0] / best.length, m[1] / best.length, m[2] / best.length), nm = best.map(function (j) { return found[j].name; }).filter(Boolean)[0] || q;
    el.hidden = false;
    el.innerHTML = '<i style="background:' + c + '"></i><div><b>🎯 Couleur retenue</b><small>' + esc(nm) + ' · ' + c + ' · selon ' + best.length + ' photos sur ' + found.length + '</small></div><button type="button" class="primary" data-paintuse="' + c + '" data-paintname="' + esc(nm) + '">Utiliser</button>';
  }
  // nom de teinte dans le titre d'une photo : « … Vert Polo (Pack…) » → « Vert Polo », « … Gris Boreal (3).jpg » → « Gris Boreal »
  function paintName(title) {
    var m = /\b(Vert|Bleu|Rouge|Gris|Blanc|Noir|Jaune|Orange|Beige|Marron|Violet|Argent|Bordeaux|Green|Blue|Red|Grey|Gray|White|Black|Yellow|Silver)\s+([A-ZÉÈ][\wéèêàç-]+(?:\s+[A-ZÉÈ][\wéèêàç-]+)?)/.exec(String(title).replace(/^File:/, '').replace(/\.\w+$/, ''));
    return m ? m[1] + ' ' + m[2] : '';
  }
  function hex(r, g, b) { return '#' + [r, g, b].map(function (v) { return ('0' + Math.round(v).toString(16)).slice(-2); }).join(''); }
  // Couleur de la carrosserie sur une photo : zone centrale (là où est la voiture), histogramme de couleurs. Les pixels presque noirs
  // (pneus, vitres, ombres) ou presque blancs (reflets, ciel) sont écartés, sauf s'ils dominent vraiment (voiture noire ou blanche) ;
  // les teintes franches comptent plus que le gris du bitume.
  function dominant(ctx, w, h) {
    var x0 = Math.round(w * 0.15), y0 = Math.round(h * 0.4), d = ctx.getImageData(x0, y0, Math.round(w * 0.7), Math.round(h * 0.45)).data; // bas-centre : la voiture, pas le ciel
    var pick = function (keep) {
      var bins = {}, best = null, n = 0;
      for (var i = 0; i < d.length; i += 16) {
        var r = d[i], g = d[i + 1], b = d[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b), sat = mx ? (mx - mn) / mx : 0, lum = 0.3 * r + 0.59 * g + 0.11 * b;
        if (!keep(lum, sat)) continue; n++;
        var k = (r >> 5) + ',' + (g >> 5) + ',' + (b >> 5), o = bins[k] || (bins[k] = { n: 0, w: 0, r: 0, g: 0, b: 0 });
        o.n++; o.w += 1 + sat * 2.5 * Math.min(1, lum / 60); o.r += r; o.g += g; o.b += b;
      }
      Object.keys(bins).forEach(function (k) { if (!best || bins[k].w > best.w) best = bins[k]; });
      return { best: best, n: n };
    };
    var all = d.length / 16, mid = pick(function (lum) { return lum > 38 && lum < 232; });
    var res = mid.n > all * 0.35 ? mid : pick(function () { return true; }); // presque tout est très sombre ou très clair : c'est la couleur de la voiture
    return res.best ? hex(res.best.r / res.best.n, res.best.g / res.best.n, res.best.b / res.best.n) : '#3b82f6';
  }
  function paintPicker(src, done) {
    openModal('<h2>🎨 Couleur de ta voiture</h2><p class="hint">Couleur dominante proposée ; touche la carrosserie pour l\'ajuster.</p><canvas id="paintCanvas"></canvas><div class="paintpick"><i id="paintSw"></i><b id="paintHex"></b><button type="button" class="primary" id="paintUse">Utiliser</button></div>');
    var img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = function () {
      var cv = $('paintCanvas'); if (!cv) return; var sc = Math.min(1, 800 / Math.max(img.width, img.height)), w = Math.round(img.width * sc), h = Math.round(img.height * sc);
      cv.width = w; cv.height = h; var ctx = cv.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0, w, h); if (done) done();
      var set = function (c) { $('paintSw').style.background = c; $('paintHex').textContent = c; $('paintUse').setAttribute('data-paintuse', c); };
      try { set(dominant(ctx, w, h)); } catch (e) { $('modalBody').querySelector('.hint').textContent = '⚠️ Impossible de lire cette photo : choisis-en une autre.'; return; }
      cv.addEventListener('click', function (ev) {
        var r = cv.getBoundingClientRect(), x = Math.round((ev.clientX - r.left) * w / r.width), y = Math.round((ev.clientY - r.top) * h / r.height);
        var d = ctx.getImageData(Math.max(0, x - 3), Math.max(0, y - 3), 7, 7).data, s = [0, 0, 0], n = d.length / 4;
        for (var i = 0; i < d.length; i += 4) { s[0] += d[i]; s[1] += d[i + 1]; s[2] += d[i + 2]; }
        set(hex(s[0] / n, s[1] / n, s[2] / n));
      });
    };
    img.onerror = function () { var hn = $('modalBody').querySelector('.hint'); if (hn) hn.textContent = '⚠️ Photo illisible : choisis-en une autre.'; };
    img.src = src;
  }

  // ------------------------------------------------------------------ bloc-notes (dicté dans la voiture via le bouton 📝, écrit ici)
  // Chaque note garde l'heure, la position et la commune la plus proche (déduite des stations : rien n'est envoyé nulle part).
  function nearTown(lat, lon) {
    var best = null; stationsInBounds(lat - 0.05, lon - 0.07, lat + 0.05, lon + 0.07).forEach(function (s) { var d = haversine(lat, lon, s.lat, s.lon); if (s.ville && (!best || d < best.d)) best = { d: d, v: titleCase(s.ville) }; });
    return best ? best.v : '';
  }
  function addNote(text, place) {
    text = String(text || '').trim(); if (!text) return false;
    var f = lastFix || mePos; if (!state.notes) state.notes = [];
    state.notes.push({ ts: Date.now(), text: text.slice(0, 2000), lat: f ? +f.lat.toFixed(5) : null, lon: f ? +f.lon.toFixed(5) : null, place: place || (f ? nearTown(f.lat, f.lon) : '') });
    save(); renderNotes(); return true;
  }
  // Styles d'affichage des notes (au choix, mémorisé) : simple, bloc-notes ligné, post-it de couleurs, carnet à carreaux
  var NOTE_STYLES = [['plain', '📄 Simple'], ['lined', '📒 Bloc-notes'], ['postit', '🟨 Post-it'], ['seyes', '📓 Cahier 24×32'], ['grid', '📐 Petits carreaux']];
  var POSTIT = ['#fff59d', '#ffcdd2', '#bbdefb', '#c8e6c9', '#ffe0b2'];
  var noteStyleOpen = 0; // note dont le choix de style est ouvert
  function renderNotes() {
    var el = $('notesList'); if (!el) return;
    var list = (state.notes || []).slice().sort(function (a, b) { return b.ts - a.ts; }), ns = state.noteStyle || 'plain';
    var chips = function (cur, attr, ts) { return NOTE_STYLES.map(function (x) { return '<button class="chip' + (x[0] === cur ? ' on' : '') + '" ' + attr + '="' + x[0] + '"' + (ts ? ' data-ts="' + ts + '"' : '') + '>' + x[1] + '</button>'; }).join(''); };
    var bar = '<div class="nstyles"><span class="nlbl">Style par défaut :</span>' + chips(ns, 'data-nstyle') + '</div>';
    el.innerHTML = bar + (list.length ? '<div class="notes nl-' + ns + '">' + list.map(function (n, i) {
      var d = new Date(n.ts), when = d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }) + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }), st = n.style || ns;
      var pi = n.color || POSTIT[Math.floor(n.ts / 1000) % POSTIT.length], look = st === 'postit' ? ' style="--pi:' + pi + ';--rot:' + (i % 2 ? 1.4 : -1.2) + 'deg"' : '';
      return '<div class="nnote ns-' + st + '"' + look + '><div class="nwhen">' + esc(when) + (n.place ? ' · 📍 ' + esc(n.place) : '') + '</div><div class="nt">' + esc(n.text) + '</div>' +
        '<div class="nbtns"><button class="nbtn" data-note-look="' + n.ts + '" title="Style de cette note">🎨</button><button class="nbtn" data-note-del="' + n.ts + '" title="Supprimer">🗑️</button></div>' +
        (noteStyleOpen === n.ts ? '<div class="nstyles one">' + chips(st, 'data-note-setstyle', n.ts) + (st === 'postit' ? '<span class="pcols">' + POSTIT.map(function (c) { return '<button class="pcol' + (c === pi ? ' on' : '') + '" style="background:' + c + '" data-note-color="' + c + '" data-ts="' + n.ts + '" aria-label="Couleur"></button>'; }).join('') + '</span>' : '') + '</div>' : '') + '</div>';
    }).join('') + '</div>' : '<p class="hint">Aucune note. Dans la voiture, le bouton 📝 en haut permet d’en dicter une (clavier à l’arrêt).</p>');
    // cahiers et bloc-notes : le texte doit poser SUR les lignes. Le pied des lettres dépend de la police (différente selon le
    // téléphone) : on le mesure dans chaque note et on cale ses lignes dessus (--bl, depuis le haut de la note).
    el.querySelectorAll('.nnote.ns-seyes, .nnote.ns-grid, .nnote.ns-lined').forEach(function (nn) {
      var nt = nn.querySelector('.nt'), mk = document.createElement('span'); mk.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'; nt.insertBefore(mk, nt.firstChild);
      nn.style.setProperty('--bl', Math.round(mk.getBoundingClientRect().top - nn.getBoundingClientRect().top) + 'px'); mk.remove();
    });
  }
  $('noteAdd').addEventListener('click', function () { if (addNote($('noteText').value)) { $('noteText').value = ''; toast('📝 Note enregistrée'); } });
  $('notesList').addEventListener('click', function (e) {
    var st = e.target.closest('[data-nstyle]'); if (st) { state.noteStyle = st.getAttribute('data-nstyle'); save(); renderNotes(); return; }
    var lk = e.target.closest('[data-note-look]'); if (lk) { var t0 = +lk.getAttribute('data-note-look'); noteStyleOpen = noteStyleOpen === t0 ? 0 : t0; renderNotes(); return; }
    var ss = e.target.closest('[data-note-setstyle]'); if (ss) { var t1 = +ss.getAttribute('data-ts'), n1 = (state.notes || []).filter(function (n) { return n.ts === t1; })[0]; if (n1) { n1.style = ss.getAttribute('data-note-setstyle'); noteStyleOpen = 0; save(); renderNotes(); } return; }
    var cl = e.target.closest('[data-note-color]'); if (cl) { var t2 = +cl.getAttribute('data-ts'), n2 = (state.notes || []).filter(function (n) { return n.ts === t2; })[0]; if (n2) { n2.color = cl.getAttribute('data-note-color'); save(); renderNotes(); } return; } // couleur du post-it
    var b = e.target.closest('[data-note-del]'); if (!b) return; var ts = +b.getAttribute('data-note-del'); state.notes = (state.notes || []).filter(function (n) { return n.ts !== ts; }); save(); renderNotes(); });
  renderNotes();

  // ------------------------------------------------------------------ sauvegarde gérée par l'utilisateur (jamais chez Google)
  // Appli Android : un dossier choisi (ex. Documents/FuelMap) reçoit « FuelMap-sauvegarde.json », remis à jour après chaque
  // changement. Restaurer : depuis ce dossier ou depuis n'importe quel fichier. Navigateur : exporter / importer le fichier.
  var backupFolder = null, backupTimer = null;
  function BK() { return window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Backup; }
  function backupPayload() {
    var code = null; try { code = localStorage.getItem('fuelmap-beta'); } catch (e) { }
    return JSON.stringify({ app: 'FuelMap', format: 1, savedAt: new Date().toISOString(), version: (window.FUELMAP_CONFIG || {}).version || '', state: state, plusCode: code || undefined });
  }
  function lastBackup() { try { return +localStorage.getItem('fuelmap-lastbackup') || 0; } catch (e) { return 0; } }
  function backupNow(silent) {
    var P = BK(); if (!P || !backupFolder) return Promise.resolve();
    return P.write({ data: backupPayload() }).then(function () { try { localStorage.setItem('fuelmap-lastbackup', String(Date.now())); } catch (e) { } if (!silent) toast('💾 Sauvegardé dans « ' + backupFolder + ' »'); renderBackup(); })
      .catch(function (e) { if (!silent) toast('⚠️ ' + (e.message || 'Sauvegarde impossible')); });
  }
  function scheduleBackup() { if (!backupFolder) return; clearTimeout(backupTimer); backupTimer = setTimeout(function () { backupNow(true); }, 4000); }
  function restoreFrom(text, ask) {
    var j; try { j = JSON.parse(text); } catch (e) { toast('⚠️ Fichier illisible'); return; }
    var st = j && j.state ? j.state : j; if (!st || !Array.isArray(st.cars)) { toast('⚠️ Ce fichier n’est pas une sauvegarde FuelMap'); return; }
    var when = j.savedAt ? new Date(j.savedAt).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    if (ask && state.cars.length && !window.confirm('Remplacer toutes tes données actuelles par la sauvegarde' + (when ? ' du ' + when : '') + ' ? (' + st.cars.length + ' véhicule(s), ' + ((st.fillups || []).length) + ' plein(s), ' + ((st.notes || []).length) + ' note(s))')) return;
    if (SY && state.cars.length) { var av = state.sync || {}, ap = st.sync || {}; st.sync = {}; [av, ap].forEach(function (o) { Object.keys(o).forEach(function (k) { st.sync[k] = Math.max(st.sync[k] || 0, o[k]); }); }); SY.marquer(SY.photo(state), st, Date.now()); } // ce qui est restauré l'emporte aussi dans l'appli synchronisée
    st.v = STATE_VERSION; // fichier écrit par une autre appli : sans numéro, pleins et notes seraient ignorés au démarrage
    try { localStorage.setItem(STORE_KEY, JSON.stringify(st)); } catch (e) { toast('⚠️ Restauration impossible'); return; }
    // code FuelMap Plus de l'ancien téléphone (empreinte ; plus.js la vérifie contre sa liste au démarrage)
    var pc = j && typeof j.plusCode === 'string' && /^[0-9a-f]{64}$/.test(j.plusCode) ? j.plusCode : null;
    if (pc) try { if (!localStorage.getItem('fuelmap-beta')) localStorage.setItem('fuelmap-beta', pc); } catch (e) { }
    toast('♻️ Sauvegarde restaurée' + (pc ? ', FuelMap Plus compris' : '')); setTimeout(function () { location.reload(); }, 700);
  }
  // « Échanger avec une autre appli » (case dans Véhicules › 💾, éteinte au départ) : l'autre appli écrit FuelMap-echange.json dans ce dossier et lit
  // notre sauvegarde. Deux fichiers, un par appli : jamais deux écritures au même endroit. Format : js/synchro.js. Lu à l'ouverture, au retour au premier plan et quand on choisit le dossier.
  var otherSeen = false;
  function readOther() {
    var P = BK(); if (!state.echange || !SY || !P || !P.readOther || !backupFolder) return Promise.resolve(false);
    return P.readOther().then(function (x) {
      if (!x || !x.data) { if (otherSeen) { otherSeen = false; renderBackup(); } return false; }
      var j = JSON.parse(x.data), o = j && j.state; if (!o || j.app !== 'FuelMap-echange' || !o.sync) return false;
      if (!otherSeen) { otherSeen = true; renderBackup(); }
      var m = JSON.parse(JSON.stringify(state)), av = car(), r = SY.fusionner(m, o, 'ici'); if (!r.change && JSON.stringify(m.fillAsk) === JSON.stringify(state.fillAsk)) return false;
      var ap = m.cars.filter(function (c) { return c.id === m.activeCar; })[0]; if (ap && (ap.id !== av.id || ap.fuel !== av.fuel)) m.fuel = ap.fuel;
      state.fillAsk = m.fillAsk; syncShared(JSON.stringify(m)); state.activeCar = m.activeCar; applyCarColor(); updateSliders(); persist();
      var t = [['cars', 'véhicule'], ['fillups', 'plein'], ['notes', 'note'], ['places', 'lieu'], ['favs', 'station favorite']].filter(function (k) { return r.ajouts[k[0]]; }).map(function (k) { var n = r.ajouts[k[0]]; return n + ' ' + (n < 2 ? k[1] : k[1] === 'lieu' ? 'lieux' : k[1] === 'station favorite' ? 'stations favorites' : k[1] + 's'); });
      if (r.change) toast('🔄 Repris de l’autre appli' + (t.length ? ' : ' + t.join(', ') : '')); document.dispatchEvent(new CustomEvent('fuelmap:fillups')); if (window.__fuelmapFill) __fuelmapFill.renderLog();
      return true;
    }).catch(function (e) { try { window.FM && window.FM.log('synchronisation : ' + (e.message || e)); } catch (x) { } return false; });
  }
  function syncFolder() { return readOther().then(function () { return backupNow(true); }); } // lire d'abord, écrire ensuite
  function renderObBackup() { // accueil, étape 5 : où FuelMap gardera sa copie (appli Android seulement)
    var box = $('obBk'); if (!box) return; box.hidden = !BK(); if (box.hidden) return;
    $('obBkInfo').textContent = backupFolder ? '✅ « ' + backupFolder + ' » : FuelMap y gardera une copie de tes véhicules, pleins, notes et réglages, remise à jour toute seule.'
      : 'Choisis un dossier du téléphone (par exemple Documents/FuelMap, crée-le au besoin) : FuelMap y gardera une copie de tes données. Rien ne part chez Google. Tu pourras aussi le faire plus tard (Véhicules › 💾).';
    $('obBkPick').textContent = backupFolder ? '📁 Changer de dossier' : '📁 Choisir le dossier';
  }
  function renderBackup() {
    renderObBackup(); renderExchange(); renderSubs();
    var P = BK(), info = $('backupInfo'), btns = $('backupBtns'); if (!info) return;
    if (!P) { // navigateur : fichier à exporter / importer
      info.textContent = 'Tes données restent dans ce navigateur. Garde une copie : exporte le fichier de sauvegarde, et réimporte-le sur un autre appareil.';
      btns.innerHTML = '<button class="secondary" data-bk="export">⬇️ Exporter la sauvegarde</button><button class="secondary" data-bk="import">⬆️ Importer une sauvegarde</button>'; return;
    }
    var lb = lastBackup();
    info.textContent = backupFolder ? 'Dossier : « ' + backupFolder + ' » — la sauvegarde y est remise à jour toute seule après chaque changement' + (lb ? ' (dernière : ' + new Date(lb).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ')' : '') + '. Rien ne part chez Google : c’est toi qui gardes ce fichier.'
      : 'Aucun dossier de sauvegarde. Choisis-en un (par exemple Documents/FuelMap, crée-le au besoin) : FuelMap y gardera une copie de tes véhicules, pleins, notes et réglages. Rien ne part chez Google.';
    btns.innerHTML = (backupFolder ? '<button class="secondary" data-bk="now">💾 Sauvegarder maintenant</button><button class="secondary" data-bk="read">♻️ Restaurer depuis ce dossier</button><button class="secondary" data-bk="pick">📁 Changer de dossier</button>'
      : '<button class="primary" data-bk="pick">📁 Choisir le dossier de sauvegarde</button>') + '<button class="secondary" data-bk="file">📄 Restaurer depuis un fichier…</button>';
  }
  function renderExchange() {
    var box = $('exchBox'); if (!box) return; box.hidden = !(SY && BK() && backupFolder); $('exchOn').checked = !!state.echange;
    $('exchInfo').textContent = !state.echange ? 'Pour une appli qui lit et écrit dans ce même dossier : véhicules, pleins, notes, lieux et stations favorites restent identiques des deux côtés.'
      : otherSeen ? '✅ En place : véhicules, pleins, notes, lieux et stations favorites passent d’une appli à l’autre à chaque ouverture, suppressions comprises.'
        : '⏳ En attente de l’autre appli : elle doit utiliser ce même dossier (fichier FuelMap-echange.json).';
  }
  $('exchOn').addEventListener('change', function () { state.echange = this.checked; if (!this.checked) otherSeen = false; save(); renderExchange(); syncFolder(); });
  function pickFolder(restoreIfFound) {
    var P = BK(); if (!P) return;
    P.pickFolder().then(function (r) {
      backupFolder = r.folder; renderBackup();
      if (restoreIfFound) { if (r.hasBackup) P.read().then(function (x) { restoreFrom(x.data, false); }); else toast('Pas de sauvegarde FuelMap dans ce dossier'); }
      else if (r.hasBackup && !state.cars.length) P.read().then(function (x) { restoreFrom(x.data, false); });
      else readOther().then(function () { backupNow(false); });
    }).catch(function (e) { if (!/Aucun dossier/.test(e.message || '')) toast('⚠️ ' + e.message); });
  }
  $('backupBtns').addEventListener('click', function (e) {
    var b = e.target.closest('[data-bk]'); if (!b) return; var a = b.getAttribute('data-bk'), P = BK();
    if (a === 'pick') pickFolder(false);
    else if (a === 'now') backupNow(false);
    else if (a === 'read') P.read().then(function (x) { restoreFrom(x.data, true); }).catch(function (err) { toast('⚠️ ' + err.message); });
    else if (a === 'file') P.openFile().then(function (x) { restoreFrom(x.data, true); }).catch(function () { });
    else if (a === 'export') { var u = URL.createObjectURL(new Blob([backupPayload()], { type: 'application/json' })), l = document.createElement('a'); l.href = u; l.download = 'FuelMap-sauvegarde.json'; document.body.appendChild(l); l.click(); l.remove(); setTimeout(function () { URL.revokeObjectURL(u); }, 2000); }
    else if (a === 'import') $('backupFile').click();
  });
  $('backupFile').addEventListener('change', function () { var f = this.files && this.files[0]; this.value = ''; if (!f) return; var r = new FileReader(); r.onload = function () { restoreFrom(String(r.result), true); }; r.readAsText(f); });
  $('obBkPick').addEventListener('click', function () { // accueil : choisir le dossier avant même d'avoir un véhicule
    var P = BK(); if (!P) return;
    P.pickFolder().then(function (r) {
      backupFolder = r.folder; renderBackup();
      if (r.hasBackup && window.confirm('Ce dossier contient déjà une sauvegarde FuelMap. La restaurer (véhicules, pleins, notes, réglages) ?')) P.read().then(function (x) { restoreFrom(x.data, false); });
      else toast('💾 Sauvegarde dans « ' + r.folder + ' » dès que ton véhicule est enregistré');
    }).catch(function (e) { if (!/Aucun dossier/.test(e.message || '')) toast('⚠️ ' + e.message); });
  });
  $('obRestore').addEventListener('click', function () { if (BK()) pickFolder(true); else $('backupFile').click(); }); // premier démarrage : « nouveau » (le formulaire) ou restaurer
  if (BK()) BK().info().then(function (r) { backupFolder = r.folder; renderBackup(); if (backupFolder && state.cars.length) syncFolder(); }).catch(renderBackup); else renderBackup();
  document.addEventListener('visibilitychange', function () { if (!backupFolder) return; if (document.hidden) backupNow(true); else if (state.cars.length) syncFolder(); }); // l'appli passe en arrière-plan : copie à jour ; elle revient : on prend ce que l'autre a changé

  // ------------------------------------------------------------------ premier lancement : véhicule obligatoire
  var obFuel = null;
  function showOnboarding() {
    $('onboard').hidden = false; renderObBackup();
    $('obFuel').innerHTML = FUELS.map(function (f) { return '<button type="button" class="chip" data-f="' + f.key + '">' + f.label + '</button>'; }).join('');
  }
  $('obFuel').addEventListener('click', function (e) {
    var b = e.target.closest('[data-f]'); if (!b) return; obFuel = b.getAttribute('data-f');
    this.querySelectorAll('.chip').forEach(function (x) { x.classList.toggle('on', x === b); }); $('obErr').hidden = true;
  });
  $('obForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var tank = parseFloat(String($('obTank').value).replace(',', '.')), cons = parseFloat(String($('obCons').value).replace(',', '.'));
    var err = !$('obName').value.trim() ? 'Donne un nom à ton véhicule.' : !obFuel ? 'Choisis le carburant de ton véhicule.' : !(tank >= 5) ? 'Indique la contenance du réservoir.' : !(cons >= 1) ? 'Indique la consommation.' : null;
    if (err) { $('obErr').textContent = err; $('obErr').hidden = false; return; }
    var c = { id: 'c' + Date.now(), name: $('obName').value.trim() || 'Ma voiture', fuel: obFuel, tank: tank, cons: cons, reserve: Math.max(2, Math.min(8, Math.round(tank * 0.1))) };
    state.cars = [c]; $('onboard').hidden = true; useCar(c.id); map.invalidateSize();
    toast('✅ ' + c.name + ' enregistré — la carte affiche le ' + FUELS[FUEL_INDEX[c.fuel]].label);
    if (!stations.length && $('loader').hidden) fetchData(false);
  });

  // ------------------------------------------------------------------ saisie du trajet
  var places = { from: null, to: null, near: null };
  function setPlace(which, p) { places[which] = p; $(which + 'Input').value = p ? p.label : ''; renderPlaceChips(); if (which === 'near' && p) { map.setView([p.lat, p.lon], Math.max(map.getZoom(), 11)); renderNear(); } }
  function geocodeFr(q, signal) {
    function tryOne(i) {
      return fetch(GEOCODERS[i] + '?q=' + encodeURIComponent(q) + '&limit=5&autocomplete=1', { signal: signal })
        .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then(function (j) { return (j.features || []).map(function (f) { return { label: f.properties.label, ctx: f.properties.context || '', lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], town: f.properties.type === 'municipality' }; }); })
        .catch(function (err) { if (err.name === 'AbortError' || i + 1 >= GEOCODERS.length) throw err; return tryOne(i + 1); });
    }
    return tryOne(0);
  }
  function geocodeEurope(q, signal) { // Photon (OpenStreetMap) pour les adresses hors de France
    return fetch(PHOTON + '?q=' + encodeURIComponent(q) + '&limit=5&lang=fr&bbox=-10,35,19,52', { signal: signal })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) {
        return (j.features || []).filter(function (f) { return f.properties.countrycode !== 'FR'; }).map(function (f) {
          var p = f.properties, name = [p.name, p.street && (p.housenumber ? p.housenumber + ' ' : '') + p.street].filter(Boolean).join(', ');
          return { label: name + (p.city && p.city !== p.name ? ', ' + p.city : ''), ctx: [p.state, p.country].filter(Boolean).join(', '), lat: f.geometry.coordinates[1], lon: f.geometry.coordinates[0], town: /^(city|district|county|state)$/.test(p.type) || /^(city|town|village)$/.test(p.osm_value) };
        });
      });
  }
  function geocode(q, signal) {
    var none = function (err) { if (err && err.name === 'AbortError') throw err; return []; };
    return Promise.all([geocodeFr(q, signal).catch(none), state.neighbours ? geocodeEurope(q, signal).catch(none) : []]).then(function (r) {
      // ordre : communes françaises, villes étrangères, puis rues et lieux-dits des deux côtés ; doublons retirés
      var seen = {}, all = r[0].filter(function (x) { return x.town; }).concat(r[1].filter(function (x) { return x.town; }), r[0].filter(function (x) { return !x.town; }), r[1].filter(function (x) { return !x.town; }));
      return all.filter(function (x) { var k = x.label + '|' + x.ctx; if (seen[k]) return false; seen[k] = 1; return true; }).slice(0, 7);
    });
  }
  // Lieu d'un rendez-vous d'agenda (« Cabinet Dupont, 12 rue X, Tours ») → coordonnées. Si le texte entier ne donne rien, on retire
  // les morceaux du début un à un (le nom du lieu), jusqu'à tomber sur l'adresse ou la ville.
  function findPlace(text) {
    var parts = String(text).split(/\s*[,;\n]\s*/).filter(Boolean), tries = [text];
    for (var i = 1; i < parts.length; i++) tries.push(parts.slice(i).join(', '));
    var next = function () {
      var t = tries.shift(); if (!t) return Promise.reject(new Error('Lieu introuvable : ' + text));
      return Promise.all([geocodeFr(t).catch(function () { return []; }), state.neighbours ? geocodeEurope(t).catch(function () { return []; }) : []]).then(function (r) {
        var x = r[0][0] || r[1][0]; return x ? { label: x.label + (x.ctx && !x.town ? ', ' + x.ctx.split(',').pop().trim() : ''), lat: x.lat, lon: x.lon } : next();
      });
    };
    return next();
  }
  function agendaWhen(ev) { // « aujourd'hui 14:30 », « demain 9:00 », « lun. 3 nov. 10:00 »
    var d = new Date(ev.begin), t0 = new Date(); t0.setHours(0, 0, 0, 0); var days = Math.floor((d - t0) / DAY);
    var day = days <= 0 ? 'aujourd\'hui' : days === 1 ? 'demain' : d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
    return ev.allDay ? day : day + ' ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }
  function openAgenda() { // téléphone : rendez-vous à venir avec un lieu → destination
    var P = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Agenda;
    if (!P) { toast('📅 L\'agenda est disponible dans l\'appli Android'); return; }
    P.list().then(function (r) {
      var ev = (r && r.events) || [];
      openModal('<h2>📅 Mon agenda</h2>' + (ev.length ? '<p class="hint">Rendez-vous des 7 prochains jours qui ont un lieu. Touche-en un pour y aller.</p>' + ev.map(function (x, i) { return '<button class="card agenda-ev" data-agenda="' + i + '"><b>' + esc(x.title || 'Rendez-vous') + '</b><small>' + esc(agendaWhen(x)) + ' · ' + esc(x.where) + '</small></button>'; }).join('') : '<p class="hint">Aucun rendez-vous avec un lieu dans les 7 prochains jours.</p>'));
      $('modalBody')._agenda = ev;
    }).catch(function (e) { toast('📅 ' + (e.message || 'Agenda indisponible')); });
  }
  $('modalBody').addEventListener('click', function (e) {
    var b = e.target.closest('[data-agenda]'); if (!b) return; var ev = ($('modalBody')._agenda || [])[+b.getAttribute('data-agenda')]; if (!ev) return;
    b.querySelector('small').textContent = '⏳ Recherche du lieu…';
    findPlace(ev.where).then(function (p) { closeModal(); setPlace('to', p); showTab('route'); toast('📅 Destination : ' + p.label); }).catch(function (err) { b.querySelector('small').textContent = '⚠️ ' + err.message; });
  });
  function wireSuggest(which, pick) { // pick : que faire du lieu choisi (par défaut, le poser comme départ / arrivée / origine)
    var input = $(which + 'Input'), list = $(which + 'Suggest'), ctrl = null, items = [], pickIt = pick || function (p) { setPlace(which, p); };
    var run = debounce(function () {
      var q = input.value.trim(); if (q.length < 3) { list.innerHTML = ''; return; }
      if (ctrl) ctrl.abort(); ctrl = new AbortController();
      geocode(q, ctrl.signal).then(function (res) {
        items = res; list.innerHTML = res.map(function (r, i) { return '<li data-i="' + i + '">' + esc(r.label) + '<small>' + esc(r.ctx) + '</small></li>'; }).join('');
      }).catch(function () { });
    }, 220);
    input.addEventListener('input', function () { places[which] = null; run(); });
    input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && items.length) { pickIt(items[0]); list.innerHTML = ''; input.blur(); } });
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) { var li = e.target.closest('li'); if (!li) return; pickIt(items[+li.getAttribute('data-i')]); list.innerHTML = ''; });
    input.addEventListener('blur', function () { setTimeout(function () { list.innerHTML = ''; }, 150); });
  }
  wireSuggest('from'); wireSuggest('to'); wireSuggest('near');

  // « Mes lieux » (onglet Véhicules) : maison, travail (un seul de chaque, champ kind) et autres lieux. Même liste que les ★ de
  // Trajet (state.places), partagée avec l'écran de la voiture, où maison / travail sont en tête de la destination.
  var plKind = 'home';
  function renderPlaces() {
    var box = $('placesBox'); if (!box) return;
    var pl = state.places || [], at = function (k) { for (var i = 0; i < pl.length; i++) if (pl[i].kind === k) return i; return -1; };
    var row = function (i, ico, nm) { var p = pl[i]; return '<div class="plrow' + (p ? '' : ' off') + '"><span class="ico">' + ico + '</span><div class="pt"><b>' + esc(nm) + '</b><small>' + esc(p ? p.label : 'pas encore réglé : choisis « ' + nm + ' » et tape l’adresse') + '</small></div>' + (p ? '<button type="button" class="nbtn" data-plrm="' + i + '" title="Retirer">🗑️</button>' : '') + '</div>'; };
    box.innerHTML = row(at('home'), '🏠', 'Maison') + row(at('work'), '💼', 'Travail') + pl.map(function (p, i) { return p.kind ? '' : row(i, '⭐', p.name); }).join('');
    $('plKind').innerHTML = [['home', '🏠 Maison'], ['work', '💼 Travail'], ['other', '⭐ Autre lieu']].map(function (k) { return '<button type="button" class="chip' + (k[0] === plKind ? ' on' : '') + '" data-plkind="' + k[0] + '">' + k[1] + '</button>'; }).join('');
    $('plInput').placeholder = plKind === 'home' ? 'Adresse de la maison…' : plKind === 'work' ? 'Adresse du travail…' : 'Adresse ou ville à garder…';
  }
  function savePlace(p) {
    var item = { name: plKind === 'home' ? 'Maison' : plKind === 'work' ? 'Travail' : (p.label.split(/[,\d]/)[0].trim().slice(0, 18) || p.label.slice(0, 18)), label: p.label, lat: p.lat, lon: p.lon };
    state.places = state.places || [];
    if (plKind === 'other') state.places.push(item);
    else { item.kind = plKind; state.places = state.places.filter(function (x) { return x.kind !== plKind; }); state.places.unshift(item); } // une seule maison, un seul travail
    $('plInput').value = ''; save(); renderPlaceChips(); toast('📍 ' + item.name + ' : ' + p.label);
  }
  wireSuggest('pl', savePlace);
  $('plKind').addEventListener('click', function (e) { var b = e.target.closest('[data-plkind]'); if (!b) return; plKind = b.getAttribute('data-plkind'); renderPlaces(); $('plInput').focus(); });
  $('placesBox').addEventListener('click', function (e) { var b = e.target.closest('[data-plrm]'); if (!b) return; state.places.splice(+b.getAttribute('data-plrm'), 1); save(); renderPlaceChips(); });
  $('fromGps').addEventListener('click', function () { locate().then(function (p) { setPlace('from', { label: 'Ma position', lat: p.lat, lon: p.lon, gps: true }); }).catch(function (e) { toast(e.message); }); });
  $('swapBtn').addEventListener('click', function () { var a = places.from, b = places.to, ta = $('fromInput').value, tb = $('toInput').value; places.from = b; places.to = a; $('fromInput').value = tb; $('toInput').value = ta; renderPlaceChips(); });

  function renderPlaceChips() {
    var rk = function (p) { return p.kind === 'home' ? 0 : p.kind === 'work' ? 1 : 2; }; // maison, travail, puis les autres
    var html = state.places.map(function (p, i) { return { p: p, i: i }; }).sort(function (a, b) { return rk(a.p) - rk(b.p); }).map(function (x) { return '<button class="chip" data-place="' + x.i + '">' + (x.p.kind === 'home' ? '🏠 ' : x.p.kind === 'work' ? '💼 ' : '★ ') + esc(x.p.name) + '<span class="x" data-rm="' + x.i + '">✕</span></button>'; }).join('');
    ['from', 'to'].forEach(function (w) {
      var p = places[w]; if (!p || p.gps) return;
      if (state.places.some(function (x) { return Math.abs(x.lat - p.lat) < 1e-4 && Math.abs(x.lon - p.lon) < 1e-4; })) return;
      html += '<button class="chip" data-star="' + w + '">☆ mémoriser ' + (w === 'from' ? 'le départ' : "l'arrivée") + '</button>';
    });
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Agenda) html = '<button class="chip" data-agendaopen>📅 Agenda</button>' + html;
    $('placeChips').innerHTML = html; renderPlaces();
  }
  $('placeChips').addEventListener('click', function (e) {
    if (e.target.closest('[data-agendaopen]')) { openAgenda(); return; }
    var rm = e.target.closest('[data-rm]');
    if (rm) { state.places.splice(+rm.getAttribute('data-rm'), 1); save(); renderPlaceChips(); return; }
    var star = e.target.closest('[data-star]');
    if (star) { var p = places[star.getAttribute('data-star')]; state.places.push({ name: p.label.split(/[,\d]/)[0].trim().slice(0, 18) || p.label.slice(0, 18), label: p.label, lat: p.lat, lon: p.lon }); save(); renderPlaceChips(); return; }
    var b = e.target.closest('[data-place]'); if (!b) return;
    var pl = state.places[+b.getAttribute('data-place')];
    setPlace(!places.from && !$('fromInput').value ? 'from' : 'to', { label: pl.label, lat: pl.lat, lon: pl.lon });
  });

  function renderBars(id, value) {
    var low = value <= 1 ? ' vlow' : value <= 2 ? ' low' : '', html = '';
    for (var i = 1; i <= 8; i++) html += '<button type="button" data-e="' + i + '" class="' + (i <= value ? 'on' + low : '') + '" aria-label="' + i + '/8"></button>';
    $(id).innerHTML = html;
  }
  function eighths(e) { return e === 0 ? 'vide' : e === 8 ? 'plein' : e === 4 ? '½' : e === 2 ? '¼' : e === 6 ? '¾' : e + '/8'; }
  function updateSliders() {
    var c = car();
    renderBars('startBars', state.startE); renderBars('arrivalBars', state.arrivalE);
    $('startOut').textContent = eighths(state.startE) + ' · ≈ ' + num(c.tank * state.startE / 8) + ' L';
    $('arrivalOut').textContent = eighths(state.arrivalE) + ' · ≈ ' + num(c.tank * state.arrivalE / 8) + ' L';
    $('arrivalAny').checked = !!state.arrivalAny; $('arrivalField').hidden = !!state.arrivalAny;
  }
  function wireBars(id, key, max) {
    var el = $(id), set = function (e) { e = Math.max(0, Math.min(max, e)); if (state[key] !== e) { state[key] = e; save(); updateSliders(); } };
    var fromEvent = function (ev) { var r = el.getBoundingClientRect(), x = (ev.touches ? ev.touches[0] : ev).clientX; return Math.ceil((x - r.left) / r.width * 8); };
    el.addEventListener('click', function (ev) { var b = ev.target.closest('[data-e]'); if (!b) return; var e = +b.getAttribute('data-e'); set(e === state[key] ? e - 1 : e); }); // re-toucher la dernière barre l'éteint
    el.addEventListener('touchmove', function (ev) { set(fromEvent(ev)); ev.preventDefault(); }, { passive: false });
  }
  wireBars('startBars', 'startE', 8); wireBars('arrivalBars', 'arrivalE', 7);
  $('arrivalAny').addEventListener('change', function () { state.arrivalAny = this.checked; save(); updateSliders(); });
  [['corridor', 'corridor'], ['stopCost', 'stopCost'], ['maxAge', 'maxAge']].forEach(function (p) {
    $(p[0]).value = String(state[p[1]]);
    $(p[0]).addEventListener('change', function () { state[p[1]] = +this.value; save(); if (p[0] === 'maxAge') refreshMap(); });
  });
  $('only24').checked = !!state.only24;
  $('only24').addEventListener('change', function () { state.only24 = this.checked; save(); });

  // ------------------------------------------------------------------ itinéraire + appariement des stations
  function decodePolyline(str) {
    var i = 0, lat = 0, lon = 0, out = [];
    while (i < str.length) {
      for (var k = 0; k < 2; k++) {
        var shift = 0, result = 0, b;
        do { b = str.charCodeAt(i++) - 63; result |= (b & 31) << shift; shift += 5; } while (b >= 32);
        var d = (result & 1) ? ~(result >> 1) : (result >> 1);
        if (k === 0) lat += d; else lon += d;
      }
      out.push([lat / 1e5, lon / 1e5]);
    }
    return out;
  }
  function osrmRoute(points, full, steps, speeds) {
    var path = points.map(function (p) { return p.lon.toFixed(5) + ',' + p.lat.toFixed(5); }).join(';') + '?overview=' + (full ? 'full' : 'false') + '&geometries=polyline' + (steps ? '&steps=true' : '') + (speeds ? '&annotations=speed' : '');
    var tryOne = function (i) { // serveur suivant si celui-ci ne répond pas (panne, refus, plus de 12 s)
      var ctl = window.AbortController ? new AbortController() : null, to = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : 0;
      return fetch(OSRM_SERVERS[i] + path, ctl ? { signal: ctl.signal } : {}).then(function (r) { if (!r.ok) throw new Error('itinéraire HTTP ' + r.status); return r.json(); })
        .then(function (j) { clearTimeout(to); if (j.code === 'NoRoute') { var e = new Error('aucun itinéraire trouvé'); e.final = true; throw e; } if (j.code !== 'Ok' || !j.routes.length) throw new Error('itinéraire refusé (' + j.code + ')'); return j.routes[0]; })
        .catch(function (err) { clearTimeout(to); if (err.final || i + 1 >= OSRM_SERVERS.length) throw err.name === 'AbortError' ? new Error('serveur d\'itinéraire trop lent') : err; try { window.FM && window.FM.log('itinéraire : serveur ' + (i + 1) + ' en échec (' + err.message + '), essai du suivant'); } catch (e2) { } return tryOne(i + 1); });
    };
    return tryOne(0);
  }
  function matchStations(pts, cum, corridorKm, pred) {
    var best = new Map(), KM_LAT = 111.32;
    for (var i = 0; i < pts.length - 1; i++) {
      var a = pts[i], b = pts[i + 1], kmLon = KM_LAT * Math.cos(a[0] * Math.PI / 180);
      var dLat = corridorKm / KM_LAT, dLon = corridorKm / kmLon;
      var bx = (b[1] - a[1]) * kmLon, by = (b[0] - a[0]) * KM_LAT, L2 = bx * bx + by * by;
      var cy0 = Math.floor((Math.min(a[0], b[0]) - dLat) * 10), cy1 = Math.floor((Math.max(a[0], b[0]) + dLat) * 10);
      var cx0 = Math.floor((Math.min(a[1], b[1]) - dLon + 20) * 10), cx1 = Math.floor((Math.max(a[1], b[1]) + dLon + 20) * 10);
      for (var cy = cy0; cy <= cy1; cy++) for (var cx = cx0; cx <= cx1; cx++) {
        var cell = grid.get(cy * 10000 + cx); if (!cell) continue;
        for (var k = 0; k < cell.length; k++) {
          var s = cell[k]; if (!pred(s)) continue;
          var x = (s.lon - a[1]) * kmLon, y = (s.lat - a[0]) * KM_LAT;
          var t = L2 ? (x * bx + y * by) / L2 : 0; t = t < 0 ? 0 : t > 1 ? 1 : t;
          var dx = x - t * bx, dy = y - t * by, d = Math.sqrt(dx * dx + dy * dy);
          if (d > corridorKm) continue;
          var cur = best.get(s);
          if (!cur || d < cur.off) best.set(s, { off: d, pos: cum[i] + t * (cum[i + 1] - cum[i]) });
        }
      }
    }
    return best;
  }

  var routeLayers = L.layerGroup().addTo(map);
  function clearRoute(keepInputs) {
    routeCtx = null; routeLayers.clearLayers(); $('routeResult').innerHTML = ''; $('routeMsg').hidden = true;
    if (!keepInputs) { setPlace('from', null); setPlace('to', null); }
    refreshMap(); updateHud();
  }
  function routeMsg(text, err) { var m = $('routeMsg'); m.hidden = !text; m.className = 'msg' + (err ? ' err' : ''); m.innerHTML = text || ''; }

  function resolvePlace(which) {
    if (places[which]) return Promise.resolve(places[which]);
    var q = $(which + 'Input').value.trim();
    if (q.length < 3) return Promise.reject(new Error(which === 'from' ? 'Indique un point de départ' : 'Indique une destination'));
    return geocode(q).then(function (r) { if (!r.length) throw new Error('Adresse introuvable : ' + q); setPlace(which, r[0]); return r[0]; });
  }

  var DETOUR_EUR_PER_KM = 0.15; // « prix » du temps perdu en détour (≈ 9 €/h à 60 km/h), pour ne pas traverser la campagne pour 30 centimes

  var pendingStops = null; // identifiants d'arrêts à réappliquer après un calcul (trajet préparé sur le téléphone)
  function restoreLastRoute() {
    var lr = state.lastRoute; if (!lr || !lr.from || !lr.to || Date.now() - lr.ts > 12 * 3600 * 1000) return false;
    setPlace('from', lr.from); setPlace('to', lr.to); state.startE = lr.startE; updateSliders(); pendingStops = lr.stops; computeRoute(); return true;
  }
  function computeRoute() {
    if (!state.cars.length) { showOnboarding(); return; }
    if (!stations.length) { toast('⏳ Les prix ne sont pas encore chargés'); return; }
    var btn = $('goBtn'); btn.disabled = true; btn.textContent = '⏳ Calcul de l\'itinéraire…'; routeMsg(null); $('routeResult').innerHTML = '';
    var c = car(), fi = FUEL_INDEX[c.fuel], fis = fuelsFor(c.fuel), t0 = performance.now();
    if (state.fuel !== c.fuel) { state.fuel = c.fuel; renderFuelChips(); }
    Promise.all([resolvePlace('from'), resolvePlace('to')]).then(function (pl) {
      return osrmRoute([pl[0], pl[1]], true).then(function (route) { return { from: pl[0], to: pl[1], route: route }; });
    }).then(function (r) {
      r.pts = decodePolyline(r.route.geometry);
      var s = 90, w = 180, n = -90, e = -180; r.pts.forEach(function (p) { if (p[0] < s) s = p[0]; if (p[0] > n) n = p[0]; if (p[1] < w) w = p[1]; if (p[1] > e) e = p[1]; });
      btn.textContent = '⏳ Recherche des stations…';
      return ensureCountries(s - 0.3, w - 0.3, n + 0.3, e + 0.3).then(function () { return r; });
    }).then(function (r) {
      var pts = r.pts, D = r.route.distance / 1000, cum = cumulative(pts, D);
      var pred = function (s) { return pick(s, fis) >= 0 && (!state.only24 || s.a24); };
      var notes = [], result = null, cands = [], usedCorridor = state.corridor;
      var base = { distanceKm: D, tankL: c.tank, consumption: c.cons, reserveL: c.reserve, startFuelL: c.tank * state.startE / 8, stopCost: state.stopCost, detourCostPerKm: DETOUR_EUR_PER_KM,
        arrivalFuelL: state.arrivalAny ? c.reserve : Math.max(c.reserve, c.tank * state.arrivalE / 8) };
      var corridors = [state.corridor, 25, 40].filter(function (v, i2) { return i2 === 0 || v > state.corridor; });
      for (var ci = 0; ci < corridors.length && !(result && result.feasible); ci++) {
        usedCorridor = corridors[ci];
        var m = matchStations(pts, cum, usedCorridor, pred); cands = [];
        m.forEach(function (v, s) {
          var k = pick(s, fis);
          cands.push({ s: s, id: s.id, fi: k, pos: v.pos, off: v.off, price: s.p[k], detourKm: 2 * v.off * DETOUR_FACTOR + (s.hw && v.off < 0.4 ? 0 : EXIT_OVERHEAD_KM) });
        });
        var input = Object.assign({}, base, { stations: FuelOptimizer.thin(cands, D, 260, 4) });
        result = FuelOptimizer.optimize(input);
        if (!result.feasible && base.arrivalFuelL > c.reserve) {
          var relaxed = FuelOptimizer.optimize(Object.assign({}, input, { arrivalFuelL: c.reserve }));
          if (relaxed.feasible) { result = relaxed; base.arrivalFuelL = c.reserve; notes.push("Impossible d'arriver avec " + eighths(state.arrivalE) + ' du réservoir : proposition calculée pour simplement arriver.'); }
        }
      }
      if (usedCorridor !== state.corridor && result.feasible) notes.push('Pas assez de stations à moins de ' + state.corridor + ' km de la route : recherche élargie à ' + usedCorridor + ' km.');
      cands.sort(function (a, b) { return a.pos - b.pos; });
      routeCtx = { from: r.from, to: r.to, pts: pts, cum: cum, D: D, durMin: r.route.duration / 60, cands: cands, candidateStations: cands.map(function (x) { return x.s; }),
        best: result, plan: null, real: null, token: 0, openAlt: null, modified: false, fitted: false,
        naive: FuelOptimizer.baseline(Object.assign({}, base, { stations: cands })), car: c, fi: fi, base: base, notes: notes, ms: performance.now() - t0 };
      var ps = pendingStops; pendingStops = null;
      if (ps) { var chosen = ps.map(function (id) { return cands.filter(function (cd) { return String(cd.id) === id; })[0]; }).filter(Boolean); if (chosen.length === ps.length && setPlan(chosen, false).feasible) return; }
      if (result.feasible) setPlan(result.stops.map(function (st) { return st.station; }), true);
      else { drawRoute(); renderRoute(); }
    }).catch(function (err) { routeMsg('⚠️ ' + esc(err.message || 'Erreur'), true); document.dispatchEvent(new CustomEvent('fuelmap:route', { detail: { error: err.message || 'Erreur' } })); })
      .then(function () { btn.disabled = false; btn.textContent = '🚀 Proposer mes arrêts'; });
  }
  $('goBtn').addEventListener('click', computeRoute);

  function cumulative(pts, totalKm) { // km cumulés le long de la géométrie, recalés sur la distance annoncée par le routeur
    var cum = [0]; for (var i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
    var k = cum[cum.length - 1] > 0 ? totalKm / cum[cum.length - 1] : 1; return cum.map(function (v) { return v * k; });
  }

  // Applique une suite d'arrêts (la proposition, ou celle que l'utilisateur a modifiée). Renvoie l'évaluation.
  function setPlan(list, isBest) {
    var R = routeCtx, ev = FuelOptimizer.evaluate(R.base, list);
    if (!ev.feasible) return ev;
    R.plan = ev; R.modified = !isBest; R.real = null; R.openAlt = null; R.token++;
    state.lastRoute = { ts: Date.now(), from: R.from, to: R.to, stops: list.map(function (cd) { return String(cd.id); }), startE: state.startE }; save(); // repris sur l'écran de la voiture
    drawRoute(); renderRoute(); refineWithStops(); updateHud();
    return ev;
  }
  function planStations() { return routeCtx.plan.stops.map(function (st) { return st.station; }); }
  function tryPlan(list, failText) {
    var before = routeCtx.plan.fuelCost, ev = setPlan(list, false);
    if (!ev.feasible) { toast('⛔ ' + failText); return false; }
    var d = ev.fuelCost - before; toast((Math.abs(d) < 0.005 ? '= même coût' : d > 0 ? '🔺 + ' + eur(d) : '🔻 − ' + eur(-d)) + ' · total ' + eur(ev.fuelCost));
    return true;
  }
  function alternativesFor(k) {
    var R = routeCtx, list = planStations(), prev = k > 0 ? list[k - 1].pos : 0, next = k < list.length - 1 ? list[k + 1].pos : R.D, out = [];
    R.cands.forEach(function (cd) {
      if (cd.pos <= prev || cd.pos >= next || list.indexOf(cd) >= 0) return;
      var trial = list.slice(); trial[k] = cd; var ev = FuelOptimizer.evaluate(R.base, trial);
      if (ev.feasible) out.push({ cand: cd, cost: ev.fuelCost, delta: ev.fuelCost - R.plan.fuelCost });
    });
    return out.sort(function (a, b) { return (a.cost + a.cand.detourKm * DETOUR_EUR_PER_KM) - (b.cost + b.cand.detourKm * DETOUR_EUR_PER_KM); }).slice(0, 12);
  }

  // ---- dessin : trajet d'origine en fond, trajet réel (via les arrêts) coloré selon le niveau du réservoir
  var LEVEL_COLORS = { ok: '#34d058', mid: '#ffd60a', low: '#ff8a00', out: '#ff3b30' };
  function levelColor(L, c) { return L < c.reserve - 0.05 ? LEVEL_COLORS.out : L < c.tank * 0.25 ? LEVEL_COLORS.low : L < c.tank * 0.5 ? LEVEL_COLORS.mid : LEVEL_COLORS.ok; }
  function coloredLine(pts, cum, levelAt, c, group) {
    L.polyline(pts, { color: '#fff', weight: 9.5, opacity: 0.95, interactive: false }).addTo(group);
    L.polyline(pts, { color: '#10151c', weight: 7, opacity: 1, interactive: false }).addTo(group);
    var run = [pts[0]], cur = null;
    for (var i = 1; i < pts.length; i++) {
      var col = levelColor(levelAt((cum[i - 1] + cum[i]) / 2), c);
      if (cur && col !== cur) { L.polyline(run, { color: cur, weight: 5, opacity: 1, interactive: false }).addTo(group); run = [pts[i - 1]]; }
      cur = col; run.push(pts[i]);
    }
    if (cur) L.polyline(run, { color: cur, weight: 5, opacity: 1, interactive: false }).addTo(group);
  }
  function plannedLevel(R) { // niveau estimé le long du trajet d'origine, d'après le plan
    var xs = [0], ys = [R.base.startFuelL];
    (R.plan ? R.plan.stops : []).forEach(function (st) { xs.push(st.pos, st.pos); ys.push(st.arriveL, st.departL); });
    xs.push(R.D); ys.push(R.plan ? R.plan.arrivalL : R.base.startFuelL - R.D * R.car.cons / 100);
    return function (km) { for (var i = xs.length - 2; i >= 0; i--) if (km >= xs[i]) { var w = xs[i + 1] - xs[i]; return w > 0 ? ys[i] + (ys[i + 1] - ys[i]) * (km - xs[i]) / w : ys[i + 1]; } return ys[0]; };
  }
  function realLevel(R) { // niveau le long du trajet RÉEL : distances vraies entre les arrêts
    var starts = [0], levels = [R.base.startFuelL], acc = 0, lpk = R.car.cons / 100;
    R.real.legsKm.forEach(function (km, i) { acc += km; if (i < R.plan.stops.length) { starts.push(acc); levels.push(R.plan.stops[i].departL); } });
    return function (km) { for (var i = starts.length - 1; i >= 0; i--) if (km >= starts[i]) return levels[i] - (km - starts[i]) * lpk; return levels[0]; };
  }
  function drawRoute() {
    var R = routeCtx; routeLayers.clearLayers();
    if (R.real) {
      L.polyline(R.pts, { color: isDark() ? '#aab4c4' : '#5b6878', weight: 4, opacity: 0.85, dashArray: '2 9', lineCap: 'round', interactive: false }).addTo(routeLayers); // trajet d'origine, toujours visible
      coloredLine(R.real.pts, R.real.cum, realLevel(R), R.car, routeLayers);
    } else coloredLine(R.pts, R.cum, plannedLevel(R), R.car, routeLayers);
    L.marker([R.from.lat, R.from.lon], { icon: L.divIcon({ className: '', html: '<div class="end-marker"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false }).addTo(routeLayers);
    L.marker([R.to.lat, R.to.lon], { icon: L.divIcon({ className: '', html: '<div class="end-marker to"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }), interactive: false }).addTo(routeLayers);
    (R.plan ? R.plan.stops : []).forEach(function (st, i) {
      var s = st.station.s;
      L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: '<span class="stop-marker">⛽ ' + (i + 1) + ' · ' + price3(st.price) + '</span>', iconSize: [0, 0] }), zIndexOffset: 1000 })
        .on('click', function () { openStation(s, false); }).addTo(routeLayers);
    });
    if (!R.fitted) { R.fitted = true; R.bounds = L.latLngBounds(R.pts); if (!isWide()) $('panel').classList.add('collapsed'); fitRoute(); setTimeout(function () { if (routeCtx === R && !isWide()) { $('panel').classList.remove('collapsed'); var sm = document.querySelector('#routeResult .summary'); if (sm) $('panelBody').scrollTop = sm.offsetTop - 8; } }, 1500); }
    refreshMap();
  }

  function gaugeSvg(R) {
    var res = R.plan, c = R.car, W = 600, H = 120, x = function (km) { return (km / R.D) * W; }, y = function (l) { return H - 6 - (Math.max(0, l) / c.tank) * (H - 12); };
    var pts = [[0, R.base.startFuelL]];
    res.stops.forEach(function (s) { pts.push([s.pos, s.arriveL]); pts.push([s.pos, s.departL]); });
    pts.push([R.D, res.arrivalL]);
    var path = pts.map(function (p, i) { return (i ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join(' ');
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" role="img" aria-label="Niveau de carburant le long du trajet">' +
      '<path d="' + path + ' L' + W + ' ' + H + ' L0 ' + H + ' Z" fill="var(--accent)" opacity=".16"/>' +
      '<path d="' + path + '" fill="none" stroke="var(--accent)" stroke-width="2.5" vector-effect="non-scaling-stroke"/>' +
      '<line x1="0" x2="' + W + '" y1="' + y(c.reserve) + '" y2="' + y(c.reserve) + '" stroke="var(--bad)" stroke-dasharray="5 5" stroke-width="1.5" vector-effect="non-scaling-stroke"/>' +
      '<line x1="0" x2="' + W + '" y1="' + y(c.tank) + '" y2="' + y(c.tank) + '" stroke="var(--line)" stroke-width="1" vector-effect="non-scaling-stroke"/></svg>';
  }
  function stationTitle(s) { return brandName(s) + esc(titleCase(s.ville)) + (s.cc !== 'fr' ? '<span class="badge">' + s.cc.toUpperCase() + '</span>' : '') + (s.hw ? '<span class="badge">Autoroute</span>' : '') + (s.a24 ? '<span class="badge">24/24</span>' : ''); }

  function renderRoute() {
    document.dispatchEvent(new CustomEvent('fuelmap:route'));
    var R = routeCtx, res = R.plan, c = R.car, fuelLabel = FUELS[R.fi].label + (fuelsFor(c.fuel).length > 1 ? ' ou compatible' : ''), html = '', keepScroll = $('panelBody').scrollTop;
    routeMsg(R.notes.length ? R.notes.map(esc).join('<br>') : null);
    if (!R.best.feasible) {
      routeMsg('⛔ Trajet infaisable avec ce véhicule : aucune station ' + fuelLabel + ' atteignable après le km ' + num(R.best.reachedKm || 0) + ' (même en cherchant jusqu\'à 40 km de la route). Essaie avec plus de carburant au départ, des prix plus anciens autorisés, ou sans le filtre 24/24.', true);
      return;
    }
    var detours = res.stops.reduce(function (a, s) { return a + s.detourKm; }, 0), consumed = (R.D + detours) * c.cons / 100;
    var saving = R.naive.feasible ? R.naive.fuelCost - res.fuelCost : null, dBest = res.fuelCost - R.best.fuelCost;
    html += '<div class="summary"><div class="big"><div><div class="k">💶 Carburant à acheter</div><div class="v">' + eur(res.fuelCost) + '</div></div>' +
      (R.modified
        ? '<div><div class="k">✏️ Par rapport au conseil</div><div class="v" style="color:' + (dBest > 0.005 ? 'var(--bad)' : 'var(--accent)') + '">' + (Math.abs(dBest) < 0.005 ? '=' : (dBest > 0 ? '+ ' : '− ') + eur(Math.abs(dBest))) + '</div></div>'
        : '<div><div class="k">💰 Économie estimée</div><div class="v save">' + (saving != null && saving > 0.5 ? '− ' + eur(saving) : '—') + '</div></div>') + '</div>' +
      '<div class="facts"><span>🛣️ <b>' + num(R.D) + ' km</b> · <b>' + hmin(R.durMin) + '</b></span>' +
      (R.real ? '<span>↪️ avec les arrêts : <b>+' + num(Math.max(0, R.real.distKm - R.D), 1) + ' km</b>, +' + num(Math.max(0, R.real.durMin - R.durMin)) + ' min</span>' : '') +
      '<span>⛽ <b>' + res.stops.length + '</b> arrêt' + (res.stops.length > 1 ? 's' : '') + '</span><span><b>' + num(consumed, 1) + ' L</b> consommés</span><span>🏁 arrivée avec <b>' + num(res.arrivalL) + ' L</b></span><span>' + R.cands.length + ' stations ' + fuelLabel + ' comparées</span></div>';
    if (saving != null && saving > 0.5) html += '<div class="facts">💡 ' + (R.modified ? 'Ton plan' : 'Ce plan') + ' économise ' + eur(saving) + ' par rapport à un plein complet à la première station sur la route quand il reste ¼ du réservoir (' + eur(R.naive.fuelCost) + ', à carburant restant égal).</div>';
    html += '<div class="gauge">' + gaugeSvg(R) + '<div class="cap"><span>départ · ' + num(R.base.startFuelL) + ' L</span><span>— — réserve ' + num(c.reserve, 1) + ' L</span><span>arrivée</span></div></div>' +
      '<div class="legend"><span><i style="background:' + LEVEL_COLORS.ok + '"></i>plus de ½</span><span><i style="background:' + LEVEL_COLORS.mid + '"></i>¼ à ½</span><span><i style="background:' + LEVEL_COLORS.low + '"></i>moins de ¼</span><span><i style="background:' + LEVEL_COLORS.out + '"></i>dans la réserve</span><span><i style="background:#aab4c4"></i>pointillé : trajet d\'origine</span></div></div>';

    html += '<p class="hint">👇 Ce sont des <b>propositions</b> : change ou retire un arrêt, ou touche une station sur la carte pour t\'y arrêter. Le coût et le trajet sont recalculés.</p>';
    // FuelMap prépare, l'appli GPS guide : tout le trajet d'un coup (lien « itinéraire » Google Maps avec les arrêts en étapes ;
    // Waze n'accepte aucune étape par lien → bouton « 🧭 Naviguer » de chaque arrêt)
    var wps = res.stops.filter(function (st) { return st.buyL >= 0.05; }).map(function (st) { return st.station.s.lat + ',' + st.station.s.lon; });
    html += '<div class="row navall"><a class="primary" target="_blank" rel="noopener" href="https://www.google.com/maps/dir/?api=1&destination=' + R.to.lat + ',' + R.to.lon + (wps.length ? '&waypoints=' + encodeURIComponent(wps.join('|')) : '') + '&travelmode=driving&dir_action=navigate">🧭 Tout le trajet dans Google Maps' + (wps.length ? ' (' + wps.length + ' arrêt' + (wps.length > 1 ? 's' : '') + ')' : '') + '</a></div>' +
      '<p class="hint">Avec Waze : « 🧭 Naviguer » sur chaque arrêt, l\'un après l\'autre. Dans la voiture (Android Auto), la dernière appli GPS lancée prend le relais.</p>';
    html += '<ol class="timeline"><li><span class="dot">A</span><div class="tl-head"><b>📍 ' + esc(R.from.label) + '</b><span class="tl-km">km 0</span></div><div class="tl-sub">' + esc(c.name) + ' · ' + num(R.base.startFuelL) + ' L dans le réservoir</div></li>';
    if (!res.stops.length) html += '<li><span class="dot">✓</span><div class="tl-head"><b>Aucun arrêt nécessaire</b></div><div class="tl-sub">Tu as assez de carburant pour arriver. Tu peux quand même ajouter un arrêt en touchant une station sur la carte.</div></li>';
    res.stops.forEach(function (st, i) {
      var s = st.station.s, a = ageDays(s, st.station.fi), last = i === res.stops.length - 1;
      var what = st.buyL < 0.05 ? 'Rien à mettre ici : cet arrêt est inutile 🤷' :
        (st.full ? 'Fais le <strong>plein complet</strong> : ' : 'Mets seulement ') + '<strong>' + num(st.buyL, st.buyL < 10 ? 1 : 0) + ' L</strong> de ' + FUELS[st.station.fi].label + ' à ' + price3(st.price) + ' € → <strong>' + eur(st.cost) + '</strong>';
      html += '<li><span class="dot stop">' + (i + 1) + '</span><div class="tl-head"><b>' + stationTitle(s) + '</b><span class="tl-km">km ' + num(st.pos) + '</span></div>' +
        '<div class="tl-sub">' + esc(titleCase(s.adr)) + ' · à ' + num(st.station.off, 1) + ' km de la route · ' + (a > 5 ? '<span class="badge old">' + ageText(a) + '</span>' : ageText(a)) + '</div>' +
        '<div class="action">' + what + '<br><span class="tl-sub">réservoir : ' + num(st.arriveL, 1) + ' L → ' + num(st.departL, 1) + ' L' + (st.full || st.buyL < 0.05 ? '' : last ? ' (juste ce qu\'il faut pour arriver avec ' + num(res.arrivalL) + ' L)' : ' (appoint : moins cher plus loin)') + '</span></div>' +
        '<div class="links"><button data-alt="' + i + '">🔁 Changer</button><button data-del="' + i + '">🗑️ Retirer</button><button data-show="' + i + '">🗺️ Voir</button>' + navLinks(s, '') + '</div>';
      if (R.openAlt === i) {
        var alts = alternativesFor(i);
        html += '<div class="alts"><h4>Autres stations possibles pour cet arrêt — différence sur le coût total :</h4>' + (alts.length ? alts.map(function (al, n) {
          var cs = al.cand.s, d = al.delta;
          return '<div class="alt" data-pick="' + i + ':' + n + '"><div class="nm">' + stationTitle(cs) + '</div><div class="dl ' + (d > 0.005 ? 'up' : 'down') + '">' + (Math.abs(d) < 0.005 ? '=' : (d > 0 ? '+ ' : '− ') + eur(Math.abs(d))) + '</div>' +
            '<div class="sb">' + scoreBadge(score(cs, fuelsFor(R.car.fuel))) + ' km ' + num(al.cand.pos) + ' · à ' + num(al.cand.off, 1) + ' km de la route · ' + (al.cand.fi !== R.fi ? FUELS[al.cand.fi].label + ' · ' : '') + ageLabel(ageDays(cs, al.cand.fi)) + '</div><div class="pr">' + price3(al.cand.price) + ' €/L</div></div>';
        }).join('') : '<div class="sb">Aucune autre station ne permet de tenir jusqu\'à l\'arrêt suivant.</div>') + '</div>';
        R.altCache = alts;
      }
      html += '</li>';
    });
    html += '<li><span class="dot">B</span><div class="tl-head"><b>🏁 ' + esc(R.to.label) + '</b><span class="tl-km">km ' + num(R.D) + '</span></div><div class="tl-sub">Arrivée avec ' + num(res.arrivalL) + ' L</div></li></ol>';
    var gm = 'https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=' + R.from.lat + ',' + R.from.lon + '&destination=' + R.to.lat + ',' + R.to.lon;
    if (res.stops.length) gm += '&waypoints=' + res.stops.map(function (st) { return st.station.s.lat + ',' + st.station.s.lon; }).join('%7C');
    html += (R.modified ? '<button class="secondary" id="resetPlan" style="margin-bottom:8px">↩️ Revenir à la proposition conseillée (' + eur(R.best.fuelCost) + ')</button>' : '') +
      '<a class="primary" style="display:block;text-align:center;text-decoration:none" target="_blank" rel="noopener" href="' + gm + '">🧭 Ouvrir ce trajet dans Google Maps</a>' +
      '<button class="secondary" id="clearRoute" style="margin-top:8px">✖️ Effacer le trajet</button>';
    $('routeResult').innerHTML = html;
    $('panelBody').scrollTop = keepScroll;
  }
  $('routeResult').addEventListener('click', function (e) {
    var R = routeCtx; if (!R) return;
    if (e.target.id === 'clearRoute') { clearRoute(false); return; }
    if (e.target.id === 'resetPlan') { setPlan(R.best.stops.map(function (st) { return st.station; }), true); return; }
    var b;
    if ((b = e.target.closest('[data-pick]'))) { var kv = b.getAttribute('data-pick').split(':'), list = planStations(); list[+kv[0]] = R.altCache[+kv[1]].cand; tryPlan(list, 'Impossible avec cette station'); return; }
    if ((b = e.target.closest('[data-alt]'))) { var k = +b.getAttribute('data-alt'); R.openAlt = R.openAlt === k ? null : k; renderRoute(); return; }
    if ((b = e.target.closest('[data-del]'))) { var l2 = planStations(); l2.splice(+b.getAttribute('data-del'), 1); tryPlan(l2, 'Sans cet arrêt, tu tombes en panne avant le suivant'); return; }
    if ((b = e.target.closest('[data-show]'))) { var s = R.plan.stops[+b.getAttribute('data-show')].station.s; if (!isWide()) $('panel').classList.add('collapsed'); openStation(s, true); }
  });
  // depuis la bulle d'une station : s'y arrêter / ne plus s'y arrêter
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-stop]'); if (!b || !routeCtx || !routeCtx.plan) return;
    var id = b.getAttribute('data-stop'), list = planStations(), idx = -1;
    list.forEach(function (cd, i) { if (String(cd.id) === id) idx = i; });
    if (idx >= 0) { list.splice(idx, 1); if (tryPlan(list, 'Sans cet arrêt, tu tombes en panne avant le suivant')) map.closePopup(); return; }
    var cd = routeCtx.cands.filter(function (x) { return String(x.id) === id; })[0]; if (!cd) return;
    list.push(cd); if (tryPlan(list, 'Impossible de s\'arrêter ici avec ce plan')) map.closePopup();
  });

  // Recalcule l'itinéraire RÉEL en passant par les arrêts retenus ; le trajet d'origine reste affiché en fond.
  function refineWithStops() {
    var R = routeCtx, token = R.token; if (!R.plan || !R.plan.stops.length) return;
    var pts = [R.from].concat(R.plan.stops.map(function (st) { return st.station.s; }), [R.to]);
    osrmRoute(pts, true).then(function (route) {
      if (routeCtx !== R || R.token !== token) return;
      var g = decodePolyline(route.geometry), distKm = route.distance / 1000;
      R.real = { pts: g, cum: cumulative(g, distKm), distKm: distKm, durMin: route.duration / 60, legsKm: route.legs.map(function (l) { return l.distance / 1000; }) };
      var level = realLevel(R), acc = 0, worst = null;
      R.real.legsKm.forEach(function (km, i) { acc += km; var l = level(acc - 0.001); if (l < R.car.reserve - 0.5 && (!worst || l < worst.l)) worst = { l: l, i: i }; });
      R.notes = R.notes.filter(function (n) { return n.indexOf('🟠') !== 0; });
      if (worst) R.notes.push('🟠 Avec les distances réelles, tu entames la réserve avant ' + (worst.i < R.plan.stops.length ? "l'arrêt " + (worst.i + 1) : "l'arrivée") + ' (≈ ' + num(Math.max(0, worst.l), 1) + ' L restants). Prends quelques litres de plus à l\'arrêt précédent.');
      drawRoute(); renderRoute();
    }).catch(function () { });
  }

  // ------------------------------------------------------------------ proximité
  var nearMode = 'gps';
  $('nearMode').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; nearMode = b.getAttribute('data-v'); this.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); }); $('nearAddr').hidden = nearMode !== 'addr'; if (nearMode === 'addr' && !places.near) { $('nearInput').focus(); } renderNear(); });
  $('nearConf').addEventListener('change', renderNear);
  $('nearRadius').addEventListener('change', renderNear); $('nearSort').addEventListener('change', renderNear);
  // Origine courante de Proximité (ma position / centre / favoris / adresse), sans ouvrir la liste
  function nearOrigin() {
    var center = { lat: map.getCenter().lat, lon: map.getCenter().lng, label: 'du centre de la carte' };
    if (nearMode === 'gps') return (mePos ? Promise.resolve(mePos) : locate()).then(function (p) { return { lat: p.lat, lon: p.lon, label: 'de ma position' }; });
    if (nearMode === 'addr') return Promise.resolve(places.near ? { lat: places.near.lat, lon: places.near.lon, label: 'de ' + places.near.label } : null);
    return Promise.resolve(center);
  }
  var FuelAlert = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.FuelAlert;
  function alertStatus() {
    var el = $('alertStatus'), a = state.alert; if (!el) return;
    el.className = 'hint' + (a ? ' on' : ''); el.textContent = a ? '🔔 Alerte active : ' + FUELS[FUEL_INDEX[a.fuel]].label + ' à moins de ' + a.radiusKm + ' km ' + a.label + '.' : 'Aucune alerte active.';
    $('alertOff').hidden = !a;
  }
  if (FuelAlert) {
    $('alertBox').hidden = false; alertStatus();
    $('alertOn').addEventListener('click', function () {
      nearOrigin().then(function (o) {
        if (!o) { toast('Choisis une adresse d\'abord'); return; }
        var c = car(), a = { lat: +o.lat.toFixed(5), lon: +o.lon.toFixed(5), radiusKm: +$('alertRadius').value, fuel: c.fuel, fuels: fuelsFor(c.fuel).map(function (i) { return FUELS[i].key; }), label: o.label, since: Date.now() };
        return window.Capacitor.Plugins.Preferences.set({ key: 'alert', value: JSON.stringify(a) }).then(function () { return FuelAlert.enable(); }).then(function () { state.alert = a; save(); alertStatus(); toast('Alerte activée : tu seras prévenu dès qu\'une station à moins de ' + a.radiusKm + ' km met son prix à jour'); });
      }).catch(function (e) { toast(e && e.message ? e.message : 'Activation impossible'); });
    });
    $('alertOff').addEventListener('click', function () { FuelAlert.disable().then(function () { state.alert = null; save(); alertStatus(); toast('Alerte désactivée'); }); });
    $('alertTest').addEventListener('click', function () { if (!state.alert) { toast('Active d\'abord l\'alerte'); return; } FuelAlert.test().then(function () { toast('Vérification lancée : notification dans quelques secondes s\'il y a eu une mise à jour dans les 6 dernières heures'); }); });
  }
  function renderNear() {
    var listEl = $('nearList'), favMode = nearMode === 'fav';
    if (!stations.length) { listEl.innerHTML = '<p class="hint">⏳ Chargement des prix…</p>'; return; }
    $('nearRadius').parentNode.style.visibility = favMode ? 'hidden' : '';
    var center = { lat: map.getCenter().lat, lon: map.getCenter().lng };
    var origin = nearMode === 'gps' ? (mePos ? Promise.resolve(mePos) : locate()) : nearMode === 'addr' ? Promise.resolve(places.near || null) : Promise.resolve(favMode && mePos ? mePos : center);
    if (nearMode === 'addr' && !places.near) { listEl.innerHTML = '<p class="hint">Saisis une ville ou une adresse ci-dessus.</p>'; return; }
    origin.then(function (o) {
      var c = car(), fi = FUEL_INDEX[state.fuel], fis = displayFuels(), radius = +$('nearRadius').value, sort = $('nearSort').value, minConf = +$('nearConf').value;
      var liters = Math.max(5, c.tank * (1 - startPct() / 100)), dLat = radius / 111, dLon = radius / (111 * Math.cos(o.lat * Math.PI / 180));
      var pool = favMode ? stations.filter(isFav) : stationsInBounds(o.lat - dLat, o.lon - dLon, o.lat + dLat, o.lon + dLon);
      var items = pool.map(function (s) {
        var k = favMode ? pickAny(s, fis) : pick(s, fis), rupt = k < 0 && inRupture(s, fis);
        if (k < 0) return favMode || rupt ? { s: s, k: -1, p: Infinity, d: haversine(o.lat, o.lon, s.lat, s.lon), real: Infinity, age: 9999, rupt: rupt } : null; // les ruptures restent listées : c'est l'info utile
        var d = haversine(o.lat, o.lon, s.lat, s.lon), trip = 2 * d * DETOUR_FACTOR * c.cons / 100;
        return { s: s, k: k, p: s.p[k], d: d, real: (liters + trip) * s.p[k], age: ageDays(s, k) };
      }).filter(function (x) { return x && (favMode || x.d <= radius) && (!minConf || x.rupt || (x.k >= 0 && confidence(x.s, x.k).level >= minConf)); });
      $('nearHint').textContent = FUELS[fi].label + ' · coût réel = plein de ' + num(liters) + ' L (' + c.name + ', ' + eighths(state.startE) + ') + carburant de l\'aller-retour.';
      if (!items.length) { listEl.innerHTML = '<p class="hint">' + (favMode ? 'Aucune station favorite : ouvre une station sur la carte et touche « ☆ Favori ».' : minConf ? 'Aucune station assez fiable dans ce rayon : élargis le rayon ou baisse la fiabilité minimale.' : 'Aucune station avec un prix récent dans ce rayon.') + '</p>'; return; }
      var nRupt = items.filter(function (x) { return x.rupt; }).length; if (nRupt) $('nearHint').textContent += ' ⊘ ' + nRupt + ' station' + (nRupt > 1 ? 's' : '') + ' en rupture déclarée.';
      if (minConf) $('nearHint').textContent += ' Seules les stations ' + (minConf >= 3 ? 'mises à jour depuis moins de 6 h' : 'mises à jour aujourd\'hui') + ' sont listées.';
      if (sort === 'reliable') $('nearHint').textContent += ' Tri : les plus fiables d\'abord, puis la moins chère.';
      var priced = items.filter(function (x) { return x.k >= 0; }), nearest = priced.slice().sort(function (a, b) { return a.d - b.d; })[0];
      if (sort === 'score' || items.length <= 80) items.forEach(function (x) { x.sc = x.k >= 0 ? score(x.s, fis, x.d) : null; });
      if (state.shortage && sort === 'real') sort = 'reliable'; // en pénurie, ce qui compte c'est d'en trouver
      var lvl = function (x) { return x.k >= 0 ? confidence(x.s, x.k).level : -1; };
      items.forEach(function (x) { var o = opening(x.s); x.closed = !!(o && !o.open); });
      var cmp = sort === 'reliable' ? function (a, b) { return lvl(b) - lvl(a) || a.real - b.real; } : sort === 'price' ? function (a, b) { return a.p - b.p; } : sort === 'dist' ? function (a, b) { return a.d - b.d; } : sort === 'fresh' ? function (a, b) { return ageHours(a.s, a.k) - ageHours(b.s, b.k) || a.p - b.p; } :
        sort === 'score' ? function (a, b) { return (b.sc ? b.sc.total : -1) - (a.sc ? a.sc.total : -1); } : function (a, b) { return a.real - b.real; };
      items.sort(function (a, b) { return (a.closed ? 1 : 0) - (b.closed ? 1 : 0) || cmp(a, b); }); // les stations fermées à cette heure-ci en dernier
      var bestReal = priced.slice().sort(function (a, b) { return a.real - b.real; })[0];
      listEl.innerHTML = items.slice(0, 30).map(function (x) {
        var diff = nearest && x.k >= 0 ? nearest.real - x.real : 0, sc = x.sc === undefined && x.k >= 0 ? score(x.s, fis, x.d) : x.sc, fresh = x.k >= 0 && ageHours(x.s, x.k) <= 2 && !isAutoUpdate(x.s, x.k);
        return '<div class="card' + (x === bestReal ? ' best' : '') + (fresh ? ' fresh' : '') + '" data-sid="' + x.s.id + '"><div><b>' + (isFav(x.s) ? '★ ' : '') + brandName(x.s) + esc(titleCase(x.s.ville)) + '</b>' + openingBadge(x.s) + '</div><div class="price">' + (x.k >= 0 ? price3(x.p) : '—') + '</div>' +
          '<div class="sub">' + esc(titleCase(x.s.adr)) + ' · ' + num(x.d, 1) + ' km · ' + (x.k < 0 ? (x.rupt ? '<span style="color:var(--bad)">⊘ rupture déclarée</span>' : 'pas de prix récent') : (x.k !== fi ? FUELS[x.k].label + ' <small>(compatible, moins cher ici)</small> · ' : '') + '<span class="when' + (fresh ? ' fresh' : '') + '"' + (x.age > 3 ? ' style="color:var(--warn)"' : '') + '>🕒 ' + whenText(x.s, x.k) + '</span>' + (state.shortage || sort === 'reliable' || minConf ? ' · <b class="c' + confidence(x.s, x.k).level + '">' + confidence(x.s, x.k).label + '</b>' : '')) + '</div>' +
          '<div class="real">' + scoreBadge(sc) + (x.k >= 0 ? ' ' + eur(x.real) + (x !== nearest && diff > 0.3 ? ' · <span style="color:var(--accent)">−' + eur(diff) + '</span>' : '') : '') + '</div></div>';
      }).join('');
    }).catch(function (e) { listEl.innerHTML = '<p class="hint">' + esc(e.message) + ' — choisis « Centre de la carte ».</p>'; });
  }
  $('nearList').addEventListener('click', function (e) {
    var cd = e.target.closest('[data-sid]'); if (!cd) return;
    var s = stations.filter(function (x) { return String(x.id) === cd.getAttribute('data-sid'); })[0]; if (!s) return;
    if (!isWide()) $('panel').classList.add('collapsed');
    openStation(s, true);
  });

  // ------------------------------------------------------------------ démarrage
  $('neighbours').checked = !!state.neighbours;
  $('neighbours').addEventListener('change', function () { state.neighbours = this.checked; save(); rebuild(); if (this.checked) map.fire('moveend'); });
  $('radarZones').checked = state.radarZones !== false;
  // secours : colonne de la voiture réglée à la main puis introuvable (cachée sous le panneau d'Android Auto) → remise en place d'ici
  function showCarLeft() { $('carLeftBox').hidden = !Object.keys(carLefts()).length; }
  showCarLeft(); document.addEventListener('visibilitychange', showCarLeft);
  $('carLeftReset').addEventListener('click', function () { try { localStorage.removeItem(CARLEFT); } catch (e) { } showCarLeft(); toast('🚗 Colonne de la voiture remise en place'); });
  $('radarZones').addEventListener('change', function () { state.radarZones = this.checked; save(); if (window.FuelSafety) FuelSafety.zonesOn(this.checked); });
  $('refreshData').addEventListener('click', function () { fetchData(false).then(function () { toast('Prix actualisés'); }); });
  function refreshPrices() { // bouton 🔄 (carte du téléphone, écran voiture) : l'icône tourne pendant le chargement
    var root = document.documentElement; if (root.classList.contains('refreshing')) return Promise.resolve();
    root.classList.add('refreshing');
    return fetchData(true).then(function () { toast('✅ Prix actualisés'); }).catch(function () { toast('⚠️ Actualisation impossible (réseau ?)'); }).then(function () { root.classList.remove('refreshing'); });
  }
  $('refreshBtn').addEventListener('click', refreshPrices);
  $('brandBtn2').textContent = state.brand ? '🏷️ ' + state.brand + ' uniquement' : 'Toutes les enseignes';
  loadBrands(); loadHabits();
  renderFuelChips(); updateSliders(); renderPlaceChips(); showTab(isWide() ? 'route' : 'map');
  $('ver').textContent = 'v' + ((window.FUELMAP_CONFIG || {}).version || '');
  if (/[?&]car=1/.test(location.search) || state.carMode) setCarMode(true, true);
  var onAA = /[?&]aa=1/.test(location.search);
  if (onAA) { // écran Android Auto : pas de clavier, on reprend le trajet préparé sur le téléphone
    document.documentElement.setAttribute('data-aa', '');
    // le trajet est repris par l'écran voiture (js/car.js), depuis la position de la voiture
    if (!state.cars.length) toast('Renseigne ton véhicule dans FuelMap sur le téléphone');
    console.log('FuelMap Android Auto : ' + innerWidth + 'x' + innerHeight + ', ' + state.cars.length + ' véhicule(s)');
  } else if (!state.cars.length) showOnboarding();
  if (!onAA) { // téléphone : position silencieuse si déjà autorisée (carnet de pleins : « tu viens de faire le plein ? »)
    var silentFix = function () { try { if (navigator.permissions) navigator.permissions.query({ name: 'geolocation' }).then(function (r) { if (r.state === 'granted' || (r.state === 'prompt' && window.Capacitor && state.cars.length)) locate().catch(function () { }); }); else if (window.Capacitor) locate().catch(function () { }); } catch (e) { } }; // dans l'appli Android : demande la permission dès le départ (l'écran voiture en a besoin)
    setTimeout(silentFix, 1500);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) silentFix(); });
  }

  idb.get('stations').then(function (cached) {
    if (cached && cached.list && cached.list.length) {
      setStations(cached.list, cached.ts); loader(null);
      if (Date.now() - cached.ts > DATA_TTL_MS) fetchData(true);
    } else fetchData(false);
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && dataTs && Date.now() - dataTs > DATA_TTL_MS) fetchData(true); });
  // Téléphone et écran voiture partagent les réglages (même stockage), mais chacun en garde une copie en mémoire : sans ceci, l'un
  // écraserait à sa prochaine sauvegarde ce que l'autre vient de changer (couleur, carburant, véhicule…). On relit donc les réglages
  // partagés dès que l'autre écran les modifie, et en revenant au premier plan. La vue de la carte reste propre à chaque écran.
  var SHARED = ['cars', 'activeCar', 'fuel', 'theme', 'places', 'favs', 'brand', 'startE', 'neighbours', 'lastRoute', 'fillups', 'fillLog', 'notes', 'noteStyle', 'custom', 'themeAuto', 'radarZones', 'sync', 'echange'];
  function syncShared(raw) {
    var n; try { n = JSON.parse(raw || 'null'); } catch (e) { return; } if (!n || typeof n !== 'object') return;
    var changed = SHARED.filter(function (k) { return n[k] !== undefined && JSON.stringify(n[k]) !== JSON.stringify(state[k]); });
    if (!changed.length) return;
    changed.forEach(function (k) { state[k] = n[k]; }); if (SY) syncBase = SY.photo(state); // changé ailleurs : ce n'est pas un changement d'ici
    try { window.FM && window.FM.log('réglages repris de l’autre écran : ' + changed.join(', ')); } catch (e) { }
    applyTheme(); renderFuelChips(); renderCars(); renderPlaceChips(); refreshMap(); renderNotes();
    if (window.FuelSafety) FuelSafety.zonesOn(state.radarZones !== false); var rzc = $('radarZones'); if (rzc) rzc.checked = state.radarZones !== false;
    document.dispatchEvent(new CustomEvent('fuelmap:state'));
  }
  window.addEventListener('storage', function (e) { if (e.key === STORE_KEY) syncShared(e.newValue); if (e.key === CARLEFT) { showCarLeft(); if (hostL || hostR) { placeRail(); map.invalidateSize({ animate: false }); document.dispatchEvent(new CustomEvent('fuelmap:state')); } } });
  window.addEventListener('resize', function () { if (hostL || hostR) placeRail(); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { try { syncShared(localStorage.getItem(STORE_KEY)); } catch (e) { } } });

  if (!window.Capacitor && !onAA && 'serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(function () { });
  }

  window.__fuelmapLayoutChanged = function (wide) { showTab(wide ? 'route' : 'map'); setTimeout(function () { map.invalidateSize(); }, 50); };
  function openFromUrl(url) { // notification d'alerte → fiche de la station
    var m = /fuelmap:\/\/station\/(\d+)/.exec(url || ''); if (!m) return;
    var tryOpen = function (n) { var s = stations.filter(function (x) { return String(x.id) === m[1]; })[0]; if (s) { showTab('map'); openStation(s, true); } else if (n < 40) setTimeout(function () { tryOpen(n + 1); }, 500); };
    tryOpen(0);
  }
  try { var AppP = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App; if (AppP) { AppP.addListener('appUrlOpen', function (e) { openFromUrl(e.url); }); AppP.getLaunchUrl().then(function (r) { if (r && r.url) openFromUrl(r.url); }); } } catch (e) { }
  window.__fuelmapAPI = { // utilisé par js/car.js (écran Android Auto) — fonctions internes, lecture seule sauf sélection
    get stations() { return stations; }, stationsInBounds: stationsInBounds, pick: pick, confidence: confidence, opening: opening, score: score, isAutoUpdate: isAutoUpdate,
    get route() { return routeCtx; }, get fix() { return lastFix || mePos; }, map: map, openStation: openStation, brandName: brandName, price3: price3, whenText: whenText, shortAge: shortAge, ageHours: ageHours,
    haversine: haversine, fuelsFor: fuelsFor, car: car, FUELS: FUELS, FUEL_INDEX: FUEL_INDEX, state: state, setFollow: setFollow, locate: locate, titleCase: titleCase, esc: esc, num: num, progressKm: progressKm, DETOUR_FACTOR: DETOUR_FACTOR, colorFor: colorFor, save: save, eighths: eighths, toast: toast, osrmRoute: osrmRoute, decodePolyline: decodePolyline, agoText: agoText, price3: price3,
    useCar: useCar, updateCar: function (patch) { var c = car(); if (!c.id) return; Object.keys(patch).forEach(function (k) { c[k] = patch[k]; }); if (patch.fuel) state.fuel = patch.fuel; save(); applyCarColor(); renderFuelChips(); renderCars(); refreshMap(); }, // réglages « Ma voiture » de l'écran voiture
    findPlace: findPlace, agendaWhen: agendaWhen, franceAvg: franceAvg, addNote: addNote, histSeries: histSeries, histSeries: histSeries, staleDays: staleDays, stationHits: function () { return layer._hits || []; }, refreshPrices: function () { return refreshPrices(); }, refreshQuiet: function () { return fetchData(true); }, // sans message : vérification à l'approche d'un arrêt
    refreshMap: refreshMap, themes: THEMES, themeKey: function () { return themeKey(); }, plusThemes: plusThemes,
    setTheme: function (k) { if (!THEMES[k]) return; if (state.themeAuto && state.themeAuto.on) state.themeAuto[THEMES[k].dark ? 'night' : 'day'] = k; else state.theme = k; save(); applyTheme(); refreshMap(); },
    setTunnel: function (on) { tunnel.osm = !!on; },
    setThemeAuto: function (on) { state.themeAuto = Object.assign({ day: 'jour', night: 'nuit' }, state.themeAuto || {}, { on: !!on }); save(); applyTheme(); refreshMap(); }
  };
  window.__fuelmap = { carPan: carPan, carZoom: carZoom, carInsets: carInsets, carStable: carStable, carAlign: carAlign, restoreLastRoute: restoreLastRoute, setCarMode: setCarMode, updateHud: updateHud, get fix() { return lastFix; }, set fix(p) { lastFix = mePos = p; lastFixAt = Date.now(); updateHud(); }, setPlan: setPlan, alternativesFor: alternativesFor, tryPlan: tryPlan, state: state, compute: computeRoute, setPlace: setPlace, get route() { return routeCtx; }, get count() { return stations.length; }, get stations() { return stations; }, map: map, openStation: openStation }; // pour les tests
})();
