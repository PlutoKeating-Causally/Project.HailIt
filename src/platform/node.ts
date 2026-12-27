import { existsSync } from 'node:fs';

/**
 * What services start. The launcher of an installer stands where Node would be and looks for one each time, so
 * services keep going when people update or remove the Node this process runs on. Without an installer it is that Node.
 */
export function serviceNode(env: NodeJS.ProcessEnv = process.env): string {
  const launcher = env.HAILIT_NODE;
  return launcher !== undefined && existsSync(launcher) ? launcher : process.execPath;
}

/** What this process starts others with: its own Node, or the next one once somebody removed that. */
export function currentNode(): string {
  return existsSync(process.execPath) ? process.execPath : serviceNode();
}
