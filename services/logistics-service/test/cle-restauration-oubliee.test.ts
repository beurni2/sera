import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ═══ A REWIND KEY LEFT ON A SERVICE TURNS ITS RELEASE RED ═══
 *
 * `RESTAURATION_CLE` lives for one restauration run and is taken off at its
 * end. A run cut off before its last step, or a rollback onto a version that
 * held it, would leave it on the Worker. Every workflow that holds the
 * Cloudflare token and moves a rewind-door Worker to another version (its
 * release, the rollback) lists the key names of the versions that are LIVE
 * after its own work, and goes red when the rewind key is on any of them. The
 * latest upload is not the question: after a rollback the live version is an
 * older one. It never takes the key off itself: a rewind run may be live.
 *
 * Read as text, and each new step run for real under `bash -e`, the way the
 * runner runs it, with a stand-in `pnpm` that only prints lists of names (or
 * refuses to) and records every call, so no wrangler call leaves this
 * machine. Nothing here dispatches a workflow or calls Cloudflare.
 *
 * Lives beside the logistics Worker's tests only because a test must live in
 * one package, like the restauration workflow's own test.
 */

const RACINE = join(process.cwd(), '..', '..');
const ETAPE = 'A rewind key left on the service turns this run red (names only)';
const sansCommentaire = (l: string): string => l.replace(/(^|\s)#.*$/, '');

/** The one job's steps, each step the lines of one `- ` item. */
function etapes(fichier: string): string[][] {
  const lignes = readFileSync(join(RACINE, '.github', 'workflows', fichier), 'utf8').split('\n');
  const debut = lignes.findIndex((l) => l.startsWith('jobs:'));
  expect(debut, fichier).toBeGreaterThanOrEqual(0);
  const job = lignes.slice(debut + 1).map(sansCommentaire);
  expect(job.filter((l) => /^ {2}[\w-]+:\s*$/.test(l)).length, `${fichier}: one job`).toBe(1);
  const at = job.findIndex((l) => /^ {4}steps:\s*$/.test(l));
  expect(at, fichier).toBeGreaterThan(0);
  const out: string[][] = [];
  for (const l of job.slice(at + 1)) {
    if (l.trim() !== '' && !l.startsWith(' ')) break;
    if (/^ {6}- /.test(l)) out.push([l]);
    else if (out.length > 0) out[out.length - 1]!.push(l);
  }
  return out;
}
const cle = (etape: string[], nom: string): string | null => {
  for (const l of etape) {
    const m = l.match(new RegExp(`^ {6}(?:- | {2})${nom}:\\s*(.*)$`));
    if (m) return m[1]!.trim();
  }
  return null;
};
function script(etape: string[]): string {
  const i = etape.findIndex((l) => /^ {8}run:\s*\|\s*$/.test(l));
  expect(i, 'a run: | block').toBeGreaterThan(0);
  return etape.slice(i + 1).map((l) => l.slice(10)).join('\n');
}

/**
 * THE STAND-IN `pnpm`, and its bounds. Two lists that differ, so the step is seen reading the right one:
 * - `exec wrangler versions secret list` answers the LIVE versions in wrangler 4.130.0's own layout
 *   (cli.js, versionsSecretListHandler): per version of the current deployment, `-- Version <id> (<pct>%) secrets --`,
 *   then one `Secret Name: <NAME>` per secret, then an empty line. Names only.
 * - `exec wrangler secret list` answers the LATEST upload, in wrangler's JSON layout.
 * Scenarios: `vivante` (the key on the live version only), `partagee` (two live versions at 70/30, the key on the
 * 30), `derniere` (the key on the latest upload only), `suivante` (only its `_NEXT` name, both lists), `refusee`
 * (the live list refused, exit 1, while the latest upload holds the key). It records every call; every other
 * call fails.
 */
type Scenario = 'vivante' | 'partagee' | 'derniere' | 'suivante' | 'refusee';
const V1 = '5f2c9a1e-3b7d-4e6a-9c01-8d4b2f7e6a10';
const V2 = 'a7e04c3b-91d2-4f58-b6e3-0c9d1a2b3c4d';
const AUTRES = ['SERA_OPS_SECRET', 'SERA_PRODUCE_SECRET'];
function lancer(corps: string, scenario: Scenario, cwd: string, env: Record<string, string> = {}): { code: number | null; sortie: string[]; appels: string[] } {
  const tmp = mkdtempSync(join(tmpdir(), 'cle-oubliee-'));
  const bin = join(tmp, 'bin');
  const appels = join(tmp, 'appels');
  mkdirSync(bin);
  writeFileSync(appels, '');
  const nom = (n: string): string => `  {\\n    "name": "${n}",\\n    "type": "secret_text"\\n  }`;
  const derniere = (noms: string[]): string => `printf '[\\n${noms.map(nom).join(',\\n')}\\n]\\n'`;
  const version = (id: string, pct: number, noms: string[]): string[] => [`-- Version ${id} (${pct}%) secrets --`, ...noms.map((n) => `Secret Name: ${n}`), ''];
  // Each line as an argument of `printf '%s\\n'`, so the « % » of a percentage is printed, never read as a format.
  const vivantes = (...v: string[][]): string => `printf '%s\\n' ${v.flat().map((l) => `'${l}'`).join(' ')}`;
  const reponses: Record<Scenario, { vivantes: string; derniere: string }> = {
    vivante: { vivantes: vivantes(version(V1, 100, [AUTRES[0]!, 'RESTAURATION_CLE', AUTRES[1]!])), derniere: derniere(AUTRES) },
    partagee: { vivantes: vivantes(version(V2, 70, AUTRES), version(V1, 30, [AUTRES[0]!, 'RESTAURATION_CLE', AUTRES[1]!])), derniere: derniere(AUTRES) },
    derniere: { vivantes: vivantes(version(V2, 100, AUTRES)), derniere: derniere([AUTRES[0]!, 'RESTAURATION_CLE', AUTRES[1]!]) },
    suivante: { vivantes: vivantes(version(V2, 100, [AUTRES[0]!, 'RESTAURATION_CLE_NEXT', AUTRES[1]!])), derniere: derniere([AUTRES[0]!, 'RESTAURATION_CLE_NEXT', AUTRES[1]!]) },
    refusee: { vivantes: "echo 'Authentication error [code: 10000]' >&2; exit 1", derniere: derniere([AUTRES[0]!, 'RESTAURATION_CLE', AUTRES[1]!]) },
  };
  writeFileSync(
    join(bin, 'pnpm'),
    [
      '#!/usr/bin/env bash',
      `echo "pnpm $*" >> '${appels}'`,
      `if [ "$*" = "exec wrangler versions secret list" ]; then ${reponses[scenario].vivantes}; exit 0; fi`,
      `if [ "$*" = "exec wrangler secret list" ]; then ${reponses[scenario].derniere}; exit 0; fi`,
      'exit 1',
      '',
    ].join('\n'),
  );
  chmodSync(join(bin, 'pnpm'), 0o755);
  const fichier = join(tmp, 'etape.sh');
  writeFileSync(fichier, corps);
  const r = spawnSync('bash', ['-e', fichier], {
    cwd,
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, CLOUDFLARE_API_TOKEN: 'test-jeton-factice', ...env },
  });
  return {
    code: r.status,
    sortie: `${r.stdout}${r.stderr}`.split('\n').filter((l) => l !== ''),
    appels: readFileSync(appels, 'utf8').split('\n').filter((l) => l !== ''),
  };
}

