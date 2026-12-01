import type { Miniflare } from 'miniflare';

type Json = Record<string, unknown>;

/**
 * THE TEST HARNESS'S ROAD TO THE REAL CUSTODY OBJECT — never a deployed door.
 *
 * A test whose subject is the custody object's own rule for an act (or that
 * needs the object in a state only that act reaches, such as the buyer's
 * window having passed) sends the act here: the very request the router
 * builds for the object — the path without its door prefix, the body as
 * sent, the object's name in `X-Custody-Object`, and no rider header, so the
 * act is founder-attested exactly as on the founder's door — through
 * Miniflare's own handle on the `CUSTODY` namespace. Nothing here answers in
 * the object's place, and no deployed Worker has this road: the router's
 * founder door refuses these acts by name (`404 not_found`) and opens only
 * the file's reads, the buyer-code unlock and « Colis perdu ».
 */
export async function objetCustody(mf: Miniflare, method: string, path: string, body?: unknown): Promise<{ status: number; text: string; json: Json }> {
  const url = new URL(`https://custody${path}`);
  // Named as the router names it: the query first, then the body.
  const fromQuery = url.searchParams.get('orderId')?.trim() ?? '';
  const fromBody = body !== null && typeof body === 'object' ? (body as Json)['orderId'] : undefined;
  const orderId = fromQuery !== '' ? fromQuery : typeof fromBody === 'string' ? fromBody.trim() : '';
  if (orderId === '') throw new Error(`objetCustody: ${path} names no order`);
  const ns = await mf.getDurableObjectNamespace('CUSTODY');
  const res = await ns.get(ns.idFromName(orderId)).fetch(url.toString(), {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Custody-Object': orderId },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: Json = {};
  try { json = JSON.parse(text) as Json; } catch { /* non-JSON */ }
  return { status: res.status, text, json };
}
