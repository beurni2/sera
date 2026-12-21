// The rollback's workflows, read as text and run under bash with stand-ins.
// Runs with `node --test` (no dependency), beside decide.test.mjs.
//
// What it holds:
//   · decide.mjs and its test are the coordinator's bytes, the same in the three repos;
//   · the floors file holds the floors the founder approved, for the services the rollback offers;
//   · every Worker code upload of a deploy workflow is stamped with its release;
//   · the rollback decides before it switches, never forces the keys back unless the
//     founder ticked it, never calls the old one-step rollback, and never prints an answer
//     from Cloudflare as it came;
//   · the rollback reads every version Cloudflare can still deploy, so the release before the
//     live one stays within reach however many versions each release leaves.
//
// The driven runs execute the rollback's own step script under bash, the way the runner
// does, inside a temp local git bench (a small history of its own, so the run does not
// depend on how deep this checkout's history is), with stand-in `pnpm`, `curl` and `sleep`
// first on the PATH. Releases are modelled as the deploy workflows make them: one code
// upload, then one version per key put — seven a release in practice, and at worst one put
// of every key the deploy writes. The stand-in pnpm answers wrangler's reads as the installed
// wrangler does (its list cut where wrangler's own code cuts it), the stand-in curl answers
// Cloudflare's API from a scenario file (the version list paged as the API pages it); both
// record every call, and any call they were not told to expect fails the test. Each stand-in's
// bound is written at its top. Neither opens a socket. The stand-in key must reach
// Cloudflare's calls only, and never the log. Nothing here dispatches a workflow, runs
// wrangler, or calls Cloudflare.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ICI = dirname(fileURLToPath(import.meta.url));
const RACINE = join(ICI, '..', '..');
const lire = (...p) => readFileSync(join(RACINE, ...p), 'utf8');
const sansCommentaire = (l) => l.replace(/(^|\s)#.*$/, '');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

test('decide.mjs and its test are the coordinator\'s bytes', () => {
  assert.equal(sha256(readFileSync(join(ICI, 'decide.mjs'))), 'd02d89f6c90822b26ec97db103aac9f268a2630c2610dc446f18bc3b7bc32758');
  assert.equal(sha256(readFileSync(join(ICI, 'decide.test.mjs'))), 'b374ea35e122f0b6f033dd15604cc8910ffeac26263a16366ab857b77be970a7');
});

// ═══ THE FLOORS ═══

const FLOORS = () => JSON.parse(lire('docs', 'runbooks', 'rollback-floors.json'));
/** The founder's floors (choice 11; raised to custody 45 and logistics 60 on his batch 25 card, by his rule that a
 *  release which starts saving something new raises the floor to the first release that reads it). Raising one is his decision. */
const APPROUVES = {
  'custody-service': { sha: '51ba8273e860f915b9cf16a1c0eb8454c70e09fa', label: 'custody-deploy 45' },
  'logistics-service': { sha: '51ba8273e860f915b9cf16a1c0eb8454c70e09fa', label: 'logistics-deploy 60' },
};

/** The rollback's `service` choices. */
function servicesOfferts() {
  const lignes = lire('.github', 'workflows', 'rollback.yml').split('\n').map(sansCommentaire);
  const at = lignes.findIndex((l) => /^ {6}service:\s*$/.test(l));
  assert.ok(at > 0, 'the rollback has a service input');
  const out = [];
  let dans = false;
  for (const l of lignes.slice(at + 1)) {
    if (/^ {6}\S/.test(l)) break;
    if (/^ {8}options:\s*$/.test(l)) { dans = true; continue; }
    const m = l.match(/^ {10}- (\S+)\s*$/);
    if (dans && m) out.push(m[1]);
  }
  return out;
}

test('the floors file holds the approved floor of every service the rollback offers, and nothing else', () => {
  const f = FLOORS();
  assert.equal(f.version, 1);
  assert.deepEqual(Object.keys(f.services).sort(), servicesOfferts().sort());
  for (const [nom, attendu] of Object.entries(APPROUVES)) {
    const s = f.services[nom];
    assert.equal(s.kind, 'worker', nom);
    assert.deepEqual({ sha: s.floor.sha, label: s.floor.label }, attendu, `${nom}'s floor`);
    assert.ok(typeof s.floor.why === 'string' && s.floor.why.length > 20, `${nom}'s floor says why`);
    assert.ok(lire('services', nom, 'wrangler.toml').includes(`name = "${nom}"`), `${nom} is a Worker of this repo`);
    for (const k of s.known) {
      assert.match(k.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, `${nom} ${k.label}`);
      assert.match(k.sha, /^[0-9a-f]{40}$/, `${nom} ${k.label}`);
      assert.match(k.label, /^\S+-deploy \d+$/, `${nom} ${k.label}`);
    }
    assert.ok(s.known.some((k) => k.sha === s.floor.sha), `${nom}: the floor release is known, so it can be placed`);
  }
});

// ═══ THE STAMP ON EVERY CODE UPLOAD ═══

const UPLOAD = /wrangler(\s+\S+)*\s+deploy\b/;
for (const fichier of ['custody-deploy.yml', 'logistics-deploy.yml']) {
  test(`${fichier}: every Worker code upload carries the release stamp`, () => {
    const nom = fichier.replace(/\.yml$/, '');
    const envois = lire('.github', 'workflows', fichier).split('\n').map(sansCommentaire).filter((l) => UPLOAD.test(l));
    assert.ok(envois.length > 0, 'the deploy uploads the code');
    for (const l of envois) {
      assert.ok(l.includes(`--message "\${{ github.sha }} ${nom} \${{ github.run_number }}"`), `stamped: ${l.trim()}`);
      assert.ok(!/--tag\b/.test(l), `no tag: ${l.trim()}`);
    }
  });
}

// ═══ THE ROLLBACK, READ ═══

const YML = () => lire('.github', 'workflows', 'rollback.yml');

/** The step whose `id:` is given: its lines, and its `run:` script dedented as the runner hands it to bash. */
function etape(id) {
  const lignes = YML().split('\n');
  const etapes = [];
  for (const l of lignes) {
    if (/^ {6}- /.test(l)) etapes.push([l]);
    else if (etapes.length > 0 && (/^ {8}/.test(l) || l.trim() === '')) etapes[etapes.length - 1].push(l);
    else if (etapes.length > 0 && /^\S|^ {0,5}\S/.test(l)) etapes.push(['']);
  }
  const e = etapes.find((s) => s.some((l) => new RegExp(`^ {6}(?:- | {2})id:\\s*${id}\\s*$`).test(l)));
  assert.ok(e !== undefined, `step id ${id}`);
  const i = e.findIndex((l) => /^ {8}run:\s*\|\s*$/.test(l));
  assert.ok(i > 0, `step ${id} has a run block`);
  return { lignes: e, script: e.slice(i + 1).map((l) => l.slice(10)).join('\n') };
}
const BASCULE = 'bascule';

test('the rollback never calls the one-step rollback of the deploy tool', () => {
  const vivant = YML().split('\n').map(sansCommentaire).join('\n');
  assert.doesNotMatch(vivant, /wrangler\s+rollback\b/);
});

test('the rollback asks git about main\'s whole history (decide reads it)', () => {
  assert.match(YML(), /^ {8}with:\s*\n {10}fetch-depth: 0\s*$/m);
});

test('the inputs: a version is given by hand, and the keys go back only on their own tick, off by default', () => {
  const y = YML();
  assert.match(y, /^ {6}keys_go_back:\n {8}description: "Tick only if you accept that the keys go back to what that version had"\n {8}required: false\n {8}type: boolean\n {8}default: false$/m);
  assert.match(y, /^ {6}version:\n {8}description: "[^"]*"\n {8}required: false\n {8}type: string$/m);
  const s = etape(BASCULE);
  assert.ok(s.lignes.some((l) => /^ {10}KEYS_GO_BACK: \$\{\{ inputs\.keys_go_back \}\}\s*$/.test(l)), 'the tick reaches the script through env');
});

test('the switch: decide runs first, and every switch comes after it', () => {
  const { script } = etape(BASCULE);
  const lignes = script.split('\n').map(sansCommentaire);
  const decide = lignes.findIndex((l) => /scripts\/rollback\/decide\.mjs" decide\b/.test(l));
  const posts = lignes.map((l, i) => (/-X POST\b/.test(l) ? i : -1)).filter((i) => i >= 0);
  assert.ok(decide >= 0, 'decide is run');
  assert.ok(posts.length > 0, 'the switch is a POST');
  for (const p of posts) assert.ok(p > decide, `POST at script line ${p + 1} comes after decide (line ${decide + 1})`);
});

test('the keys go back by force only under the founder\'s tick', () => {
  const { script } = etape(BASCULE);
  const lignes = script.split('\n').map(sansCommentaire);
  const forces = lignes.map((l, i) => (/force=true/.test(l) ? i : -1)).filter((i) => i >= 0);
  assert.ok(forces.length > 0, 'the forced switch exists');
  const ind = (l) => l.search(/\S/);
  for (const i of forces) {
    let garde = null;
    for (let j = i - 1; j >= 0; j -= 1) {
      if (/^\s*(if|elif)\b/.test(lignes[j]) && ind(lignes[j]) < ind(lignes[i])) { garde = lignes[j]; break; }
    }
    assert.ok(garde !== null && /"\$KEYS_GO_BACK" = "true"/.test(garde), `force=true at script line ${i + 1} sits under the tick: ${garde}`);
  }
});

test('no answer from Cloudflare is printed as it came: every call writes to a file only node reads', () => {
  const { script } = etape(BASCULE);
  const lignes = script.split('\n').map(sansCommentaire);
  for (const l of lignes) {
    assert.doesNotMatch(l, /(^|[\s|;])(cat|tee|less|head|tail)\s/, `prints a raw answer: ${l.trim()}`);
    if (/\bcurl\b/.test(l)) assert.match(l, /\s-o\s/, `curl writes to a file: ${l.trim()}`);
    if (/wrangler\s+(versions|deployments)\b/.test(l)) assert.match(l, />\s*"/, `wrangler's answer goes to a file: ${l.trim()}`);
  }
});

test('the keys the rollback says each deploy writes are the keys that deploy writes', () => {
  const { script } = etape(BASCULE);
  for (const [service, fichier, demandee] of [['custody-service', 'custody-deploy.yml', 'SHOP_PROGRESS_SECRET'], ['logistics-service', 'logistics-deploy.yml', '']]) {
    const bloc = script.slice(script.indexOf(`  ${service})\n`));
    const ecrites = bloc.match(/WRITES="([^"]*)"/)[1].split(' ');
    assert.equal(bloc.match(/ASKED=(\S*)/)[1], demandee, `${service}: the key written only when asked`);
    const lignes = lire('.github', 'workflows', fichier).split('\n').map(sansCommentaire);
    const posees = lignes.flatMap((l) => [...l.matchAll(/wrangler secret put ([A-Z][A-Z0-9_]*)/g)].map((m) => m[1]));
    const boucles = lignes.flatMap((l) => [...l.matchAll(/for NAME in ([A-Z0-9_ ]+); do/g)].flatMap((m) => m[1].trim().split(/\s+/)));
    assert.ok(boucles.length > 0 && lignes.some((l) => l.includes('wrangler secret put "$NAME"')), `${fichier}: the next keys are put from their loop`);
    assert.deepEqual([...new Set([...posees, ...boucles])].sort(), [...ecrites, ...(demandee === '' ? [] : [demandee])].sort(), fichier);
    if (demandee !== '') {
      const at = lignes.findIndex((l) => l.includes(`wrangler secret put ${demandee}`));
      const debut = lignes.slice(0, at).findLastIndex((l) => /^ {6}- name:/.test(l));
      assert.ok(lignes.slice(debut, at).some((l) => /^ {8}if: inputs\.write_shop_progress_secret\s*$/.test(l)), `${fichier} writes ${demandee} only when asked`);
    }
  }
});

// ═══ THE ROLLBACK, RUN ═══

const CANARI = 'canary-author@example.invalid';
const DEPLOY = { 'custody-service': 'custody-deploy', 'logistics-service': 'logistics-deploy' };
// The bench's floor release (42) is placed the way the real one is: by its id in the floors file's `known` list.
const plancher = (service) => FLOORS().services[service].known.find((k) => k.sha === APPROUVES[service].sha);
const V41 = 'd4d4d4d4-0000-4000-8000-000000000041';
const V42 = plancher('custody-service').id;
const V42_DERNIERE = 'a1a1a1a1-0000-4000-8000-000000000042';
const V43 = 'b2b2b2b2-0000-4000-8000-000000000043';
const V43_DERNIERE = 'c3c3c3c3-0000-4000-8000-000000000043';

/** The keys a deploy writes on every run, as the rollback names them (the test above holds them to the deploy files). */
function ecrites(service) {
  const { script } = etape(BASCULE);
  return script.slice(script.indexOf(`  ${service})\n`)).match(/WRITES="([^"]*)"/)[1].split(' ');
}

/** A release sets about six keys in practice: its code upload, then six key puts. */
const PAR_RELEASE = 7;
const quand = (numero, k) => new Date(Date.UTC(2026, 11, 1) + numero * 3_600_000 + k * 60_000).toISOString();
/** Version k of release n: the five the tests name, the others made up (hex, as Cloudflare's are). */
function idDe(service, numero, k, parRelease) {
  const derniere = k === parRelease - 1;
  if (numero === 41 && k === 0) return V41;
  if (numero === 42 && k === 0) return plancher(service).id;
  if (numero === 42 && derniere) return V42_DERNIERE;
  if (numero === 43 && k === 0) return V43;
  if (numero === 43 && derniere) return V43_DERNIERE;
  return `${k.toString(16).padStart(8, '0')}-0000-4000-8000-${String(numero).padStart(12, '0')}`;
}
const derniere = (service, numero, parRelease = PAR_RELEASE) => idDe(service, numero, parRelease - 1, parRelease);

/**
 * Cloudflare's versions of a service as its deploy workflows make them (every one carries the canary): a release
 * is its code upload — stamped « <sha> <workflow> <run> », or unstamped for the floor release, which the floors
 * file knows by id — then one version per key put, each a copy of that code (the same etag), a minute apart.
 * Releases 41 (below the floor), 42 (the floor, the one before the live one) and 43 (main's tip, live); `depuis`
 * reaches further back. The etag is the view's, never the list's: the stand-ins give it only in a view.
 */
function versions({ service = 'custody-service', parRelease = PAR_RELEASE, depuis = 41 } = {}) {
  const { shas } = bancGit();
  const out = [];
  for (let n = depuis; n <= 43; n += 1) {
    for (let k = 0; k < parRelease; k += 1) {
      const message = k === 0 && n !== 42 ? `${shas[n]} ${DEPLOY[service]} ${n}` : undefined;
      out.push({
        id: idDe(service, n, k, parRelease),
        number: out.length + 1,
        metadata: { created_on: quand(n, k), author_email: CANARI, source: k === 0 ? 'wrangler' : 'secret' },
        annotations: { 'workers/triggered_by': k === 0 ? 'upload' : 'secret', ...(message === undefined ? {} : { 'workers/message': message }) },
        etag: `e${n}`,
      });
    }
  }
  return out;
}
/** The key names each version holds (a view lists them among its bindings; the list does not). The run reads
 *  them only from the version it goes back to and the live one, so the other versions hold none here. */
const CLES = {
  [V41]: ['SERA_PRODUCE_SECRET'],
  [V42]: ['SERA_PRODUCE_SECRET', 'SHOP_PROGRESS_SECRET'],
  [V42_DERNIERE]: ['SERA_PRODUCE_SECRET', 'SHOP_PROGRESS_SECRET', 'RESTAURATION_CLE', 'CLE_POSEE_A_LA_MAIN'],
  [V43]: ['SERA_PRODUCE_SECRET', 'SHOP_PROGRESS_SECRET', 'CLE_POSEE_A_LA_MAIN'],
  [V43_DERNIERE]: ['SERA_PRODUCE_SECRET', 'SHOP_PROGRESS_SECRET', 'SERA_COURSE_LIVREE_SECRET', 'CLE_POSEE_A_LA_MAIN'],
};
function deploiements(split) {
  return [
    { id: 'dep-1', created_on: '2026-12-07T10:01:00.000Z', author_email: CANARI, versions: [{ version_id: V42_DERNIERE, percentage: 100 }] },
    { id: 'dep-2', created_on: '2026-12-08T10:01:00.000Z', author_email: CANARI, versions: split ? [{ version_id: V43_DERNIERE, percentage: 50 }, { version_id: V42_DERNIERE, percentage: 50 }] : [{ version_id: V43_DERNIERE, percentage: 100 }] },
  ];
}

/** The installed wrangler, the version the services pin: its own code says how it answers `versions list`. */
const WRANGLER = join(RACINE, 'services', 'custody-service', 'node_modules', 'wrangler');
let cli;
const codeDeWrangler = () => (cli ??= readFileSync(join(WRANGLER, 'wrangler-dist', 'cli.js'), 'utf8'));
/** How many versions wrangler's list keeps (its VERSION_LIST_LIMIT). */
function limiteDeWrangler() {
  const m = /\n\s*VERSION_LIST_LIMIT = (\d+);\n/.exec(codeDeWrangler());
  assert.ok(m !== null, 'the installed wrangler names its list limit');
  return Number(m[1]);
}

/**
 * THE STAND-INS, AND THEIR BOUNDS. None of them opens a socket; each records every call, and a call it was not
 * told to expect fails the test.
 *
 * `pnpm` stands in for `pnpm exec wrangler` (4.130.0, the pin) on its four reads, answered from the bench's files
 * as that wrangler answers them: `versions list --json` keeps only the newest VERSION_LIST_LIMIT deployable
 * versions, oldest first, with no etag — the limit READ from the installed wrangler's code, and that code's sort
 * and cut certified by a test below, so the cut cannot drift from the tool; `versions view <id> --json` gives the
 * version's script etag and its key names among its bindings, never a value; `deployments list --json` gives the
 * case's deployments. It cannot prove wrangler's failures, the banner it may print around its JSON, or how
 * Cloudflare answers wrangler.
 *
 * `curl` reads its own arguments as curl does (-o, -w, -X, -H, --data-binary @file, the address), answers from
 * the scenario by method and path (the last answer again once a list is used up; `texte` is written as it is, for
 * an unreadable answer), writes the answer to -o, prints the code for -w, and records whether the key went out,
 * never the key. A `page` answer is Cloudflare's version list in the shape the SDK inside that wrangler reads
 * (certified below): `{ success, errors, messages, result: { items }, result_info }`, paged by `page` and
 * `per_page`, only when `deployable=true` is asked, newest first as the SDK documents — or oldest first
 * (`ordre: 'ancien'`), or the whole list on every page (`pagination: 'ignoree'`), or pages of new versions that
 * never end (`pagination: 'sansFin'`). It cannot prove Cloudflare's real page-size limit (any `per_page` is
 * honoured), whether `deployable=true` honours `page` and `per_page` at all (not known here: both are modelled,
 * and the rollback must reach the same list under each), the real order, the real timing, or a version
 * Cloudflare holds but cannot deploy (none is modelled).
 *
 * `sleep` returns at once.
 */
function banc(scenario, { service = 'custody-service', liste } = {}) {
  const tmp = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'rollback-doublure-'));
  const bin = join(tmp, 'bin');
  mkdirSync(bin);
  writeFileSync(join(tmp, 'versions.json'), JSON.stringify(liste ?? versions({ service })));
  writeFileSync(join(tmp, 'deployments.json'), JSON.stringify(deploiements(scenario.split === true)));
  writeFileSync(join(tmp, 'cles.json'), JSON.stringify(CLES));
  writeFileSync(join(tmp, 'scenario.json'), JSON.stringify(scenario));
  writeFileSync(join(tmp, 'appels'), '');
  writeFileSync(join(bin, 'pnpm'), [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    'const a = process.argv.slice(2);',
    `const dir = ${JSON.stringify(tmp)};`,
    `const LIMITE = ${limiteDeWrangler()};`,
    "fs.appendFileSync(dir + '/appels', JSON.stringify({ outil: 'pnpm', args: a }) + '\\n');",
    "const dit = (o) => { process.stdout.write(JSON.stringify(o, null, 2) + '\\n'); process.exit(0); };",
    "const versions = JSON.parse(fs.readFileSync(dir + '/versions.json', 'utf8'));",
    'const listee = ({ etag, ...v }) => v;',
    "if (a.join(' ') === 'exec wrangler versions list --json') dit([...versions].sort((x, y) => x.metadata.created_on.localeCompare(y.metadata.created_on)).slice(-LIMITE).map(listee));",
    "if (a.join(' ') === 'exec wrangler deployments list --json') dit(JSON.parse(fs.readFileSync(dir + '/deployments.json', 'utf8')));",
    "if (a.length === 6 && a.slice(0, 4).join(' ') === 'exec wrangler versions view' && a[5] === '--json') {",
    '  const v = versions.find((x) => x.id === a[4]);',
    "  const cles = JSON.parse(fs.readFileSync(dir + '/cles.json', 'utf8'))[a[4]] ?? [];",
    "  const bindings = [{ type: 'plain_text', name: 'SERA_CANON', text: '3.37.0' }, { type: 'durable_object_namespace', name: 'CUSTODY', class_name: 'CustodyDO' }, ...cles.map((name) => ({ type: 'secret_text', name }))];",
    "  if (v !== undefined) dit({ id: v.id, metadata: v.metadata, annotations: v.annotations, resources: { script: { etag: v.etag, handlers: ['fetch'] }, bindings } });",
    '}',
    "fs.appendFileSync(dir + '/appels', JSON.stringify({ outil: 'pnpm', args: a, inattendu: true }) + '\\n');",
    'process.exit(1);',
    '',
  ].join('\n'));
  writeFileSync(join(bin, 'curl'), [
    '#!/usr/bin/env node',
    "const fs = require('fs');",
    'const a = process.argv.slice(2);',
    `const dir = ${JSON.stringify(tmp)};`,
    "const apres = (f) => { const i = a.indexOf(f); return i < 0 ? undefined : a[i + 1]; };",
    "const url = a.find((x) => /^https?:\\/\\//.test(x));",
    "const methode = apres('-X') ?? (a.includes('--data-binary') ? 'POST' : 'GET');",
    "const donnees = apres('--data-binary');",
    "const corps = donnees === undefined ? null : JSON.parse(fs.readFileSync(donnees.replace(/^@/, ''), 'utf8'));",
    // Only whether the key went out is recorded, never the key.
    "const entetes = a.flatMap((x, i) => (a[i - 1] === '-H' ? [x.startsWith('@') ? fs.readFileSync(x.slice(1), 'utf8') : x] : []));",
    "const avecCle = entetes.some((h) => h.includes('Authorization: Bearer ' + process.env.CLOUDFLARE_API_TOKEN));",
    "const sc = JSON.parse(fs.readFileSync(dir + '/scenario.json', 'utf8'));",
    'const u = new URL(url);',
    "const cle = `${methode} ${u.pathname}`;",
    "const n = dir + '/n.json';",
    "const etat = fs.existsSync(n) ? JSON.parse(fs.readFileSync(n, 'utf8')) : {};",
    'const k = etat[cle] ?? 0; etat[cle] = k + 1; fs.writeFileSync(n, JSON.stringify(etat));',
    'const attendue = sc.routes[cle];',
    "const liste = attendue ?? [{ code: 404, corps: { canary: '" + CANARI + "' } }];",
    'const choisie = liste[Math.min(k, liste.length - 1)];',
    // The version list is read only as Cloudflare pages it: deployable versions, a page and its size.
    'const q = u.searchParams;',
    "const horsContrat = choisie === 'page' && !(q.get('deployable') === 'true' && /^[1-9][0-9]*$/.test(q.get('page') ?? '') && /^[1-9][0-9]*$/.test(q.get('per_page') ?? ''));",
    "fs.appendFileSync(dir + '/appels', JSON.stringify({ outil: 'curl', methode, url, corps, avecCle, ...(attendue === undefined || horsContrat ? { inattendu: true } : {}) }) + '\\n');",
    'const page = () => {',
    "  const no = Number(q.get('page'));",
    "  const par = Number(q.get('per_page'));",
    "  const toutes = JSON.parse(fs.readFileSync(dir + '/versions.json', 'utf8')).map(({ etag, ...v }) => v)",
    "    .sort((x, y) => (sc.ordre === 'ancien' ? 1 : -1) * x.metadata.created_on.localeCompare(y.metadata.created_on));",
    "  const items = sc.pagination === 'sansFin'",
    "    ? Array.from({ length: par }, (_, i) => ({ id: no.toString(16).padStart(8, '0') + '-ffff-4000-8000-' + String(i).padStart(12, '0'), number: 0, metadata: { created_on: new Date(Date.UTC(2027, 0, 1) + no * 60000 + i).toISOString(), author_email: '" + CANARI + "', source: 'wrangler' }, annotations: { 'workers/triggered_by': 'upload' } }))",
    "    : sc.pagination === 'ignoree' ? toutes : toutes.slice((no - 1) * par, no * par);",
    "  return { code: 200, corps: { success: true, errors: [], messages: [], result: { items }, result_info: { page: no, per_page: par, count: items.length, total_count: sc.pagination === 'sansFin' ? null : toutes.length } } };",
    '};',
    "const r = choisie !== 'page' ? choisie : horsContrat ? { code: 400, corps: { success: false, errors: [{ code: 10001, message: 'no page asked — " + CANARI + "' }], result: null } } : page();",
    'const texte = r.texte ?? JSON.stringify(r.corps);',
    "const sortie = apres('-o');",
    'if (sortie !== undefined) fs.writeFileSync(sortie, texte);',
    'else process.stdout.write(texte);',
    "if ((apres('-w') ?? '').includes('http_code')) process.stdout.write(String(r.code));",
    '',
  ].join('\n'));
  writeFileSync(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
  for (const f of ['pnpm', 'curl', 'sleep']) chmodSync(join(bin, f), 0o755);
  return { tmp, bin };
}