const ROUGE = (worker: string): string =>
  `::error title=Rewind key still on this service::RESTAURATION_CLE is on ${worker}: a rewind run was cut off, or a rollback brought back a version that held it. Remove it: Cloudflare dashboard, Workers, ${worker}, Settings, Variables and Secrets.`;

/** What every run of the step must show, whatever the list said: one list asked for, and nothing taken off or put. */
function uneListeSeulement(appels: string[]): void {
  expect(appels).toEqual(['pnpm exec wrangler versions secret list']);
}

const CAS: { fichier: string; worker: string; precedente: RegExp; cwd: string; env: Record<string, string> }[] = [
  { fichier: 'custody-deploy.yml', worker: 'custody-service', precedente: /^Assert the live custody Worker is the bundle this job built$/, cwd: join(RACINE, 'services', 'custody-service'), env: {} },
  { fichier: 'logistics-deploy.yml', worker: 'logistics-service', precedente: /^Assert the live logistics Worker is the bundle this job built$/, cwd: join(RACINE, 'services', 'logistics-service'), env: {} },
  { fichier: 'rollback.yml', worker: 'custody-service', precedente: /^List the versions, then roll back if asked, then read \/health$/, cwd: RACINE, env: { SERVICE: 'custody-service' } },
  { fichier: 'rollback.yml', worker: 'logistics-service', precedente: /^List the versions, then roll back if asked, then read \/health$/, cwd: RACINE, env: { SERVICE: 'logistics-service' } },
];

