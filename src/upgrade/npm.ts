import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { captureOutput } from '../platform/capture-output.js';
import { currentNode } from '../platform/node.js';
import { PACKAGE_NAME, RELEASES } from '../platform/own-package.js';
import { fetchNpmLatestVersionOnce, fetchReleasedVersion, OFFICIAL_REGISTRY, parseVersion, registryOverride } from './versions.js';

/** Node refuses to spawn npm's `.cmd` shim, so on Windows run the script behind it. */
export function npmCommand(
  platform: NodeJS.Platform = process.platform,
  nodeBin: string = currentNode(),
): { command: string; prefix: string[] } {
  if (platform === 'win32') return { command: nodeBin, prefix: [join(dirname(nodeBin), 'node_modules', 'npm', 'bin', 'npm-cli.js')] };
  // The one that came with this Node, which need not be on the PATH.
  const script = join(dirname(nodeBin), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js');
  return existsSync(script) ? { command: nodeBin, prefix: [script] } : { command: 'npm', prefix: [] };
}

/** Unlike `HTTPS_PROXY`, these do not reach the Feishu connection of a bot restarted from this environment. */
function npmEnv(settings: Record<string, string>): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(settings).map(([key, value]) => [`npm_config_${key}`, value]));
}

export interface NpmRoute {
  registryArgs: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * Ways to reach a package, best first: the user's own npm configuration, the
 * official registry for a mirror that is down or behind, and once more without
 * the proxy remembered from installation, which may no longer be running.
 */
export function npmRoutes(env: NodeJS.ProcessEnv = process.env): NpmRoute[] {
  const override = registryOverride(env);
  const proxy = env.LARK_BOT_UPGRADE_PROXY;
  const proxied = proxy ? { ...env, ...npmEnv({ https_proxy: proxy, proxy }) } : env;
  const route = (registry: string | undefined, base: NodeJS.ProcessEnv): NpmRoute => registry
    ? { registryArgs: ['--registry', registry], env: base }
    : { registryArgs: [], env: base };
  return [
    route(override, proxied),
    route(override ?? OFFICIAL_REGISTRY, proxied),
    route(override, env),
  ];
}

/** What to hand to npm for a version of ours: the file of its release, or the name where somebody runs a registry of their own. */
export function packageSource(spec: string, env: NodeJS.ProcessEnv = process.env): string {
  const version = spec.startsWith(`${PACKAGE_NAME}@`) ? spec.slice(PACKAGE_NAME.length + 1) : undefined;
  return version === undefined || !parseVersion(version) || registryOverride(env) ? spec : `${RELEASES}/download/v${version}/${PACKAGE_NAME}-${version}.tgz`;
}

/** The latest version, asking npm itself when the official registry does not answer directly. Ours comes from its releases. */
export async function latestPublishedVersion(
  packageName: string,
  probe: (packageName: string) => Promise<string | undefined> = fetchNpmLatestVersionOnce,
  run: typeof captureOutput = captureOutput,
  released: () => Promise<string | undefined> = fetchReleasedVersion,
): Promise<string | undefined> {
  if (packageName === PACKAGE_NAME && !registryOverride(process.env)) return released();
  const direct = await probe(packageName);
  if (direct !== undefined) return direct;
  const { command, prefix } = npmCommand();
  const { registryArgs, env } = npmRoutes()[0]!;
  const result = await run(
    command,
    [...prefix, 'view', `${packageName}@latest`, 'version', ...registryArgs],
    30_000,
    { cwd: homedir(), env },
  );
  const version = result.stdout.trim();
  return result.code === 0 && parseVersion(version) ? version : undefined;
}
