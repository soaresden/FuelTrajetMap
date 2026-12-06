#!/usr/bin/env node
/*
 * Prépare les fichiers de data/ lus par l'appli (format compact), depuis les sources officielles de js/sources.js.
 *   fr es pt ad it   prix par station → data/<pays>.json   (indispensable pour l'Italie : pas de CORS)
 *   be               Belgique : stations OpenStreetMap + prix MAXIMUM officiel du jour (Statbel), faute de prix par station
 *   brands           enseignes des stations françaises (absentes des données de l'État) → data/fr-brands.json
 *                    Source : OpenStreetMap (ODbL), dont les stations portent l'identifiant officiel « ref:FR:prix-carburants ».
 *   hist             historique des prix France, 180 jours → data/hist/<département>.json, et habitudes de mise à jour
 *                    (90 jours) → data/fr-habits.json : par station, nombre de mises à jour, heure la plus fréquente et sa
 *                    part (≥ 60 % = mise à jour automatique à heure fixe, ex. TotalEnergies 00:01), répartition par heure.
 *                    Source : archive annuelle de prix-carburants.gouv.fr (≈ 30 Mo zippés ; nécessite la commande `unzip`).
 *   radars           radars automatiques français → data/radars.json (position + type). Source : la carte officielle
 *                    radars.securite-routiere.gouv.fr. L'appli n'affiche JAMAIS un radar à sa place exacte (interdit en France
 *                    depuis 2012) : elle en déduit des « zones de danger » de 300 m (ville), 2 km (route) ou 4 km (autoroute).
 *   radarzones       (après radars) la ZONE de chaque radar, en portion de route → data/radar-zones.json : la voie la plus proche
 *                    (Valhalla /locate de FOSSGIS : sens, type de route, limitation), puis l'itinéraire OSRM qui la suit de part et
 *                    d'autre, découpé à la longueur de la zone, le radar placé entre 50 et 90 % (fraction fixe propre au radar,
 *                    jamais au milieu). Long (~2 s par radar, ~1 requête / s pour ménager ces serveurs gratuits) : on repart du
 *                    fichier précédent et de tools/radar-zones-seed.json, et l'on ne calcule que les radars nouveaux, dans la limite
 *                    de RZ_BUDGET_MIN minutes (20 par défaut).
 * Usage : node tools/build-data.mjs [cibles…]      (Node >= 18, aucune dépendance ; sans argument : tout)
 * Tourne dans .github/workflows/pages.yml. Une cible qui échoue garde son fichier précédent.
 */
import { writeFile, mkdir, readFile, rm } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const SOURCES = createRequire(import.meta.url)('../js/sources.js');
const DATA = new URL('../data/', import.meta.url), DAY = 86400000, FUEL_BY_GOV_ID = { 1: 0, 2: 1, 5: 2, 6: 3, 3: 4, 4: 5 }; // id État → index appli
const UA = { 'User-Agent': 'FuelMap data builder' };

async function get(url, text, init) {
  // Les serveurs de l'État ont des ratés passagers (HTTP 504 la nuit du 3/11) : 3 essais, à 20 s puis 60 s d'écart.
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: UA, ...init });
      if (!r.ok) throw Object.assign(new Error(`${url} → HTTP ${r.status}`), { retry: r.status >= 500 || r.status === 429 });
      const body = (await r.text()).replace(/^﻿/, '');
      return text ? body : JSON.parse(body);
    } catch (e) {
      if (i >= 2 || e.retry === false || e instanceof SyntaxError) throw e;
      console.error(`  nouvel essai dans ${i ? 60 : 20} s — ${e.message.slice(-60)}`);
      await new Promise(ok => setTimeout(ok, i ? 60000 : 20000));
    }
  }
}

async function country(cc) {
  const src = SOURCES[cc]; let list, via = '';
  const one = async u => { // une liste d'adresses = serveurs de secours (Overpass), essayés dans l'ordre
    if (!Array.isArray(u)) return get(u, src.text);
    let err; for (const h of u) { try { return await get(h, src.text); } catch (e) { err = e; console.error(`  ${new URL(h).host} : ${e.message.slice(-60)}`); } }
    throw err;
  };
  try { list = src.parse(...await Promise.all(src.urls.map(one))); }
  catch (e) {
    if (!src.backup) throw e;
    console.error(`  ${cc} : source officielle injoignable (${e.message.slice(-40)}) → copie de secours`);
    list = src.backup.parse(await get(src.backup.url)); via = ` (copie de secours ${new URL(src.backup.url).host})`;
  }
  await writeFile(new URL(`${cc}.json`, DATA), JSON.stringify({ cc, ts: Date.now(), list }));
  return `${list.length} stations${via}`;
}

