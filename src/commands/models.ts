import type { AgentModelRoute, ModelEntry, ModelListing, ProviderManager } from '../adapters/types.js';
import { errorMessage } from '../adapters/kit/errors.js';
import { routeText } from '../agents/models.js';
import { configEnglish } from '../card/config-cards.js';
import { bilingualMarkdown } from '../card/i18n.js';
import { modelChoices, renderModelCard, renderModelPicker, type ModelPurpose } from '../card/model-card.js';
import { DEFAULT_EFFORT, effortName, renderEffortCard } from '../card/effort-card.js';
import type { LocalizedText } from '../card/settled-card.js';
import { log } from '../core/logger.js';
import { showConfigHub, wizardContext } from './config-wizard.js';
import type { CommandContext } from './index.js';

interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | undefined>;
  repeated: Record<string, string[]>;
}

function parseArgs(input: string): ParsedArgs {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  const positionals: string[] = [];
  const flags: Record<string, string | undefined> = {};
  const repeated: Record<string, string[]> = {};
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const name = token.slice(2);
    const next = tokens[index + 1];
    let value: string | undefined;
    if (next !== undefined && !next.startsWith('--')) {
      value = next;
      index += 1;
    }
    flags[name] = value;
    if (value !== undefined) {
      const list = repeated[name] ?? [];
      list.push(value);
      repeated[name] = list;
    }
  }
  return { positionals, flags, repeated };
}

/** How the fields of a provider are written on the command line. */
const PROVIDER_FLAGS = {
  displayName: 'display-name', credentialRef: 'api-key-env', api: 'api', baseURL: 'base-url', models: 'model',
} as const;

const NOT_ADMIN: LocalizedText = { zh: '仅管理员可执行该操作。', en: 'Only admins can perform this operation.' };

async function reply(ctx: CommandContext, { zh, en }: LocalizedText): Promise<void> {
  await ctx.channel.sendMarkdown(ctx.chatId, bilingualMarkdown(zh, en), { replyTo: ctx.messageId });
}

function notFound(id: string): LocalizedText {
  return { zh: `未找到模型 \`${id}\`，可用 /model 查看列表。`, en: `Model \`${id}\` was not found. Use /model to list models.` };
}

async function choose(ctx: CommandContext, purpose: ModelPurpose, id: string): Promise<LocalizedText> {
  const admin = ctx.accessManager.isAdmin(ctx.senderId);
  if (purpose === 'default' && !admin) return NOT_ADMIN;
  const { providers, catalog, models, name } = ctx.agent;
  let route: AgentModelRoute | undefined;
  try {
    // A model the provider released just now is set up in the agent on the way.
    route = providers ? await providers.useModel(id, admin) : await catalog.find(id);
    if (route && providers && purpose === 'default') route = await providers.setDefaultModel(routeText(route));
  } catch (error) {
    const problem = errorMessage(error);
    return { zh: `⚠️ ${problem}`, en: `⚠️ ${configEnglish(problem)}` };
  }
  if (route === undefined) return notFound(id);
  if (providers) catalog.forget();
  const selection = routeText(route);
  if (purpose === 'default') {
    await models.setDefault(selection);
    return providers
      ? { zh: `✅ 默认模型已设为 \`${selection}\`，${name} 自己的配置也已更新，下一条消息生效`, en: `✅ The default model is now \`${selection}\`, also in the configuration of ${name}, from the next message` }
      : { zh: `✅ 默认模型已设为 \`${selection}\`，下一条消息生效`, en: `✅ The default model is now \`${selection}\`, from the next message` };
  }
  await models.set(ctx.scope, selection);
  return { zh: `已切换到 \`${selection}\`，下一条消息生效，上下文保留。`, en: `Switched to \`${selection}\` from the next message; context is kept.` };
}

