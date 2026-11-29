// PLANTED NEGATIVE FIXTURE (v6) — the door state written by hand as a
// bracketed key inside an object literal, with no provider signal. The
// no-rider-asserted-payment gate must catch it with exit 1.
export function ouvrirPorteParCleEntreCrochets(spine: Record<string, unknown>): void {
  Object.assign(spine, { ['doorPaymentConfirmed']: true });
}
