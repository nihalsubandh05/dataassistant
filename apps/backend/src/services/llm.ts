import {
  createChatModel,
  EMPTY_USAGE,
  LangChainProvider,
  OpenAIProvider,
  type ChatModelOptions,
  type ChatParams,
  type ChatResult,
  type EmbedResult,
  type LangChainProviderConfig,
  type LLMProvider,
  type OnDelta,
} from '@dataassistant/llm';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { logger } from '../logger.js';
import { cacheGetJson, cacheSetJson } from './cache.js';

const lcConfig: LangChainProviderConfig = {
  apiKey: config.openai.apiKey,
  chatModel: config.openai.chatModel,
  embeddingModel: config.openai.embeddingModel,
  embeddingDimensions: config.openai.embeddingDimensions,
  ...(config.openai.baseURL ? { baseURL: config.openai.baseURL } : {}),
};

const base: LLMProvider =
  config.openai.provider === 'openai' ? new OpenAIProvider(lcConfig) : new LangChainProvider(lcConfig);

logger.info({ provider: config.openai.provider }, 'LLM provider selected');

function hashKey(obj: unknown): string {
  return createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

/**
 * Decorates a provider with a Redis LLM-response cache: identical non-streaming
 * chat prompts and identical embedding inputs skip the API entirely. A cache hit
 * costs nothing, so its reported usage is zero. Streaming (narration) is not
 * cached.
 */
class CachingLLMProvider implements LLMProvider {
  constructor(
    private readonly inner: LLMProvider,
    private readonly ttl: number,
  ) {}

  get chatModel(): string {
    return this.inner.chatModel;
  }
  get embeddingModel(): string {
    return this.inner.embeddingModel;
  }
  get embeddingDimensions(): number {
    return this.inner.embeddingDimensions;
  }

  async chat(params: ChatParams): Promise<ChatResult> {
    const key = `llm:chat:${hashKey({
      model: this.inner.chatModel,
      messages: params.messages,
      temperature: params.temperature ?? 0,
      json: Boolean(params.json),
    })}`;
    const cached = (await cacheGetJson(key)) as { text: string } | null;
    if (cached) return { text: cached.text, usage: EMPTY_USAGE, model: this.inner.chatModel };
    const res = await this.inner.chat(params);
    await cacheSetJson(key, { text: res.text }, this.ttl);
    return res;
  }

  chatStream(params: ChatParams, onDelta: OnDelta): Promise<ChatResult> {
    return this.inner.chatStream(params, onDelta);
  }

  async embed(texts: string[]): Promise<EmbedResult> {
    const key = `llm:emb:${hashKey({ model: this.inner.embeddingModel, texts })}`;
    const cached = (await cacheGetJson(key)) as { vectors: number[][] } | null;
    if (cached) return { vectors: cached.vectors, usage: EMPTY_USAGE, model: this.inner.embeddingModel };
    const res = await this.inner.embed(texts);
    await cacheSetJson(key, { vectors: res.vectors }, this.ttl);
    return res;
  }
}

/** The instance-default provider (from env), wrapped with the Redis cache. */
const cachedBase: LLMProvider = new CachingLLMProvider(base, config.pipeline.cacheTtlSeconds);

// --- Per-org "bring your own LLM": a request-scoped CHAT-model override -------
// Embeddings always use the instance provider (the pgvector dimension is fixed).
export interface ChatOverride {
  apiKey: string;
  chatModel: string;
  baseURL?: string;
}
const chatCtx = new AsyncLocalStorage<ChatOverride | undefined>();
const overrideProviders = new Map<string, LLMProvider>();

/** Set the chat override for the current request's async context (or clear it). */
export function useOrgLlm(override: ChatOverride | undefined): void {
  chatCtx.enterWith(override);
}

function effectiveChatConfig(): LangChainProviderConfig {
  const o = chatCtx.getStore();
  if (!o) return lcConfig;
  const cfg: LangChainProviderConfig = { ...lcConfig, apiKey: o.apiKey, chatModel: o.chatModel };
  // An override with no baseURL means the plain OpenAI endpoint — don't inherit
  // the instance's baseURL (which may point at a different provider).
  if (o.baseURL) cfg.baseURL = o.baseURL;
  else delete cfg.baseURL;
  return cfg;
}

/** The provider used for CHAT in the current context — override if set, else default. */
function chatProvider(): LLMProvider {
  const o = chatCtx.getStore();
  if (!o) return cachedBase;
  const key = hashKey(o);
  let p = overrideProviders.get(key);
  if (!p) {
    p = new CachingLLMProvider(new LangChainProvider(effectiveChatConfig()), config.pipeline.cacheTtlSeconds);
    overrideProviders.set(key, p);
  }
  return p;
}

/**
 * The process LLM facade. Chat honours the per-org override (if set for this
 * request); embeddings always use the instance provider.
 */
export const llm: LLMProvider = {
  get chatModel() {
    return effectiveChatConfig().chatModel;
  },
  get embeddingModel() {
    return base.embeddingModel;
  },
  get embeddingDimensions() {
    return base.embeddingDimensions;
  },
  chat: (params) => chatProvider().chat(params),
  chatStream: (params, onDelta) => chatProvider().chatStream(params, onDelta),
  embed: (texts) => cachedBase.embed(texts),
};

/** LangChain ChatOpenAI factory for building LCEL chains (generate / narrate). */
export function chatModel(opts?: ChatModelOptions): ReturnType<typeof createChatModel> {
  return createChatModel(effectiveChatConfig(), opts);
}
