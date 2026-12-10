import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Inert unless REPONSES_RELEVE is set (see the file): the record run
    // watches this Worker's answers too, as it does the logistics Worker's.
    setupFiles: ['./test/reponses-releve.ts'],
  },
});
