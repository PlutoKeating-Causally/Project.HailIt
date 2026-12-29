import { describe, expect, it, vi } from 'vitest';
import { ConcurrencyStore } from '../../src/bot/concurrency-store.js';
import { WizardStore } from '../../src/bot/wizard-store.js';
import { RetentionStore } from '../../src/bot/retention-store.js';
import { RoleStore } from '../../src/bot/role-store.js';
import { ScopeDirectory } from '../../src/bridge/scope-directory.js';
import type { AccessManager } from '../../src/config/access-manager.js';
import type { AgentAdapter, ModelListing } from '../../src/adapters/types.js';
import { agentStub, LISTING, providersStub, withAgent } from '../fixtures/agent.js';
import type { CommandChannel, CommandContext } from '../../src/commands/index.js';
import { handleEffort, handleEffortAction, handleKey, handleModel, handleModelAction, handleProvider } from '../../src/commands/models.js';

function adminAccess(): AccessManager {
  return {
    snapshot: () => ({ admins: ['ou_admin'] }),
    isAdmin: (id: string | undefined) => id === 'ou_admin',
  } as unknown as AccessManager;
}

async function withContext(
  run: (ctx: CommandContext) => Promise<void>,
  listing: ModelListing = LISTING,
  overrides: Partial<AgentAdapter> = {},
): Promise<void> {
  const who = withAgent(agentStub({ listModels: async () => listing, ...overrides }));
  const ctx: CommandContext = {
    scope: 'chat-a',
    chatId: 'chat-a',
    messageId: 'msg-1',
    threadId: undefined,
    chatMode: 'p2p',
    sessions: {} as CommandContext['sessions'],
    workspaces: {} as CommandContext['workspaces'],
    activeRuns: {} as CommandContext['activeRuns'],
    runPolicies: {} as CommandContext['runPolicies'],
    concurrencyStore: new ConcurrencyStore(),
    defaultScopeConcurrency: 2,
    retentionStore: new RetentionStore(),
    roleStore: new RoleStore(':memory:'),
    scopeDirectory: new ScopeDirectory(':memory:'),
    archiver: {
      archive: vi.fn(),
      list: vi.fn().mockResolvedValue([]),
      prune: vi.fn().mockResolvedValue(0),
    } as unknown as CommandContext['archiver'],
    defaultRetention: 40,
    archiveMax: 50,
    archiveMaxAgeDays: 90,
    approvals: undefined,
    wizardStore: new WizardStore(),
    questions: undefined,
    densityStore: undefined,
    ...who,
    defaultRunTimeoutMs: 300_000,
    resolveDefaultModel: async () => who.agent.models.default() ?? 'alpha/fast',
    senderId: undefined,
    accessManager: adminAccess(),
    channel: {
      sendMarkdown: vi.fn().mockResolvedValue(undefined),
      sendCard: vi.fn().mockResolvedValue('om_card'),
      updateCard: vi.fn().mockResolvedValue(undefined),
    } as unknown as CommandChannel,
    defaultWorkspace: '/tmp/default',
  };
  await run(ctx);
}

function lastReply(ctx: CommandContext): string {
  const calls = (ctx.channel.sendMarkdown as ReturnType<typeof vi.fn>).mock.calls;
  const last = calls[calls.length - 1]?.[1] as string;
  return last ?? '';
}

const lastCard = (ctx: CommandContext): string => JSON.stringify(vi.mocked(ctx.channel.updateCard).mock.lastCall?.[1]);

