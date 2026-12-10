// NEGATIVE FIXTURE: product code that mints nothing — the mint-path gate read a
// file and found no mint site, so it checked nothing: it MUST stop with exit 2,
// never pass. Never imported.
export const libelle = (n: number): string => `Article ${n}`;
