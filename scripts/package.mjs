#!/usr/bin/env node
// Builds the installer for people without a terminal: node scripts/package.mjs <linux|macos|windows> [x64|arm64]
// It holds the package and a launcher that finds Node on the computer or fetches it (packaging/node.json); needs `pnpm build` first.
// The one for Windows takes makensis and mingw-w64, the one for macOS a Mac.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [system, arch = process.arch] = process.argv.slice(2);
if (!['linux', 'macos', 'windows'].includes(system) || !['x64', 'arm64'].includes(arch)) {
  throw new Error('usage: node scripts/package.mjs <linux|macos|windows> [x64|arm64]');
}

const repository = dirname(dirname(fileURLToPath(import.meta.url)));
const { version } = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8'));
const out = resolve(process.env.HAILIT_PACKAGE_DIR ?? join(repository, 'release-artifacts'));
const work = join(out, `.work-${system}-${arch}`);
const from = (...path) => join(repository, 'packaging', ...path);
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: ['ignore', 'inherit', 'inherit'], ...options });
const write = (file, text, mode = 0o644) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); chmodSync(file, mode); };

const { version: nodeVersion, sources, files } = JSON.parse(readFileSync(from('node.json'), 'utf8'));
const build = { linux: `linux-${arch}.tar.xz`, macos: `darwin-${arch}.tar.xz`, windows: `win-${arch}.zip` }[system];
const node = { NODE: nodeVersion, FILE: `node-${nodeVersion}-${build}`, SIZE: String(files[build].size), SHA256: files[build].sha256, SOURCES: sources.join(' ') };
const fill = (file) => Object.entries({ VERSION: version, ...node }).reduce((text, [key, value]) => text.replaceAll(`@${key}@`, value), readFileSync(file, 'utf8'));

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

/** The package as npm would install it; it has no dependencies. */
function placeApp(target) {
  run('npm', ['pack', '--silent', '--ignore-scripts', '--pack-destination', work], { cwd: repository, stdio: ['ignore', 'ignore', 'inherit'] });
  const app = join(target, 'node_modules/hailit');
  mkdirSync(app, { recursive: true });
  run('tar', ['-xzf', join(work, `hailit-${version}.tgz`), '-C', app, '--strip-components=1']);
  write(join(target, 'package.json'), '{"private":true}\n');
  write(join(target, 'bundle.json'), `${JSON.stringify({ version })}\n`);
}

/** What services and the launcher start in place of Node. */
function placeNode(target) {
  write(join(target, 'bin/node'), fill(from('posix', 'node')), 0o755);
  symlinkSync('node', join(target, 'bin/npm'));
}

function linux() {
  const root = join(work, 'root');
  placeNode(join(root, 'opt/hailit/node'));
  placeApp(join(root, 'opt/hailit/app'));
  write(join(root, 'opt/hailit/hailit'), fill(from('linux', 'hailit')), 0o755);
  mkdirSync(join(root, 'usr/bin'), { recursive: true });
  run('ln', ['-s', '/opt/hailit/hailit', join(root, 'usr/bin/hailit')]);
  write(join(root, 'usr/share/applications/hailit.desktop'), fill(from('linux', 'hailit.desktop')));
  mkdirSync(join(root, 'usr/share/icons/hicolor/scalable/apps'), { recursive: true });
  cpSync(join(repository, 'assets/brand/hailit-rounded.svg'), join(root, 'usr/share/icons/hicolor/scalable/apps/hailit.svg'));
  const license = readFileSync(join(repository, 'LICENSE'), 'utf8').trim();
  write(join(root, 'usr/share/doc/hailit/copyright'), fill(from('linux', 'copyright')).replace('@LICENSE@', license));
  const debArch = arch === 'x64' ? 'amd64' : 'arm64';
  write(join(root, 'DEBIAN/control'), fill(from('linux', 'control')).replaceAll('@ARCH@', debArch));
  write(join(root, 'DEBIAN/prerm'), fill(from('linux', 'prerm')), 0o755);
  const file = join(out, `HailIt-${version}-${debArch}.deb`);
  run('dpkg-deb', ['--root-owner-group', '-Zxz', '--build', root, file]);
  return file;
}

