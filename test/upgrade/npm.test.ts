import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { latestPublishedVersion, npmCommand, npmRoutes, packageSource } from '../../src/upgrade/npm.js';
import { fetchReleasedVersion } from '../../src/upgrade/versions.js';

describe('npmRoutes', () => {
  it('starts with the user\'s own npm configuration, then asks the official registry', () => {
    expect(npmRoutes({}).map(({ registryArgs }) => registryArgs)).toEqual([
      [], ['--registry', 'https://registry.npmjs.org'], [],
    ]);
  });

  it('stays on the pinned registry', () => {
    for (const { registryArgs } of npmRoutes({ LARK_BOT_UPGRADE_REGISTRY: ' https://mirror.test ' })) {
      expect(registryArgs).toEqual(['--registry', 'https://mirror.test']);
    }
  });

  it('gives npm the remembered proxy, and does without it at last', () => {
    const [first, second, last] = npmRoutes({ LARK_BOT_UPGRADE_PROXY: 'http://127.0.0.1:1' });
    for (const route of [first, second]) {
      expect(route?.env).toMatchObject({ npm_config_https_proxy: 'http://127.0.0.1:1' });
      expect(route?.env).not.toHaveProperty('HTTPS_PROXY');
    }
    expect(last?.env).toEqual({ LARK_BOT_UPGRADE_PROXY: 'http://127.0.0.1:1' });
  });
});

describe('npmCommand', () => {
  it('avoids the .cmd shim Node refuses to spawn on Windows', () => {
    expect(npmCommand('linux', '/nowhere/bin/node')).toEqual({ command: 'npm', prefix: [] });
    expect(npmCommand('win32', '/node/node.exe')).toEqual({
      command: '/node/node.exe', prefix: [join('/node', 'node_modules', 'npm', 'bin', 'npm-cli.js')],
    });
  });
});

describe('latestPublishedVersion', () => {
  it('asks npm only when the direct lookup fails', async () => {
    const run = vi.fn().mockResolvedValue({ code: 0, stdout: '1.2.3\n', stderr: '' });
    await expect(latestPublishedVersion('bot', async () => '1.2.4', run)).resolves.toBe('1.2.4');
    expect(run).not.toHaveBeenCalled();
    await expect(latestPublishedVersion('bot', async () => undefined, run)).resolves.toBe('1.2.3');
    expect(run.mock.calls[0]?.[1]).toEqual(expect.arrayContaining(['view', 'bot@latest', 'version']));
  });

  it('reports nothing when npm cannot tell either', async () => {
    const run = vi.fn().mockResolvedValue({ code: 1, stdout: '', stderr: 'ECONNRESET' });
    await expect(latestPublishedVersion('bot', async () => undefined, run)).resolves.toBeUndefined();
  });
});

describe('versions of HailIt itself', () => {
  it('come from the page of its releases, which is where they are published', async () => {
    expect(packageSource('hailit@0.6.0', {})).toBe('https://github.com/PlutoKeating-Causally/Project.HailIt/releases/download/v0.6.0/hailit-0.6.0.tgz');
    // From before the rename, a file somebody points to, or a registry of one's own.
    expect(packageSource('lark-bot@0.2.1', {})).toBe('lark-bot@0.2.1');
    expect(packageSource('/tmp/hailit.tgz', {})).toBe('/tmp/hailit.tgz');
    expect(packageSource('hailit@0.6.0', { LARK_BOT_UPGRADE_REGISTRY: 'https://mirror.test' })).toBe('hailit@0.6.0');
    const npm = vi.fn();
    await expect(latestPublishedVersion('hailit', npm, npm, async () => '0.6.0')).resolves.toBe('0.6.0');
    expect(npm).not.toHaveBeenCalled();
  });

  it('are read from where the newest release leads', async () => {
    const answering = (location?: string) => vi.fn(async () => new Response(null, { status: 302, ...(location ? { headers: { location } } : {}) }));
    await expect(fetchReleasedVersion(answering('https://github.com/x/y/releases/tag/v0.6.0'))).resolves.toBe('0.6.0');
    await expect(fetchReleasedVersion(answering('https://github.com/login'))).resolves.toBeUndefined();
    await expect(fetchReleasedVersion(vi.fn(async () => { throw new Error('offline'); }))).resolves.toBeUndefined();
  });
});
