import {
  AIMessage,
  HumanMessage,
  SystemMessage,
  type BaseMessage,
} from '@langchain/core/messages';
import { ChatOpenAI, OpenAIEmbeddings } from '@langchain/openai';
import { estimateChatCost, estimateEmbeddingCost } from './pricing.js';
import type { ChatMessage, ChatParams, ChatResult, EmbedResult, LLMProvider, OnDelta, TokenUsage } from './types.js';

export interface LangChainProviderConfig {
  apiKey: string;
  chatModel: string;
  embeddingModel: string;
  embeddingDimensions: number;
  baseURL?: string;
}

/** Convert our provider-agnostic messages into LangChain message objects. */
export function toLangChainMessages(messages: ChatMessage[]): BaseMessage[] {
  return messages.map((m) => {
    if (m.role === 'system') return new SystemMessage(m.content);
    if (m.role === 'assistant') return new AIMessage(m.content);
    return new HumanMessage(m.content);
  });
}

export interface ChatModelOptions {
  temperature?: number;
  json?: boolean;
  maxTokens?: number;
  /** Fixed seed for more reproducible outputs (best-effort, model-dependent). */
  seed?: number;
}

/**
 * Build a configured LangChain ChatOpenAI. Exposed so the pipeline can compose
 * LCEL chains (prompt-builder | model) with the same model configuration.
 * `streamUsage` makes token usage available on the final streamed chunk.
 */
export function createChatModel(cfg: LangChainProviderConfig, opts: ChatModelOptions = {}): ChatOpenAI {
  return new ChatOpenAI({
    apiKey: cfg.apiKey,
    model: cfg.chatModel,
    temperature: opts.temperature ?? 0,
    streamUsage: true,
    ...(opts.maxTokens ? { maxTokens: opts.maxTokens } : {}),
    ...(opts.json || opts.seed !== undefined
      ? {
          modelKwargs: {
            ...(opts.json ? { response_format: { type: 'json_object' } } : {}),
            ...(opts.seed !== undefined ? { seed: opts.seed } : {}),
          },
        }
      : {}),
    ...(cfg.baseURL ? { configuration: { baseURL: cfg.baseURL } } : {}),
  });
}

export function createEmbeddings(cfg: LangChainProviderConfig): OpenAIEmbeddings {
  return new OpenAIEmbeddings({
    apiKey: cfg.apiKey,
    model: cfg.embeddingModel,
    dimensions: cfg.embeddingDimensions,
    ...(cfg.baseURL ? { configuration: { baseURL: cfg.baseURL } } : {}),
  });
}

function messageText(content: unknown): string {
  return typeof content === 'string' ? content : JSON.stringify(content);
}

interface UsageMetadata {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

/**
 * LangChain implementation of {@link LLMProvider}. All LLM/embedding traffic now
 * flows through the LangChain runtime (ChatOpenAI / OpenAIEmbeddings), while the
 * rest of the pipeline keeps depending only on the interface.
 */
export class LangChainProvider implements LLMProvider {
  readonly chatModel: string;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  private readonly cfg: LangChainProviderConfig;
  private readonly embeddings: OpenAIEmbeddings;

  constructor(cfg: LangChainProviderConfig) {
    this.cfg = cfg;
    this.chatModel = cfg.chatModel;
    this.embeddingModel = cfg.embeddingModel;
    this.embeddingDimensions = cfg.embeddingDimensions;
    this.embeddings = createEmbeddings(cfg);
  }

  private usage(meta: UsageMetadata | undefined): TokenUsage {
    const promptTokens = meta?.input_tokens ?? 0;
    const completionTokens = meta?.output_tokens ?? 0;
    return {
      promptTokens,
      completionTokens,
      totalTokens: meta?.total_tokens ?? promptTokens + completionTokens,
      estimatedCostUsd: estimateChatCost(this.chatModel, promptTokens, completionTokens),
    };
  }

  async chat(params: ChatParams): Promise<ChatResult> {
    const model = createChatModel(this.cfg, {
      temperature: params.temperature ?? 0,
      ...(params.json ? { json: true } : {}),
      ...(params.maxTokens ? { maxTokens: params.maxTokens } : {}),
    });
    const res = await model.invoke(toLangChainMessages(params.messages));
    return {
      text: messageText(res.content),
      usage: this.usage(res.usage_metadata),
      model: this.chatModel,
    };
  }

  async chatStream(params: ChatParams, onDelta: OnDelta): Promise<ChatResult> {
    const model = createChatModel(this.cfg, {
      temperature: params.temperature ?? 0,
      ...(params.maxTokens ? { maxTokens: params.maxTokens } : {}),
    });
    const stream = await model.stream(toLangChainMessages(params.messages));

    let text = '';
    let usageMeta: UsageMetadata | undefined;
    for await (const chunk of stream) {
      const delta = messageText(chunk.content);
      if (delta) {
        text += delta;
        onDelta(delta);
      }
      if (chunk.usage_metadata) usageMeta = chunk.usage_metadata;
    }
    return { text, usage: this.usage(usageMeta), model: this.chatModel };
  }

  async embed(texts: string[]): Promise<EmbedResult> {
    const vectors = await this.embeddings.embedDocuments(texts);
    // LangChain's embeddings don't surface token counts; estimate for costing.
    const approxTokens = Math.ceil(texts.reduce((n, t) => n + t.length, 0) / 4);
    const usage: TokenUsage = {
      promptTokens: approxTokens,
      completionTokens: 0,
      totalTokens: approxTokens,
      estimatedCostUsd: estimateEmbeddingCost(this.embeddingModel, approxTokens),
    };
    return { vectors, usage, model: this.embeddingModel };
  }
}