describe('/model', () => {
  it('switches this conversation and goes back to the default', async () => {
    await withContext(async (ctx) => {
      await handleModel('use strong', ctx);
      expect(ctx.agent.models.get('chat-a')).toBe('alpha/strong');
      expect(lastReply(ctx)).toContain('已切换到 `alpha/strong`');
      await handleModel('use gateway/model-a', ctx);
      expect(ctx.agent.models.get('chat-a')).toBe('gateway/model-a');
      await handleModel('use nothing', ctx);
      expect(lastReply(ctx)).toContain('未找到模型');
      await handleModel('reset', ctx);
      expect(ctx.agent.models.get('chat-a')).toBeUndefined();
      expect(lastReply(ctx)).toContain('已恢复默认模型 `alpha/fast`');
    });
  });

  it('lets only admins set the default', async () => {
    await withContext(async (ctx) => {
      await handleModel('default strong', ctx);
      expect(lastReply(ctx)).toContain('仅管理员');
      expect(await handleModelAction(ctx, 'om', { agent: 'test', action: 'default' }, { option: 'alpha/strong' })).toMatchObject({ zh: expect.stringContaining('仅管理员') });
      expect(ctx.agent.models.default()).toBeUndefined();
      ctx.senderId = 'ou_admin';
      await handleModel('default strong', ctx);
      expect(ctx.agent.models.default()).toBe('alpha/strong');
    });
  });

  it('says what to do when the agent offers nothing or cannot answer', async () => {
    await withContext(async (ctx) => {
      await handleModel('', ctx);
      expect(JSON.stringify(vi.mocked(ctx.channel.sendCard).mock.lastCall)).toContain('在电脑上打开 Test Agent 登录');
    }, { providers: [] });
    await withContext(async (ctx) => {
      ctx.agent.catalog.listing = async () => { throw new Error('exited with code 1'); };
      await handleModel('', ctx);
      expect(lastReply(ctx)).toContain('exited with code 1');
    });
  });

  it('narrows a long list down with a few letters', async () => {
    const models = Array.from({ length: 200 }, (_, index) => ({ id: `model-${String(index)}` }));
    await withContext(async (ctx) => {
      await handleModel('', ctx);
      expect(JSON.stringify(vi.mocked(ctx.channel.sendCard).mock.lastCall)).toContain('查找模型（共 200 个）');
      const find = (letters?: string) => handleModelAction(ctx, 'om', { agent: 'test', action: letters === undefined ? 'find' : 'search', purpose: 'use' }, { letters });
      await find();
      expect(lastCard(ctx)).toContain('"name":"letters"');
      await find('zzz');
      expect(lastCard(ctx)).toContain('没有匹配的模型');
      await find('model');
      expect(lastCard(ctx)).toContain('找到 200 个，这里是前 60 个');
      expect(lastCard(ctx)).toContain('"name":"letters"');
      await find('MODEL-19');
      expect(lastCard(ctx)).toContain('many/model-199');
      expect(await handleModelAction(ctx, 'om', { agent: 'test', action: 'use' }, { option: 'many/model-199' })).toMatchObject({ zh: expect.stringContaining('many/model-199') });
      expect(ctx.agent.models.get('chat-a')).toBe('many/model-199');
      // What is in use stays in the list, however long that is.
      expect(lastCard(ctx)).toContain('"initial_option":"many/model-199"');
    }, { providers: [{ id: 'many', displayName: 'Many', models }] });
  });

  it('does not take a tap on the card of another agent for one on its own models', async () => {
    await withContext(async (ctx) => {
      expect(await handleModelAction(ctx, 'om', { agent: 'other', action: 'use' }, { option: 'alpha/strong' }))
        .toMatchObject({ zh: expect.stringContaining('请重新选') });
      expect(ctx.agent.models.get('chat-a')).toBeUndefined();
      expect(lastCard(ctx)).toContain('切换模型');
    });
  });

  it('confirms a choice even when the next card cannot be made', async () => {
    await withContext(async (ctx) => {
      ctx.agent.catalog.listing = async () => { throw new Error('offline'); };
      expect(await handleModelAction(ctx, 'om', { agent: 'test', action: 'reset' }, {})).toMatchObject({ zh: expect.stringContaining('已恢复默认模型') });
      await expect(handleModelAction(ctx, 'om', { agent: 'test', action: 'show' }, {})).rejects.toThrow('offline');
    });
  });

  it('shows the next card below when the tapped one is gone', async () => {
    await withContext(async (ctx) => {
      vi.mocked(ctx.channel.updateCard).mockRejectedValue(new Error('recalled'));
      await handleModelAction(ctx, 'om', { agent: 'test', action: 'reset' }, {});
      expect(ctx.channel.sendCard).toHaveBeenCalled();
    });
  });
});