const API = '/client/v4';
const COMPTE = { code: 200, corps: { success: true, errors: [], result: [{ id: 'acc-1', name: CANARI }] } };
const BASCULE_OK = { code: 200, corps: { success: true, errors: [], result: { id: 'dep-3', author_email: CANARI } } };
const CLES_CHANGEES = { code: 400, corps: { success: false, errors: [{ code: 10220, message: `keys changed since that version — ${CANARI}` }], result: null } };
const AUTRE_ERREUR = { code: 400, corps: { success: false, errors: [{ code: 10021, message: `something else — ${CANARI}` }], result: null } };
const LISTE = (service = 'custody-service') => `GET ${API}/accounts/acc-1/workers/scripts/${service}/versions`;
const routes = (bascule, comptes = COMPTE, service = 'custody-service') => ({
  [`GET ${API}/accounts`]: [comptes],
  [LISTE(service)]: ['page'],
  [`POST ${API}/accounts/acc-1/workers/scripts/${service}/deployments`]: bascule,
  'GET /health': [{ code: 200, corps: { release: bancGit().tete, canon: '3.37.0', author_email: CANARI } }],
});

/**
 * The temp local git bench, made once. decide asks git whether a release reached main and sits at or
 * above the floor, and the board's checkout holds only its newest commit, so the bench has a history of
 * its own: releases 24 to 41, then release 42 (the floor), then main's tip (release 43). The floors file
 * is this checkout's, with the floor's commit replaced by the bench's release 42; decide.mjs is copied as
 * it stands. The two service folders are the ones the step moves into.
 */
