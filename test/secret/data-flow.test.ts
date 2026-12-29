import { describe, expect, it } from 'vitest';
import { renderAgentManual } from '../../src/notify/agent-manual.js';
import { renderSecretCard } from '../../src/card/secret-card.js';
import { createDiagnosticBundle } from '../../src/diagnostics/bundle.js';
import { createLogger } from '../../src/core/logger.js';
import { SecretRequestRegistry } from '../../src/secret/registry.js';
import { Writable } from 'node:stream';

describe('secret data-flow boundary', () => {
  it('keeps a unique sentinel out of every agent and durable projection fixture', async () => {
    const sentinel = 'SENTINEL_secret_85_never_project';
    const stored: string[] = [];
    const registry = new SecretRequestRegistry({
      validate: () => {}, configured: async () => true, remove: async () => true, set: async (_place, value) => { stored.push(value); },
    });
    const request = registry.register({ scope: 'chat-a', agent: 'a', ownerId: 'ou_admin', target: 'credential', reference: 'deepseek', purpose: '' });
    const view = registry.get('chat-a', request.id)!;
    const receipt = await registry.submit({ scope: 'chat-a', id: request.id, operatorId: 'ou_admin', value: sentinel });
    expect(stored).toEqual([sentinel]);

    let logs = '';
    const logger = createLogger(new Writable({ write(chunk, _encoding, done) { logs += String(chunk); done(); } }));
    logger.info('secret', 'configured', { ...receipt });
    const diagnostic = createDiagnosticBundle({
      version: 'test', node: process.version, platform: 'test', profile: 'default', tenant: 'feishu', agents: ['test 1.0'],
      config: { credentialsConfigured: true, allowedUsers: 1, allowedChats: 0, admins: 1, groupNoAt: false },
      request: { scope: 'chat-a', chatMode: 'p2p', workspace: '/tmp/project', model: 'provider/model', activeRunIds: [], pending: { approvals: 0, questions: 0 } },
      runtimeLogs: logger.recent(), knownSecrets: [sentinel],
    });
    const projections = {
      prompt: renderAgentManual(),
      session: [], jobs: [], archive: [], card: renderSecretCard(view), receipt, logs,
      diagnostic: diagnostic.content.toString('utf8'), response: `ok=${String(receipt.ok)}`,
    };
    expect(JSON.stringify(projections)).not.toContain(sentinel);
  });
});
