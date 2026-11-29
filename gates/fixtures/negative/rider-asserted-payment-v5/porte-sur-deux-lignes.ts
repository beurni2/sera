// PLANTED NEGATIVE FIXTURE (v5) — the door state written by hand with the
// assignment split over two lines, with no provider signal. The
// no-rider-asserted-payment gate must catch it with exit 1.
export function ouvrirPorteSurDeuxLignes(spine: { doorPaymentConfirmed: boolean }): void {
  spine.doorPaymentConfirmed
    = true;
}
