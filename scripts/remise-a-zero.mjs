#!/usr/bin/env node
// THE FRESH START — the driver the remise-a-zero workflow runs for ONE Worker.
//
//   node scripts/remise-a-zero.mjs compter   counts, changes nothing; with the
//                                            run's key, also asks every object
//                                            Cloudflare's list marks what it
//                                            holds (read only)
//   node scripts/remise-a-zero.mjs effacer   counts, empties every object of
//                                            every listed book (and the photo
//                                            store, where there is one), counts again
//
// Cloudflare is asked which objects exist (a Worker cannot list its own
// objects): the account's Durable Object namespaces, kept only where both
// the Worker's name and the class match, then every object of each, page by
// page. Each object is restarted, emptied through the Worker's own door, then
// restarted again (so nothing running or held in memory writes back). An object id is never printed: only counts are.
//
// Needs: CLOUDFLARE_API_TOKEN · WORKER_SCRIPT (the Worker's name) · CLASSES
// (JSON, binding → class, e.g. {"FONDS":"FondsDO"}; {} for a Worker with photos only) · BASE (the Worker's
// address) and CLE (the run's door key) for effacer, or for compter when
// PHOTOS=1 (a compter given them also asks the marked objects). Optional: CLOUDFLARE_ACCOUNT_ID (otherwise the token must reach
// exactly one account) · PHOTOS=1 (the Worker holds a photo store) ·
// CF_API_BASE (tests only).

import { appendFileSync } from 'node:fs';

const API = (process.env.CF_API_BASE ?? 'https://api.cloudflare.com/client/v4').replace(/\/$/, '');
const action = process.argv[2];
const PAGE = 1000;
const ESSAIS = 3;

function fin(message) {
  console.log(`::error title=Fresh start stopped::${message}`);
  process.exit(1);
}

function dire(ligne) {
  console.log(ligne);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${ligne}\n`);
}

if (action !== 'compter' && action !== 'effacer') fin('the action must be compter or effacer. Nothing was changed.');
const TOKEN = process.env.CLOUDFLARE_API_TOKEN ?? '';
const SCRIPT = process.env.WORKER_SCRIPT ?? '';
const PHOTOS = process.env.PHOTOS === '1';
let CLASSES;
try {
  CLASSES = JSON.parse(process.env.CLASSES ?? '');
} catch {
  CLASSES = undefined;
}
if (TOKEN === '' || SCRIPT === '' || CLASSES === null || typeof CLASSES !== 'object' || Array.isArray(CLASSES) || (Object.keys(CLASSES).length === 0 && !PHOTOS)) {
  fin('CLOUDFLARE_API_TOKEN, WORKER_SCRIPT and CLASSES must be set. Nothing was changed.');
}
const BASE = (process.env.BASE ?? '').replace(/\/$/, '');
const CLE = process.env.CLE ?? '';
if ((action === 'effacer' || PHOTOS) && (BASE === '' || CLE === '')) fin("the Worker's address and the run's key must be set. Nothing was changed.");

async function cf(chemin) {
  let derniere = '';
  for (let i = 0; i < ESSAIS; i += 1) {
    try {
      const res = await fetch(`${API}${chemin}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
      const corps = await res.json().catch(() => null);
      if (res.ok && corps && corps.success === true) return corps;
      // Only Cloudflare's own error codes, never a message that could repeat a value.
      const codes = Array.isArray(corps?.errors) ? corps.errors.map((e) => e?.code).filter((c) => Number.isInteger(c)).join(',') : '';
      derniere = `HTTP ${res.status}${codes ? ` codes ${codes}` : ''}`;
      if (res.status === 401 || res.status === 403) break;
    } catch {
      derniere = 'no answer';
    }
  }
  fin(`Cloudflare refused a read (${derniere}). Check that the deploy key may read Durable Objects. Nothing more was changed.`);
}

async function compte() {
  const fixe = process.env.CLOUDFLARE_ACCOUNT_ID ?? '';
  if (fixe !== '') return fixe;
  const r = await cf('/accounts?per_page=50');
  if (!Array.isArray(r.result) || r.result.length !== 1) fin('the key reaches more than one Cloudflare account: set CLOUDFLARE_ACCOUNT_ID. Nothing was changed.');
  return r.result[0].id;
}

