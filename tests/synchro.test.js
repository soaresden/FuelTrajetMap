// node tests/synchro.test.js — deux copies qui changent chacune de leur côté doivent toujours finir identiques.
const assert = require('assert'), S = require('../js/synchro.js');
const neuf = () => ({ cars: [], fillups: [], notes: [], places: [], favs: [], activeCar: null });
const copie = x => JSON.parse(JSON.stringify(x));
const vue = st => { const p = S.photo(st); return JSON.stringify(Object.keys(p).sort().map(k => [k, p[k]])); };
function appli(egalite) { // une appli : ses données, la photo du dernier enregistrement, son fichier dans le dossier
  return { st: neuf(), base: {}, fichier: null, egalite,
    enregistrer(t) { S.marquer(this.base, this.st, t); this.base = S.photo(this.st); this.fichier = copie(this.st); },
    lire(f) { if (!f) return null; const r = S.fusionner(this.st, copie(f), this.egalite); this.base = S.photo(this.st); this.fichier = copie(this.st); return r; } };
}
const duo = () => [appli('ici'), appli('autre')]; // FuelMap, l'autre appli
const synchro = (a, b) => { a.lire(b.fichier); b.lire(a.fichier); a.lire(b.fichier); };

{ // ajout, modification, suppression, dans les deux sens
  const [f, d] = duo(); f.st.cars.push({ id: 'c1', name: 'Ma 208', cons: 6 }); f.st.activeCar = 'c1'; f.st.fillups.push({ ts: 5, paid: 40 }); f.enregistrer(100);
  d.st.notes.push({ ts: 7, text: 'a' }); d.enregistrer(110); synchro(f, d); assert.equal(vue(f.st), vue(d.st)); assert.equal(d.st.cars[0].name, 'Ma 208'); assert.equal(f.st.notes.length, 1); assert.equal(d.st.activeCar, 'c1');
  d.st.cars[0].cons = 7.1; d.enregistrer(200); f.st.fillups = []; f.enregistrer(210); synchro(f, d);
  assert.equal(f.st.cars[0].cons, 7.1); assert.equal(d.st.fillups.length, 0, 'la suppression suit'); assert.equal(vue(f.st), vue(d.st));
  f.st.cars[0].cons = 8; f.enregistrer(300); d.st.cars[0].cons = 9; d.enregistrer(310); synchro(f, d); assert.equal(f.st.cars[0].cons, 9, 'le plus récent gagne');
  d.st.notes = []; d.enregistrer(400); f.st.notes[0].text = 'b'; f.enregistrer(410); synchro(f, d); assert.equal(d.st.notes[0].text, 'b', 'modifié après la suppression : gardé');
}
{ // données d'avant la synchronisation : rien ne se perd, rien ne se marque
  const [f, d] = duo(); f.st.fillups = [{ ts: 1, paid: 10 }, { ts: 3, paid: 30 }]; d.st.fillups = [{ ts: 2, paid: 20 }, { ts: 3, paid: 31 }]; f.fichier = copie(f.st); d.fichier = copie(d.st);
  synchro(f, d); assert.deepEqual(f.st.fillups.map(x => x.ts), [1, 2, 3]); assert.equal(vue(f.st), vue(d.st)); assert.equal(d.st.fillups[2].paid, 30, 'à égalité, FuelMap gagne');
}
{ // champs calculés à l'affichage et valeurs vides : pas un changement ; lieux : à 11 m près, une seule Maison
  const [f] = duo(); f.st.fillups = [{ ts: 1, paid: 10 }]; f.enregistrer(10); f.st.fillups[0]._km = 300; f.st.fillups[0].km = null; assert.equal(S.marquer(f.base, f.st, 20), false);
  assert.equal(S.cle('places', { lat: 47.39412, lon: .68531 }), S.cle('places', { lat: 47.3941, lon: .6853 })); assert.equal(S.cle('places', { lat: 1, lon: 2, kind: 'home' }), 'place:home');
}
{ // sans fin : une lecture qui ne change rien ne demande pas de réécriture
  const [f, d] = duo(); f.st.favs = ['12']; f.enregistrer(1); synchro(f, d); assert.equal(d.lire(f.fichier).change, false); assert.equal(f.lire(d.fichier).change, false);
}
{ // voiture active supprimée de l'autre côté
  const [f, d] = duo(); f.st.cars = [{ id: 'a' }, { id: 'b' }]; f.st.activeCar = 'b'; f.enregistrer(1); synchro(f, d); d.st.cars = [{ id: 'a' }]; d.st.activeCar = 'a'; d.enregistrer(2); synchro(f, d); assert.equal(f.st.activeCar, 'a'); assert.equal(f.st.cars.length, 1);
}
// hasard : 4000 histoires, avec des fichiers lus en retard ou dans le désordre
let g = 7; const h = n => (g = (g * 1103515245 + 12345) % 2147483648) % n;
for (let n = 0; n < 4000; n++) {
  const [f, d] = duo(); let t = 1000;
  for (let i = 0; i < 25; i++) {
    const [a, b] = h(2) ? [f, d] : [d, f], l = ['cars', 'fillups', 'notes', 'places', 'favs'][h(5)], q = h(6), o = a.st[l]; t += 1 + h(5);
    if (q < 2) { const k = h(4), x = l === 'cars' ? { id: 'c' + k, v: h(9) } : l === 'places' ? (k ? { lat: k, lon: 2, name: 'n' + h(9) } : { kind: 'home', lat: h(9), lon: 1 }) : l === 'favs' ? String(k) : { ts: k, v: h(9) }; a.st[l] = o.filter(y => S.cle(l, y) !== S.cle(l, x)).concat([x]); if (l === 'cars') a.st.activeCar = x.id; a.enregistrer(t); }
    else if (q === 2 && o.length) { o.splice(h(o.length), 1); a.enregistrer(t); }
    else if (q > 3) a.lire(b.fichier);
  }
  synchro(f, d); assert.equal(vue(f.st), vue(d.st), 'histoire ' + n); assert.deepEqual(f.st.sync, d.st.sync);
  if (f.st.cars.length) assert(f.st.cars.some(c => c.id === f.st.activeCar));
}
console.log('synchro : OK');
