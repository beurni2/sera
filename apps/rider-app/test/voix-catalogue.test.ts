import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * ═══ ONE VOICE ON EVERY LINE THE RIDER READS ═══
 *
 * French Voice Standard (Contract §10.5) as the founder approved it for this
 * catalog: the rider is addressed as « vous » on every line, never « tu »; the
 * reseller's customer is « la cliente »; and a money line names who confirms
 * a payment (the operator), never « le réseau » — the same word the screens
 * use for the phone's signal. The copy-lint judges reading level and banned
 * words; these three are this catalog's own, kept here.
 */

type Entree = { key: string; fr: string; register: string };
const catalogue = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'i18n/catalog.json'), 'utf8')) as Entree[];

/** « tu », its pronouns and possessives, the elided « t' », and the two familiar imperatives this catalog used. */
const TU = /(?<!\p{L})(?:tu|toi|te|ton|ta|tes|tien|tienne)(?!\p{L})|(?<!\p{L})t['’](?=\p{L})|(?<!\p{L})(?:Dis-nous|Prends)(?!\p{L})/u;
/** The masculine « client(s) »; « cliente(s) » does not match. */
const CLIENT = /(?<!\p{L})clients?(?!\p{L})/iu;
const RESEAU = /réseau/i;

function ecarts(entrees: readonly Entree[]): string[] {
  const out: string[] = [];
  for (const e of entrees) {
    if (TU.test(e.fr)) out.push(`${e.key} [tu] ${e.fr}`);
    if (CLIENT.test(e.fr)) out.push(`${e.key} [client] ${e.fr}`);
    if (e.register === 'money' && RESEAU.test(e.fr)) out.push(`${e.key} [réseau] ${e.fr}`);
  }
  return out;
}

describe('the rider catalog speaks in one voice', () => {
  it('no « tu », no masculine « client », no « réseau » on a money line', () => {
    expect(catalogue.length, 'the catalog did not load').toBeGreaterThan(300);
    expect(ecarts(catalogue)).toEqual([]);
  });

  it('CONTROL: each rule catches its plant', () => {
    const plante = (fr: string, register = 'neutral'): Entree => ({ key: 'plante', fr, register });
    expect(ecarts([plante('Dis-nous ce qui bloque.')])).toHaveLength(1);
    expect(ecarts([plante('Prends la route. Les courses t’attendent.')])).toHaveLength(1);
    expect(ecarts([plante('Deux codes : le tien et celui du vendeur.')])).toHaveLength(1);
    expect(ecarts([plante('Le colis reste avec toi.')])).toHaveLength(1);
    expect(ecarts([plante('Client absent')])).toHaveLength(1);
    expect(ecarts([plante('Aucun frais pour le client.')])).toHaveLength(1);
    expect(ecarts([plante('Le réseau seul confirme.', 'money')])).toHaveLength(1);
  });

  it('CONTROL: the approved lines and ordinary French pass', () => {
    const passe = (fr: string, register = 'neutral') => ecarts([{ key: 'ok', fr, register }]);
    for (const fr of [
      'Dites-nous ce qui bloque.',
      'Cliente absente',
      'Aucun frais pour la cliente.',
      'Un seul arrêt. Rien d’autre en tête.',
      'La livraison s’arrête ici.',
      'Restez où vous êtes si c’est sûr.',
      'La quantité est complète',
    ]) expect(passe(fr), fr).toEqual([]);
    expect(passe('Pas de réseau.'), 'the signal is not a money line').toEqual([]);
  });
});
