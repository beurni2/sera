import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * ═══ RESTAURATION — the workflow that rewinds one live book, read as text ═══
 *
 * `.github/workflows/restauration.yml` is the founder's only road to the two
 * Workers' restore doors. It is started by his hand, from main, after his
 * tap on `production`, behind the release guard; it puts a key that lives for
 * that one run and always takes it off again; and the object's name never
 * appears in its log (« an `env:` value is printed in the step header before
 * a mask can apply »).
 *
 * Read as text, plus steps run for real under bash, the way the runner runs
 * them: the step that reads the inputs, with a made-up event file, so « the
 * mask comes first » is seen, not inferred; the wait and the act, against
 * the logistics Worker itself in miniflare on this machine's loopback (and a
 * closed port for an answer that never comes); and the last step, with a
 * stand-in `pnpm` that only records its calls, so no wrangler call can leave
 * this machine. Nothing here dispatches a workflow, calls Cloudflare, or sets
 * a secret.
 *
 * Lives beside the logistics Worker's tests only because a test must live in
 * one package; it reads both Workers' wrangler.toml.
 */

const RACINE = join(process.cwd(), '..', '..');
const FICHIER = join(RACINE, '.github', 'workflows', 'restauration.yml');
const yml = (): string => readFileSync(FICHIER, 'utf8');
const sansCommentaire = (l: string): string => l.replace(/(^|\s)#.*$/, '');

/** The SQLite-backed bindings of one Worker, read from the file its deploy uses. */
function liaisonsSqlite(service: string): string[] {
  const toml = readFileSync(join(RACINE, 'services', service, 'wrangler.toml'), 'utf8').replace(/#.*$/gm, '');
  const classes = new Set([...toml.matchAll(/new_sqlite_classes\s*=\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1]!.matchAll(/"([^"]+)"/g)].map((c) => c[1]!)));
  const liaisons = [...toml.matchAll(/\[\[durable_objects\.bindings\]\]\s*name\s*=\s*"([^"]+)"\s*class_name\s*=\s*"([^"]+)"/g)].map((m) => ({ nom: m[1]!, classe: m[2]! }));
  expect(classes.size, service).toBeGreaterThan(0);
  return liaisons.filter((l) => classes.has(l.classe)).map((l) => l.nom).sort();
}
/** The stored classes no door opens, and why (the custody service's own test names the same one). */
const HORS_PORTE: Record<string, string> = {
  PACKAGE_CLAIM: 'a rewind of the package claim alone could let a second order open custody over the same package (SE-I04, Law #3)',
};
const portesAttendues = (): Record<string, string[]> => ({
  'custody-service': liaisonsSqlite('custody-service').filter((c) => !(c in HORS_PORTE)),
  'logistics-service': liaisonsSqlite('logistics-service').filter((c) => !(c in HORS_PORTE)),
});

/** A top-level key's block, comments stripped. */
function bloc(cle: string): string[] {
  const lignes = yml().split('\n');
  const debut = lignes.findIndex((l) => l.startsWith(`${cle}:`));
  expect(debut, cle).toBeGreaterThanOrEqual(0);
  const out = [sansCommentaire(lignes[debut]!)];
  for (const l of lignes.slice(debut + 1)) {
    if (l.trim() !== '' && !l.startsWith(' ') && !l.startsWith('#')) break;
    out.push(sansCommentaire(l));
  }
  return out;
}

/** The one job's own lines and its steps, each step the lines of one `- ` item. */
function job(): { lignes: string[]; etapes: string[][] } {
  const jobs = bloc('jobs');
  const noms = jobs.filter((l) => /^ {2}[\w-]+:\s*$/.test(l));
  expect(noms.length, 'one job').toBe(1);
  const lignes = jobs.slice(jobs.findIndex((l) => /^ {2}[\w-]+:\s*$/.test(l)) + 1);
  const at = lignes.findIndex((l) => /^ {4}steps:\s*$/.test(l));
  expect(at).toBeGreaterThan(0);
  const etapes: string[][] = [];
  for (const l of lignes.slice(at + 1)) {
    if (/^ {6}- /.test(l)) etapes.push([l]);
    else if (etapes.length > 0) etapes[etapes.length - 1]!.push(l);
  }
  return { lignes: lignes.slice(0, at), etapes };
}
const cleEtape = (etape: string[], cle: string): string | null => {
  for (const l of etape) {
    const m = l.match(new RegExp(`^ {6}(?:- | {2})${cle}:\\s*(.*)$`));
    if (m) return m[1]!.trim();
  }
  return null;
};
/** A step's `run:` script, dedented — what the runner hands to bash. */
function script(etape: string[]): string {
  const i = etape.findIndex((l) => /^ {8}run:\s*\|\s*$/.test(l));
  if (i < 0) {
    const une = etape.map((l) => l.match(/^ {6}(?:- | {2})run:\s*(.+)$/)?.[1]).find((v) => v !== undefined);
    return une ?? '';
  }
  const corps = etape.slice(i + 1);
  return corps.map((l) => l.slice(10)).join('\n');
}
const etape = (id: string): string[] => {
  const e = job().etapes.find((s) => cleEtape(s, 'id') === id);
  expect(e, `step id ${id}`).toBeDefined();
  return e!;
};
function options(entree: string): string[] {
  const on = bloc('on');
  const debut = on.findIndex((l) => new RegExp(`^ {6}${entree}:\\s*$`).test(l));
  expect(debut, entree).toBeGreaterThan(0);
  const out: string[] = [];
  let dans = false;
  for (const l of on.slice(debut + 1)) {
    if (/^ {6}\S/.test(l)) break;
    if (/^ {8}options:\s*$/.test(l)) {
      dans = true;
      continue;
    }
    if (dans) {
      const m = l.match(/^ {10}- (\S+)\s*$/);
      if (m) out.push(m[1]!);
      else if (l.trim() !== '') dans = false;
    }
  }
  return out;
}

describe('who can start it, from where, and after whose tap', () => {
  it('a hand start only — no push, no pull request, no schedule, no other run', () => {
    const on = bloc('on').join('\n');
    expect(on).toMatch(/^ {2}workflow_dispatch:\s*$/m);
    expect(on).not.toMatch(/^ {2}(push|pull_request|pull_request_target|schedule|workflow_run|workflow_call|repository_dispatch):/m);
  });

  it('main only, and the production environment (his tap) on the job', () => {
    const { lignes } = job();
    expect(lignes).toContain("    if: github.ref == 'refs/heads/main'");
    expect(lignes).toContain('    environment: production');
  });

  it('the rewind guard is the job\'s first run step (main\'s newest commit, green in a ci push run)', () => {
    const premier = job().etapes.map(script).find((s) => s.trim() !== '');
    expect(premier?.trim()).toBe('bash scripts/release-guard.sh rewind');
  });

  it('read permissions only, as the releases; the chosen Worker\'s one queue, never cancelling', () => {
    expect(bloc('permissions').slice(1).filter((l) => l.trim() !== '').map((l) => l.trim()).sort()).toEqual(['actions: read', 'contents: read', 'pull-requests: read']);
    const conc = bloc('concurrency').slice(1).filter((l) => l.trim() !== '').map((l) => l.trim());
    // The same group as that Worker's release and rollback: one run per service at a time.
    expect(conc).toEqual(['group: release-${{ inputs.worker }}', 'cancel-in-progress: false']);
    expect(yml()).not.toMatch(/cancel-in-progress:\s*true/);
  });

  it('the steps run in the order the spec gives: guard, inputs read and hidden, key, wait, act, and the key taken off last', () => {
    const ids = job().etapes.map((e) => cleEtape(e, 'id')).filter((v): v is string => v !== null);
    expect(ids).toEqual(['entree', 'cle', 'attente', 'acte', 'retrait']);
    const etapes = job().etapes;
    const garde = etapes.findIndex((e) => script(e).trim() === 'bash scripts/release-guard.sh rewind');
    expect(garde).toBeLessThan(etapes.findIndex((e) => cleEtape(e, 'id') === 'entree'));
    expect(cleEtape(etapes.at(-1)!, 'id')).toBe('retrait');
  });
});

describe('the inputs: the right Worker, the classes its door lists, and never PACKAGE_CLAIM', () => {
  it('worker, classe and action are choices; classe offers exactly the doors\' lists', () => {
    expect(options('worker')).toEqual(['custody-service', 'logistics-service']);
    expect(options('action')).toEqual(['regarder', 'restaurer', 'redemarrer']);
    const portes = portesAttendues();
    expect(options('classe').sort()).toEqual([...portes['custody-service']!, ...portes['logistics-service']!].sort());
    expect(options('classe')).not.toContain('PACKAGE_CLAIM');
  });

  it('the run checks the class belongs to the chosen Worker, with the same lists the Workers hold', () => {
    const m = script(etape('entree')).match(/const PORTES = (\{.*\});/);
    expect(m, 'the entry step names each Worker\'s classes').not.toBeNull();
    expect(JSON.parse(m![1]!)).toEqual(portesAttendues());
  });
});

describe('the object\'s name never reaches the log', () => {
  it('no `inputs.nom` anywhere, and no expression that names it', () => {
    expect(yml()).not.toMatch(/inputs\s*\.\s*nom\b/);
    expect(yml()).not.toMatch(/inputs\s*\[\s*['"]nom['"]\s*\]/);
    for (const expr of yml().match(/\$\{\{[^}]*\}\}/g) ?? []) expect(expr).not.toMatch(/nom/);
  });

  it('no step before the entry step reads the run\'s inputs, and the name travels only in files', () => {
    const etapes = job().etapes;
    const i = etapes.findIndex((e) => cleEtape(e, 'id') === 'entree');
    for (const e of etapes.slice(0, i)) expect(e.join('\n')).not.toMatch(/GITHUB_EVENT_PATH|\bnom\b/);
    expect(yml()).not.toMatch(/GITHUB_OUTPUT/);
  });
});

describe('the key: one value for this run, hidden at birth, put on one Worker, always taken off', () => {
  it('made with openssl, masked before it is put, and the only key this workflow ever writes', () => {
    const s = script(etape('cle'));
    expect(s).toContain('openssl rand -hex 32');
    const masque = s.indexOf('::add-mask::');
    const pose = s.indexOf('pnpm exec wrangler secret put RESTAURATION_CLE');
    expect(masque).toBeGreaterThan(s.indexOf('openssl rand -hex 32'));
    expect(pose).toBeGreaterThan(masque);
    expect([...yml().matchAll(/secret put (\S+)/g)].map((x) => x[1])).toEqual(['RESTAURATION_CLE']);
    expect([...yml().matchAll(/secret delete (\S+)/g)].map((x) => x[1])).toEqual(['RESTAURATION_CLE']);
    expect(yml()).not.toMatch(/RESTAURATION_CLE_NEXT/);
  });

  it('the key and the name never sit on a command line: every curl reads its header and its body from a file', () => {
    const curls = yml().split('\n').filter((l) => /\bcurl\b/.test(sansCommentaire(l)));
    expect(curls.length).toBeGreaterThan(0);
    for (const l of curls) {
      expect(l, l).toMatch(/-H @"/);
      expect(l, l).toMatch(/--data-binary @"/);
      expect(l, l).not.toMatch(/Bearer/);
    }
  });

  it('the door is polled for at most 90 s until it stops answering 401', () => {
    const s = script(etape('attente'));
    expect(s).toMatch(/\+ 90 \)\)/);
    expect(s).toContain('401');
  });

  it('a restore prints the exact undo, then restarts the object and reads its new bookmark', () => {
    const s = script(etape('acte'));
    expect(s).toContain('to undo, run this again with action restaurer and marque');
    const branche = s.slice(s.indexOf('restaurer)'));
    expect(s.indexOf('restaurer)')).toBeGreaterThanOrEqual(0);
    const acte = branche.indexOf('acte.json');
    const redemarrer = branche.indexOf('redemarrer.json');
    const regarder = branche.indexOf('regarder.json');
    expect(acte).toBeGreaterThanOrEqual(0);
    expect(redemarrer).toBeGreaterThan(acte);
    expect(regarder).toBeGreaterThan(redemarrer);
  });

  it('the last step always runs, takes the key off the Worker, and fails loudly if it cannot', () => {
    const e = etape('retrait');
    expect(cleEtape(e, 'if')).toBe('always()');
    const s = script(e);
    expect(s).toContain('pnpm exec wrangler secret delete RESTAURATION_CLE');
    expect(s).toContain('::error');
    expect(s).toMatch(/exit 1/);
  });

  it('nothing else is read or written: the deploy token, the read grant and the two base URLs only', () => {
    expect([...new Set([...yml().matchAll(/secrets\.(\w+)/g)].map((x) => x[1]))].sort()).toEqual(['CLOUDFLARE_API_TOKEN', 'PLATFORM_CONTRACTS_READ_TOKEN']);
    expect([...new Set([...yml().matchAll(/vars\.(\w+)/g)].map((x) => x[1]))].sort()).toEqual(['CUSTODY_BASE', 'LOGISTICS_BASE']);
  });
});

describe('when a step fails, the run says the way out — and never a false one', () => {
  /** Every way to cancel is itself a rewind, and says so. */
  const OUBLI = 'that too is a rewind, and it forgets what the book wrote since that bookmark';

  /** The `restaurer)` arm of the act step, up to the next arm. */
  const brancheRestaurer = (): string => {
    const s = script(etape('acte'));
    const debut = s.indexOf('\n  restaurer)\n');
    expect(debut, 'restaurer arm').toBeGreaterThanOrEqual(0);
    const fin = s.indexOf('\n  redemarrer)\n', debut);
    expect(fin, 'redemarrer arm').toBeGreaterThan(debut);
    return s.slice(debut, fin);
  };

  it('the last step is told whether the key step ran, and when it never ran it says so and ends green, before any wrangler call', () => {
    const e = etape('retrait');
    expect(e.some((l) => /^ {10}CLE_ETAPE: \$\{\{ steps\.cle\.outcome \}\}\s*$/.test(l)), 'CLE_ETAPE in the env').toBe(true);
    const s = script(e);
    const garde = s.indexOf('if [ "$CLE_ETAPE" = "skipped" ]; then');
    expect(garde, 'the skipped test').toBeGreaterThanOrEqual(0);
    const fin = s.indexOf('fi', garde);
    const bloc = s.slice(garde, fin);
    expect(bloc).toContain('no key was put in this run, nothing to take off');
    expect(bloc).toMatch(/exit 0/);
    expect(garde).toBeLessThan(s.indexOf('pnpm exec wrangler'));
  });

  /**
   * The last step run for real under `bash -e`, as the runner runs it, with a stand-in `pnpm` that records every
   * call. `echoue`: every call fails. `retire`: the first list names the key, the delete takes its « y », the next
   * list is empty. `reste`: the delete answers yes, but the key is still listed after it.
   */
  function retirer(cleEtape: string, mode: 'echoue' | 'retire' | 'reste' = 'echoue'): { code: number | null; sortie: string; appels: string } {
    const tmp = mkdtempSync(join(tmpdir(), 'restauration-retrait-'));
    const bin = join(tmp, 'bin');
    const appels = join(tmp, 'appels');
    const listes = join(tmp, 'listes');
    writeFileSync(appels, '');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'pnpm'),
      [
        '#!/usr/bin/env bash',
        `echo "pnpm $*" >> '${appels}'`,
        `[ '${mode}' = 'echoue' ] && exit 1`,
        'if [ "$*" = "exec wrangler secret list" ]; then',
        `  n=$(cat '${listes}' 2>/dev/null || echo 0); echo $((n + 1)) > '${listes}'`,
        `  if [ "$n" = 0 ] || [ '${mode}' = 'reste' ]; then printf '[\\n  {\\n    "name": "RESTAURATION_CLE",\\n    "type": "secret_text"\\n  }\\n]\\n'; else printf '[]\\n'; fi`,
        '  exit 0',
        'fi',
        `if [ "$*" = "exec wrangler secret delete RESTAURATION_CLE" ]; then read -r oui; echo "stdin $oui" >> '${appels}'; exit 0; fi`,
        'exit 1',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'pnpm'), 0o755);
    const corps = join(tmp, 'retrait.sh');
    writeFileSync(corps, script(etape('retrait')));
    const r = spawnSync('bash', ['-e', corps], {
      cwd: RACINE,
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env['PATH'] ?? ''}`, RUNNER_TEMP: tmp, WORKER: 'logistics-service', CLE_ETAPE: cleEtape },
    });
    return { code: r.status, sortie: `${r.stdout}${r.stderr}`, appels: readFileSync(appels, 'utf8') };
  }

  it('run for real: the key step skipped — no tool is called, no alarm, exit 0', () => {
    const r = retirer('skipped');
    expect(r.code, r.sortie).toBe(0);
    expect(r.sortie).toContain('no key was put in this run, nothing to take off');
    expect(r.sortie).not.toContain('by hand');
    expect(r.appels).toBe('');
  });

  it.each(['success', 'failure', 'cancelled'])('run for real: the key step %s — the keys are read, and an unreadable list is the loud red', (issue) => {
    const r = retirer(issue);
    expect(r.code, r.sortie).toBe(1);
    expect(r.appels).toContain('pnpm exec wrangler secret list');
    expect(r.sortie).toContain('Remove RESTAURATION_CLE by hand');
  });

  it('a restore armed but not restarted: the error title gives both ways out', () => {
    const b = brancheRestaurer();
    const ligne = b.split('\n').find((l) => l.includes('::error title=') && l.includes('run again with action redemarrer'));
    expect(ligne, 'the restart refusal line').toBeDefined();
    expect(ligne).toContain('To make it happen now, run again with action redemarrer.');
    expect(ligne).toContain(`To cancel it, run again with action restaurer and marque $RETOUR: ${OUBLI}.`);
    // Taking the key off makes a new version, and a new version can restart the book.
    expect(ligne).toContain("taking this run's key off at its end makes a new version of the service, which can be that start");
    expect(b.indexOf(ligne!)).toBeGreaterThan(b.indexOf('envoyer redemarrer.json'));
  });

  it('before it asks for the rewind, the run prints the bookmark of just before, from the look', () => {
    const b = brancheRestaurer();
    const avant = b.indexOf('AVANT="$(champ maintenant)"');
    expect(avant, 'AVANT read from the look').toBeGreaterThanOrEqual(0);
    expect(b.indexOf('dire "maintenant (the bookmark just before this restore): $AVANT"')).toBeGreaterThan(avant);
    expect(b.indexOf('envoyer acte.json')).toBeGreaterThan(b.indexOf('dire "maintenant (the bookmark just before this restore): $AVANT"'));
  });

  it("a restore Cloudflare refused (501 restauration_indisponible) is « nothing was rewound »; every other answer that is not 200 or 4xx may be scheduled", () => {
    const b = brancheRestaurer();
    const lignes = b.split('\n');
    const rien = lignes.filter((l) => /nothing was rewound/i.test(l));
    expect(rien.length, rien.join('\n')).toBe(2);
    expect(rien[0]).toMatch(/^\s*4\?\?\) refus /);
    // Only from the restore call itself throwing (worker/restauration.ts): the raison is read, not assumed.
    expect(rien[1]).toContain('[ "$CODE" = "501" ] && [ "$(champ raison)" = "restauration_indisponible" ] && refus ');
    const perdu = lignes.findIndex((l) => l.includes('may be scheduled'));
    expect(perdu, 'the lost-answer line').toBeGreaterThan(lignes.indexOf(rien[1]!));
    expect(lignes[perdu]).toContain('::error title=Rewind may be scheduled::');
    expect(lignes[perdu]).toContain(`To cancel it, run again with action restaurer and marque $AVANT: ${OUBLI}.`);
    // A restaurer run restarts the book itself: no extra restart is asked for.
    expect(lignes[perdu]).not.toContain('then redemarrer');
    expect(lignes[perdu + 1]).toMatch(/^\s*exit 1\s*$/);
  });

  it('a 200 with no undo bookmark: no restart, and the way to cancel with the bookmark of just before', () => {
    const b = brancheRestaurer();
    const garde = b.indexOf('if [ -z "$RETOUR" ]; then');
    expect(garde, 'the empty-retour test').toBeGreaterThan(b.indexOf('RETOUR="$(champ retour)"'));
    const bloc = b.slice(garde, b.indexOf('fi', garde));
    expect(bloc).toContain('the rewind is scheduled but no undo bookmark came back');
    expect(bloc).toContain(`To cancel it, run again with action restaurer and marque $AVANT: ${OUBLI}.`);
    expect(bloc).toMatch(/exit 1/);
    expect(garde).toBeLessThan(b.indexOf('envoyer redemarrer.json'));
  });

  it('run for real: the key listed, taken off with its « y », then listed no more — exit 0', () => {
    const r = retirer('success', 'retire');
    expect(r.code, r.sortie).toBe(0);
    expect(r.appels.split('\n').filter((l) => l === 'pnpm exec wrangler secret list').length).toBe(2);
    expect(r.appels).toContain('pnpm exec wrangler secret delete RESTAURATION_CLE\nstdin y\n');
    expect(r.sortie).toContain('RESTAURATION_CLE: taken off logistics-service');
    expect(r.sortie).not.toContain('::error');
  });

  it('run for real: the key still listed after the delete — red, with the by-hand way out', () => {
    const r = retirer('success', 'reste');
    expect(r.code, r.sortie).toBe(1);
    expect(r.appels).toContain('pnpm exec wrangler secret delete RESTAURATION_CLE');
    expect(r.sortie).toContain('::error title=Key still on the service::RESTAURATION_CLE is still listed on logistics-service.');
    expect(r.sortie).toContain('Remove RESTAURATION_CLE by hand');
  });

  it('a key that cannot be put stops the run by name: nothing changed, and while a rollback is live the fix is released from main first', () => {
    const ligne = script(etape('cle')).split('\n').find((l) => l.includes('pnpm exec wrangler secret put RESTAURATION_CLE'));
    expect(ligne, 'the put line').toBeDefined();
    expect(ligne).toMatch(/ \| pnpm exec wrangler secret put RESTAURATION_CLE \|\| \{ echo "::error title=The key could not be put::[^"]+"; exit 1; \}$/);
    expect(ligne).toContain('nothing was read or changed');
    expect(ligne).toContain('If a rollback is live, release the fix from main first');
  });

  it('the wait has no 404 way out (a live service from before the door answers 401), and its 90 s refusal names both causes', () => {
    const s = script(etape('attente'));
    expect(s).not.toContain('"404"');
    const ligne = s.split('\n').find((l) => l.includes('after 90 s'));
    expect(ligne, 'the 90 s line').toBeDefined();
    expect(ligne).toContain('the key never reached the service');
    expect(ligne).toContain('the live service is a release from before the door');
    expect(ligne).toContain('release it from main first');
  });
});

describe('the wait and the act, run for real against the logistics Worker (miniflare, on this machine\'s loopback)', () => {
  const CLE = 'test-restauration-cle-workflow';
  const MARQUE = '0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b';
  const FORME = /^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/;
  let mf: Miniflare;
  let base = '';
  let ferme = '';
  beforeAll(async () => {
    mf = new Miniflare({
      modules: true,
      scriptPath: 'dist-worker/worker.mjs',
      host: '127.0.0.1',
      port: 0,
      durableObjects: { LOGISTICS: { className: 'LogisticsDO', useSQLite: true } },
      durableObjectsPersist: mkdtempSync(join(tmpdir(), 'restauration-workflow-')),
      bindings: { RESTAURATION_CLE: CLE, SERA_OPS_SECRET: 'test-restauration-ops-workflow' },
    });
    base = (await mf.ready).origin;
    // A port open a moment ago and closed now: an answer that never comes.
    ferme = await new Promise<string>((ok) => {
      const srv = createServer();
      srv.listen(0, '127.0.0.1', () => {
        const { port } = srv.address() as { port: number };
        srv.close(() => ok(`http://127.0.0.1:${port}`));
      });
    });
  }, 60_000);
  afterAll(async () => {
    await mf?.dispose();
  });

  /** One step under `bash -e`, as the runner runs it. */
  function lancer(id: string, env: Record<string, string>): { code: number | null; sortie: string } {
    const corps = join(env['RUNNER_TEMP']!, `${id}.sh`);
    writeFileSync(corps, script(etape(id)));
    const r = spawnSync('bash', ['-e', corps], { cwd: RACINE, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', ...env } });
    return { code: r.status, sortie: `${r.stdout}${r.stderr}` };
  }
  /** The entry step for real, then the header file the key step writes: what the wait and the act find. */
  function preparer(action: string, extra: Record<string, string> = {}): string {
    const tmp = mkdtempSync(join(tmpdir(), 'restauration-acte-'));
    const evenement = join(tmp, 'event.json');
    writeFileSync(evenement, JSON.stringify({ inputs: { worker: 'logistics-service', classe: 'LOGISTICS', nom: 'logistique', action, instant: '', marque: '', ...extra } }));
    const e = lancer('entree', { RUNNER_TEMP: tmp, GITHUB_EVENT_PATH: evenement, GITHUB_RUN_ATTEMPT: '1' });
    expect(e.code, e.sortie).toBe(0);
    writeFileSync(join(tmp, 'restauration', 'entete'), `Authorization: Bearer ${CLE}\n`, { mode: 0o600 });
    const w = lancer('attente', { RUNNER_TEMP: tmp, WORKER: 'logistics-service', BASE_CUSTODY: '', BASE_LOGISTICS: base });
    expect(w.code, w.sortie).toBe(0);
    expect(w.sortie).toContain("the door opens to this run's key");
    return tmp;
  }
  // The runner always hands a step its summary file: so does this.
  const acte = (tmp: string, action: string, vers: string) =>
    lancer('acte', { RUNNER_TEMP: tmp, WORKER: 'logistics-service', ACTION: action, BASE_CUSTODY: '', BASE_LOGISTICS: vers, GITHUB_STEP_SUMMARY: join(tmp, 'resume.md') });
  const resume = (tmp: string): string => readFileSync(join(tmp, 'resume.md'), 'utf8');
  const lignesEmpreinte = (sortie: string): string[] => sortie.split('\n').filter((l) => l.startsWith('empreinte ('));
  const avant = (sortie: string): string => {
    const m = sortie.match(/^maintenant \(the bookmark just before this restore\): (\S+)$/m);
    expect(m, sortie).not.toBeNull();
    expect(m![1]).toMatch(FORME);
    return m![1]!;
  };

  it('a look: entry, wait and act against the real door print the book\'s bookmark now', () => {
    const r = acte(preparer('regarder'), 'regarder', base);
    expect(r.code, r.sortie).toBe(0);
    expect(r.sortie).toMatch(/^maintenant \(the bookmark now\): [0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/m);
  }, 120_000);

  it('a restore the storage refuses (501 restauration_indisponible): « nothing was rewound », never « may be scheduled », no restart', () => {
    const r = acte(preparer('restaurer', { marque: MARQUE }), 'restaurer', base);
    expect(r.code, r.sortie).toBe(1);
    avant(r.sortie);
    expect(r.sortie).toContain('::error::Cloudflare refused the restore — nothing was rewound (HTTP 501 restauration_indisponible');
    expect(r.sortie).not.toContain('may be scheduled');
    expect(r.sortie).not.toContain('retour (');
  }, 120_000);

  it('a restore whose answer never comes (a closed port): HTTP 000 said once, the rewind may be scheduled, and the cancel names the bookmark of just before', () => {
    const r = acte(preparer('restaurer', { marque: MARQUE }), 'restaurer', ferme);
    expect(r.code, r.sortie).toBe(1);
    const juste = avant(r.sortie);
    expect(r.sortie).toContain('(HTTP 000)');
    expect(r.sortie).not.toContain('HTTP 000000');
    expect(r.sortie).toContain('::error title=Rewind may be scheduled::');
    expect(r.sortie).toContain(`To cancel it, run again with action restaurer and marque ${juste}: that too is a rewind, and it forgets what the book wrote since that bookmark.`);
    expect(r.sortie).not.toContain('nothing was rewound');
  }, 120_000);

  /** The logistics book's fingerprint, computed here: SHA-256 of `LOGISTICS:logistique` in UTF-8. */
  const EMPREINTE = createHash('sha256').update('LOGISTICS:logistique', 'utf8').digest('hex');
  const LIGNE = `empreinte (this object's fingerprint): ${EMPREINTE}`;

  it('a look prints the object\'s fingerprint once, and the run\'s summary holds it with the act and the bookmark', () => {
    const tmp = preparer('regarder');
    const r = acte(tmp, 'regarder', base);
    expect(r.code, r.sortie).toBe(0);
    expect(lignesEmpreinte(r.sortie)).toEqual([LIGNE]);
    const m = r.sortie.match(/^maintenant \(the bookmark now\): (\S+)$/m);
    expect(m, r.sortie).not.toBeNull();
    const lignes = resume(tmp).split('\n');
    expect(lignes).toContain('### restauration: regarder on logistics-service');
    expect(lignes).toContain(`- ${LIGNE}`);
    expect(lignes).toContain(`- maintenant (the bookmark now): ${m![1]}`);
    expect(resume(tmp)).not.toContain('logistique');
  }, 120_000);

  it('a restore that goes red still leaves its fingerprint and the bookmark of just before in the summary', () => {
    const tmp = preparer('restaurer', { marque: MARQUE });
    const r = acte(tmp, 'restaurer', base);
    expect(r.code, r.sortie).toBe(1);
    expect(lignesEmpreinte(r.sortie)).toEqual([LIGNE]);
    const juste = avant(r.sortie);
    const lignes = resume(tmp).split('\n');
    expect(lignes).toContain('### restauration: restaurer on logistics-service');
    expect(lignes).toContain(`- ${LIGNE}`);
    expect(lignes).toContain(`- maintenant (the bookmark just before this restore): ${juste}`);
    expect(resume(tmp)).not.toContain('logistique');
  }, 120_000);

  it('a restart prints the fingerprint and writes it to the summary', () => {
    const tmp = preparer('redemarrer');
    const r = acte(tmp, 'redemarrer', base);
    expect(r.code, r.sortie).toBe(0);
    expect(lignesEmpreinte(r.sortie)).toEqual([LIGNE]);
    expect(resume(tmp).split('\n')).toEqual(expect.arrayContaining(['### restauration: redemarrer on logistics-service', `- ${LIGNE}`]));
  }, 120_000);
});

describe('the act, run for real with a stand-in curl that answers as told (what miniflare cannot show)', () => {
  const CLE = 'test-restauration-cle-workflow-doublure';
  const MARQUE = '0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b';
  const EMPREINTE = createHash('sha256').update('LOGISTICS:logistique', 'utf8').digest('hex');
  const AVANT = '00000001-00000002-00000003-0123456789abcdef0123456789abcdef';
  const APRES = '00000001-00000002-00000009-0123456789abcdef0123456789abcdef';
  const RETOUR = '00000001-00000002-00000004-0123456789abcdef0123456789abcdef';
  interface Reponse {
    code: number;
    corps: Record<string, unknown>;
  }
  type Scenario = Partial<Record<'regarder' | 'restaurer' | 'redemarrer', Reponse[]>>;

  /**
   * THE STAND-IN CURL, and its bounds: it reads the body file and the output file the step names, answers the
   * act's next scripted answer (the last one again once the list is used up), and records the act. It never
   * opens a socket. It stands in for the door only where miniflare cannot answer: a bookmark that does not
   * move, a fingerprint field holding something else.
   */
  function doublure(tmp: string, scenario: Scenario): Record<string, string> {
    const bin = join(tmp, 'bin');
    mkdirSync(bin);
    const fichier = join(tmp, 'scenario.json');
    writeFileSync(fichier, JSON.stringify(scenario));
    writeFileSync(join(tmp, 'appels'), '');
    writeFileSync(
      join(bin, 'curl'),
      [
        '#!/usr/bin/env node',
        "const fs = require('fs');",
        'const a = process.argv.slice(2);',
        "const sortie = a[a.indexOf('-o') + 1];",
        "const corps = JSON.parse(fs.readFileSync(a[a.indexOf('--data-binary') + 1].slice(1), 'utf8'));",
        "const scenario = JSON.parse(fs.readFileSync(process.env.SCENARIO, 'utf8'));",
        "const n = process.env.SCENARIO + '.n';",
        "const etat = fs.existsSync(n) ? JSON.parse(fs.readFileSync(n, 'utf8')) : {};",
        'const k = etat[corps.action] ?? 0;',
        'etat[corps.action] = k + 1;',
        'fs.writeFileSync(n, JSON.stringify(etat));',
        "fs.appendFileSync(process.env.APPELS, corps.action + '\\n');",
        'const liste = scenario[corps.action];',
        'const r = liste[Math.min(k, liste.length - 1)];',
        'fs.writeFileSync(sortie, JSON.stringify(r.corps));',
        'process.stdout.write(String(r.code));',
        '',
      ].join('\n'),
    );
    chmodSync(join(bin, 'curl'), 0o755);
    return { PATH: `${bin}:${process.env['PATH'] ?? ''}`, SCENARIO: fichier, APPELS: join(tmp, 'appels') };
  }
  function lancer(id: string, env: Record<string, string>): { code: number | null; sortie: string } {
    const corps = join(env['RUNNER_TEMP']!, `${id}.sh`);
    writeFileSync(corps, script(etape(id)));
    const r = spawnSync('bash', ['-e', corps], { cwd: RACINE, encoding: 'utf8', env: { PATH: process.env['PATH'] ?? '', ...env } });
    return { code: r.status, sortie: `${r.stdout}${r.stderr}` };
  }
  /** The entry step and the wait for real, then the act, every answer from the stand-in. */
  function courir(action: string, scenario: Scenario, extra: Record<string, string> = {}): { code: number | null; sortie: string; resume: string; appels: string[] } {
    const tmp = mkdtempSync(join(tmpdir(), 'restauration-doublure-'));
    const evenement = join(tmp, 'event.json');
    writeFileSync(evenement, JSON.stringify({ inputs: { worker: 'logistics-service', classe: 'LOGISTICS', nom: 'logistique', action, instant: '', marque: '', ...extra } }));
    const e = lancer('entree', { RUNNER_TEMP: tmp, GITHUB_EVENT_PATH: evenement, GITHUB_RUN_ATTEMPT: '1' });
    expect(e.code, e.sortie).toBe(0);
    writeFileSync(join(tmp, 'restauration', 'entete'), `Authorization: Bearer ${CLE}\n`, { mode: 0o600 });
    const env = { ...doublure(tmp, scenario), RUNNER_TEMP: tmp, WORKER: 'logistics-service', BASE_CUSTODY: '', BASE_LOGISTICS: 'http://doublure.invalid' };
    const w = lancer('attente', env);
    expect(w.code, w.sortie).toBe(0);
    const resume = join(tmp, 'resume.md');
    const r = lancer('acte', { ...env, ACTION: action, GITHUB_STEP_SUMMARY: resume });
    return {
      code: r.code,
      sortie: r.sortie,
      resume: existsSync(resume) ? readFileSync(resume, 'utf8') : '',
      appels: readFileSync(join(tmp, 'appels'), 'utf8').split('\n').filter((l) => l !== ''),
    };
  }
  /** A look's answer; `null` leaves the fingerprint field out, as a release from before it answers. */
  const look = (maintenant: string, empreinte: unknown = EMPREINTE): Reponse => ({ code: 200, corps: { ok: true, maintenant, ...(empreinte === null ? {} : { empreinte }) } });

  it.each([
    { label: 'the name itself', valeur: 'logistique' },
    { label: 'upper-case hex', valeur: EMPREINTE.toUpperCase() },
    { label: '63 hex', valeur: EMPREINTE.slice(1) },
    { label: '64 hex and a line feed', valeur: `${EMPREINTE}\n` },
  ])('a fingerprint field holding $label is never printed: the run says it has no fingerprint and the look goes on', ({ valeur }) => {
    const r = courir('regarder', { regarder: [look(AVANT, valeur)] });
    expect(r.code, r.sortie).toBe(0);
    expect(r.sortie).not.toContain('empreinte (');
    expect(r.sortie).not.toContain('logistique');
    expect(r.sortie.toLowerCase()).not.toContain(EMPREINTE.slice(1));
    expect(r.sortie).toContain('::warning title=No fingerprint::');
    expect(r.sortie).toContain(`maintenant (the bookmark now): ${AVANT}`);
    expect(r.resume).not.toContain('logistique');
    expect(r.resume.toLowerCase()).not.toContain(EMPREINTE.slice(1));
  }, 60_000);

  it('a 64-hex value is let through for the fingerprint field alone: in a bookmark field it is never printed', () => {
    const r = courir('regarder', { regarder: [look(EMPREINTE)] });
    expect(r.code, r.sortie).toBe(0);
    expect(r.sortie.split('\n').filter((l) => l.includes(EMPREINTE))).toEqual([`empreinte (this object's fingerprint): ${EMPREINTE}`]);
    expect(r.sortie).toContain('maintenant (the bookmark now): \n');
  }, 60_000);

  it.each(['regarder', 'redemarrer'])('a look with no fingerprint (a live release from before it): %s warns and goes on', (action) => {
    const r = courir(action, { regarder: [look(AVANT, null)], redemarrer: [{ code: 202, corps: { ok: true, redemarre: true } }] });
    expect(r.code, r.sortie).toBe(0);
    expect(r.sortie).toContain('::warning title=No fingerprint::');
    expect(r.sortie).not.toContain('empreinte (');
    expect(r.resume).toContain(`### restauration: ${action} on logistics-service`);
  }, 60_000);

  const restauration = (apres: string): Scenario => ({
    regarder: [look(AVANT), look(apres)],
    restaurer: [{ code: 200, corps: { ok: true, retour: RETOUR, empreinte: EMPREINTE } }],
    redemarrer: [{ code: 202, corps: { ok: true, redemarre: true, empreinte: EMPREINTE } }],
  });

  it('a restore whose book still reads the bookmark of just before after its restart: red, still waiting, both ways out, and no « after » line', () => {
    const r = courir('restaurer', restauration(AVANT), { marque: MARQUE });
    expect(r.code, r.sortie).toBe(1);
    expect(r.appels).toEqual(['regarder', 'restaurer', 'redemarrer', 'regarder']);
    const ligne = r.sortie.split('\n').find((l) => l.startsWith('::error') && l.includes('the rewind is still waiting: the book has not restarted'));
    expect(ligne, r.sortie).toBeDefined();
    expect(ligne).toBe(
      `::error title=Rewind still waiting::the rewind is still waiting: the book has not restarted (its bookmark is still ${AVANT}), and taking this run's key off at its end makes a new version of the service, which can be that start. To make it happen now, run again with action redemarrer. To cancel it, run again with action restaurer and marque ${RETOUR}: that too is a rewind, and it forgets what the book wrote since that bookmark.`,
    );
    expect(ligne).toContain('To make it happen now, run again with action redemarrer.');
    expect(ligne).toContain(`To cancel it, run again with action restaurer and marque ${RETOUR}: that too is a rewind, and it forgets what the book wrote since that bookmark.`);
    expect(r.sortie).not.toContain('the bookmark after the restore');
    expect(r.resume.split('\n')).toEqual(
      expect.arrayContaining([
        `- empreinte (this object's fingerprint): ${EMPREINTE}`,
        `- maintenant (the bookmark just before this restore): ${AVANT}`,
        `- retour (the bookmark just before this restore): ${RETOUR}`,
      ]),
    );
  }, 60_000);

  it('a restore whose book moved after its restart: green, and the « after » bookmark printed and summed up', () => {
    const r = courir('restaurer', restauration(APRES), { marque: MARQUE });
    expect(r.code, r.sortie).toBe(0);
    expect(r.sortie).not.toContain('still waiting');
    expect(r.sortie).toContain(`maintenant (the bookmark after the restore): ${APRES}`);
    expect(r.resume.split('\n')).toContain(`- maintenant (the bookmark after the restore): ${APRES}`);
  }, 60_000);
});

describe('the repository\'s own release gates pass it, untouched', () => {
  it.each(['deploy-chain-locked.mjs', 'deploy-tool-pinned.mjs'])('%s', (gate) => {
    expect(existsSync(FICHIER), FICHIER).toBe(true);
    const r = spawnSync(process.execPath, [join('scripts', 'gates', gate), join('.github', 'workflows', 'restauration.yml')], { cwd: RACINE, encoding: 'utf8' });
    expect(r.status, `${r.stdout}${r.stderr}`).toBe(0);
  });
});

describe('the entry step, run for real: the mask comes first, and a wrong request stops before any key exists', () => {
  const NOM = 'ord-quote-0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
  const MARQUE = '0000007b-0000b26e-00001538-0c3e87bb37b3db5cc52eedb93cd3b96b';
  interface Course {
    code: number | null;
    sortie: string[];
    dossier: string;
    env: string;
  }
  function courir(inputs: Record<string, string>, tentative = '1'): Course {
    const tmp = mkdtempSync(join(tmpdir(), 'restauration-entree-'));
    const evenement = join(tmp, 'event.json');
    writeFileSync(evenement, JSON.stringify({ inputs: { instant: '', marque: '', ...inputs } }));
    const env = join(tmp, 'github_env');
    writeFileSync(env, '');
    const corps = join(tmp, 'entree.sh');
    writeFileSync(corps, script(etape('entree')));
    const r = spawnSync('bash', ['-e', corps], {
      cwd: RACINE,
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '', GITHUB_EVENT_PATH: evenement, RUNNER_TEMP: tmp, GITHUB_ENV: env, GITHUB_RUN_ATTEMPT: tentative },
    });
    return { code: r.status, sortie: `${r.stdout}`.split('\n').filter((l) => l !== ''), dossier: join(tmp, 'restauration'), env: readFileSync(env, 'utf8') };
  }
  const lireJson = (f: string): unknown => JSON.parse(readFileSync(f, 'utf8'));

  it('a good look: the first line hides the name, the name is in no other line, the bodies are written 600', () => {
    const c = courir({ worker: 'custody-service', classe: 'CUSTODY', nom: NOM, action: 'regarder' });
    expect(c.code, c.sortie.join('\n')).toBe(0);
    expect(c.sortie[0]).toBe(`::add-mask::${NOM}`);
    expect(c.sortie.slice(1).filter((l) => l.includes(NOM))).toEqual([]);
    expect(c.env.includes(NOM)).toBe(false);
    expect(lireJson(join(c.dossier, 'regarder.json'))).toEqual({ classe: 'CUSTODY', nom: NOM, action: 'regarder' });
    expect(lireJson(join(c.dossier, 'acte.json'))).toEqual({ classe: 'CUSTODY', nom: NOM, action: 'regarder' });
    for (const f of ['regarder.json', 'acte.json']) expect(statSync(join(c.dossier, f)).mode & 0o777, f).toBe(0o600);
  });

  it('a restore: the act carries the bookmark; the restart and the second look are written beside it', () => {
    const c = courir({ worker: 'logistics-service', classe: 'LOGISTICS', nom: 'logistique', action: 'restaurer', marque: MARQUE });
    expect(c.code, c.sortie.join('\n')).toBe(0);
    expect(c.sortie[0]).toBe('::add-mask::logistique');
    expect(lireJson(join(c.dossier, 'acte.json'))).toEqual({ classe: 'LOGISTICS', nom: 'logistique', action: 'restaurer', marque: MARQUE });
    expect(lireJson(join(c.dossier, 'redemarrer.json'))).toEqual({ classe: 'LOGISTICS', nom: 'logistique', action: 'redemarrer' });
    expect(lireJson(join(c.dossier, 'regarder.json'))).toEqual({ classe: 'LOGISTICS', nom: 'logistique', action: 'regarder' });
  });

  it('a look at a moment carries it as given', () => {
    const instant = '2026-11-20T10:00:00.000Z';
    const c = courir({ worker: 'custody-service', classe: 'CUSTODY', nom: NOM, action: 'regarder', instant });
    expect(c.code, c.sortie.join('\n')).toBe(0);
    expect(lireJson(join(c.dossier, 'acte.json'))).toEqual({ classe: 'CUSTODY', nom: NOM, action: 'regarder', instant });
  });

  it('a Re-run of a restore is refused before any key exists: the same inputs would rewind again to the same old bookmark', () => {
    const c = courir({ worker: 'logistics-service', classe: 'LOGISTICS', nom: 'logistique', action: 'restaurer', marque: MARQUE }, '2');
    expect(c.code, c.sortie.join('\n')).toBe(1);
    expect(c.sortie[0]).toBe('::add-mask::logistique');
    expect(c.sortie.find((l) => l.startsWith('::error'))).toContain('start a new run; Re-run would rewind again');
    expect(existsSync(join(c.dossier, 'acte.json'))).toBe(false);
  });

  it.each(['regarder', 'redemarrer'])('a Re-run of %s is allowed: it rewinds nothing', (action) => {
    const c = courir({ worker: 'logistics-service', classe: 'LOGISTICS', nom: 'logistique', action }, '2');
    expect(c.code, c.sortie.join('\n')).toBe(0);
  });

  it('a % in the name is escaped for the runner, so what is hidden is the name exactly as pasted', () => {
    const nom = 'ord-%0A-%25-%0D-x';
    const c = courir({ worker: 'custody-service', classe: 'CUSTODY', nom, action: 'regarder' });
    expect(c.code, c.sortie.join('\n')).toBe(0);
    expect(c.sortie[0]).toBe('::add-mask::ord-%250A-%2525-%250D-x');
    expect(lireJson(join(c.dossier, 'acte.json'))).toEqual({ classe: 'CUSTODY', nom, action: 'regarder' });
  });

  it.each([
    { label: 'a class of the other Worker', inputs: { worker: 'logistics-service', classe: 'CUSTODY', nom: NOM, action: 'regarder' } },
    { label: 'the package claim, which no door opens', inputs: { worker: 'custody-service', classe: 'PACKAGE_CLAIM', nom: NOM, action: 'regarder' } },
    { label: 'an unknown Worker', inputs: { worker: 'media-service', classe: 'CUSTODY', nom: NOM, action: 'regarder' } },
    { label: 'an unknown act', inputs: { worker: 'custody-service', classe: 'CUSTODY', nom: NOM, action: 'effacer' } },
    { label: 'a restore with no bookmark', inputs: { worker: 'custody-service', classe: 'CUSTODY', nom: NOM, action: 'restaurer' } },
    { label: 'a malformed bookmark', inputs: { worker: 'custody-service', classe: 'CUSTODY', nom: NOM, action: 'restaurer', marque: 'abc' } },
    { label: 'a bookmark on a look', inputs: { worker: 'custody-service', classe: 'CUSTODY', nom: NOM, action: 'regarder', marque: MARQUE } },
    { label: 'a moment on a restore', inputs: { worker: 'custody-service', classe: 'CUSTODY', nom: NOM, action: 'restaurer', marque: MARQUE, instant: '2026-11-20T10:00:00.000Z' } },
    { label: 'a moment that is not a date', inputs: { worker: 'custody-service', classe: 'CUSTODY', nom: NOM, action: 'regarder', instant: 'hier' } },
    { label: 'a name of 201 characters', inputs: { worker: 'custody-service', classe: 'CUSTODY', nom: 'n'.repeat(201), action: 'regarder' } },
  ])('$label: refused with exit 1, the name hidden first, no body written', ({ inputs }) => {
    const c = courir(inputs);
    expect(c.code).toBe(1);
    expect(c.sortie[0]).toBe(`::add-mask::${inputs.nom}`);
    expect(c.sortie.some((l) => l.startsWith('::error'))).toBe(true);
    expect(c.sortie.slice(1).filter((l) => l.includes(inputs.nom))).toEqual([]);
    expect(existsSync(join(c.dossier, 'acte.json'))).toBe(false);
  });

  it('an empty name: refused with exit 1, no body written', () => {
    const c = courir({ worker: 'custody-service', classe: 'CUSTODY', nom: '', action: 'regarder' });
    expect(c.code).toBe(1);
    expect(c.sortie.some((l) => l.startsWith('::error'))).toBe(true);
    expect(existsSync(join(c.dossier, 'acte.json'))).toBe(false);
  });

  // A name never holds a line break: every line read is hidden first, then ANY CR or LF is refused.
  it.each([
    { label: 'a line feed', nom: 'ord-ligne-un\nord-ligne-deux' },
    { label: 'a carriage return', nom: 'ord-ligne-un\rord-ligne-deux' },
    { label: 'a CR LF pair', nom: 'ord-ligne-un\r\nord-ligne-deux' },
    { label: 'a trailing line feed', nom: 'ord-ligne-un\n' },
  ])('a name holding $label: each line hidden before anything else is said, then refused with exit 1', ({ nom }) => {
    const c = courir({ worker: 'custody-service', classe: 'CUSTODY', nom, action: 'regarder' });
    expect(c.code).toBe(1);
    const parts = nom.split(/\r\n|\r|\n/).filter((p) => p !== '');
    expect(c.sortie.slice(0, parts.length)).toEqual(parts.map((p) => `::add-mask::${p}`));
    expect(c.sortie.slice(parts.length).filter((l) => l.includes('ord-ligne'))).toEqual([]);
    expect(c.sortie.some((l) => l.startsWith('::error'))).toBe(true);
    expect(existsSync(join(c.dossier, 'acte.json'))).toBe(false);
  });
});
