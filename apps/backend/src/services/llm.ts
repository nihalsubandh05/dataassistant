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
} from '@ttsr/llm';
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

/** The process LLM provider (LangChain by default), wrapped with the Redis cache. */
export const llm: LLMProvider = new CachingLLMProvider(base, config.pipeline.cacheTtlSeconds);

/** LangChain ChatOpenAI factory for building LCEL chains (generate / narrate). */
export function chatModel(opts?: ChatModelOptions): ReturnType<typeof createChatModel> {
  return createChatModel(lcConfig, opts);
}
