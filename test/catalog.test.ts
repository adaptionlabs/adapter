import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_TEMPERATURE,
  fallbackModels,
  fetchAdaptionModels,
  splitHostAndBasePath,
  toAnthropicBaseUrl,
  toModelInfo,
} from '../src/catalog.js';

test('toAnthropicBaseUrl strips trailing /v1 for Claude Code', () => {
  assert.equal(toAnthropicBaseUrl('https://api.prod.adaptionlabs.ai/api/v1'), 'https://api.prod.adaptionlabs.ai/api');
  assert.equal(toAnthropicBaseUrl('https://api.prod.adaptionlabs.ai/api/v1/'), 'https://api.prod.adaptionlabs.ai/api');
  assert.equal(toAnthropicBaseUrl('https://custom.example.com/api'), 'https://custom.example.com/api');
});

test('splitHostAndBasePath splits Adaption URL for Goose', () => {
  assert.deepEqual(splitHostAndBasePath('https://api.prod.adaptionlabs.ai/api/v1'), {
    host: 'https://api.prod.adaptionlabs.ai',
    basePath: 'api/v1/chat/completions',
  });
});

test('toModelInfo enriches known models and defaults temperature to 0.6', () => {
  const glm = toModelInfo({ id: 'glm-5.2' });
  assert.equal(glm.contextWindow, 786432);
  assert.equal(glm.reasoning, true);
  assert.equal(glm.temperature, DEFAULT_TEMPERATURE);
  assert.equal(glm.temperature, 0.6);

  const stack = toModelInfo({ id: 'stack/support-bot', display_name: 'Support Bot' });
  assert.equal(stack.isStack, true);
  assert.equal(stack.name, 'Support Bot');
});

test('Gemma 4 and Qwen 3.5 are reasoning models that can be switched off', () => {
  for (const id of ['gemma-4-31b-it', 'gemma-4-26b-a4b-it', 'qwen3.5-397b']) {
    const model = toModelInfo({ id });
    assert.equal(model.reasoning, true, id);
    assert.equal(model.thinkingLevelMap?.off, 'none', id);
  }
});

test('KNOWN_MODELS uses agreed display names for Gemma 4 IT models and retains announced models', () => {
  assert.equal(toModelInfo({ id: 'gemma-4-31b-it' }).name, 'Gemma 4 31B IT');
  assert.equal(toModelInfo({ id: 'gemma-4-26b-a4b-it' }).name, 'Gemma 4 26B A4B IT');

  const ids = new Set(fallbackModels().map((m) => m.id));
  for (const id of [
    'deepseek-v4.1-flash-1017',
    'nemotron-SEA-LION-v4.8-120b-a12b',
    'qwen-SEA-LION-v5-397b-a17b-plus',
  ]) {
    assert.ok(ids.has(id), `expected fallback catalog to retain ${id}`);
  }
});

test('fetchAdaptionModels queries /models and sorts hosted before stacks', async () => {
  let requestedUrl = "";
  let authHeader = "";
  const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
    requestedUrl = String(url);
    authHeader = (init?.headers as Record<string, string>)?.Authorization ?? "";
    return new Response(
      JSON.stringify({
        object: "list",
        data: [
          { id: "stack/my-stack", display_name: "My Stack", owned_by: "stack" },
          { id: "qwen3.5-397b", display_name: "Qwen 3.5 397B", owned_by: "platform" },
          { id: "glm-5.2", display_name: "GLM 5.2", owned_by: "platform" },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }) as typeof fetch;

  const res = await fetchAdaptionModels({
    apiKey: 'pt_live_test_123',
    includeStacks: true,
    fetchImpl: fakeFetch,
  });

  assert.equal(res.fromApi, true);
  assert.equal(requestedUrl, 'https://api.prod.adaptionlabs.ai/api/v1/models');
  assert.equal(authHeader, 'Bearer pt_live_test_123');
  assert.deepEqual(res.models.map((m) => m.id), ['glm-5.2', 'qwen3.5-397b', 'stack/my-stack']);
});

test('fetchAdaptionModels handles 401 cleanly', async () => {
  const fakeFetch = (async () =>
    new Response(JSON.stringify({ error: { message: "Invalid key" } }), { status: 401 })) as typeof fetch;
  const res = await fetchAdaptionModels({ apiKey: 'bad', fetchImpl: fakeFetch });
  assert.equal(res.fromApi, false);
  assert.match(res.error ?? '', /API key rejected \(401\)/);
});
