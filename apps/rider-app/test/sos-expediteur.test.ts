import { describe, expect, it } from 'vitest';
import { resolveSosSender } from '../src/net/sos-wire';
import { SOS_RAISE_KIND, type SosRaiseIntent } from '../src/offline/sos';
import type { CommandId } from '../src/offline/commandId';
import type { OutboxEntry } from '../src/offline/outbox';

/**
 * ═══ AN ALERT LEAVES UNDER THE NAME OF THE RIDER WHO RAISED IT, OR UNDER NONE ═══
 *
 * The phone sends a waiting alert through the rider door only when the rider
 * signed in now is the rider who raised it. Any other alert — raised by
 * another rider on this phone, or raised with no one signed in — leaves
 * through the door for alerts with no name, under the phone's own id, with
 * the same command id. It is never sent under another rider's code.
 */

const PHONE = 'phone-partage-1';
type Call = { path: string; auth: string | null; body: Record<string, unknown> };

function sender(code: string | null, riderId: string | null, calls: Call[]) {
  return resolveSosSender({
    base: 'http://logistics.test',
    code,
    riderId,
    phoneId: async () => PHONE,
    onUnauthorized: () => undefined,
    onRefus: () => undefined,
    fetchFn: async (input: string, init?: RequestInit) => {
      const auth = ((init?.headers ?? {}) as Record<string, string>)['Authorization'] ?? null;
      calls.push({ path: new URL(input).pathname, auth, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
      return new Response(JSON.stringify({ ok: true, duplicate: false }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  } as Parameters<typeof resolveSosSender>[0]);
}

function alerte(riderId: string, activeCourseId: string | null): OutboxEntry {
  const payload: SosRaiseIntent = { riderId, hours: 'in_hours', onShift: true, activeCourseId, raisedAt: '2026-12-08T09:00:00.000Z' } as SosRaiseIntent;
  return { commandId: `cmd-${riderId || 'personne'}` as CommandId, kind: SOS_RAISE_KIND, payload, status: 'pending' };
}

describe('which door a waiting alert takes', () => {
  it('raised by the rider signed in now: the rider door, under his code', async () => {
    const calls: Call[] = [];
    expect(await sender('SR-AAAA', 'rider-a', calls)(alerte('rider-a', 'ord-a'))).toBe('applied');
    expect(calls.map((c) => [c.path, c.auth])).toEqual([['/rider/sos', 'Bearer SR-AAAA']]);
  });

  it('raised by another rider of this phone: the door with no name, same command id, no code, no course, no rider', async () => {
    const calls: Call[] = [];
    await sender('SR-BBBB', 'rider-b', calls)(alerte('rider-a', 'ord-a'));
    expect(calls.map((c) => [c.path, c.auth])).toEqual([['/sos/inconnu', null]]);
    expect(calls[0]!.body).toMatchObject({ command_id: 'cmd-rider-a', phoneId: PHONE });
    expect(calls[0]!.body['activeCourseId']).toBeUndefined();
    expect(calls[0]!.body['riderId']).toBeUndefined();
  });

  it('raised with no one signed in, sent once a rider is: the door with no name', async () => {
    const calls: Call[] = [];
    await sender('SR-BBBB', 'rider-b', calls)(alerte('', null));
    expect(calls.map((c) => [c.path, c.auth])).toEqual([['/sos/inconnu', null]]);
  });
});
