import { defineConfig, type Options } from 'tsup';
import { notices, placeWindowsHelper, slim } from './scripts/bundle.mjs';

const shared: Options = {
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  splitting: false,
  sourcemap: false,
  clean: false,
  loader: { '.svg': 'text' },
};

/** Holds everything it depends on. */
const complete: Options = {
  ...shared,
  noExternal: [/./u],
  minify: true,
  // Packages in the old format ask for the modules of Node this way.
  banner: { js: "import { createRequire as hailitRequire } from 'node:module'; const require = hailitRequire(import.meta.url);" },
};

export default defineConfig(process.env.HAILIT_BUILD === 'adapters' ? {
  ...complete,
  // The adapters as they are in the program, for the tests with real agents.
  entry: { acp: 'src/adapters/acp/index.ts', dsh: 'src/adapters/dsh/index.ts', opencode: 'src/adapters/opencode/index.ts' },
  outDir: 'node_modules/.cache/hailit-adapters',
  esbuildPlugins: [slim],
} : [
  {
    ...complete,
    entry: { cli: 'src/cli.ts' },
    esbuildPlugins: [slim, notices],
    onSuccess: () => { placeWindowsHelper('dist'); return Promise.resolve(); },
  },
  {
    ...shared,
    // Runs inside dsh, which resolves its own packages (the peer dependencies) to the copies it ships.
    entry: { 'dsh-sdk-server': 'src/adapters/dsh/sdk-server.ts' },
  },
]);