async function brands() {
  const q = 'data=' + encodeURIComponent('[out:json][timeout:240];area["ISO3166-1"="FR"][admin_level=2]->.fr;nwr["amenity"="fuel"](area.fr);out center tags;');
  let osm, lastErr;
  for (const host of ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter']) {
    try { osm = (await get(host, false, { method: 'POST', body: q, headers: { ...UA, 'Content-Type': 'application/x-www-form-urlencoded' } })).elements; if (osm.length > 5000) break; } catch (e) { lastErr = e; }
  }
  if (!osm || osm.length < 5000) throw lastErr || new Error('réponse Overpass incomplète');
  const fr = JSON.parse(await readFile(new URL('fr.json', DATA), 'utf8')).list;
  const label = e => SOURCES.normBrand(e.tags.brand || e.tags.operator || e.tags.name), at = e => [e.lat ?? e.center?.lat, e.lon ?? e.center?.lon];
  const byRef = new Map(), grid = new Map();
  for (const e of osm) {
    if (!e.tags) continue; const [la, lo] = at(e); if (la == null) continue;
    for (const ref of String(e.tags['ref:FR:prix-carburants'] || '').split(/[;,\s]+/)) if (ref) byRef.set(ref, e);
    const k = Math.floor(la * 100) + ':' + Math.floor(lo * 100); grid.has(k) ? grid.get(k).push(e) : grid.set(k, [e]);
  }
  const map = {}; let n = 0;
  for (const s of fr) {
    let b = byRef.has(String(s.id)) ? label(byRef.get(String(s.id))) : '';
    if (!b) { // à défaut d'identifiant : la station OSM la plus proche, à moins de 200 m
      let best = 0.2;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const e of grid.get((Math.floor(s.lat * 100) + dy) + ':' + (Math.floor(s.lon * 100) + dx)) || []) {
        const [la, lo] = at(e), d = Math.hypot((la - s.lat) * 111.3, (lo - s.lon) * 111.3 * Math.cos(s.lat * Math.PI / 180));
        if (d < best && label(e)) { best = d; b = label(e); }
      }
    }
    if (b) { map[s.id] = b; n++; }
  }
  if (n < fr.length * 0.6) throw new Error(`seulement ${n} enseignes trouvées`);
  await writeFile(new URL('fr-brands.json', DATA), JSON.stringify({ ts: Date.now(), map }));
  return `${n} enseignes sur ${fr.length} stations`;
}

