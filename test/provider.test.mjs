import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createProvider, object } from '../dist/agent/provider.js';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

async function fixture(t, backend, reply, model = undefined) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    calls.push({ path: req.url, body: JSON.parse(data) });
    const payload = reply(calls.length, res);
    res.end(JSON.stringify(payload));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const provider = createProvider(backend, {
    baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    model,
    keyEnv: 'UNUS_TEST_UNUSED',
  });
  return { provider, calls };
}
const request = {
  system: 'rules',
  messages: [{ role: 'user', content: 'start' }],
  tools: [{ name: 'read_doc', description: 'read', parameters: object({ path: { type: 'string' } }) }],
  maxOutputTokens: 256,
  timeoutMs: 2000,
};
test('Responses reasoning applies only to reasoning models and respects overrides', async t => {
  const key = 'UNUS_OPENAI_REASONING_EFFORT';
  const previous = process.env[key];
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  delete process.env[key];
  for (const model of ['gpt-4.1-mini', 'gpt-5-mini', 'o1', 'o3-mini', 'o4-mini']) {
    const { provider, calls } = await fixture(t, 'openai-responses',
      () => ({ status: 'completed', output: [] }), model);
    await provider.generate(request);
    assert.deepEqual(calls[0].body.reasoning, model === 'gpt-4.1-mini' ? undefined : { effort: 'low' });
    process.env[key] = 'medium';
    await provider.generate(request);
    assert.deepEqual(calls[1].body.reasoning, model === 'gpt-4.1-mini' ? undefined : { effort: 'medium' });
    delete process.env[key];
  }
});
const args = { path: 'note.md' },
  fn = { name: 'read_doc', arguments: JSON.stringify(args) };
for (const backend of ['openai-responses', 'openai-chat', 'anthropic-messages']) {
  test(backend + ' carries native calls and their results into the next turn', async (t) => {
    const chat = backend === 'openai-chat',
      anthropic = backend === 'anthropic-messages';
    const { provider, calls } = await fixture(t, backend, (n) => {
      const first = n === 1,
        text = first ? 'checking' : 'done';
      const ids = first ? ['c1', 'c2'] : [];
      const payload = chat
        ? {
            choices: [
              {
                finish_reason: first ? 'tool_calls' : 'stop',
                message: {
                  content: text,
                  tool_calls: ids.map((id) => ({ type: 'function', id, function: fn })),
                },
              },
            ],
          }
        : anthropic
          ? {
              stop_reason: first ? 'tool_use' : 'end_turn',
              content: [
                { type: 'thinking', thinking: 'ignore' },
                { type: 'text', text },
                ...ids.map((id) => ({ type: 'tool_use', id, name: 'read_doc', input: args })),
              ],
            }
          : {
              status: 'completed',
              output: [
                { type: 'message', content: [{ type: 'output_text', text }] },
                ...ids.map((call_id) => ({ type: 'function_call', id: 'item' + call_id, call_id, ...fn })),
              ],
            };
      return {
        ...payload,
        model: 'local',
        usage: chat ? { prompt_tokens: 20, completion_tokens: 8 } : { input_tokens: 20, output_tokens: 8 },
      };
    });
    const a = await provider.generate(request);
    assert.equal(a.text, 'checking');
    assert.deepEqual(
      a.toolCalls,
      ['c1', 'c2'].map((id) => ({ id, name: 'read_doc', args })),
    );
    assert.deepEqual(a.usage, { inputTokens: 20, outputTokens: 8 });
    assert.equal(a.model, 'local');
    assert.ok(a.latencyMs >= 0);
    const b = await provider.generate({
      ...request,
      messages: [
        ...request.messages,
        { role: 'assistant', content: a.text, toolCalls: a.toolCalls },
        ...a.toolCalls.map(({ id }) => ({ role: 'tool_result', id, content: 'result' + id })),
      ],
    });
    assert.equal(b.text, 'done');
    assert.deepEqual(b.toolCalls, []);
    const { body, path } = calls[1];
    assert.equal(path, '/v1/' + (chat ? 'chat/completions' : anthropic ? 'messages' : 'responses'));
    if (chat) {
      assert.deepEqual(body.tools[0].function, request.tools[0]);
      assert.equal(body.messages[2].tool_calls[0].id, 'c1');
      assert.deepEqual(body.messages.at(-1), { role: 'tool', tool_call_id: 'c2', content: 'resultc2' });
    } else if (anthropic) {
      assert.deepEqual(body.tools[0].input_schema, request.tools[0].parameters);
      assert.equal(body.messages[1].content[1].type, 'tool_use');
      assert.deepEqual(
        body.messages[2].content.map((x) => x.tool_use_id),
        ['c1', 'c2'],
      );
      assert.equal(body.messages[2].content[1].type, 'tool_result');
    } else {
      assert.equal(body.store, false);
      assert.equal(body.tools[0].type, 'function');
      assert.equal(body.input[2].call_id, 'c1');
      assert.deepEqual(body.input.at(-1), {
        type: 'function_call_output',
        call_id: 'c2',
        output: 'resultc2',
      });
    }
  });
}
test('refusal, invalid arguments and truncated output fail closed', async (t) => {
  const { provider } = await fixture(
    t,
    'openai-responses',
    (n) =>
      [
        { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal' }] }] },
        {
          status: 'completed',
          output: [{ type: 'function_call', call_id: 'a', name: 'read_doc', arguments: '{' }],
        },
        { status: 'incomplete', output: [] },
      ][n - 1],
  );
  for (let i = 0; i < 3; i++) await assert.rejects(provider.generate(request), /incomplete/);
});
test('abort and denied access suppress further requests', async (t) => {
  const { provider, calls } = await fixture(t, 'openai-chat', (_, res) => {
    res.statusCode = 401;
    return { error: 'private' };
  });
  await assert.rejects(provider.generate({ ...request, signal: AbortSignal.abort() }));
  await assert.rejects(provider.generate(request), /HTTP 401/);
  await assert.rejects(provider.generate(request), /denied/);
  assert.equal(calls.length, 1);
  assert.throws(() => createProvider('openai-chat', { baseUrl: 'http://example.org' }));
});
test('local env takes precedence without printing values', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'unus-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, '.env.local'), 'UNUS_FIXTURE=local');
  writeFileSync(join(cwd, '.env'), 'UNUS_FIXTURE=base\nUNUS_FALLBACK=ok');
  const url = new URL('../dist/agent/provider.js', import.meta.url);
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {loadEnv} from '${url}';loadEnv();if(process.env.UNUS_FIXTURE!=='local'||process.env.UNUS_FALLBACK!=='ok') process.exit(1)`,
    ],
    { cwd },
  );
});