describe.each(CAS)('$fichier, for $worker: the rewind key is looked for on the live versions after the work, always, by name only', ({ fichier, worker, precedente, cwd, env }) => {
  const etape = (): string[] => {
    const e = etapes(fichier).find((s) => cle(s, 'name') === ETAPE);
    expect(e, `${fichier}: the step « ${ETAPE} »`).toBeDefined();
    return e!;
  };

  it('the last step of the job, right after the work it checks, run whatever happened before it', () => {
    const toutes = etapes(fichier);
    expect(cle(toutes.at(-1)!, 'name')).toBe(ETAPE);
    expect(cle(toutes.at(-2)!, 'name')).toMatch(precedente);
    expect(cle(etape(), 'if')).toBe('always()');
    expect(etape()).toContain('          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}');
    const s = script(etape());
    expect(s).toContain('pnpm exec wrangler versions secret list');
    expect(s).not.toMatch(/wrangler secret list/);
    expect(s).not.toMatch(/secret (delete|put)/);
  });

  it('run for real: the rewind key on the live version, not on the latest upload — red, with the exact way to remove it by hand', () => {
    const r = lancer(script(etape()), 'vivante', cwd, env);
    expect(r.code, r.sortie.join('\n')).toBe(1);
    expect(r.sortie).toContain(ROUGE(worker));
    uneListeSeulement(r.appels);
  });

  it('run for real: two live versions, the key on the one at 30% — red', () => {
    const r = lancer(script(etape()), 'partagee', cwd, env);
    expect(r.code, r.sortie.join('\n')).toBe(1);
    expect(r.sortie).toContain(ROUGE(worker));
    uneListeSeulement(r.appels);
  });

  it.each([
    ['derniere', 'the key on the latest upload only, which is not live'],
    ['suivante', 'only its _NEXT name, which is not it'],
  ] as const)('run for real: %s (%s) — green, and nothing alarming said', (scenario) => {
    const r = lancer(script(etape()), scenario, cwd, env);
    expect(r.code, r.sortie.join('\n')).toBe(0);
    expect(r.sortie.filter((l) => l.startsWith('::error') || l.startsWith('::warning'))).toEqual([]);
    expect(r.sortie).toContain(`RESTAURATION_CLE: not on ${worker}`);
    uneListeSeulement(r.appels);
  });

  it('run for real: Cloudflare refuses the list — a warning that says to look by hand, never a red, never a guess', () => {
    // The latest upload holds the key here: a step that fell back to it would go red.
    const r = lancer(script(etape()), 'refusee', cwd, env);
    expect(r.code, r.sortie.join('\n')).toBe(0);
    const avertissement = r.sortie.filter((l) => l.startsWith('::warning title=Rewind key not checked::'));
    expect(avertissement.length, r.sortie.join('\n')).toBe(1);
    expect(avertissement[0]).toContain(`Look by hand: Cloudflare dashboard, Workers, ${worker}, Settings, Variables and Secrets.`);
    expect(r.sortie.filter((l) => l.startsWith('::error'))).toEqual([]);
    uneListeSeulement(r.appels);
  });
});

describe('the rollback\'s step refuses a service it does not know before any call', () => {
  // The second name is a folder that exists, so only the service check — not a failed `cd` — can stop it.
  it.each(['media-service', 'custody-service/worker'])('an unknown service (%s): red, and no list asked for', (service) => {
    const e = etapes('rollback.yml').find((s) => cle(s, 'name') === ETAPE);
    expect(e, ETAPE).toBeDefined();
    const r = lancer(script(e!), 'vivante', RACINE, { SERVICE: service });
    expect(r.code).toBe(1);
    expect(r.sortie).toContain('::error::unknown service');
    expect(r.appels).toEqual([]);
  });
});

describe('the repository\'s own release gates pass the three workflows', () => {
  it.each(['custody-deploy.yml', 'logistics-deploy.yml', 'rollback.yml'])('%s: deploy-chain-locked and deploy-tool-pinned', (fichier) => {
    for (const gate of ['deploy-chain-locked.mjs', 'deploy-tool-pinned.mjs']) {
      const r = spawnSync(process.execPath, [join('scripts', 'gates', gate), join('.github', 'workflows', fichier)], { cwd: RACINE, encoding: 'utf8' });
      expect(r.status, `${gate} ${fichier}: ${r.stdout}${r.stderr}`).toBe(0);
    }
  });
});
