import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

/**
 * Runs ONE walk whose stand-in says what the real Séra door never says.
 * `test/rendu-substituts.test.ts` runs it and requires it to FAIL: that is the
 * proof the harness's end-of-walk check is wired. The file is `.fixture.tsx`
 * so the app's own run never picks it up.
 */
export default defineConfig({
  root: fileURLToPath(new URL('../../..', import.meta.url)),
  test: {
    environment: 'node',
    include: ['test/fixtures/substitut-irreel/*.fixture.tsx'],
  },
});
