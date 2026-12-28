import type { ModelInfo, ThinkingLevelMap } from './types.js';

export const DEFAULT_BASE_URL = 'https://api.prod.adaptionlabs.ai/api/v1';
export const DEFAULT_TEMPERATURE = 0.6;
export const DEFAULT_MAX_OUTPUT_TOKENS = 32768;
export const UNKNOWN_CONTEXT_WINDOW = 131072;

interface KnownModelMeta {
  name: string;
  vision: boolean;
  reasoning: boolean;
  contextWindow: number;
  maxTokens?: number;
  cost: { input: number; output: number; cacheRead: number };
  thinkingLevelMap?: ThinkingLevelMap;
  requiresReasoningContentOnAssistantMessages?: boolean;
  supportedReasoningEfforts?: string[];
}

/** For models whose endpoint accepts every effort level; `none` turns reasoning off. */
const ALL_EFFORT_LEVELS: ThinkingLevelMap = {
  off: 'none',
  minimal: 'minimal',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max',
};

export const KNOWN_MODELS: Readonly<Record<string, KnownModelMeta>> = {
  'glm-5.2': {
    name: 'GLM 5.2',
    vision: false,
    reasoning: true,
    contextWindow: 786432,
    cost: { input: 1.4, output: 4.4, cacheRead: 0.26 },
    thinkingLevelMap: {
      off: 'none',
      minimal: null,
      low: null,
      medium: null,
      high: 'high',
      xhigh: null,
      max: 'max',
    },
    requiresReasoningContentOnAssistantMessages: true,
  },
  'glm-5.3-flash': {
    name: 'GLM 5.3 Flash',
    vision: true,
    reasoning: true,
    contextWindow: 1048576,
    cost: { input: 0.15, output: 0.5, cacheRead: 0.03 },
    thinkingLevelMap: {
      off: null,
      minimal: null,
      low: 'low',
      medium: null,
      high: 'high',
      xhigh: null,
      max: 'max',
    },
    requiresReasoningContentOnAssistantMessages: true,
  },
  'deepseek-v4.1-flash-1017': {
    name: 'DeepSeek V4.1 Flash 1017',
    vision: true,
    reasoning: true,
    contextWindow: 1048576,
    cost: { input: 0.3, output: 1.2, cacheRead: 0.006 },
    requiresReasoningContentOnAssistantMessages: true,
    supportedReasoningEfforts: ['low', 'high', 'max'],
  },
  'qwen3.5-397b': {
    name: 'Qwen 3.5 397B',
    vision: true,
    reasoning: true,
    contextWindow: 131072,
    cost: { input: 0.55, output: 3.5, cacheRead: 0.23 },
    thinkingLevelMap: ALL_EFFORT_LEVELS,
  },
  'gemma-4-31b-it': {
    name: 'Gemma 4 31B IT',
    vision: true,
    reasoning: true,
    contextWindow: 256000,
    cost: { input: 0.09, output: 0.34, cacheRead: 0.05 },
    thinkingLevelMap: ALL_EFFORT_LEVELS,
  },
  'gemma-4-26b-a4b-it': {
    name: 'Gemma 4 26B A4B IT',
    vision: true,
    reasoning: true,
    contextWindow: 256000,
    cost: { input: 0.077, output: 0.26, cacheRead: 0.043 },
    thinkingLevelMap: ALL_EFFORT_LEVELS,
  },
  'nemotron-SEA-LION-v4.8-120b-a12b': {
    name: 'Nemotron SEA-LION v4.8 120B A12B',
    vision: false,
    reasoning: false,
    contextWindow: 262144,
    cost: { input: 0.08, output: 0.45, cacheRead: 0.016 },
  },
  'qwen-SEA-LION-v5-397b-a17b-plus': {
    name: 'Qwen SEA-LION v5 397B A17B Plus',
    vision: true,
    reasoning: false,
    contextWindow: 262144,
    cost: { input: 0.55, output: 3.5, cacheRead: 0.23 },
  },
};

export interface ListedModel {
  id: string;
  display_name?: string | null;
  owned_by?: string | null;
  max_input_tokens?: number | null;
  max_output_tokens?: number | null;
  shutdown_date?: string | null;
}

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/**
 * Claude Code appends `/v1/messages` to `ANTHROPIC_BASE_URL`.
 * Adaption serves `POST /api/v1/messages`, so `https://api.prod.adaptionlabs.ai/api/v1`
 * becomes `https://api.prod.adaptionlabs.ai/api`.
 */
export function toAnthropicBaseUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (normalized.endsWith('/v1')) {
    return normalized.slice(0, -3);
  }
  return normalized;
}

/**
 * Splits a base URL into origin + base path for clients like Goose that expect
 * `OPENAI_HOST` (origin) and `OPENAI_BASE_PATH` separately.
 */
