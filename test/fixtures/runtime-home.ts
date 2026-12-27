import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFeishu } from './feishu.js';

const repository = fileURLToPath(new URL('../..', import.meta.url));

/** An npm registry that offers versions of this build; `patch` puts code in front of one, to break it. */
async function startRegistry(root: string) {
  const versions = new Map<string, { tarball: Buffer; manifest: object }>();
  let latest = '';
  const server = createServer((request, response) => {
    const name = request.url!.split('/').at(-1)!;
    if (name.endsWith('.tgz')) return void response.end(versions.get(name.slice(0, -4))!.tarball);
    response.setHeader('content-type', 'application/json');
    if (name === 'latest') return void response.end(JSON.stringify(versions.get(latest)!.manifest));
    response.end(JSON.stringify({
      name: 'hailit',
      'dist-tags': { latest },
      versions: Object.fromEntries([...versions].map(([version, { manifest }]) => [version, manifest])),
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  return {
    url,
    close: () => server.close(),
    async publish(version: string, patch = ''): Promise<void> {
      const directory = join(root, 'published', version, 'package');
      await mkdir(join(directory, 'bin'), { recursive: true });
      await cp(join(repository, 'dist'), join(directory, 'dist'), { recursive: true });
      const cli = join(directory, 'dist', 'cli.js');
      await writeFile(cli, `${patch}\n${await readFile(cli, 'utf8')}`);
      const manifest = { name: 'hailit', version, type: 'module', bin: 'dist/cli.js' };
      await writeFile(join(directory, 'package.json'), JSON.stringify(manifest));
      const file = join(root, 'published', `${version}.tgz`);
      execFileSync('tar', ['-czf', file, '-C', dirname(directory), 'package']);
      const tarball = await readFile(file);
      versions.set(version, {
        tarball,
        manifest: {
          ...manifest,
          dist: { tarball: `${url}/${version}.tgz`, integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}` },
        },
      });
      latest = version;
    },
  };
}

/** A computer of its own: a home without systemd, a registry and a Feishu that every process shares. */
export async function runtimeHome(root: string) {
  // Whatever this computer runs, the bot under test finds no service manager.
  await mkdir(join(root, 'bin'));
  await writeFile(join(root, 'bin', 'systemctl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  return { registry: await startRegistry(root), feishu: await startFeishu(), path: `${join(root, 'bin')}:${process.env.PATH ?? ''}` };
}
