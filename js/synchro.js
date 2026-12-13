/* Échange avec une autre appli par le dossier de sauvegarde : réunit deux copies des mêmes données.
 * L'autre appli écrit FuelMap-echange.json = { app: 'FuelMap-echange', format: 1, savedAt, state: { v: 2, cars, activeCar, fillups, notes, places, favs, fillAsk, sync } }.
 * Chaque véhicule, plein, note, lieu et station favorite a une clé, et « state.sync » garde l'heure de son dernier changement :
 *   sync = { 'car:c17…': ms, 'fill:17…': ms, 'place:home': ms, 'active': ms… }
 * Une clé présente dans sync mais absente des données = supprimé à cette heure-là. Le changement le plus récent gagne.
 * L'autre appli applique la même règle de son côté : tout changement ici doit y être reporté.
 * Testé : node tests/synchro.test.js */
(function (root) {
  'use strict';
  var LISTES = { cars: 'car', fillups: 'fill', notes: 'note', places: 'place', favs: 'fav' };
  function cle(liste, x) {
    if (liste === 'favs') return 'fav:' + x;
    if (liste === 'cars') return 'car:' + x.id;
    if (liste === 'places') return 'place:' + (x.kind === 'home' || x.kind === 'work' ? x.kind : Math.round(x.lat * 1e4) + ',' + Math.round(x.lon * 1e4)); // à 11 m près
    return LISTES[liste] + ':' + x.ts;
  }
  /** Texte comparable : clés triées, sans les valeurs vides ni les champs calculés à l'affichage (« _km », « _cons »). */
  function texte(x) {
    if (x === null || typeof x !== 'object') return JSON.stringify(x === undefined ? null : x);
    if (Array.isArray(x)) return '[' + x.map(texte).join() + ']';
    return '{' + Object.keys(x).filter(function (k) { return x[k] !== null && x[k] !== undefined && k[0] !== '_'; }).sort().map(function (k) { return k + ':' + texte(x[k]); }).join() + '}';
  }
  function index(st) {
    var m = {};
    Object.keys(LISTES).forEach(function (l) { (Array.isArray(st[l]) ? st[l] : []).forEach(function (x) { if (x !== null && x !== undefined) m[cle(l, x)] = { liste: l, x: x }; }); });
    if (st.activeCar) m.active = { liste: null, x: st.activeCar };
    return m;
  }
  /** Photo des données, à garder pour savoir plus tard ce qui a changé. */
  function photo(st) { var m = index(st), p = {}; Object.keys(m).forEach(function (k) { p[k] = texte(m[k].x); }); return p; }
  /** Note l'heure de ce qui a changé depuis la photo (ajouté, modifié ou supprimé). Rend vrai si quelque chose a changé. */
  function marquer(avant, st, heure) {
    var n = photo(st), t = st.sync || (st.sync = {}), la = false;
    Object.keys(Object.assign({}, avant, n)).forEach(function (k) { if (avant[k] !== n[k]) { t[k] = Math.max(heure, (t[k] || 0) + 1); la = true; } });
    return la;
  }
  /** Réunit « autre » dans « ici » (modifié sur place). egalite : 'ici' ou 'autre', qui garder quand les heures sont égales.
   *  Rend ce qui a changé ici : { ajouts: {fillups: 1…}, change: bool }. */
  function fusionner(ici, autre, egalite) {
    var a = index(ici), b = index(autre), ta = ici.sync || {}, tb = autre.sync || {}, r = { ajouts: {}, change: false }, garde = {}, sync = {};
    Object.keys(Object.assign({}, a, b, ta, tb)).forEach(function (k) {
      var x = a[k], y = b[k], i = ta[k] || 0, j = tb[k] || 0, g;
      if (i !== j) g = i > j ? x : y;
      else g = x && y ? (egalite === 'autre' ? y : x) : x || y; // même heure (données d'avant la synchronisation) : on ne perd rien
      if (Math.max(i, j)) sync[k] = Math.max(i, j);
      if (g) garde[k] = g;
      if (!x !== !g || (x && texte(x.x) !== texte(g.x))) { r.change = true; if (!x && g.liste) r.ajouts[g.liste] = (r.ajouts[g.liste] || 0) + 1; }
      else if (x) garde[k] = x; // identique : on garde notre objet
    });
    Object.keys(LISTES).forEach(function (l) {
      var n = [], vus = {};
      (Array.isArray(ici[l]) ? ici[l] : []).forEach(function (x) { if (x === null || x === undefined) return; var k = cle(l, x); if (garde[k] && !vus[k]) { vus[k] = 1; n.push(garde[k].x); } });
      Object.keys(garde).forEach(function (k) { if (garde[k].liste === l && !vus[k]) n.push(garde[k].x); });
      if (l === 'fillups' || l === 'notes') n.sort(function (x, y) { return x.ts - y.ts; });
      if (n.length || ici[l]) ici[l] = n;
    });
    var voiture = function (id) { return (ici.cars || []).some(function (c) { return c.id === id; }); };
    if (garde.active && voiture(garde.active.x)) ici.activeCar = garde.active.x;
    else if (!voiture(ici.activeCar)) ici.activeCar = (ici.cars || []).length ? ici.cars[0].id : null;
    if (autre.fillAsk && (!ici.fillAsk || (autre.fillAsk.ts || 0) > (ici.fillAsk.ts || 0))) ici.fillAsk = autre.fillAsk; // « tu as fait le plein ? » : déjà répondu dans l'autre appli
    ici.sync = sync;
    return r;
  }
  var api = { LISTES: LISTES, cle: cle, photo: photo, marquer: marquer, fusionner: fusionner };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FuelSynchro = api;
})(typeof window !== 'undefined' ? window : this);
