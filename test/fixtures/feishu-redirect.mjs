// Loaded into every process under test with `--import`: what it sends to Feishu goes to the stand-in of `feishu.ts`.
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

const port = process.env.HAILIT_TEST_FEISHU;
const { request } = https;
if (port) {
  https.request = (options, callback) => {
    const host = options.hostname ?? options.host ?? '';
    if (!/(?:^|\.)(?:feishu\.cn|larksuite\.com)$/u.test(host)) return request(options, callback);
    const { path, method } = options;
    return http.request({ host: '127.0.0.1', port, path, method, headers: { ...options.headers, 'x-test-pid': String(process.pid) } }, callback);
  };
  syncBuiltinESMExports();
}
