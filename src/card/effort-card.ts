import { localizedCard, type CardLocale } from './i18n.js';
import { body, button, header, md } from './kit.js';

/** Lets the agent decide, as it does until somebody chooses. */
export const DEFAULT_EFFORT = 'default';

const NAMES: Record<string, { zh: string; en: string }> = {
  [DEFAULT_EFFORT]: { zh: '默认', en: 'Default' },
  off: { zh: '不思考', en: 'Off' },
  none: { zh: '不思考', en: 'None' },
  minimal: { zh: '最低', en: 'Minimal' },
  low: { zh: '低', en: 'Low' },
  medium: { zh: '中', en: 'Medium' },
  high: { zh: '高', en: 'High' },
  xhigh: { zh: '很高', en: 'Very high' },
  max: { zh: '最高', en: 'Max' },
};

/** An agent may have efforts of its own; those keep their name. */
export function effortName(effort: string): { zh: string; en: string } {
  return NAMES[effort] ?? { zh: effort, en: effort };
}

export interface EffortCardInput {
  scope: string;
  model: string;
  efforts: readonly string[];
  current: string;
}

export function renderEffortCard({ scope, model, efforts, current }: EffortCardInput): object {
  const variant = (locale: CardLocale) => {
    const key = locale === 'zh_cn' ? 'zh' : 'en';
    const title = key === 'zh' ? '推理强度' : 'Reasoning effort';
    return {
      summary: title,
      header: header(title, 'blue', model),
      body: body(
        md(key === 'zh' ? '越高想得越久，也越花额度' : 'Higher thinks longer and uses more'),
        ...[DEFAULT_EFFORT, ...efforts].map((effort) => button(
          `${effort === current ? '✓ ' : ''}${effortName(effort)[key]}`,
          { cmd: 'effort', effort, scope },
          effort === current ? { type: 'primary' } : {},
        )),
      ),
    };
  };
  return localizedCard({ zhCn: variant('zh_cn'), enUs: variant('en_us') });
}