let depot;
function bancGit() {
  if (depot !== undefined) return depot;
  const d = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'rollback-depot-'));
  const racine = join(d, 'depot');
  mkdirSync(racine);
  const git = (...a) => execFileSync('git', ['-c', 'user.name=banc', '-c', 'user.email=banc@example.invalid', '-c', 'commit.gpgsign=false', ...a], {
    cwd: racine, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: d, GIT_CONFIG_NOSYSTEM: '1' },
  }).trim();
  git('init', '--quiet', '--initial-branch=main');
  const publie = (n) => { git('commit', '--quiet', '--allow-empty', '-m', `release ${n}`); return git('rev-parse', 'HEAD'); };
  const shas = {};
  for (let n = 24; n <= 43; n += 1) shas[n] = publie(n);
  for (const f of ['services/custody-service', 'services/logistics-service', 'scripts/rollback', 'docs/runbooks']) mkdirSync(join(racine, f), { recursive: true });
  copyFileSync(join(RACINE, 'scripts/rollback/decide.mjs'), join(racine, 'scripts/rollback/decide.mjs'));
  writeFileSync(join(racine, 'docs/runbooks/rollback-floors.json'), lire('docs', 'runbooks', 'rollback-floors.json').replaceAll(APPROUVES['custody-service'].sha, shas[42]));
  depot = { d, racine, shas, s41: shas[41], s42: shas[42], tete: shas[43] };
  return depot;
}
after(() => {
  if (depot !== undefined) rmSync(depot.d, { recursive: true, force: true });
});
const CLE = 'stand-in-token-not-a-secret';
const CLOUDFLARE = 'https://api.cloudflare.com/';