async function useDefault(ctx: CommandContext): Promise<LocalizedText> {
  await ctx.agent.models.clear(ctx.scope);
  const model = await ctx.resolveDefaultModel();
  const name = model === undefined ? '' : ` \`${model}\``;
  return { zh: `已恢复默认模型${name}，下一条消息生效。`, en: `Back to the default model${name} from the next message.` };
}

async function modelCard(ctx: CommandContext, listing: ModelListing): Promise<object> {
  const routeOf = async (selection: string | undefined): Promise<AgentModelRoute | undefined> =>
    selection === undefined ? undefined : ctx.agent.catalog.route(selection);
  const standard = await ctx.resolveDefaultModel();
  return renderModelCard({
    agent: ctx.agent,
    listing,
    current: await routeOf(ctx.agent.models.get(ctx.scope) ?? standard),
    standard: await routeOf(standard),
  });
}

async function requireAdmin(ctx: CommandContext): Promise<boolean> {
  const admin = ctx.accessManager.isAdmin(ctx.senderId);
  if (!admin) await reply(ctx, NOT_ADMIN);
  return admin;
}

/** Says where to go when the agent keeps its providers and keys to itself. */
async function managedProviders(ctx: CommandContext): Promise<ProviderManager | undefined> {
  const { providers, name, homepage } = ctx.agent;
  if (providers === undefined) {
    await reply(ctx, {
      zh: `${name} 的登录和密钥只能在电脑上的 ${name} 里设置（${homepage}）。换模型发 \`/model\`。`,
      en: `The sign-in and keys of ${name} can only be set up in ${name} on the computer (${homepage}). Send \`/model\` to switch the model.`,
    });
  }
  return providers;
}

function modelInput(args: {
  id: string;
  flags: Record<string, string | undefined>;
}): ModelEntry {
  const rawModalities = args.flags['input-modalities'];
  const inputModalities = rawModalities === undefined
    ? undefined
    : rawModalities.split(',').map((value) => value.trim()).filter(Boolean);
  if (inputModalities?.some((value) => value !== 'text' && value !== 'image')) {
    throw new Error('--input-modalities 仅支持逗号分隔的 text,image');
  }
  return {
    id: args.id,
    ...(args.flags.name === undefined ? {} : { name: args.flags.name }),
    ...(inputModalities === undefined ? {} : { inputModalities: inputModalities as Array<'text' | 'image'> }),
  };
}

async function editModel(sub: 'add' | 'remove', args: string, ctx: CommandContext): Promise<void> {
  if (!(await requireAdmin(ctx))) return;
  const providers = await managedProviders(ctx);
  if (providers === undefined) return;
  const { positionals: [provider, id], flags } = parseArgs(args);
  if (!provider || !id) {
    const usage = `/model ${sub} <provider> <modelId>${sub === 'add' ? ' [--name <name>] [--input-modalities text,image]' : ''}`;
    await reply(ctx, { zh: `用法：\`${usage}\``, en: `Usage: \`${usage}\`` });
    return;
  }
  try {
    if (sub === 'add') {
      await providers.addModel(provider, modelInput({ id, flags }));
      await reply(ctx, { zh: `✅ 已添加模型 \`${provider}/${id}\``, en: `✅ Added model \`${provider}/${id}\`` });
    } else {
      const removed = await providers.removeModel(provider, id);
      await reply(ctx, removed
        ? { zh: `已删除模型 \`${provider}/${id}\``, en: `Removed model \`${provider}/${id}\`` }
        : { zh: `没有手动添加过模型 \`${provider}/${id}\``, en: `Model \`${provider}/${id}\` was not added by hand` });
    }
  } catch (error) {
    const problem = errorMessage(error);
    await reply(ctx, { zh: `⚠️ ${problem}`, en: `⚠️ ${configEnglish(problem)}` });
  }
  ctx.agent.catalog.forget();
}

/** `/config`, `/providers`, `/provider`, `/key` and `/model` without arguments show the same card. */
export async function handleConfigHub(_args: string, ctx: CommandContext): Promise<void> {
  const wizard = wizardContext(ctx);
  if (wizard) await showConfigHub(wizard);
  else await handleModel('', ctx);
}

