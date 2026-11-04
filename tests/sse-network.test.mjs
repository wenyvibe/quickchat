// 使用真实 HTTP socket 和运行时原生 fetch，覆盖间歇断连与 SSE 连接清理。
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { importAiService } from './lib/import-ai.mjs';

const event = (delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;

async function serve(t, handler) {
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { body += chunk; });
    request.on('end', () => handler(request, response, body));
  });
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}/v1`;
}

function params(endpoint) {
  return {
    model: {
      provider: 'openai_compatible', model_id: 'test-model', api_key: 'local-test-key',
      api_endpoint: endpoint, temperature: 0.7, max_tokens: 1024, top_p: 0.95,
    },
    messages: [{ role: 'user', content: 'hello' }],
  };
}

async function readText(result) {
  assert.equal(result.type, 'text');
  let text = '';
  for await (const chunk of result.stream) text += chunk.delta;
  return text;
}

test('real fetch recovers after two socket disconnects before response headers', { timeout: 5000 }, async (t) => {
  const { chatCompletion } = await importAiService();
  const requests = [];
  const endpoint = await serve(t, (request, response, body) => {
    requests.push({ url: request.url, method: request.method, body });
    if (requests.length <= 2) {
      request.socket.destroy();
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end(event({ reasoning_content: '分析。' }) + event({ content: '恢复正常。' }) + 'data: [DONE]\n\n');
  });
  const reasoning = [];
  const result = await chatCompletion({ ...params(endpoint), onReasoningDelta: delta => reasoning.push(delta) });
  assert.equal(await readText(result), '恢复正常。');
  assert.deepEqual(reasoning, ['分析。']);
  assert.equal(requests.length, 3);
  assert.deepEqual(requests[1], requests[0]);
  assert.deepEqual(requests[2], requests[0]);
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].method, 'POST');
});

test('persistent real connection failures stop after three attempts and expose the network cause', { timeout: 5000 }, async (t) => {
  const { chatCompletion } = await importAiService();
  let calls = 0;
  const endpoint = await serve(t, (request) => {
    calls++;
    request.socket.destroy();
  });
  await assert.rejects(chatCompletion(params(endpoint)), (error) => {
    assert.match(error.message, /已尝试 3 次/);
    assert.match(error.message, /UND_ERR_SOCKET|ECONNRESET/);
    assert.equal(error.cause.message, 'fetch failed');
    return true;
  });
  assert.equal(calls, 3);
});

test('SSE completion and API errors close a response that never reaches HTTP EOF', { timeout: 10000 }, async (t) => {
  const { chatCompletion } = await importAiService();
  for (const mode of ['text', 'tool_calls', 'error']) {
    await t.test(mode, { timeout: 2500 }, async (t) => {
      let resolveClosed;
      const closed = new Promise(resolve => { resolveClosed = resolve; });
      let calls = 0;
      const endpoint = await serve(t, (_request, response) => {
        calls++;
        response.on('close', resolveClosed);
        response.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (mode === 'error') {
          response.write('data: {"error":{"message":"upstream unavailable"}}\n\n');
        } else {
          const delta = mode === 'text' ? { content: '完成。' } : {
            tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_url', arguments: '{}' } }],
          };
          response.write(event(delta) + 'data: [DONE]\n\n');
        }
        // 刻意不调用 response.end()；客户端必须取消 body 才会关闭连接。
      });
      if (mode === 'error') {
        await assert.rejects(chatCompletion(params(endpoint)), /upstream unavailable/);
      } else {
        const result = await chatCompletion(params(endpoint));
        if (mode === 'text') assert.equal(await readText(result), '完成。');
        else assert.equal(result.toolCalls[0].function.name, 'read_url');
      }
      await closed;
      assert.equal(calls, 1);
    });
  }
});

test('a real disconnect after the first text delta fails without replaying the request', { timeout: 5000 }, async (t) => {
  const { chatCompletion } = await importAiService();
  let calls = 0;
  let activeResponse;
  const endpoint = await serve(t, (_request, response) => {
    calls++;
    activeResponse = response;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(event({ content: '已生成的部分' }));
  });
  const result = await chatCompletion(params(endpoint));
  assert.equal(result.type, 'text');
  assert.equal((await result.stream.next()).value.delta, '已生成的部分');
  activeResponse.destroy();
  await assert.rejects(result.stream.next(), /terminated|reset|socket/i);
  assert.equal(calls, 1);
});