/** binding → namespace id, for this Worker's classes only. Every class must be found. */
async function espaces(compteId) {
  const tous = [];
  for (let page = 1; page <= 50; page += 1) {
    const r = await cf(`/accounts/${compteId}/workers/durable_objects/namespaces?per_page=100&page=${page}`);
    const lot = Array.isArray(r.result) ? r.result : [];
    tous.push(...lot);
    if (lot.length < 100) break;
  }
  const trouves = {};
  for (const [binding, classe] of Object.entries(CLASSES)) {
    const ns = tous.filter((n) => n?.script === SCRIPT && n?.class === classe);
    if (ns.length !== 1) fin(`the book ${binding} of ${SCRIPT} was found ${ns.length} times on Cloudflare (one expected). Nothing more was changed.`);
    trouves[binding] = ns[0].id;
  }
  return trouves;
}

/** Every object of one namespace: [{ id, hasStoredData }]. */
async function objets(compteId, nsId) {
  const out = [];
  let curseur = '';
  for (let tour = 0; tour < 10_000; tour += 1) {
    const r = await cf(`/accounts/${compteId}/workers/durable_objects/namespaces/${nsId}/objects?limit=${PAGE}${curseur ? `&cursor=${encodeURIComponent(curseur)}` : ''}`);
    const lot = Array.isArray(r.result) ? r.result : [];
    for (const o of lot) {
      if (typeof o?.id === 'string' && /^[0-9a-f]{64}$/.test(o.id)) out.push({ id: o.id, donnees: o.hasStoredData !== false });
    }
    curseur = typeof r.result_info?.cursor === 'string' ? r.result_info.cursor : '';
    if (curseur === '' || lot.length === 0) return out;
  }
  fin('the object list never ended. Nothing more was changed.');
}

async function porte(corps) {
  for (let i = 0; i < ESSAIS; i += 1) {
    try {
      const res = await fetch(`${BASE}/ops/remise-a-zero`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${CLE}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(corps),
      });
      const b = await res.json().catch(() => ({}));
      if (res.status < 500) return { status: res.status, b };
    } catch {
      // no answer: tried again
    }
  }
  return { status: 0, b: {} };
}

/** The door said yes to this run's key once (attendrePorte), but a key just put
 * reaches some Cloudflare places before others: a 401 now is a place not yet
 * told (seen live on Séra, 2026-12-11). Asked again for up to a minute before
 * the answer counts. A 401 changed nothing, so asking again is safe. */
async function porteCle(corps) {
  const limite = Date.now() + Number(process.env.ATTENTE_CLE_MS ?? 60_000);
  for (;;) {
    const r = await porte(corps);
    if (r.status !== 401 || Date.now() >= limite) return r;
    await new Promise((ok) => setTimeout(ok, 2_000));
  }
}

async function photos(vider) {
  let total = 0;
  let curseur;
  for (let tour = 0; tour < 100_000; tour += 1) {
    const { status, b } = await porteCle({ action: vider ? 'vider-photos' : 'compter-photos', ...(curseur ? { curseur } : {}) });
    if (status !== 200 || b.ok !== true || !Number.isInteger(b.nombre)) fin(`the photo store answered ${status} ${typeof b.raison === 'string' ? b.raison : ''}. Re-run to finish: emptying again is safe.`);
    total += b.nombre;
    if (vider ? b.reste !== true : typeof b.curseur !== 'string') return total;
    curseur = vider ? undefined : b.curseur;
  }
  fin('the photo store never ended. Re-run to finish: emptying again is safe.');
}

/** A new key reaches every Cloudflare place in a little while, not at once:
 * the door is asked with an empty body until it stops refusing the key. */
async function attendrePorte() {
  const limite = Date.now() + Number(process.env.ATTENTE_PORTE_MS ?? 90_000);
  for (;;) {
    const { status } = await porte({});
    if (status === 400) return;
    if (Date.now() >= limite) fin(`after 90 s the door still answers ${status} to this run's key. Is the release with the door live? Nothing was changed.`);
    await new Promise((r) => setTimeout(r, 5_000));
  }
}

if (BASE !== '') await attendrePorte();
const compteId = Object.keys(CLASSES).length > 0 ? await compte() : '';
const ns = Object.keys(CLASSES).length > 0 ? await espaces(compteId) : {};

async function etat(quand) {
  const parLivre = {};
  for (const [binding, id] of Object.entries(ns)) {
    const liste = await objets(compteId, id);
    parLivre[binding] = liste;
    dire(`${SCRIPT} · ${binding} ${quand}: ${liste.length} objects, ${liste.filter((o) => o.donnees).length} holding data`);
  }
  if (PHOTOS) dire(`${SCRIPT} · photos ${quand}: ${await photos(false)}`);
  return parLivre;
}

const avant = await etat('before');

/** compter with the run's key: every object the list marks is asked, read only,
 * what it holds now. Seen live on 2026-12-11: the list kept marking emptied
 * objects for hours, so only the object's own answer says it is empty. */
