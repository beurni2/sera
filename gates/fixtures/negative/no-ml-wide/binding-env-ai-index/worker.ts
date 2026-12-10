// NEGATIVE FIXTURE: model inference from product code — the deterministic-only
// gate MUST fail on this file. Not real code; never imported.
export default {
  async fetch(_req: Request, env: Record<string, { run(m: string, i: unknown): Promise<unknown> }>) {
    return Response.json(await env['AI'].run('@cf/model', { prompt: 'x' }));
  },
};
