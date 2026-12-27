import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // As in tsup.config.ts: importing a picture gives its text.
  plugins: [{ name: 'svg-text', enforce: 'pre', load: (id) => id.endsWith('.svg') ? `export default ${JSON.stringify(readFileSync(id, 'utf8'))}` : undefined }, {
    // The tests with real agents work with the adapters as `pnpm build` packs them; see tsup.config.ts.
    name: 'packed-adapters',
    enforce: 'pre',
    resolveId(id, importer = '') {
      if (process.env.LARK_BOT_E2E !== '1' || !/\/test\/(?:contract|e2e)\//u.test(importer)) return undefined;
      const [, name] = /\/src\/adapters\/(acp|dsh|opencode)\/index\.js$/u.exec(id) ?? [];
      return name && fileURLToPath(new URL(`node_modules/.cache/hailit-adapters/${name}.js`, import.meta.url));
    },
  }],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['./test/global-setup.ts'],
    coverage: {
      reporter: ['text', 'json-summary'],
    },
  },
});
