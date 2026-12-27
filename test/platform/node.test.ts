import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentNode, serviceNode } from '../../src/platform/node.js';

const run = promisify(execFile);
let root: string;

beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'lark-bot-node-')); });
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

describe('the Node of services', () => {
  it('is the launcher of an installer while that is there, else the one running now', () => {
    const launcher = join(root, 'node');
    expect(serviceNode({ HAILIT_NODE: launcher })).toBe(process.execPath);
    writeFileSync(launcher, '');
    expect(serviceNode({ HAILIT_NODE: launcher })).toBe(launcher);
    expect(serviceNode({})).toBe(process.execPath);
    expect(currentNode()).toBe(process.execPath);
  });
});

/** The launcher as an installer places it, with a small stand-in for the Node it fetches. */
describe.skipIf(process.platform === 'win32')('the launcher of an installer', () => {
  const version = 'v24.0.0';
  let server: Server;
  let launcher: string;
  let asked: string[];
  let served: Buffer;

  /** A `node` that names itself, laid out like the real one. */
  const placeNode = (directory: string, suitable = true): void => {
    mkdirSync(join(directory, 'bin'), { recursive: true });
    mkdirSync(join(directory, 'lib/node_modules/npm/bin'), { recursive: true });
    writeFileSync(join(directory, 'lib/node_modules/npm/bin/npm-cli.js'), '');
    writeFileSync(join(directory, 'bin/node'), `#!/bin/sh\nif [ "$1" = -e ]; then ${suitable ? 'printf %s "$0"' : 'exit 1'}; else echo "$0 $HAILIT_NODE $*"; fi\n`);
    chmodSync(join(directory, 'bin/node'), 0o755);
  };
  // Only what the launcher itself needs; a Node of this computer stays out of sight.
  const start = (args: string[], env: NodeJS.ProcessEnv = {}, file = launcher) =>
    run(file, args, { env: { HOME: join(root, 'home'), PATH: join(root, 'tools'), LANG: 'zh_CN.UTF-8', ...env } });

  beforeEach(async () => {
    asked = [];
    server = createServer((request, response) => {
      asked.push(request.url!);
      if (request.url!.startsWith('/gone')) return void response.writeHead(404).end();
      const from = Number(/bytes=(\d+)-/u.exec(request.headers.range ?? '')?.[1] ?? 0);
      response.writeHead(from > 0 ? 206 : 200, from > 0 ? { 'content-range': `bytes ${from}-${served.length - 1}/${served.length}` } : {}).end(served.subarray(from));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const name = `node-${version}-test`;
    placeNode(join(root, 'published', name));
    await run('tar', ['-cJf', join(root, 'node.tar.xz'), '-C', join(root, 'published'), name]);
    served = readFileSync(join(root, 'node.tar.xz'));

    mkdirSync(join(root, 'tools'));
    for (const tool of ['sh', 'uname', 'dirname', 'tr', 'sort', 'cat', 'sed', 'mkdir', 'rm', 'mv', 'sleep', 'wc', 'tar', 'xz', 'curl', 'sha256sum', 'shasum', 'env', 'defaults']) {
      const found = ['/bin', '/usr/bin'].map((directory) => join(directory, tool)).find((file) => existsSync(file));
      if (found !== undefined) symlinkSync(found, join(root, 'tools', tool));
    }
    mkdirSync(join(root, 'opt/bin'), { recursive: true });
    launcher = join(root, 'opt/bin/node');
    const values = { NODE: version, FILE: `${name}.tar.xz`, SIZE: String(served.length), SHA256: createHash('sha256').update(served).digest('hex'), SOURCES: `${url}/gone ${url}/mirror` };
    // The places of a real installation of Node are left out as well.
    const source = readFileSync('packaging/posix/node', 'utf8').replace(/^ {2}printf '%s\\n' \/opt[^\n]*\n {2}newest \/opt[^\n]*\n/mu, '');
    writeFileSync(launcher, Object.entries(values).reduce((text, [key, value]) => text.replaceAll(`@${key}@`, value), source));
    chmodSync(launcher, 0o755);
    symlinkSync('node', join(root, 'opt/bin/npm'));
  });
  afterEach(() => { server.close(); });

  const own = (): string => join(root, 'home', process.platform === 'darwin' ? 'Library/Application Support/HailIt' : '.local/share/hailit');

  it('takes a Node that is there and new enough, and says where services find it', async () => {
    placeNode(join(root, 'old'), false);
    placeNode(join(root, 'home/.nvm/versions/node/v22.13.0'));
    const { stdout } = await start(['a', 'b c'], { PATH: `${join(root, 'old/bin')}:${join(root, 'tools')}` });
    expect(stdout).toBe(`${join(root, 'home/.nvm/versions/node/v22.13.0/bin/node')} ${launcher} a b c\n`);
    const npm = await start(['install'], {}, join(root, 'opt/bin/npm'));
    expect(npm.stdout).toContain('/lib/node_modules/npm/bin/npm-cli.js install');
    expect(asked).toEqual([]);
  });

  it('fetches one from the next source, once, and again when somebody removed it', async () => {
    const first = await start(['x']);
    expect(first.stdout).toBe(`${join(own(), `node-${version}/bin/node`)} ${launcher} x\n`);
    expect(first.stderr).toContain('这台电脑还缺 Node.js');
    expect(asked.map((url) => url.split('/')[1])).toEqual(['gone', 'mirror']);
    await start(['x']);
    expect(asked).toHaveLength(2);
    rmSync(own(), { recursive: true });
    await start(['x']);
    expect(asked).toHaveLength(4);
  }, 30_000);

  it('goes on with what it already has', async () => {
    mkdirSync(own(), { recursive: true });
    const part = join(own(), `node-${version}-test.tar.xz`);
    writeFileSync(part, served.subarray(0, 100));
    expect(statSync(part).size).toBe(100);
    expect((await start(['x'])).stdout).toContain(' x\n');
  }, 30_000);

  it('does not start what differs from the published file, nor fetch when told not to', async () => {
    await expect(start(['x'], { HAILIT_NO_DOWNLOAD: '1' })).rejects.toMatchObject({ code: 1 });
    expect(asked).toEqual([]);
    served = Buffer.from(served.map((byte) => byte ^ 1));
    await expect(start(['x'])).rejects.toMatchObject({ code: 1, stdout: '', stderr: expect.stringContaining('没有下载成功') });
    expect(existsSync(join(own(), `node-${version}`))).toBe(false);
  }, 30_000);
});
