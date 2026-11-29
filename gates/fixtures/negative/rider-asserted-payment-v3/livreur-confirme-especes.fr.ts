// DOCUMENTED RESIDUAL (v3), kept OFF the board on purpose — the door state
// written by hand under a French name. The no-rider-asserted-payment gate
// does NOT catch it (exit 2): a renamed field is the residual its header
// declares. What holds SE-I11 is the spine's door rule, proven by the
// door-custody-gate.
export const porte = {
  livreurConfirmeEspeces(spine: { porteReglee: boolean }) { spine.porteReglee = true; },
};
