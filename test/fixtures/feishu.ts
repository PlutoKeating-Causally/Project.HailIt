import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';

/** What every process of the bot did with its Feishu connection, oldest first. */
export interface FeishuEntry {
  pid: number;
  source: string;
  event: 'connect' | 'disconnect' | 'send' | 'update';
  content?: unknown;
}

function varint(value: number): number[] {
  return value < 128 ? [value] : [(value % 128) + 128, ...varint(Math.floor(value / 128))];
}

/** A field of a protobuf message: a number, or bytes. */
function field(number: number, value: number | Buffer): Buffer {
  return typeof value === 'number'
    ? Buffer.from([number * 8, ...varint(value)])
    : Buffer.concat([Buffer.from([number * 8 + 2, ...varint(value.length)]), value]);
}

function eventFrame(id: string, payload: object): Buffer {
  const headers = { type: 'event', message_id: id, sum: '1', seq: '0', trace_id: id };
  return Buffer.concat([
    field(1, 1), field(2, 1), field(3, 1), field(4, 1),
    ...Object.entries(headers).map(([key, value]) => field(5, Buffer.concat([field(1, Buffer.from(key)), field(2, Buffer.from(value))]))),
    field(8, Buffer.from(JSON.stringify(payload))),
  ]);
}

/** Stands in for Feishu's servers, so that the SDK inside the built program is under test as well. */
export async function startFeishu(port = 0) {
  const log: FeishuEntry[] = [];
  const connections: WebSocket[] = [];
  const waiting: Buffer[] = [];
  const sockets = new WebSocketServer({ noServer: true });
  let count = 0;

  const flush = (): void => {
    // A process that hangs keeps its connection; whoever took over connected after it.
    const latest = connections.at(-1);
    if (latest) for (const frame of waiting.splice(0)) latest.send(frame);
  };

  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const pid = Number(request.headers['x-test-pid']);
      const source = /source\/(\S+)/u.exec(request.headers['user-agent'] ?? '')?.[1] ?? '';
      const path = new URL(request.url!, 'http://feishu').pathname;
      const text = Buffer.concat(chunks).toString();
      const answer = (body: object): void => {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify(body));
      };
      const message = /^\/open-apis\/im\/v1\/messages(?:\/([^/]+))?(\/reply)?$/u.exec(path);
      if (path === '/oauth/v1/app/registration') {
        if (new URLSearchParams(text).get('action') !== 'begin') return answer({ error: 'authorization_pending' });
        return answer({ device_code: 'device', user_code: 'CODE', verification_uri_complete: 'https://open.feishu.cn/page/launcher?user_code=CODE', interval: 5, expires_in: 600 });
      }
      if (path === '/callback/ws/endpoint') {
        const url = `ws://127.0.0.1:${String((server.address() as AddressInfo).port)}/ws?device_id=1&service_id=1&pid=${String(pid)}&source=${source}`;
        return answer({ code: 0, data: { URL: url, ClientConfig: { PingInterval: 120, ReconnectCount: -1, ReconnectInterval: 1, ReconnectNonce: 0 } } });
      }
      if (path === '/open-apis/auth/v3/tenant_access_token/internal') return answer({ code: 0, tenant_access_token: 't-test', expire: 7200 });
      if (path === '/open-apis/bot/v3/info') return answer({ code: 0, bot: { open_id: 'ou_bot', app_name: 'Bot', activate_status: 2 } });
      if (path.startsWith('/open-apis/application/v6/applications/')) return answer({ code: 0, data: { app: { owner: { owner_id: 'ou_owner' } } } });
      if (/^\/open-apis\/im\/v1\/chats\/[^/]+$/u.test(path)) return answer({ code: 0, data: { chat_mode: 'p2p', chat_status: 'normal', user_count: '1' } });
      if (message && (request.method === 'POST' || request.method === 'PATCH' || request.method === 'PUT')) {
        const { content } = JSON.parse(text) as { content: string };
        log.push({ pid, source, event: request.method === 'POST' ? 'send' : 'update', content: JSON.parse(content) });
        count += 1;
        return answer({ code: 0, data: { message_id: message[2] || !message[1] ? `om_${String(count)}` : message[1] } });
      }
      answer({ code: 0, data: {} });
    });
  });
  server.on('upgrade', (request, socket, head) => {
    const query = new URL(request.url!, 'http://feishu').searchParams;
    sockets.handleUpgrade(request, socket, head, (connection) => {
      const who = { pid: Number(query.get('pid')), source: query.get('source')! };
      connections.push(connection);
      log.push({ ...who, event: 'connect' });
      connection.on('close', () => {
        connections.splice(connections.indexOf(connection), 1);
        log.push({ ...who, event: 'disconnect' });
      });
      flush();
    });
  });
  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  const deliver = (type: string, event: object): void => {
    count += 1;
    const id = `event-${String(count)}`;
    const header = { event_id: id, event_type: type, create_time: String(Date.now()), token: '', app_id: 'cli_a1b2c3d4e5f60718', tenant_key: 'tenant' };
    waiting.push(eventFrame(id, { schema: '2.0', header, event }));
    flush();
  };
  return {
    log,
    /** Makes a process and everything it starts talk to this stand-in. */
    env: {
      NODE_OPTIONS: `--import=${fileURLToPath(new URL('feishu-redirect.mjs', import.meta.url))}`,
      HAILIT_TEST_FEISHU: String((server.address() as AddressInfo).port),
    },
    say: (text: string) => deliver('im.message.receive_v1', {
      sender: { sender_id: { open_id: 'ou_owner' }, sender_type: 'user', tenant_key: 'tenant' },
      message: {
        message_id: `om_in_${String(count)}`, chat_id: 'oc_private', chat_type: 'p2p', message_type: 'text',
        content: JSON.stringify({ text }), create_time: String(Date.now()),
      },
    }),
    press: (value: unknown) => deliver('card.action.trigger', {
      operator: { open_id: 'ou_owner' }, action: { value, tag: 'button' }, context: { open_message_id: 'om_card', open_chat_id: 'oc_private' },
    }),
    close: () => {
      for (const connection of connections) connection.terminate();
      server.close();
    },
  };
}
