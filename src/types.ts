export interface ModelCost {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ThinkingLevelMap {
  off: string | null;
  minimal: string | null;
  low: string | null;
  medium: string | null;
  high: string | null;
  xhigh: string | null;
  max: string | null;
}

export interface ModelInfo {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  vision: boolean;
  reasoning: boolean;
  isStack: boolean;
  ownedBy: string;
  cost: ModelCost;
  temperature: number;
  thinkingLevelMap?: ThinkingLevelMap;
  requiresReasoningContentOnAssistantMessages?: boolean;
  supportedReasoningEfforts?: string[];
  shutdownDate?: string | null;
}

export interface ClaudeTierModels {
  default: string;
  haiku?: string;
  sonnet?: string;
  opus?: string;
}

export type ClientMechanism = 'config' | 'env-wrapper' | 'hybrid';

export interface ClientAliasConfig {
  /** Wrapper executable filename inside ~/.config/adaption-adapter/bin/ */
  wrapperName: string;
  /** Optional shell alias name (e.g. "claude" to override existing binary, or "claude-adaption") */
  aliasName?: string;
  /** Underlying binary invoked by the wrapper (e.g. "claude", "codex", "aider") */
  targetBinary: string;
}

export interface ConfiguredClientState {
  id: string;
  configuredAt: string;
  files: string[];
  wrapperPath?: string;
  aliasName?: string;
  targetBinary?: string;
  claudeTiers?: ClaudeTierModels;
  scope?: 'global' | 'project';
  /** Model entries the adapter added to a shared list, so `remove` deletes only those */
  managedModels?: string[];
}

export interface AdapterState {
  version: 1;
  baseUrl: string;
  includeStacks: boolean;
  selectedModels: string[];
  defaultModel: string;
  /** Optional cached metadata for selected models so `sync` works offline */
  modelCache: Record<string, ModelInfo>;
  clients: Record<string, ConfiguredClientState>;
  shellRcFiles: string[];
  exportApiKeyInShell: boolean;
}

export interface CustomEnvWrapperClient {
  id: string;
  name: string;
  description?: string;
  type: 'env-wrapper';
  binary: string;
  defaultAlias: string;
  /** Values support {{apiKey}}, {{baseUrl}}, {{anthropicBaseUrl}}, {{defaultModel}}, {{modelsCsv}} */
  env: Record<string, string>;
  /** Optional extra CLI arguments passed before user args (supports same placeholders) */
  args?: string[];
  /** Optional shell command or file paths to detect installation */
  detectPaths?: string[];
}

export interface CustomJsonConfigClient {
  id: string;
  name: string;
  description?: string;
  type: 'json-config';
  /** Path to JSON/JSONC file (supports ~/...) */
  configPath: string;
  /** Dot-separated path in the JSON file to set/merge (e.g. "providers.adaption") */
  mergeKey: string;
  /**
   * JSON template object. String values support {{apiKey}}, {{baseUrl}},
   * {{anthropicBaseUrl}}, {{defaultModel}}, {{modelsCsv}}, and special token
   * "{{modelsArray}}" or "{{modelsMap}}" to inject selected models.
   */
  template: Record<string, unknown>;
  /** Optional binary name for detection */
  binary?: string;
}

export type CustomClientDefinition = CustomEnvWrapperClient | CustomJsonConfigClient;

export interface CustomClientsFile {
  version: 1;
  clients: CustomClientDefinition[];
}

export interface ClientDetection {
  installed: boolean;
  reason?: string;
}

export interface ApplyContext {
  homeDir: string;
  cwd: string;
  adapterDir: string;
  apiKey: string;
  baseUrl: string;
  models: ModelInfo[];
  defaultModel: ModelInfo;
  dryRun: boolean;
  /** True when running interactively on a TTY (allows blocking walkthrough prompts) */
  interactive?: boolean;
  /** Client-specific alias name chosen by the user (if applicable) */
  aliasName?: string;
  /** Claude tier mappings (if applicable) */
  claudeTiers?: ClaudeTierModels;
  /** For clients supporting project vs global scope */
  scope?: 'global' | 'project';
  previousState?: ConfiguredClientState;
}

export interface ApplyResult {
  clientId: string;
  filesWritten: string[];
  backupsCreated: string[];
  wrapperPath?: string;
  wrapperName?: string;
  aliasName?: string;
  targetBinary?: string;
  managedModels?: string[];
  notes: string[];
}

export interface RemoveContext {
  homeDir: string;
  cwd: string;
  adapterDir: string;
  dryRun: boolean;
  /** Base URL the clients were last configured with */
  baseUrl?: string;
  previousState?: ConfiguredClientState;
}

export interface RemoveResult {
  clientId: string;
  filesModified: string[];
  filesRemoved: string[];
  notes: string[];
}

export interface ClientAdapter {
  id: string;
  name: string;
  description: string;
  mechanism: ClientMechanism;
  supportsAlias: boolean;
  defaultAlias?: string;
  targetBinary?: string;
  isCustom?: boolean;
  detect(homeDir: string): ClientDetection;
  apply(ctx: ApplyContext): Promise<ApplyResult>;
  remove(ctx: RemoveContext): Promise<RemoveResult>;
}
