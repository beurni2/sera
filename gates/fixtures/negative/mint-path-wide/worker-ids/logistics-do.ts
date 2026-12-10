// NEGATIVE FIXTURE: an id minted from Math.random in a file the old name
// filter never read — the mint-path gate MUST fail on this. Never imported.
export function nouvelAppel(): string {
  return 'sos-' + Math.random().toString(16).slice(2);
}