export function splitHostAndBasePath(baseUrl: string): { host: string; basePath: string } {
  const normalized = normalizeBaseUrl(baseUrl);
  const parsed = new URL(normalized);
  const path = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  return {
    host: parsed.origin,
    basePath: path ? `${path}/chat/completions` : 'v1/chat/completions',
  };
}

function positiveNumber(value: number | null | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function toModelInfo(listed: ListedModel): ModelInfo {
  const known = KNOWN_MODELS[listed.id];
  const isStack = listed.id.startsWith('stack/') || listed.id.startsWith('stack:');
  const contextWindow =
    positiveNumber(listed.max_input_tokens) ?? known?.contextWindow ?? UNKNOWN_CONTEXT_WINDOW;
  const rawMaxOut = positiveNumber(listed.max_output_tokens) ?? known?.maxTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  const maxTokens = Math.min(rawMaxOut, DEFAULT_MAX_OUTPUT_TOKENS);

  return {
    id: listed.id,
    name: listed.display_name || known?.name || listed.id,
    contextWindow,
    maxTokens,
    vision: known?.vision ?? false,
    reasoning: known?.reasoning ?? false,
    isStack,
    ownedBy: listed.owned_by || (isStack ? 'stack' : 'adaption'),
    cost: {
      input: known?.cost.input ?? 0,
      output: known?.cost.output ?? 0,
      cacheRead: known?.cost.cacheRead ?? 0,
      cacheWrite: 0,
    },
    temperature: DEFAULT_TEMPERATURE,
    ...(known?.thinkingLevelMap ? { thinkingLevelMap: known.thinkingLevelMap } : {}),
    ...(known?.requiresReasoningContentOnAssistantMessages
      ? { requiresReasoningContentOnAssistantMessages: true }
      : {}),
    ...(known?.supportedReasoningEfforts
      ? { supportedReasoningEfforts: known.supportedReasoningEfforts }
      : {}),
    ...(listed.shutdown_date ? { shutdownDate: listed.shutdown_date } : {}),
  };
}

export function fallbackModels(): ModelInfo[] {
  return Object.keys(KNOWN_MODELS).map((id) => toModelInfo({ id }));
}

export interface FetchModelsOptions {
  apiKey: string;
  baseUrl?: string;
  includeStacks?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface FetchModelsResult {
  models: ModelInfo[];
  fromApi: boolean;
  error?: string;
}

export async function fetchAdaptionModels(options: FetchModelsOptions): Promise<FetchModelsResult> {
  const baseUrl = normalizeBaseUrl(options.baseUrl ?? DEFAULT_BASE_URL);
  const query = options.includeStacks ? '' : '?type=hosted';
  const url = `${baseUrl}/models${query}`;
  const fetchFn = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);

  try {
    const response = await fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    if (!response.ok) {
      let detail = `HTTP ${response.status}`;
      try {
        const text = await response.text();
        if (text) {
          try {
            const json = JSON.parse(text) as { error?: { message?: string }; message?: string };
            detail = json.error?.message || json.message || text.slice(0, 200);
          } catch {
            detail = text.slice(0, 200);
          }
        }
      } catch {
        // ignore body read error
      }
      if (response.status === 401 || response.status === 403) {
        return {
          models: [],
          fromApi: false,
          error: `API key rejected (${response.status}): ${detail}`,
        };
      }
      return {
        models: [],
        fromApi: false,
        error: `Failed to fetch models from ${url} (${response.status}): ${detail}`,
      };
    }

    const body = (await response.json()) as { data?: unknown };
    if (!Array.isArray(body?.data)) {
      return {
        models: [],
        fromApi: false,
        error: `Unexpected /models response format from ${url}`,
      };
    }

    const models = body.data
      .filter(
        (entry): entry is ListedModel =>
          Boolean(entry) && typeof entry === 'object' && typeof (entry as ListedModel).id === 'string',
      )
      .map((entry) => toModelInfo(entry));

    // Sort hosted models first (known models in curated order, then alphabetical), stacks last
    const knownOrder = Object.keys(KNOWN_MODELS);
    models.sort((a, b) => {
      if (a.isStack !== b.isStack) return a.isStack ? 1 : -1;
      const ai = knownOrder.indexOf(a.id);
      const bi = knownOrder.indexOf(b.id);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return a.id.localeCompare(b.id);
    });

    return { models, fromApi: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      models: [],
      fromApi: false,
      error: `Could not reach ${url}: ${message}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export function pickFastModelId(models: ModelInfo[], fallbackId: string): string {
  const flash = models.find((m) => /flash|mini|26b|27b/i.test(m.id));
  return flash?.id ?? fallbackId;
}