function macos() {
  const app = join(work, 'root/HailIt.app');
  placeNode(join(app, 'Contents/Resources/node'));
  cpSync(from('macos', 'window.js'), join(app, 'Contents/Resources/node/window.js'));
  placeApp(join(app, 'Contents/Resources/app'));
  write(join(app, 'Contents/MacOS/HailIt'), fill(from('macos', 'HailIt')), 0o755);
  write(join(app, 'Contents/Info.plist'), fill(from('macos', 'Info.plist')));
  if (process.platform !== 'darwin') {
    process.stdout.write(`pkgbuild exists only on macOS; the app is at ${app}\n`);
    return undefined;
  }
  const icons = join(work, 'HailIt.iconset');
  mkdirSync(icons);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = String(size * scale);
      run('sips', ['-z', pixels, pixels, join(repository, 'assets/hailit.png'), '--out', join(icons, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)], { stdio: 'ignore' });
    }
  }
  run('iconutil', ['-c', 'icns', icons, '-o', join(app, 'Contents/Resources/HailIt.icns')]);
  // Without these identities the package works on this Mac; elsewhere the system refuses to open it.
  const { HAILIT_APP_IDENTITY: appIdentity, HAILIT_INSTALLER_IDENTITY: installerIdentity, HAILIT_NOTARY_PROFILE: notary } = process.env;
  if (appIdentity) {
    run('codesign', ['--force', '--timestamp', '--options', 'runtime', '--sign', appIdentity, app]);
  }
  const file = join(out, `HailIt-${version}-${arch}.pkg`);
  run('pkgbuild', [
    '--root', join(work, 'root'), '--component-plist', from('macos', 'component.plist'), '--install-location', '/Applications',
    '--identifier', 'io.hailit.app', '--version', version, ...(installerIdentity ? ['--sign', installerIdentity] : []), file,
  ]);
  if (notary) {
    run('xcrun', ['notarytool', 'submit', file, '--keychain-profile', notary, '--wait']);
    run('xcrun', ['stapler', 'staple', file]);
  }
  return file;
}

/** Windows on Arm runs the 32-bit program, on every version of Windows. */
function compile(target, options) {
  const tools = arch === 'x64' ? 'x86_64-w64-mingw32' : 'i686-w64-mingw32';
  const comma = `${version.split('-')[0].replaceAll('.', ',')},0`;
  const wide = (text) => `L"${text}"`;
  mkdirSync(dirname(target), { recursive: true });
  run(`${tools}-windres`, ['-I', join(repository, 'assets'), `-DVERSION_COMMA=${comma}`, `-DVERSION_TEXT=\\"${version}\\"`, from('windows', 'launcher.rc'), join(work, 'launcher.o')], { cwd: from('windows') });
  run(`${tools}-gcc`, [
    '-Os', '-s', '-Wall', '-Wextra', '-Wno-cast-function-type', '-ffunction-sections', '-fdata-sections', '-Wl,--gc-sections', '-static', ...options,
    `-DNODE_VERSION=${wide(node.NODE)}`, `-DNODE_FILE=${wide(node.FILE)}`, `-DNODE_FOLDER=${wide(node.FILE.replace(/\.zip$/u, ''))}`,
    `-DNODE_SIZE=${node.SIZE}`, `-DNODE_SHA256="${node.SHA256}"`, `-DNODE_SOURCES=${sources.map(wide).join(',')}`,
    from('windows', 'launcher.c'), join(work, 'launcher.o'), '-o', target,
    ...['bcrypt', 'comctl32', 'ole32', 'shell32', 'shlwapi', 'version', 'winhttp'].map((library) => `-l${library}`),
  ]);
}

function windows() {
  const root = join(work, 'root');
  placeApp(join(root, 'app'));
  cpSync(join(repository, 'assets/hailit.ico'), join(root, 'hailit.ico'));
  compile(join(root, 'HailIt.exe'), ['-municode', '-mwindows', '-DPAGE']);
  compile(join(root, 'node/node.exe'), ['-municode', '-mconsole']);
  // Where npm lies next to a real Node, for a program that lost its own.
  write(join(root, 'node/node_modules/npm/bin/npm-cli.js'), "require(require('node:path').join(process.execPath, '../node_modules/npm/bin/npm-cli.js'));\n");
  const file = join(out, `HailIt-${version}-${arch}.exe`);
  const make = (script, target) => run('makensis', ['-V2', '-INPUTCHARSET', 'UTF8', `-DVERSION=${version}`, `-DROOT=${root}`, `-DOUT=${target}`, from('windows', script)]);
  make('installer.nsi', file);
  return file;
}

const file = { linux, macos, windows }[system]();
if (file) {
  rmSync(work, { recursive: true, force: true });
  const sum = createHash('sha256').update(readFileSync(file)).digest('hex');
  write(`${file}.sha256`, `${sum}  ${basename(file)}\n`);
  process.stdout.write(`${file}\n`);
}