async function hist() {
  const DAYS = 180, since = Math.floor(Date.now() / DAY) - DAYS, now = new Date(), years = [now.getUTCFullYear()];
  if ((Date.now() - Date.UTC(years[0], 0, 1)) / DAY < DAYS) years.unshift(years[0] - 1);
  const stations = new Map(); // id → { dep, f: { fuelIdx: [jour, millièmes, jour, millièmes…] } }
  const HABIT_DAYS = 90, habitSince = Math.floor(Date.now() / DAY) - HABIT_DAYS, habits = new Map(); // id → { n, hm: Map('HH:MM' → n), h: [24] }
  for (const y of years) {
    const zip = join(tmpdir(), `fuelmap-${y}.zip`), r = await fetch(`https://donnees.roulez-eco.fr/opendata/annee/${y}`, { headers: UA });
    if (!r.ok) throw new Error(`archive ${y} → HTTP ${r.status}`);
    await pipeline(r.body, createWriteStream(zip));
    const unzip = spawn('unzip', ['-p', zip]); let cur = null, curId = null;
    unzip.on('error', e => { throw new Error('commande unzip introuvable : ' + e.message); });
    for await (const line of createInterface({ input: unzip.stdout.setEncoding('latin1'), crlfDelay: Infinity })) {
      let m = /<pdv id="(\d+)"[^>]* cp="(\w{2})/.exec(line);
      if (m) { curId = m[1]; cur = stations.get(m[1]); if (!cur) stations.set(m[1], cur = { dep: m[2], f: {} }); continue; }
      if (!cur || !(m = /<prix [^>]*id="(\d)" maj="([^"]+)" valeur="([\d.]+)"/.exec(line))) continue;
      const fi = FUEL_BY_GOV_ID[m[1]], d = Math.floor(Date.parse(m[2] + 'Z') / DAY), v = Math.round(+m[3] * 1000);
      if (d >= habitSince) { // habitudes de mise à jour (heures locales telles que publiées)
        const id = curId, hm = m[2].slice(11, 16);
        if (id) { // une mise à jour = un instant (plusieurs carburants saisis ensemble ne comptent qu'une fois)
          let hb = habits.get(id); if (!hb) habits.set(id, hb = { n: 0, hm: new Map(), h: new Array(24).fill(0), seen: new Set() });
          if (!hb.seen.has(m[2])) { hb.seen.add(m[2]); hb.n++; hb.hm.set(hm, (hb.hm.get(hm) || 0) + 1); hb.h[+hm.slice(0, 2)]++; }
        }
      }
      if (fi == null || !(v > 300 && v < 5000) || !Number.isFinite(d)) continue;
      const a = cur.f[fi] || (cur.f[fi] = []), n = a.length;
      if (n && a[n - 1] === v) continue;                                 // prix inchangé : on ne garde que les changements
      if (n && a[n - 2] === d) a[n - 1] = v;                              // plusieurs changements le même jour : le dernier
      else if (d < since && n) { a[n - 2] = d; a[n - 1] = v; }            // avant la fenêtre : un seul point d'ancrage
      else a.push(d, v);
    }
    await rm(zip, { force: true });
  }
  const shards = {}; let kept = 0;
  for (const [id, s] of stations) {
    const f = {}; for (const k in s.f) if (s.f[k].length >= 2 && s.f[k][s.f[k].length - 2] >= since - 30) f[k] = s.f[k];
    if (Object.keys(f).length) { (shards[s.dep] ||= {})[id] = f; kept++; }
  }
  if (kept < 3000) throw new Error(`seulement ${kept} stations avec historique`);
  await rm(new URL('hist/', DATA), { recursive: true, force: true }); await mkdir(new URL('hist/', DATA), { recursive: true });
  for (const dep in shards) await writeFile(new URL(`hist/${dep}.json`, DATA), JSON.stringify({ ts: Date.now(), days: DAYS, s: shards[dep] }));
  const hab = {}; let nAuto = 0;
  for (const [id, hb] of habits) {
    if (hb.n < 3) continue;
    let top = '', topN = 0; for (const [k, n] of hb.hm) if (n > topN) { top = k; topN = n; }
    const share = Math.round(100 * topN / hb.n), auto = hb.n >= 10 && share >= 60; if (auto) nAuto++;
    hab[id] = [hb.n, top, share, hb.h.map(x => Math.min(35, Math.round(x * 35 / Math.max(1, Math.max(...hb.h)))).toString(36)).join('')]; // 24 chiffres base 36 : profil horaire normalisé
  }
  await writeFile(new URL('fr-habits.json', DATA), JSON.stringify({ ts: Date.now(), days: HABIT_DAYS, map: hab }));
  return `${kept} stations, ${Object.keys(shards).length} départements ; habitudes : ${Object.keys(hab).length} stations dont ${nAuto} à heure fixe`;
}

async function radars() {
  const TYPES = ['fixes', 'discriminants', 'feux', 'itineraire', 'niveaux', 'troncons', 'urbain'];
  const all = await get('https://radars.securite-routiere.gouv.fr/radars/all?_format=json');
  const r = all.filter(x => isFinite(x.lat) && isFinite(x.lng) && Math.abs(x.lat) > 1)
    .map(x => [+(+x.lat).toFixed(5), +(+x.lng).toFixed(5), Math.max(0, TYPES.indexOf(x.type))]);
  if (r.length < 1000) throw new Error(`seulement ${r.length} radars : réponse anormale`);
  await writeFile(new URL('radars.json', DATA), JSON.stringify({ ts: Date.now(), types: TYPES, r }));
  return `${r.length} radars`;
}