function courir({ rollback, version = '', keys = false, scenario, service = 'custody-service', liste }) {
  const { tmp, bin } = banc(scenario, { service, liste });
  try {
    const corps = join(tmp, 'bascule.sh');
    writeFileSync(corps, etape(BASCULE).script);
    const r = spawnSync('bash', ['-e', corps], {
      cwd: bancGit().racine,
      encoding: 'utf8',
      // A read that never stops must fail the test, not hang it.
      timeout: 60_000,
      env: {
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        HOME: tmp,
        TMPDIR: tmp,
        RUNNER_TEMP: tmp,
        CLOUDFLARE_API_TOKEN: CLE,
        SERVICE: service,
        DO_ROLLBACK: rollback ? 'true' : 'false',
        VERSION: version,
        KEYS_GO_BACK: keys ? 'true' : 'false',
        MAIN_SHA: bancGit().tete,
        GITHUB_RUN_ID: '777',
        BASE_0: 'https://custody.test',
        BASE_1: 'https://logistics.test',
      },
    });
    const appels = readFileSync(join(tmp, 'appels'), 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l));
    const sortie = `${r.stdout}${r.stderr}`;
    assert.deepEqual(appels.filter((c) => c.inattendu === true), [], `a call the stand-ins were not told to expect:\n${sortie}`);
    const curls = appels.filter((c) => c.outil === 'curl');
    assert.deepEqual(curls.filter((c) => c.url.startsWith(CLOUDFLARE) && !c.avecCle).map((c) => c.url), [], 'every Cloudflare call carries the key');
    assert.deepEqual(curls.filter((c) => !c.url.startsWith(CLOUDFLARE) && c.avecCle).map((c) => c.url), [], 'the key goes to Cloudflare only');
    assert.ok(!sortie.includes(CLE), 'the key never reaches the log');
    return { code: r.status, sortie, appels, bascules: curls.filter((c) => c.methode === 'POST') };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
const propre = (r) => assert.ok(!r.sortie.includes('canary-author'), `a raw answer reached the log:\n${r.sortie}`);
/** What a run asked of Cloudflare's API, in order: only reads, unless it switched. */
const lectures = (r) => r.appels.filter((c) => c.outil === 'curl' && c.url.startsWith(CLOUDFLARE)).map((c) => `${c.methode} ${new URL(c.url).pathname}`);
/** Its reads of the version list, in order: what each asked. */
const pagesLues = (r) => r.appels.filter((c) => c.outil === 'curl' && /\/versions$/.test(new URL(c.url).pathname)).map((c) => Object.fromEntries(new URL(c.url).searchParams));
/** The releases it listed, newest first: « name @ last version », then its marks. */
const listees = (r) => r.sortie.split('\n').flatMap((l) => {
  const m = /^(.+) · [0-9a-f]{7} · last version (\S+) · \S+((?: · LIVE)?(?: · below the floor)?)$/.exec(l);
  return m === null ? [] : [`${m[1]} @ ${m[2]}${m[3]}`];
});
const entete = (service, vues, lues) => `---- the releases of ${service} this run can reach, newest first (from the newest ${vues} of all ${lues} versions Cloudflare can still deploy) ----`;

test('the stand-ins answer as the installed wrangler and Cloudflare\'s paged version list do', () => {
  const code = codeDeWrangler();
  const pin = JSON.parse(lire('services', 'custody-service', 'package.json')).devDependencies.wrangler;
  assert.equal(JSON.parse(readFileSync(join(WRANGLER, 'package.json'), 'utf8')).version, pin, 'the installed wrangler is the pinned one');
  // wrangler's list: the deployable versions in one request, sorted oldest first, the newest VERSION_LIST_LIMIT kept.
  assert.match(code, /const \{ items: \w+ \} = await fetchResult\(\s*\w+,\s*`\/accounts\/\$\{accountId\}\/workers\/scripts\/\$\{workerName\}\/versions\?deployable=true`\s*\)/, 'wrangler asks for the deployable versions and reads result.items');
  assert.match(code, /\(await fetchDeployableVersions\d*\([^)]*\)\)\.sort\(\s*\((\w+), (\w+)\) => \1\.metadata\.created_on\.localeCompare\(\2\.metadata\.created_on\)\s*\)\.slice\(-VERSION_LIST_LIMIT\)/, 'wrangler sorts them oldest first and keeps the newest VERSION_LIST_LIMIT');
  // Cloudflare's version list, as the SDK inside it reads it: paged by page and per_page, the versions under result.items.
  assert.match(code, /getAPIList\(`\/accounts\/\$\{account_id\}\/workers\/scripts\/\$\{scriptName\}\/versions`, VersionListResponsesV4PagePagination,/, 'the SDK lists versions with its page pagination');
  assert.match(code, /VersionListResponsesV4PagePagination = class extends V4PagePagination \{/);
  const pagination = code.slice(code.indexOf('V4PagePagination = class extends AbstractPage'), code.indexOf('V4PagePaginationArray = class extends AbstractPage'));
  assert.match(pagination, /getPaginatedItems\(\) \{\s*return this\.result\?\.items \?\? \[\];/, 'a page holds its versions under result.items');
  assert.match(pagination, /const currentPage = query\?\.page \?\? 1;\s*return \{ params: \{ page: currentPage \+ 1 \} \};/, 'the next page is asked by page + 1');

  const limite = limiteDeWrangler();
  const liste = versions();
  assert.ok(liste.length > limite, 'the bench holds more versions than wrangler lists');
  const ancienne = [...liste].sort((a, b) => a.metadata.created_on.localeCompare(b.metadata.created_on));
  const recente = [...ancienne].reverse();
  const ids = (l) => l.map((v) => v.id);
  for (const [scenario, attendu] of [[{}, (no, par) => recente.slice((no - 1) * par, no * par)], [{ ordre: 'ancien' }, (no, par) => ancienne.slice((no - 1) * par, no * par)], [{ pagination: 'ignoree' }, () => recente]]) {
    const { tmp, bin } = banc({ ...scenario, routes: routes([BASCULE_OK]) }, { liste });
    try {
      const l = spawnSync(join(bin, 'pnpm'), ['exec', 'wrangler', 'versions', 'list', '--json'], { encoding: 'utf8' });
      assert.equal(l.status, 0, l.stderr);
      assert.deepEqual(ids(JSON.parse(l.stdout)), ids(ancienne.slice(-limite)), `pnpm: wrangler's newest ${limite}, oldest first`);
      assert.ok(JSON.parse(l.stdout).every((v) => !('etag' in v)), 'a list carries no etag');
      const page = (no, par) => {
        const f = join(tmp, `page-${no}`);
        const c = spawnSync(join(bin, 'curl'), ['-sS', '-o', f, '-w', '%{http_code}', `https://api.cloudflare.com${LISTE().slice(4)}?deployable=true&page=${no}&per_page=${par}`], { encoding: 'utf8' });
        return { code: c.stdout, corps: JSON.parse(readFileSync(f, 'utf8')) };
      };
      for (const no of [1, 2, 3, 4]) {
        const p = page(no, 8);
        assert.equal(p.code, '200');
        assert.equal(p.corps.success, true);
        assert.deepEqual(ids(p.corps.result.items), ids(attendu(no, 8)), `curl ${JSON.stringify(scenario)}: page ${no}`);
        assert.deepEqual(p.corps.result_info, { page: no, per_page: 8, count: attendu(no, 8).length, total_count: liste.length });
        assert.ok(p.corps.result.items.every((v) => !('etag' in v)), 'a list carries no etag');
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
});

test('run: unticked, it lists the releases with the floor and the live one, and changes nothing', () => {
  const r = courir({ rollback: false, scenario: { routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 0, r.sortie);
  assert.ok(r.sortie.includes(APPROUVES['custody-service'].label), 'the floor release is listed by its name');
  assert.match(r.sortie, /custody-deploy 43/);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: three releases of seven versions — the list reaches the release before the live one at its last version, and says how many versions it read', () => {
  const r = courir({ rollback: false, scenario: { routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 0, r.sortie);
  assert.deepEqual(listees(r), [
    `custody-deploy 43 @ ${V43_DERNIERE} · LIVE`,
    `${APPROUVES['custody-service'].label} @ ${V42_DERNIERE}`,
    `custody-deploy 41 @ ${derniere('custody-service', 41)} · below the floor`,
  ], r.sortie);
  assert.ok(r.sortie.split('\n').includes(entete('custody-service', 21, 21)), r.sortie);
  propre(r);
});

test('run: unticked, one account — it finds the account the key reaches first, says only « account found: yes », never its id', () => {
  const r = courir({ rollback: false, scenario: { routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 0, r.sortie);
  assert.deepEqual(lectures(r), [`GET ${API}/accounts`, LISTE()]);
  assert.ok(r.sortie.split('\n').includes('account found: yes'), r.sortie);
  assert.ok(!r.sortie.includes('acc-1'), `the account id reached the log:\n${r.sortie}`);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: unticked, no account — refused, red, nothing changed', () => {
  const aucun = { code: 200, corps: { success: true, errors: [], result: [] } };
  const r = courir({ rollback: false, scenario: { routes: routes([BASCULE_OK], aucun) } });
  assert.equal(r.code, 1, r.sortie);
  assert.deepEqual(lectures(r), [`GET ${API}/accounts`]);
  assert.ok(r.sortie.includes('::error::the account could not be read (HTTP 200). Nothing was changed.'), r.sortie);
  assert.ok(!r.sortie.includes('account found: yes'), r.sortie);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: unticked, two accounts — refused, red, nothing changed, neither id said', () => {
  const deux = { code: 200, corps: { success: true, errors: [], result: [{ id: 'acc-1', name: CANARI }, { id: 'acc-2', name: CANARI }] } };
  const r = courir({ rollback: false, scenario: { routes: routes([BASCULE_OK], deux) } });
  assert.equal(r.code, 1, r.sortie);
  assert.deepEqual(lectures(r), [`GET ${API}/accounts`]);
  assert.ok(r.sortie.includes('this key reaches more than one account. Nothing was changed.'), r.sortie);
  assert.ok(!r.sortie.includes('account found: yes'), r.sortie);
  assert.ok(!r.sortie.includes('acc-1') && !r.sortie.includes('acc-2'), r.sortie);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: ticked with no version, refused in decide\'s words, nothing switched', () => {
  const r = courir({ rollback: true, scenario: { routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 1, r.sortie);
  assert.ok(r.sortie.includes('Give the version to go back to'), r.sortie);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: a release below the floor is refused, nothing switched', () => {
  const r = courir({ rollback: true, version: V41, scenario: { routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 1, r.sortie);
  assert.ok(r.sortie.includes('below this service\'s floor'), r.sortie);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: a split deployment live is refused, nothing switched', () => {
  const r = courir({ rollback: true, version: V42_DERNIERE, scenario: { split: true, routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 1, r.sortie);
  assert.ok(r.sortie.includes('a split deployment is live: finish it first'), r.sortie);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: a key that reaches more than one account is refused, nothing switched', () => {
  const deux = { code: 200, corps: { success: true, errors: [], result: [{ id: 'acc-1', name: CANARI }, { id: 'acc-2', name: CANARI }] } };
  const r = courir({ rollback: true, version: V42_DERNIERE, scenario: { routes: routes([BASCULE_OK], deux) } });
  assert.equal(r.code, 1, r.sortie);
  assert.ok(r.sortie.includes('this key reaches more than one account'), r.sortie);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: the last version of release 42 — one switch, without force, all traffic on it, named for this run; then /health', () => {
  const r = courir({ rollback: true, version: V42_DERNIERE, scenario: { routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 0, r.sortie);
  assert.equal(r.bascules.length, 1, r.sortie);
  assert.doesNotMatch(r.bascules[0].url, /force/);
  assert.deepEqual(r.bascules[0].corps, {
    strategy: 'percentage',
    versions: [{ version_id: V42_DERNIERE, percentage: 100 }],
    annotations: { 'workers/message': 'rollback from GitHub run 777' },
  });
  assert.deepEqual(lectures(r), [`GET ${API}/accounts`, LISTE(), `POST ${API}/accounts/acc-1/workers/scripts/custody-service/deployments`], 'the account is found once, first, and the same account takes the switch');
  assert.ok(r.appels.some((c) => c.outil === 'curl' && c.methode === 'GET' && c.url === 'https://custody.test/health'), 'reads /health after');
  assert.doesNotMatch(r.sortie, /went back with the version|is not on that version/, 'no key advice when no key went back');
  propre(r);
});

test('run: every version of the release before the live one but its last is refused, naming its last; nothing switched', () => {
  const liste = versions();
  const de42 = liste.filter((v) => v.etag === 'e42').map((v) => v.id);
  assert.equal(de42.length, PAR_RELEASE);
  assert.equal(de42.at(-1), V42_DERNIERE);
  for (const id of de42.slice(0, -1)) {
    const r = courir({ rollback: true, version: id, liste, scenario: { routes: routes([BASCULE_OK]) } });
    assert.equal(r.code, 1, r.sortie);
    assert.ok(r.sortie.includes(`::error title=Rollback refused::Use the last version of that release, so its keys come back as the release left them: ${V42_DERNIERE} Nothing was changed.`), `${id}:\n${r.sortie}`);
    assert.deepEqual(r.bascules, []);
    propre(r);
  }
});

for (const service of ['custody-service', 'logistics-service']) {
  const par = 1 + ecrites(service).length;
  test(`run: ${service} at worst, ${par} versions a release (its upload, then a put of every key its deploy writes) — the release before the live one is listed, its last version taken, every earlier one refused`, () => {
    const liste = versions({ service, parRelease: par });
    const scenario = { routes: routes([BASCULE_OK], COMPTE, service) };
    const l = courir({ rollback: false, service, liste, scenario });
    assert.equal(l.code, 0, l.sortie);
    assert.deepEqual(listees(l).slice(0, 2), [`${DEPLOY[service]} 43 @ ${V43_DERNIERE} · LIVE`, `${plancher(service).label} @ ${V42_DERNIERE}`], l.sortie);
    propre(l);
    const ok = courir({ rollback: true, version: V42_DERNIERE, service, liste, scenario });
    assert.equal(ok.code, 0, ok.sortie);
    assert.deepEqual(ok.bascules.map((b) => [new URL(b.url).pathname, b.corps.versions]), [[`${API}/accounts/acc-1/workers/scripts/${service}/deployments`, [{ version_id: V42_DERNIERE, percentage: 100 }]]]);
    propre(ok);
    const avant = liste.filter((v) => v.etag === 'e42' && v.id !== V42_DERNIERE);
    assert.equal(avant.length, par - 1);
    for (const v of avant) {
      const r = courir({ rollback: true, version: v.id, service, liste, scenario });
      assert.equal(r.code, 1, r.sortie);
      assert.ok(r.sortie.includes(`left them: ${V42_DERNIERE} Nothing was changed.`), `${v.id}:\n${r.sortie}`);
      assert.deepEqual(r.bascules, []);
      propre(r);
    }
  });
}

/** Twenty releases of seven versions: more than one page, and more than the 30 newest the run looks at. */
const LONGUE = () => versions({ depuis: 24 });
const LISTEE_LONGUE = [
  `custody-deploy 43 @ ${V43_DERNIERE} · LIVE`,
  `${APPROUVES['custody-service'].label} @ ${V42_DERNIERE}`,
  `custody-deploy 41 @ ${derniere('custody-service', 41)} · below the floor`,
  `custody-deploy 40 @ ${derniere('custody-service', 40)} · below the floor`,
];

test('run: 140 versions in pages, newest first — every page is read until one comes back short, and the newest releases are listed', () => {
  const liste = LONGUE();
  assert.equal(liste.length, 140);
  const r = courir({ rollback: false, liste, scenario: { routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 0, r.sortie);
  const pages = pagesLues(r);
  const par = Number(pages[0]?.per_page);
  assert.ok(Number.isSafeInteger(par) && par > 0 && par < liste.length, `a page smaller than the bench's ${liste.length} versions: ${JSON.stringify(pages[0])}`);
  assert.deepEqual(pages, Array.from({ length: Math.floor(liste.length / par) + 1 }, (_, i) => ({ deployable: 'true', page: String(i + 1), per_page: String(par) })), r.sortie);
  assert.equal(lectures(r)[0], `GET ${API}/accounts`, 'the account is found first');
  assert.ok(r.sortie.split('\n').includes(entete('custody-service', 30, 140)), r.sortie);
  assert.deepEqual(listees(r), LISTEE_LONGUE, r.sortie);
  propre(r);
});

test('run: the same versions paged oldest first — the same releases (the order Cloudflare answers in is not trusted)', () => {
  const r = courir({ rollback: false, liste: LONGUE(), scenario: { ordre: 'ancien', routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 0, r.sortie);
  assert.ok(r.sortie.split('\n').includes(entete('custody-service', 30, 140)), r.sortie);
  assert.deepEqual(listees(r), LISTEE_LONGUE, r.sortie);
  propre(r);
});

test('run: the same versions whole on every page (paging not honoured) — the second page brings nothing new, the reads stop, the same releases', () => {
  const liste = LONGUE();
  const r = courir({ rollback: false, liste, scenario: { pagination: 'ignoree', routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 0, r.sortie);
  const pages = pagesLues(r);
  assert.ok(Number(pages[0]?.per_page) < liste.length, 'a page smaller than the whole list, so a second page is asked');
  assert.deepEqual(pages.map((p) => p.page), ['1', '2'], r.sortie);
  assert.ok(r.sortie.split('\n').includes(entete('custody-service', 30, 140)), r.sortie);
  assert.deepEqual(listees(r), LISTEE_LONGUE, r.sortie);
  propre(r);
});

test('run: pages of new versions that never end — the reads stop at their cap, red, nothing changed', () => {
  const r = courir({ rollback: true, version: V42_DERNIERE, scenario: { pagination: 'sansFin', routes: routes([BASCULE_OK]) } });
  assert.equal(r.code, 1, r.sortie);
  assert.ok(pagesLues(r).length > 1, r.sortie);
  assert.match(r.sortie, /::error::the versions of custody-service could not be read\b[^\n]*Nothing was changed\./, r.sortie);
  assert.deepEqual(r.bascules, []);
  propre(r);
});

test('run: a page of the version list answered badly — red in plain words, nothing changed, nothing of the answer in the log', () => {
  const mauvaises = {
    'an error code': [{ code: 500, corps: { success: false, errors: [{ code: 10013, message: CANARI }], result: null } }],
    'a refusal under 200': [{ code: 200, corps: { success: false, errors: [{ code: 10000, message: CANARI }], result: null } }],
    'an answer that is not JSON': [{ code: 200, texte: `<html>${CANARI}</html>` }],
    'no list of versions': [{ code: 200, corps: { success: true, errors: [], result: { versions: [CANARI] } } }],
    'a second page that fails': ['page', { code: 502, corps: { success: false, errors: [], result: null, note: CANARI } }],
  };
  for (const [quoi, reponses] of Object.entries(mauvaises)) {
    const scenario = { routes: { ...routes([BASCULE_OK]), [LISTE()]: reponses } };
    const r = courir({ rollback: true, version: V42_DERNIERE, liste: LONGUE(), scenario });
    assert.equal(r.code, 1, `${quoi}:\n${r.sortie}`);
    assert.ok(r.sortie.includes('::error::the versions of custody-service could not be read. Nothing was changed.'), `${quoi}:\n${r.sortie}`);
    assert.deepEqual(r.bascules, [], quoi);
    propre(r);
  }
});

test('run: the keys changed since that version and the tick is off — nothing changed, said plainly, red', () => {
  const r = courir({ rollback: true, version: V42_DERNIERE, scenario: { routes: routes([CLES_CHANGEES, BASCULE_OK]) } });
  assert.equal(r.code, 1, r.sortie);
  assert.equal(r.bascules.length, 1, 'one try, never forced');
  assert.doesNotMatch(r.bascules[0].url, /force/);
  assert.ok(r.sortie.includes('Nothing was changed'), r.sortie);
  assert.doesNotMatch(r.sortie, /went back with the version|is not on that version/, 'no key advice when nothing changed');
  propre(r);
});

test('run: the keys changed since that version and the tick is on — the same switch again, forced, and the keys said to be back', () => {
  const r = courir({ rollback: true, version: V42_DERNIERE, keys: true, scenario: { routes: routes([CLES_CHANGEES, BASCULE_OK]) } });
  assert.equal(r.code, 0, r.sortie);
  assert.equal(r.bascules.length, 2, r.sortie);
  assert.doesNotMatch(r.bascules[0].url, /force/);
  assert.match(r.bascules[1].url, /\?force=true$/);
  assert.deepEqual(r.bascules[1].corps, r.bascules[0].corps);
  assert.ok(r.sortie.includes('keys are back to what that version had'), r.sortie);
  const conseils = r.sortie.split('\n').filter((l) => /^::warning title=Key /.test(l));
  assert.deepEqual(conseils, [
    "::warning title=Key CLE_POSEE_A_LA_MAIN went back with the version::CLE_POSEE_A_LA_MAIN now holds the value it had in that older version. Today's value comes back only by moving forward: run custody-deploy on main first. It does not write this key, so put it again the way it was first set only after that deploy, never on the rolled-back code.",
    '::warning title=Key RESTAURATION_CLE went back with the version::RESTAURATION_CLE is on custody-service: a rewind run was cut off, or a rollback brought back a version that held it. Remove it: Cloudflare dashboard, Workers, custody-service, Settings, Variables and Secrets.',
    "::warning title=Key SERA_PRODUCE_SECRET went back with the version::SERA_PRODUCE_SECRET now holds the value it had in that older version. Today's value comes back only by moving forward: run custody-deploy on main (it writes this key). Never put a key on the rolled-back code.",
    "::warning title=Key SHOP_PROGRESS_SECRET went back with the version::SHOP_PROGRESS_SECRET now holds the value it had in that older version. Today's value comes back only by moving forward: run custody-deploy on main with « write_shop_progress_secret » ticked (it writes this key). Never put a key on the rolled-back code.",
    '::warning title=Key SERA_COURSE_LIVREE_SECRET is not on that version::SERA_COURSE_LIVREE_SECRET is not on that version: it comes back only when the service moves forward.',
  ], r.sortie);
  assert.doesNotMatch(r.sortie, /SERA_CANON|CUSTODY\b/, 'a key is a secret binding, never a variable or a link');
  propre(r);
});

test('run: any other refusal from Cloudflare — its code only, red', () => {
  const r = courir({ rollback: true, version: V42_DERNIERE, scenario: { routes: routes([AUTRE_ERREUR]) } });
  assert.equal(r.code, 1, r.sortie);
  assert.equal(r.bascules.length, 1);
  assert.ok(r.sortie.includes('10021'), r.sortie);
  assert.ok(!r.sortie.includes('something else'), 'never the message');
  propre(r);
});
