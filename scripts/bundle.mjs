// What tsup.config.ts needs to pack every dependency into `dist/`, so that installing HailIt fetches one small package.
import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const read = (file) => readFileSync(file, 'utf8');

/** The areas of the Feishu API that the source and the channel package call, as in `client.im.v1`. */
function usedAreas() {
  const files = readdirSync(join(repository, 'src'), { recursive: true }).filter((file) => file.endsWith('.ts')).map((file) => join(repository, 'src', file));
  files.push(join(repository, 'node_modules/@larksuite/channel/dist/index.mjs'));
  return new Set(files.flatMap((file) => [...read(file).matchAll(/[cC]lient\??\.([a-z]\w*)\.v\d/gu)].map(([, area]) => area)));
}

/** The Feishu SDK is one file with a class for each of its hundred areas; the unused ones lose their body. */
function trimFeishuSdk(source, version) {
  const used = usedAreas();
  const found = new Set();
  const trimmed = source.replace(/^(class Client\$[\w$]+(?: extends Client\$[\w$]+)?) \{\n[\s\S]*?^\}$/gmu, (whole, head) => {
    const [, area] = /^ {8}this\.(\w+) = \{/mu.exec(whole) ?? [];
    if (area === undefined) throw new Error(`the Feishu SDK is no longer laid out as expected: ${head}`);
    if (!used.has(area)) return `${head} {}`;
    found.add(area);
    return whole;
  });
  const missing = [...used].filter((area) => !found.has(area));
  if (missing.length > 0) throw new Error(`the Feishu SDK no longer has: ${missing.join(', ')}`);
  // It looks for its own package.json to name its version to Feishu.
  const named = trimmed.replace('let cachedVersion;', `let cachedVersion = ${JSON.stringify(version)};`);
  if (named === trimmed) throw new Error('the Feishu SDK no longer keeps its version in `cachedVersion`');
  return named;
}

export const slim = {
  name: 'slim',
  setup(build) {
    build.onLoad({ filter: /@larksuiteoapi[\\/]node-sdk[\\/]es[\\/]index\.js$/ }, ({ path }) => ({
      contents: trimFeishuSdk(read(path), JSON.parse(read(join(dirname(path), '../package.json'))).version),
      loader: 'js',
    }));
    // It writes the escape character in a way that modules do not allow.
    build.onLoad({ filter: /[\\/]qrcode-terminal[\\/]lib[\\/]main\.js$/ }, ({ path }) => ({ contents: read(path).replaceAll('\\033', '\\x1b'), loader: 'js' }));
    // Messages of the schema library in fifty languages; nobody gets to see them.
    build.onLoad({ filter: /[\\/]zod[\\/]v4[\\/]locales[\\/]index\.js$/ }, () => ({ contents: 'export { default as en } from "./en.js";', loader: 'js' }));
  },
};

/** Writes the licenses of everything that ended up in the bundle. */
export const notices = {
  name: 'notices',
  setup(build) {
    build.initialOptions.metafile = true;
    build.onEnd(({ metafile, errors }) => {
      if (errors.length > 0) return;
      const packages = new Map();
      for (const { inputs } of Object.values(metafile.outputs)) {
        for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
          const [root] = /^.*node_modules\/(?:@[^/]+\/)?[^/]+/u.exec(file) ?? [];
          if (root === undefined || bytesInOutput === 0) continue;
          const manifest = JSON.parse(read(join(repository, root, 'package.json')));
          packages.set(`${manifest.name}`, { ...manifest, root: join(repository, root) });
        }
      }
      const texts = new Map();
      for (const [name, { version, license, author, root }] of [...packages].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const file = readdirSync(root).find((entry) => /^licen[cs]e/iu.test(entry));
        const holder = typeof author === 'string' ? author : author?.name;
        const text = file ? read(join(root, file)).replace(/[ \t\r]+$/gmu, '').trim() : `${String(license)}${holder ? `, ${holder.replace(/\s*<.*$/u, '')}` : ''}`;
        texts.set(text, [...(texts.get(text) ?? []), `${name} ${version}`]);
      }
      writeFileSync(join(repository, 'THIRD_PARTY_NOTICES.md'), [
        '# Third-party notices\n',
        'The program in `dist/` contains the packages below. `pnpm build` writes this file.\n',
        ...[...texts].map(([text, names]) => `## ${names.join(', ')}\n\n\`\`\`\`\n${text}\n\`\`\`\`\n`),
      ].join('\n'));
    });
  },
};

/** The file library of acpx asks this program about owners and permissions on Windows. */
export function placeWindowsHelper(target) {
  const acpx = createRequire(createRequire(join(repository, 'package.json')).resolve('acpx/package.json'));
  const helper = join(dirname(acpx.resolve('@openclaw/fs-safe')), 'windows-security-helper.exe');
  if (!existsSync(helper)) throw new Error(`${relative(repository, helper)} is gone`);
  copyFileSync(helper, join(repository, target, 'windows-security-helper.exe'));
}