// ---- zones de radar en portions de route (voir l'en-tête). Clé = « lat,lon » du radar ; valeur = ligne encodée (précision 5),
// ou '' si aucune route n'a été trouvée.
const RZ = { KM: 111.32, toR: Math.PI / 180 };
const rzFrac = r => { const h = Math.abs(Math.sin(r[0] * 12.9898 + r[1] * 78.233) * 43758.5453); return 0.5 + 0.4 * (h - Math.floor(h)); }; // = js/safety.js
const rzLen = (type, mw, kmh) => mw ? 4000 : (type === 2 || type === 6) ? 300 : (kmh && kmh <= 50) ? 300 : 2000;
const rzMove = (lat, lon, brg, m) => [lat + m * Math.cos(brg * RZ.toR) / 1000 / RZ.KM, lon + m * Math.sin(brg * RZ.toR) / 1000 / (RZ.KM * Math.cos(lat * RZ.toR))];
const rzDist = (a, b) => Math.hypot((b[1] - a[1]) * RZ.KM * Math.cos(a[0] * RZ.toR), (b[0] - a[0]) * RZ.KM) * 1000;
function rzDecode(str, p) { let i = 0, la = 0, lo = 0; const out = []; while (i < str.length) { let b, s = 0, r = 0; do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); la += r & 1 ? ~(r >> 1) : r >> 1; s = 0; r = 0; do { b = str.charCodeAt(i++) - 63; r |= (b & 31) << s; s += 5; } while (b >= 32); lo += r & 1 ? ~(r >> 1) : r >> 1; out.push([la / p, lo / p]); } return out; }
function rzEncode(pts) {
  let out = '', pla = 0, plo = 0;
  const enc = v => { v = v < 0 ? ~(v << 1) : v << 1; let s = ''; while (v >= 0x20) { s += String.fromCharCode((0x20 | (v & 0x1f)) + 63); v >>= 5; } return s + String.fromCharCode(v + 63); };
  for (const [la, lo] of pts) { const a = Math.round(la * 1e5), b = Math.round(lo * 1e5); if (out && a === pla && b === plo) continue; out += enc(a - pla) + enc(b - plo); pla = a; plo = b; }
  return out;
}
function rzSlice(g, a, b) { // morceau de la ligne g entre a et b mètres depuis son début
  const out = []; let c = 0;
  for (let i = 0; i < g.length - 1; i++) {
    const d = rzDist(g[i], g[i + 1]), c2 = c + d, at = v => { const u = d ? (v - c) / d : 0; return [g[i][0] + (g[i + 1][0] - g[i][0]) * u, g[i][1] + (g[i + 1][1] - g[i][1]) * u]; };
    if (c2 >= a && c <= b) { if (!out.length) out.push(c < a ? at(a) : g[i]); if (c2 > b) { out.push(at(b)); break; } out.push(g[i + 1]); }
    c = c2;
  }
  return out;
}
function rzProject(g, p) { // distance (m) depuis le début de g du point de g le plus proche de p
  let best = Infinity, at = 0, c = 0;
  for (let i = 0; i < g.length - 1; i++) {
    const d = rzDist(g[i], g[i + 1]), kx = RZ.KM * Math.cos(p[0] * RZ.toR) * 1000, ky = RZ.KM * 1000;
    const ax = (g[i][1] - p[1]) * kx, ay = (g[i][0] - p[0]) * ky, vx = (g[i + 1][1] - g[i][1]) * kx, vy = (g[i + 1][0] - g[i][0]) * ky, L2 = vx * vx + vy * vy;
    const t = L2 ? Math.max(0, Math.min(1, -(ax * vx + ay * vy) / L2)) : 0, e = Math.hypot(ax + t * vx, ay + t * vy);
    if (e < best) { best = e; at = c + t * d; } c += d;
  }
  return at;
}
const rzSleep = ms => new Promise(r => setTimeout(r, ms));
async function rzJson(url, init) { const r = await fetch(url, { ...init, headers: { ...UA, ...(init && init.headers) }, signal: AbortSignal.timeout(15000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }
const RZ_OSRM = ['https://router.project-osrm.org/route/v1/driving/', 'https://routing.openstreetmap.de/routed-car/route/v1/driving/'];
async function rzOne(r, n) {
  const loc = await rzJson('https://valhalla1.openstreetmap.de/locate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ locations: [{ lat: r[0], lon: r[1], radius: 40 }], costing: 'auto', verbose: true }) });
  await rzSleep(500);
  const es = (loc[0] && loc[0].edges) || []; if (!es.length) return '';
  const e = es[0], cls = e.edge?.classification?.classification || '', kmh = +e.edge_info?.speed_limit || 0;
  const L = rzLen(r[2], cls === 'motorway', kmh), f = rzFrac(r), h = e.heading, c = [e.correlated_lat, e.correlated_lon], b = Math.round((h + 360) % 360);
  for (const k of [1, 0.6, 0.35]) { // itinéraire arrière → radar → avant ; un détour (demi-tour, autre chaussée) → plus court
    const A = f * L * k, B = (1 - f) * L * k, q = [rzMove(c[0], c[1], h + 180, A), c, rzMove(c[0], c[1], h, B)].map(p => p[1].toFixed(6) + ',' + p[0].toFixed(6)).join(';');
    let o = null;
    try { o = await rzJson(RZ_OSRM[n % 2] + q + `?overview=full&geometries=polyline6&continue_straight=true&bearings=;${b},60;&radiuses=250;35;250`); } catch (err) { o = null; }
    await rzSleep(700);
    if (!o || o.code !== 'Ok') continue;
    const g = rzDecode(o.routes[0].geometry, 1e6), l0 = o.routes[0].legs[0].distance, l1 = o.routes[0].legs[1].distance;
    if (l0 > 2.2 * A + 150 || l1 > 2.2 * B + 150) continue;
    const z = rzSlice(g, Math.max(0, l0 - f * L), l0 + (1 - f) * L); if (z.length >= 2) return rzEncode(z);
  }
  const sh = e.edge_info?.shape ? rzDecode(e.edge_info.shape, 1e6) : null; if (!sh || sh.length < 2) return ''; // repli : la voie elle-même, recoupée
  const at = rzProject(sh, c), z = rzSlice(sh, Math.max(0, at - f * L), at + (1 - f) * L);
  return z.length >= 2 ? rzEncode(z) : '';
}
async function radarzones() {
  const R = JSON.parse(await readFile(new URL('radars.json', DATA), 'utf8')).r, key = r => r[0] + ',' + r[1];
  const old = {};
  for (const u of [new URL('../tools/radar-zones-seed.json', import.meta.url), new URL('radar-zones.json', DATA)]) {
    try { Object.assign(old, JSON.parse(await readFile(u, 'utf8')).z); } catch { }
  }
  const z = {}, todo = []; for (const r of R) { const k = key(r); if (k in old) z[k] = old[k]; else todo.push(r); }
  const end = Date.now() + (+process.env.RZ_BUDGET_MIN || 20) * 60000, save = () => writeFile(new URL('radar-zones.json', DATA), JSON.stringify({ ts: Date.now(), z }));
  let done = 0, fail = 0;
  for (const r of todo) {
    if (Date.now() > end) break;
    try { z[key(r)] = await rzOne(r, done); done++; } catch (e) { fail++; if (fail > 50 && fail > done) { console.error('  trop d\'échecs : ' + e.message); break; } await rzSleep(3000); }
    if (done && done % 100 === 0) { await save(); console.error(`  zones : ${done} / ${todo.length}`); }
  }
  await save();
  const n = Object.keys(z).length, empty = Object.values(z).filter(v => !v).length;
  return `${n} / ${R.length} zones (${done} nouvelles, ${todo.length - done} restantes, ${empty} sans route, ${fail} échecs)`;
}

const TARGETS = { ...Object.fromEntries(Object.keys(SOURCES).filter(k => SOURCES[k].urls).map(cc => [cc, () => country(cc)])), brands, hist, radars, radarzones };
const wanted = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(TARGETS);
await mkdir(DATA, { recursive: true });
let failed = 0;
for (const t of wanted) {
  try { if (!TARGETS[t]) throw new Error('cible inconnue'); console.log(`${t}: ${await TARGETS[t]()}`); }
  catch (e) { failed++; console.error(`${t}: ÉCHEC — ${e.message} (fichier précédent conservé)`); }
}
process.exit(failed === wanted.length ? 1 : 0);
