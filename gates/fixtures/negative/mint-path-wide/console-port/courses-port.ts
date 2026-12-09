// NEGATIVE FIXTURE: an id minted from Math.random in a file the old name
// filter never read — the mint-path gate MUST fail on this. Never imported.
export function renvoyer(orderId: string) {
  return { orderId, command_id: `renvoi-${Math.random().toString(36).slice(2)}` };
}
