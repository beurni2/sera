// PLANTED NEGATIVE FIXTURE (v4) — the door state written by hand through a
// bracket with double quotes, with no provider signal. The
// no-rider-asserted-payment gate must catch it with exit 1.
export function ouvrirPorteParCrochets(spine: Record<string, unknown>): void {
  spine["doorPaymentConfirmed"] = true;
}