async function lire(parLivre) {
  let pleins = 0;
  let illisibles = 0;
  for (const [binding, liste] of Object.entries(parLivre)) {
    const marques = liste.filter((o) => o.donnees);
    if (marques.length === 0) continue;
    let vides = 0;
    let minuteries = 0;
    let entretien = 0;
    let avecEntrees = 0;
    let entrees = 0;
    let auMoins = false;
    let rates = 0;
    for (const o of marques) {
      const { status, b } = await porteCle({ classe: binding, id: o.id, action: 'lire' });
      if (status !== 200 || b.lu !== true || typeof b.cles !== 'number' || typeof b.entretien !== 'number') {
        rates += 1;
        console.log(`::warning title=One object not read::${binding}: answered ${status} ${typeof b.raison === 'string' ? b.raison : ''}`);
      } else if (b.cles === 0 && b.alarme !== true) vides += 1;
      // A timer with nothing written is not empty: it can wake the object and write.
      else if (b.cles === 0) minuteries += 1;
      else if (b.cles === b.entretien && b.plus !== true) entretien += 1;
      else {
        avecEntrees += 1;
        entrees += b.cles - b.entretien;
        // The object answered only the first names: it holds more than this.
        if (b.plus === true) auMoins = true;
      }
    }
    pleins += avecEntrees + minuteries;
    illisibles += rates;
    dire(
      `${SCRIPT} · ${binding} asked one by one: of ${marques.length} marked, ${vides} hold nothing, ${minuteries > 0 ? `${minuteries} hold only a timer, ` : ''}${entretien} hold only their own housekeeping, ${avecEntrees} hold entries (${auMoins ? 'at least ' : ''}${entrees} in all)${rates > 0 ? `, ${rates} could not be read` : ''}`,
    );
  }
  if (illisibles > 0) fin(`${illisibles} object(s) could not be read, so this count is not complete. Nothing was changed: run compter again.`);
  // Entries are what a count before an erase expects to find; after one, effacer empties them again (safe).
  if (pleins > 0) console.log(`::notice title=Objects still hold entries::${pleins} object(s) the list marks still hold entries or a timer. effacer empties them (emptying again is safe).`);
}

if (action === 'compter') {
  if (CLE !== '' && BASE !== '') await lire(avant);
  process.exit(0);
}

let refus = 0;
/** Every object that answered, through the door, that it was emptied and restarted. */
const confirmes = new Set();
for (const [binding, liste] of Object.entries(avant)) {
  let vides = 0;
  for (const o of liste) {
    // Restarted first, so no job the object is running (a timer waiting on another
    // service) can write after the erase; the erase then takes its timer off.
    const d = await porteCle({ classe: binding, id: o.id, action: 'redemarrer' });
    const e = d.status === 202 && d.b.redemarre === true ? await porteCle({ classe: binding, id: o.id, action: 'effacer' }) : d;
    const r = e.status === 200 && e.b.efface === true ? await porteCle({ classe: binding, id: o.id, action: 'redemarrer' }) : e;
    if (e.status === 200 && e.b.efface === true && r.status === 202 && r.b.redemarre === true) {
      vides += 1;
      confirmes.add(`${binding}:${o.id}`);
    } else {
      refus += 1;
      console.log(`::warning title=One object not emptied::${binding}: answered ${r.status} ${typeof r.b.raison === 'string' ? r.b.raison : ''}`);
    }
  }
  dire(`${SCRIPT} · ${binding}: ${vides} of ${liste.length} objects emptied and restarted`);
}
if (PHOTOS) dire(`${SCRIPT} · photos erased: ${await photos(true)}`);

const apres = await etat('after');
let nouveaux = 0;
let enRetard = 0;
for (const [binding, liste] of Object.entries(apres)) {
  for (const o of liste) {
    if (!o.donnees) continue;
    if (confirmes.has(`${binding}:${o.id}`)) enRetard += 1;
    else if (!avant[binding].some((v) => v.id === o.id)) nouveaux += 1;
  }
}
if (refus > 0 || nouveaux > 0) {
  fin(`${refus} objects refused and ${nouveaux} object(s) appeared while the run went. Run effacer again to finish (emptying again is safe).`);
}
if (enRetard > 0) {
  // Seen live on 2026-12-10: right after an erase, Cloudflare's list still marked
  // every emptied object as holding data. Each object's own answer is the proof;
  // the list is read again later with compter.
  console.log(`::notice title=Cloudflare's list is behind::every object answered that it was emptied; Cloudflare's own list still marks ${enRetard} of them as holding data. Read it again later with compter.`);
  dire(`${SCRIPT}: every object answered that it was emptied; Cloudflare's list still marks ${enRetard} as holding data.`);
} else {
  dire(`${SCRIPT}: empty.`);
}