const said = (ctx: CommandContext) => JSON.stringify(vi.mocked(ctx.channel.sendMarkdown).mock.calls);
const shown = (ctx: CommandContext) => JSON.stringify(vi.mocked(ctx.channel.sendCard).mock.calls.at(-1));

describe('providers and keys', () => {
  it.each([['/providers', handleProvider], ['/key', handleKey], ['/model', handleModel]] as const)('%s opens the card that manages them', async (_name, handle) => {
    await withContext(async (ctx) => {
      await handle('', ctx);
      expect(shown(ctx)).toContain('provider-add');
      expect(shown(ctx)).toContain('key-set');
    }, LISTING, { providers: providersStub() });
  });

  it('says where to set them up when the agent keeps them to itself', async () => {
    await withContext(async (ctx) => {
      ctx.senderId = 'ou_admin';
      await handleProvider('add mine --api openai-completions', ctx);
      await handleKey('set mine', ctx);
      expect(said(ctx).match(/只能在电脑上的 Test Agent 里设置/gu)).toHaveLength(2);
      await handleProvider('', ctx);
      expect(shown(ctx)).toContain('切换模型');
      expect(shown(ctx)).not.toContain('provider-add');
    });
  });

  it('never reads a key out of a message', async () => {
    await withContext(async (ctx) => {
      ctx.senderId = 'ou_admin';
      const request = vi.fn();
      ctx.secretService = { request, configured: async () => false, remove: async () => false };
      await handleKey('set alpha sk-do-not-keep', ctx);
      expect(request).not.toHaveBeenCalled();
      expect(said(ctx)).not.toContain('sk-do-not-keep');
      await handleKey('set alpha', ctx);
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ target: 'credential', reference: 'alpha', ownerId: 'ou_admin' }));
    }, LISTING, { providers: providersStub() });
  });

  it('lets only admins change them', async () => {
    await withContext(async (ctx) => {
      ctx.senderId = 'ou_other';
      for (const change of [() => handleProvider('remove alpha', ctx), () => handleKey('remove alpha', ctx), () => handleModel('add alpha new', ctx)]) await change();
      expect(said(ctx).match(/仅管理员可执行该操作/gu)).toHaveLength(3);
    }, LISTING, { providers: providersStub() });
  });
});

describe('reasoning effort', () => {
  const thinking: ModelListing = {
    providers: [{ id: 'alpha', displayName: 'Alpha', models: [{ id: 'fast', efforts: ['low', 'high'] }, { id: 'strong' }] }],
    default: { provider: 'alpha', model: 'fast' },
  };

  it('offers what the current model has and keeps the choice of the conversation', async () => {
    await withContext(async (ctx) => {
      await handleEffort('', ctx);
      expect(shown(ctx)).toContain('"effort":"low"');
      await handleEffortAction(ctx, 'om_card', 'high');
      expect(ctx.agent.models.effort('chat-a')).toBe('high');
      expect(ctx.agent.models.effort('chat-b')).toBeUndefined();
      expect(JSON.stringify(vi.mocked(ctx.channel.updateCard).mock.calls)).toContain('✓ 高');
      expect(ctx.agent.catalog.withEffort({ provider: 'alpha', model: 'fast' }, 'high')).toEqual({ provider: 'alpha', model: 'fast', effort: 'high' });
      // Another model may not have it.
      expect(ctx.agent.catalog.withEffort({ provider: 'alpha', model: 'strong' }, 'high')).toEqual({ provider: 'alpha', model: 'strong' });
      await handleEffort('default', ctx);
      expect(ctx.agent.models.effort('chat-a')).toBeUndefined();
    }, thinking);
  });

  it('refuses an effort the model does not have, and says when there is none to choose', async () => {
    await withContext(async (ctx) => {
      await handleEffort('deep', ctx);
      expect(said(ctx)).toContain('`default` `low` `high`');
      expect(ctx.agent.models.effort('chat-a')).toBeUndefined();
      await ctx.agent.models.set('chat-a', 'alpha/strong');
      await handleEffort('', ctx);
      expect(said(ctx)).toContain('没有推理强度可选');
    }, thinking);
  });
});
