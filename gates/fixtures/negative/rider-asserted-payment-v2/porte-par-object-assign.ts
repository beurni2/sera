// PLANTED NEGATIVE FIXTURE (v2) — the door state written by hand through
// Object.assign, with no provider signal. The no-rider-asserted-payment gate
// must catch it with exit 1.
export function ouvrirPorteParAssign(spine: Record<string, unknown>): void {
  Object.assign(spine, { doorPaymentConfirmed: true });
}