/** Bare `/model` shows the card; the subcommands do the same without one. */
export async function handleModel(args: string, ctx: CommandContext): Promise<void> {
  const [sub, ...rest] = args.trim().split(/\s+/u);
  const id = rest.join(' ');
  if (sub === '' && ctx.agent.providers) await handleConfigHub('', ctx);
  else if (sub === '') {
    let listing: ModelListing;
    try {
      listing = await ctx.agent.catalog.listing();
    } catch (error) {
      const reason = errorMessage(error);
      await reply(ctx, {
        zh: `⚠️ 读不到 ${ctx.agent.name} 的模型列表：${reason}\n先在电脑上确认 ${ctx.agent.name} 自己能用，再发一次 \`/model\`。`,
        en: `⚠️ Could not read the models of ${ctx.agent.name}: ${reason}\nCheck on the computer that ${ctx.agent.name} itself works, then send \`/model\` again.`,
      });
      return;
    }
    await ctx.channel.sendCard(ctx.chatId, await modelCard(ctx, listing), { replyTo: ctx.messageId });
  } else if ((sub === 'use' || sub === 'default') && id !== '') await reply(ctx, await choose(ctx, sub, id));
  else if (sub === 'reset') await reply(ctx, await useDefault(ctx));
  else if (sub === 'add' || sub === 'remove') await editModel(sub, rest.join(' '), ctx);
  else {
    await reply(ctx, {
      zh: '用法：`/model`、`/model use <模型>`、`/model default <模型>`、`/model reset`、`/model add|remove <服务商> <模型 ID>`',
      en: 'Usage: `/model`, `/model use <model>`, `/model default <model>`, `/model reset`, or `/model add|remove <provider> <model ID>`',
    });
  }
}

/** A tap on a model card, which turns into the next one. Returns what to tell the person who tapped. */
export async function handleModelAction(
  ctx: CommandContext,
  cardId: string,
  value: Record<string, unknown>,
  answer: { option?: string | undefined; letters?: unknown },
): Promise<LocalizedText | undefined> {
  const show = async (card: object): Promise<void> => {
    try {
      await ctx.channel.updateCard(cardId, card);
    } catch (error) {
      // The tapped card may have been recalled meanwhile.
      log.warn('models', 'card-update-failed', { scope: ctx.scope, error });
      await ctx.channel.sendCard(ctx.chatId, card, ctx.threadId ? { threadId: ctx.threadId, replyTo: cardId } : undefined);
    }
  };
  const purpose: ModelPurpose = value.purpose === 'default' ? 'default' : 'use';
  let result: LocalizedText | undefined;
  if (value.agent !== ctx.agent.id) {
    await show(await modelCard(ctx, await ctx.agent.catalog.listing()));
    return { zh: `现在由 ${ctx.agent.name} 来做，请重新选`, en: `${ctx.agent.name} does the work now; choose again` };
  }
  switch (value.action) {
    case 'find':
    case 'search': {
      if (purpose === 'default' && !ctx.accessManager.isAdmin(ctx.senderId)) return NOT_ADMIN;
      const all = modelChoices(await ctx.agent.catalog.listing());
      const letters = typeof answer.letters === 'string' ? answer.letters.trim().toLowerCase() : '';
      const found = all.filter(({ selection }) => selection.toLowerCase().includes(letters));
      await show(renderModelPicker(ctx.agent.id, found, purpose, letters !== ''));
      return undefined;
    }
    case 'use':
    case 'default':
      result = await choose(ctx, value.action, String(answer.option));
      break;
    case 'reset':
      result = await useDefault(ctx);
      break;
  }
  try {
    await show(await modelCard(ctx, await ctx.agent.catalog.listing()));
  } catch (error) {
    // What was chosen is saved all the same; only the next card is missing.
    if (result === undefined) throw error;
  }
  return result;
}

