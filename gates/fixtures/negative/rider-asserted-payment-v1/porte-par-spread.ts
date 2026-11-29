// PLANTED NEGATIVE FIXTURE (v1) — the door state written by hand through an
// object spread, with no provider signal. The no-rider-asserted-payment gate
// must catch it with exit 1.
export function ouvrirPorteParSpread(spine: Record<string, unknown>): Record<string, unknown> {
  return { ...spine, doorPaymentConfirmed: true };
}
