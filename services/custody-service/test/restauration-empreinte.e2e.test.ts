import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Miniflare } from 'miniflare';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * ═══ RESTAURATION — a rewind names its object by fingerprint, and a restart is confirmed or said as not ═══
 *
 * The fingerprint is the SHA-256 of `<classe>:<nom>` in UTF-8, lowercase hex:
 * the same object always gives the same fingerprint, so a later look can be
 * matched to an earlier rewind without the name ever being written down.
 *
 * A restart is the object aborting itself for the rewind; the door says
 * « restarted » only when the stub call failed in exactly that way.
 *
 * All on the real Worker bundle. THE STAND-IN OBJECTS, and their bounds: only
 * the object behind the CUSTODY binding is replaced, never the door, and only
 * to make the stub call fail in ways the real object never does. Each one
 * fails in one shape this runtime gives a caller (pinned by the first block
 * below against the real object): a thrown error carries no reset mark; an
 * abort carries the reset mark and its own reason as the message.
 */

type Json = Record<string, unknown>;
interface Reponse {
  status: number;
  json: Json;
}

const CLE = 'test-restauration-cle-empreinte-custody';
const SERVICE = 'custody-service';
const empreinte = (classe: string, nom: string): string => createHash('sha256').update(`${classe}:${nom}`, 'utf8').digest('hex');

const workers: Miniflare[] = [];
afterAll(async () => {
  await Promise.all(workers.splice(0).map((m) => m.dispose()));
});

const REEL = { scriptPath: 'dist-worker/worker.mjs', compatibilityDate: '2025-07-05', compatibilityFlags: ['nodejs_compat'] };