async function say(ctx: CommandContext, zh: string, en: string): Promise<void> {
  await reply(ctx, { zh, en });
}

export async function handleProvider(args: string, ctx: CommandContext): Promise<void> {
  const { positionals, flags, repeated } = parseArgs(args);
  const [sub, id] = positionals;
  if (sub === undefined) return handleConfigHub('', ctx);
  const providers = await managedProviders(ctx);
  if (providers === undefined) return;

  if ((sub === 'add' || sub === 'update') && id) {
    if (!(await requireAdmin(ctx))) return;
    const provided = new Set([...Object.keys(flags), ...Object.keys(repeated)]);
    if (provided.has('api-key')) {
      await say(ctx, '普通命令不接受密钥值。请先设置引用，再使用 `/secret set credential <引用名>`。', 'Ordinary commands do not accept secret values. Configure a reference, then use `/secret set credential <reference>`.');
      return;
    }
    const available = providers.editableFields(id).map((field) => PROVIDER_FLAGS[field]);
    const unsupported = [...provided].filter((name) => !(available as string[]).includes(name));
    if (unsupported.length > 0) {
      await say(ctx, `不支持的参数：${unsupported.map((name) => `--${name}`).join('、')}。可用：${available.map((name) => `--${name}`).join(' / ')}`, `Unsupported flags: ${unsupported.map((name) => `--${name}`).join(', ')}. Available: ${available.map((name) => `--${name}`).join(' / ')}`);
      return;
    }
    if (provided.size === 0) {
      const usage = `/provider add|update ${id} ${available.map((name) => `[--${name} <…>]`).join(' ')}`;
      await say(ctx, `用法：\`${usage}\``, `Usage: \`${usage}\``);
      return;
    }
    const models = (repeated.model ?? []).map((modelId) => ({ id: modelId }));
    try {
      await providers.upsertProvider({
        id,
        ...(flags['display-name'] ? { displayName: flags['display-name'] } : {}),
        ...(flags['api-key-env'] ? { credentialRef: flags['api-key-env'] } : {}),
        ...(flags.api ? { api: flags.api } : {}),
        ...(flags['base-url'] ? { baseURL: flags['base-url'] } : {}),
        ...(models.length > 0 ? { models } : {}),
      });
      ctx.agent.catalog.forget();
      const protocolNote = flags.api ? `协议 \`${flags.api}\`` : '协议不变';
      const modelNote = models.length > 0 ? `，models 已${sub === 'add' ? '写入' : '替换为'} ${models.length} 个` : '';
      const provider = (await providers.listProviders()).find((candidate) => candidate.id === id);
      const reference = provider?.credentialRef;
      await say(
        ctx,
        [
          `已${sub === 'add' ? '添加' : '更新'} provider：\`${id}\`（${protocolNote}${modelNote}）。`,
          '',
          reference === undefined
            ? '`/key set` 的引用名不会自动关联 provider；未设 `--api-key-env` 时密钥不会生效。'
            : `凭据引用是 \`${reference}\`，可用 \`/key set ${reference}\` 打开安全表单。`,
          '',
          '密钥不会显示在聊天中。',
          `协议可选：${providers.protocols.join(' / ')}`,
        ].join('\n'),
        [
          `${sub === 'add' ? 'Added' : 'Updated'} provider \`${id}\`${models.length > 0 ? ` with ${models.length} model(s)` : ''}.`,
          '',
          reference === undefined
            ? '`/key set` references are not linked automatically. Set `--api-key-env` on the provider before storing that reference.'
            : `The credential reference is \`${reference}\`; use \`/key set ${reference}\` to open the secure form.`,
          '',
          'Secrets are never shown in chat.',
          `Protocols: ${providers.protocols.join(' / ')}`,
        ].join('\n'),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await say(ctx, `操作失败：${message}`, `Operation failed: ${message}`);
    }
    return;
  }

  if (sub === 'remove' && id) {
    if (!(await requireAdmin(ctx))) return;
    const removed = await providers.removeProvider(id);
    ctx.agent.catalog.forget();
    await say(ctx, removed ? `已删除 provider：\`${id}\`（${ctx.agent.name} 的配置已更新${providers.removesKey(id) ? '，对应密钥也已删除' : ''}）。` : `未找到 provider：\`${id}\`。`, removed ? `Removed provider \`${id}\`; the configuration of ${ctx.agent.name} was updated${providers.removesKey(id) ? ' and its key was deleted' : ''}.` : `Provider not found: \`${id}\`.`);
    return;
  }

  await say(
    ctx,
    [
      '用法：',
      '- `/provider add <id> --api <protocol> --base-url <url> --model <modelId> [--model <modelId> ...] [--display-name <name>] [--api-key-env <ref>]`',
      '- `/provider update <id> [--api <protocol>] [--base-url <url>] [--model <modelId> ...] [--display-name <name>] [--api-key-env <ref>]`',
      '- `/provider remove <id>`',
      '',
      `密钥值请用 /key set 安全表单。协议：${providers.protocols.join(' / ')}`,
    ].join('\n'),
    [
      'Usage:',
      '- `/provider add <id> --api <protocol> --base-url <url> --model <modelId> [--model <modelId> ...] [--display-name <name>] [--api-key-env <ref>]`',
      '- `/provider update <id> [--api <protocol>] [--base-url <url>] [--model <modelId> ...] [--display-name <name>] [--api-key-env <ref>]`',
      '- `/provider remove <id>`',
      '',
      `Use the /key set secure form for keys. Protocols: ${providers.protocols.join(' / ')}`,
    ].join('\n'),
  );
}

export async function handleKey(args: string, ctx: CommandContext): Promise<void> {
  const { positionals } = parseArgs(args);
  const [sub, ...rest] = positionals;
  if (sub === undefined) return handleConfigHub('', ctx);
  const providers = await managedProviders(ctx);
  if (providers === undefined) return;

  if (sub === 'list') {
    const refs = await providers.listCredentialRefs();
    await say(
      ctx,
      [
        `**${ctx.agent.name} 的凭据**（仅显示引用名，不显示值）：`,
        ...(refs.length > 0 ? refs.map((ref) => `- \`${ref}\``) : ['（暂无）']),
        '',
        '提示：环境变量中的凭据不会显示在这里。',
      ].join('\n'),
      [
        `**Credentials of ${ctx.agent.name}** (reference names only; values are hidden):`,
        ...(refs.length > 0 ? refs.map((ref) => `- \`${ref}\``) : ['(none)']),
        '',
        'Credentials supplied through environment variables are not listed here.',
      ].join('\n'),
    );
    return;
  }

  if (!(await requireAdmin(ctx))) return;

  if (sub === 'set') {
    const ref = rest[0];
    if (!ref) {
      await say(ctx, '用法：`/key set <引用名>`（密钥值通过安全表单提交）', 'Usage: `/key set <reference>` (submit the value through the secure form)');
      return;
    }
    if (rest.length > 1) {
      await say(ctx, '出于安全原因，普通消息中的密钥值不会被读取或保存。请重新发送 `/key set <引用名>` 并使用安全表单。', 'For safety, a secret value in an ordinary message is neither read nor stored. Send `/key set <reference>` again and use the secure form.');
      return;
    }
    if (!ctx.secretService || !ctx.senderId) {
      await say(ctx, '当前渠道无法打开安全表单；请使用 `/secret set credential <引用名>`。', 'The secure form is unavailable; use `/secret set credential <reference>`.');
      return;
    }
    await ctx.secretService.request({ scope: ctx.scope, chatId: ctx.chatId, ...(ctx.threadId ? { threadId: ctx.threadId } : {}), agent: ctx.agent.id, ownerId: ctx.senderId, target: 'credential', reference: ref, purpose: '' });
    await say(ctx, '已发送安全表单；密钥值不会进入 Agent 上下文。', 'Secure form sent; the value will not enter agent context.');
    return;
  }

  if (sub === 'remove') {
    const ref = rest[0];
    if (!ref) {
      await say(ctx, '用法：`/key remove <引用名>`', 'Usage: `/key remove <reference>`');
      return;
    }
    const removed = await providers.removeCredential(ref);
    ctx.agent.catalog.forget();
    await say(ctx, removed ? `已删除凭据 \`${ref}\`。` : `未找到凭据 \`${ref}\`。`, removed ? `Removed credential \`${ref}\`.` : `Credential not found: \`${ref}\`.`);
    return;
  }

  await say(ctx, '用法：`/key set <引用名>`、`/key remove <引用名>`、`/key list`', 'Usage: `/key set <reference>`, `/key remove <reference>`, or `/key list`');
}

async function effortCard(ctx: CommandContext): Promise<object | undefined> {
  const model = ctx.agent.models.get(ctx.scope) ?? await ctx.resolveDefaultModel();
  const efforts = ctx.agent.catalog.efforts(model);
  if (model === undefined || efforts.length === 0) return undefined;
  const chosen = ctx.agent.models.effort(ctx.scope);
  // One that this model does not have is not in use either.
  const current = chosen !== undefined && efforts.includes(chosen) ? chosen : DEFAULT_EFFORT;
  return renderEffortCard({ scope: ctx.scope, model, efforts, current });
}

async function setEffort(ctx: CommandContext, effort: string): Promise<LocalizedText> {
  const { models, catalog } = ctx.agent;
  const efforts = catalog.efforts(models.get(ctx.scope) ?? await ctx.resolveDefaultModel());
  if (effort !== DEFAULT_EFFORT && !efforts.includes(effort)) {
    const offered = [DEFAULT_EFFORT, ...efforts].map((id) => `\`${id}\``).join(' ');
    return { zh: `这个模型没有 \`${effort}\`，可选：${offered}`, en: `This model has no \`${effort}\`; choose from ${offered}` };
  }
  await models.setEffort(ctx.scope, effort === DEFAULT_EFFORT ? undefined : effort);
  const { zh, en } = effortName(effort);
  return { zh: `推理强度已设为「${zh}」，下一条消息生效`, en: `Reasoning effort is now ${en}, from the next message` };
}

/** How hard the model thinks: a setting of the model itself, nothing is added to the prompt. */
export async function handleEffort(args: string, ctx: CommandContext): Promise<void> {
  try {
    await ctx.agent.catalog.listing();
  } catch (error) {
    const reason = errorMessage(error);
    await reply(ctx, { zh: `⚠️ 读不到 ${ctx.agent.name} 的模型列表：${reason}`, en: `⚠️ Could not read the models of ${ctx.agent.name}: ${reason}` });
    return;
  }
  const effort = args.trim().toLowerCase();
  const card = await effortCard(ctx);
  if (card === undefined) {
    await reply(ctx, {
      zh: `现在的模型在这里没有推理强度可选。换个模型发 \`/model\`，或在电脑上的 ${ctx.agent.name} 里设置。`,
      en: `The current model has no reasoning effort to choose here. Send \`/model\` for another model, or set it in ${ctx.agent.name} on the computer.`,
    });
  } else if (effort === '') await ctx.channel.sendCard(ctx.chatId, card, { replyTo: ctx.messageId });
  else await reply(ctx, await setEffort(ctx, effort));
}

/** A tap on the card, which then marks the new choice. */
export async function handleEffortAction(ctx: CommandContext, cardId: string, effort: string): Promise<LocalizedText> {
  await ctx.agent.catalog.listing();
  const result = await setEffort(ctx, effort);
  const card = await effortCard(ctx);
  if (card) await ctx.channel.updateCard(cardId, card).catch((error: unknown) => log.warn('models', 'card-update-failed', { scope: ctx.scope, error }));
  return result;
}
