/* FuelMap — zones de radar sur la carte (téléphone et voiture).
 *
 * Radars : carte officielle radars.securite-routiere.gouv.fr (data/radars.json). En France, signaler l'emplacement d'un radar est
 * interdit depuis 2012 : comme Waze ou Coyote, on ne montre que des « zones de danger » qui contiennent le radar quelque part
 * (jamais au milieu : entre 50 et 90 % de la zone, fraction fixe propre à chaque radar) — 300 m en ville, 2 km sur route,
 * 4 km sur autoroute.
 * 1.8.9 (demande de Denis) : la zone est une PORTION DE ROUTE surlignée (plus un disque) : data/radar-zones.json, préparé par
 * tools/build-data.mjs (cible radarzones : voie OpenStreetMap la plus proche, puis l'itinéraire qui la suit de part et d'autre).
 * Toujours sur la carte, trajet ou pas, même dézoomée (dès le zoom 7) ; une case des réglages la masque (state.radarZones).
 * Téléphone : gyrophare rouge / bleu (animation CSS de la classe `rzone`). Android Auto (règle SA-1 : pas d'animation sur l'écran
 * de la voiture) : couleurs FIXES, rouge plein et bleu pointillé par-dessus.
 * FuelMap ne fait pas de guidage (1.8.9) : plus de limitation de vitesse ni d'annonce de zone ici, Maps / Waze s'en chargent.
 */
(function () {
  'use strict';
  var RED = '#e3262f', BLUE = '#1e5bff';
  function log(m) { try { window.FM && window.FM.log(m); } catch (e) { } }
  function isAA() { return document.documentElement.hasAttribute('data-aa'); }
  function decode5(str) {
    var i = 0, lat = 0, lon = 0, out = [];
    while (i < str.length) {
      var b, sh = 0, res = 0; do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << sh; sh += 5; } while (b >= 32); lat += res & 1 ? ~(res >> 1) : res >> 1;
      sh = 0; res = 0; do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << sh; sh += 5; } while (b >= 32); lon += res & 1 ? ~(res >> 1) : res >> 1;
      out.push([lat / 1e5, lon / 1e5]);
    }
    return out;
  }

  // ---- zones : chargées une fois ; chacune = ligne + son rectangle (pour ne dessiner que celles de l'écran)
  var zones = null, loading = null;
  function load() {
    if (zones || loading) return loading || Promise.resolve(zones);
    var bases = [(window.FUELMAP_CONFIG || {}).dataBase, ''].filter(function (b, i) { return b || i === 1; });
    var tryBase = function (i) { return fetch(bases[i] + 'data/radar-zones.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).catch(function (e) { if (i + 1 < bases.length) return tryBase(i + 1); throw e; }); };
    loading = tryBase(0).then(function (j) {
      zones = [];
      Object.keys(j.z || {}).forEach(function (k) {
        var v = j.z[k]; if (!v) return; var p = decode5(v); if (p.length < 2) return;
        var s = p[0][0], n = s, w = p[0][1], e = w; p.forEach(function (q) { s = Math.min(s, q[0]); n = Math.max(n, q[0]); w = Math.min(w, q[1]); e = Math.max(e, q[1]); });
        zones.push({ p: p, s: s, n: n, w: w, e: e });
      });
      log('zones de radar : ' + zones.length + ' portions de route'); return zones;
    }).catch(function (e) { loading = null; log('zones de radar indisponibles (' + e.message + ')'); return null; });
    return loading;
  }

  var zMap = null, zLayer = null, zRend = null, zKey = '', zOn = true;
  function drawZones() {
    if (!zMap || !zLayer) return;
    var z = zMap.getZoom(), b = zMap.getBounds().pad(0.25), aa = isAA();
    var key = !zOn || !zones || z < 7 ? 'off' : z + ':' + b.toBBoxString() + ':' + aa; if (key === zKey) return; zKey = key;
    zLayer.clearLayers(); if (key === 'off') return;
    var S = b.getSouth(), N = b.getNorth(), W = b.getWest(), E = b.getEast(), n = 0;
    // dézoomé, une zone de 300 m ferait moins d'un pixel : le trait est épais et ses bouts arrondis, elle reste un point visible
    var wt = z < 10 ? 7 : z < 13 ? 6 : 7, base = { renderer: zRend, interactive: false, lineCap: 'round', lineJoin: 'round' };
    for (var i = 0; i < zones.length && n < 1500; i++) {
      var q = zones[i]; if (q.n < S || q.s > N || q.e < W || q.w > E) continue;
      zLayer.addLayer(L.polyline(q.p, Object.assign({}, base, { color: '#fff', weight: wt + 4, opacity: 0.9, className: 'rzcase' }))); // liseré blanc : lisible sur la nappe des prix et la route
      zLayer.addLayer(L.polyline(q.p, Object.assign({}, base, { color: RED, weight: wt, opacity: 1, className: 'rzone' })));
      if (aa) zLayer.addLayer(L.polyline(q.p, Object.assign({}, base, { color: BLUE, weight: Math.max(3, wt - 3), opacity: 1, dashArray: '8 7', lineCap: 'butt' }))); // voiture : fixe
      n++;
    }
  }
  function mapZones(map) {
    if (zMap || !window.L) return; zMap = map;
    var pane = map.createPane('rzonePane'); pane.style.zIndex = 390; pane.style.pointerEvents = 'none'; // sous les pastilles de prix
    zRend = L.svg({ pane: 'rzonePane', padding: 0.3 }); zLayer = L.layerGroup().addTo(map);
    map.on('moveend zoomend', drawZones);
    if (zOn) load().then(function () { zKey = ''; drawZones(); });
  }
  function zonesOn(on) { // case « Zones de radar sur la carte » (réglages, partagée téléphone ↔ voiture)
    on = on !== false; if (on === zOn) return; zOn = on; zKey = '';
    log('zones de radar : ' + (on ? 'affichées' : 'masquées'));
    if (on) load().then(function () { zKey = ''; drawZones(); }); else drawZones();
  }

  window.FuelSafety = { load: load, mapZones: mapZones, zonesOn: zonesOn, ready: function () { return !!zones; } };
})();