async function lire(res: { status: number; text(): Promise<string> }): Promise<Reponse> {
  const text = await res.text();
  let json: Json = {};
  try {
    json = JSON.parse(text) as Json;
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

async function porte(m: Miniflare, body: unknown, cid?: string): Promise<Reponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', Authorization: `Bearer ${CLE}` };
  if (cid !== undefined) headers['x-correlation-id'] = cid;
  return lire(await m.dispatchFetch('http://custody/ops/restauration', { method: 'POST', headers, body: JSON.stringify(body) }));
}

/** The stand-in objects, one way to fail each. */
const DOUBLURES = `
export class Jette { constructor(state) { this.state = state; } async fetch() { throw new Error('panne'); } }
export class MemeMot { constructor(state) { this.state = state; } async fetch() { throw new Error('restauration'); } }
export class AutreRaison { constructor(state) { this.state = state; } async fetch() { this.state.abort('autre'); return new Response('jamais'); } }
export default { fetch() { return new Response('doublures'); } };
`;

/** The real door, with CUSTODY bound to one stand-in object. */
function bootDoublure(classe: string): Miniflare {
  const mf = new Miniflare({
    workers: [
      {
        name: 'custody',
        modules: true,
        ...REEL,
        durableObjects: {
          CUSTODY: { className: classe, scriptName: 'doublures' },
          PACKAGE_CLAIM: { className: 'PackageClaimDO', useSQLite: true },
        },
        bindings: { RESTAURATION_CLE: CLE },
      },
      { name: 'doublures', modules: true, script: DOUBLURES, compatibilityDate: '2025-07-05' },
    ],
    durableObjectsPersist: mkdtempSync(join(tmpdir(), 'custody-empreinte-doublure-')),
  });
  workers.push(mf);
  return mf;
}

describe('what the stub call\'s failure looks like, measured on this runtime (the premise of « restarted »)', () => {
  it('the real custody file\'s restart fails the call with its own reason and the reset mark; each stand-in differs', async () => {
    const SONDE = `
      export default { async fetch(req, env) {
        const ns = env[new URL(req.url).searchParams.get('b')];
        try {
          const r = await ns.get(ns.idFromName('sonde')).fetch('https://r/__restauration/redemarrer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
          return Response.json({ repondu: r.status });
        } catch (e) {
          return Response.json({ erreur: e instanceof Error, message: e.message, reset: e.durableObjectReset === true });
        }
      } };`;
    const mf = new Miniflare({
      workers: [
        {
          name: 'sonde',
          modules: true,
          script: SONDE,
          compatibilityDate: '2025-07-05',
          durableObjects: {
            REEL: { className: 'CustodyDO', scriptName: 'custody', useSQLite: true },
            JETTE: { className: 'Jette', scriptName: 'doublures' },
            MEME_MOT: { className: 'MemeMot', scriptName: 'doublures' },
            AUTRE_RAISON: { className: 'AutreRaison', scriptName: 'doublures' },
          },
        },
        { name: 'custody', modules: true, ...REEL },
        { name: 'doublures', modules: true, script: DOUBLURES, compatibilityDate: '2025-07-05' },
      ],
      durableObjectsPersist: mkdtempSync(join(tmpdir(), 'custody-empreinte-sonde-')),
    });
    workers.push(mf);
    const forme = async (b: string): Promise<Json> => (await (await mf.dispatchFetch(`http://sonde/?b=${b}`)).json()) as Json;
    expect(await forme('REEL')).toEqual({ erreur: true, message: 'restauration', reset: true });
    expect(await forme('JETTE')).toEqual({ erreur: true, message: 'panne', reset: false });
    expect(await forme('MEME_MOT')).toEqual({ erreur: true, message: 'restauration', reset: false });
    expect(await forme('AUTRE_RAISON')).toEqual({ erreur: true, message: 'autre', reset: true });
  }, 60_000);
});

describe('a restart is confirmed only when the custody file aborted itself for the rewind', () => {
  const NOM = 'ord-restauration-empreinte-custody';
  const NON_CONFIRME = { ok: false, raison: 'redemarrage_non_confirme' };

  it('the real file: 202, restarted, with its fingerprint', async () => {
    const mf = new Miniflare({
      modules: true,
      ...REEL,
      durableObjects: { CUSTODY: { className: 'CustodyDO', useSQLite: true }, PACKAGE_CLAIM: { className: 'PackageClaimDO', useSQLite: true } },
      durableObjectsPersist: mkdtempSync(join(tmpdir(), 'custody-empreinte-reel-')),
      bindings: { RESTAURATION_CLE: CLE },
    });
    workers.push(mf);
    expect(await porte(mf, { classe: 'CUSTODY', nom: NOM, action: 'redemarrer' })).toEqual({
      status: 202,
      json: { ok: true, redemarre: true, empreinte: empreinte('CUSTODY', NOM) },
    });
  }, 60_000);

  it.each([
    { label: 'the object threw', classe: 'Jette' },
    { label: 'the object threw an error whose words are the rewind\'s reason, with no reset', classe: 'MemeMot' },
    { label: 'the object was reset for another reason', classe: 'AutreRaison' },
  ])('$label: 503 « not confirmed », never « restarted »', async ({ classe }) => {
    const mf = bootDoublure(classe);
    expect(await porte(mf, { classe: 'CUSTODY', nom: NOM, action: 'redemarrer' })).toEqual({ status: 503, json: NON_CONFIRME });
  }, 60_000);

  it('a look that fails keeps its own answer: 503 objet_indisponible', async () => {
    const mf = bootDoublure('Jette');
    expect(await porte(mf, { classe: 'CUSTODY', nom: NOM, action: 'regarder' })).toEqual({ status: 503, json: { ok: false, raison: 'objet_indisponible' } });
  }, 60_000);
});

describe('the fingerprint is taken over the name\'s UTF-8 bytes, in the answer and in the one log line', () => {
  it('a name holding letters outside ASCII: the same fingerprint in the answer and the line, and the name in neither', async () => {
    const NOM = 'ord-restauration-é-ü-ß';
    const journal: string[] = [];
    const mf = new Miniflare({
      modules: true,
      ...REEL,
      durableObjects: { CUSTODY: { className: 'CustodyDO', useSQLite: true }, PACKAGE_CLAIM: { className: 'PackageClaimDO', useSQLite: true } },
      durableObjectsPersist: mkdtempSync(join(tmpdir(), 'custody-empreinte-utf8-')),
      bindings: { RESTAURATION_CLE: CLE },
      structuredWorkerdLogs: true,
      handleStructuredLogs: ({ message }: { message: string }) => {
        journal.push(message);
      },
    });
    workers.push(mf);
    const attendue = empreinte('CUSTODY', NOM);
    // Not the same bytes as UTF-16 or Latin-1: a door hashing anything but UTF-8 gives another value.
    expect(attendue).not.toBe(createHash('sha256').update(`CUSTODY:${NOM}`, 'latin1').digest('hex'));
    const cid = 'corr-rst-empreinte-utf8';
    expect(await porte(mf, { classe: 'CUSTODY', nom: NOM, action: 'regarder' }, cid)).toEqual({
      status: 200,
      json: { ok: true, maintenant: '00000000-00000000-00000000-00000000000000000000000000000000', empreinte: attendue },
    });
    const fin = Date.now() + 8_000;
    const lignes = (): Json[] => journal.map((t) => JSON.parse(t) as Json).filter((l) => l['msg'] === 'request' && l['correlation_id'] === cid);
    while (lignes().length === 0 && Date.now() < fin) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 250));
    expect(lignes()).toEqual([
      {
        ts: expect.any(String),
        level: 'info',
        correlation_id: cid,
        service: SERVICE,
        msg: 'request',
        route: '/ops/restauration',
        method: 'POST',
        status: 200,
        durationMs: expect.any(Number),
        classe: 'CUSTODY',
        action: 'regarder',
        empreinte: attendue,
      },
    ]);
    for (const brut of journal) expect(brut.includes('ord-restauration-'), brut).toBe(false);
  }, 60_000);
});
