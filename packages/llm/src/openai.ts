import OpenAI from 'openai';
import { estimateChatCost, estimateEmbeddingCost } from './pricing.js';
import type {
  ChatParams,
  ChatResult,
  EmbedResult,
  LLMProvider,
  OnDelta,
  TokenUsage,
} from './types.js';

export interface OpenAIProviderConfig {
  apiKey: string;
  chatModel: string;
  embeddingModel: string;
  /** 1536 for text-embedding-3-small. Must match the DB vector column. */
  embeddingDimensions: number;
  baseURL?: string;
}

/**
 * OpenAI implementation of {@link LLMProvider}. This is the only file in the
 * codebase that imports the OpenAI SDK — everything else depends on the
 * interface, so the provider is swappable.
 */
export class OpenAIProvider implements LLMProvider {
  readonly chatModel: string;
  readonly embeddingModel: string;
  readonly embeddingDimensions: number;
  private readonly client: OpenAI;

  constructor(config: OpenAIProviderConfig) {
    this.chatModel = config.chatModel;
    this.embeddingModel = config.embeddingModel;
    this.embeddingDimensions = config.embeddingDimensions;
    this.client = new OpenAI({
      apiKey: config.apiKey,
      ...(config.baseURL ? { baseURL: config.baseURL } : {}),
    });
  }

  async chat(params: ChatParams): Promise<ChatResult> {
    const response = await this.client.chat.completions.create({
      model: this.chatModel,
      messages: params.messages,
      temperature: params.temperature ?? 0,
      ...(params.maxTokens ? { max_tokens: params.maxTokens } : {}),
      ...(params.json ? { response_format: { type: 'json_object' } } : {}),
    });

    const text = response.choices[0]?.message?.content ?? '';
    const usage = this.usageFromChat(
      response.usage?.prompt_tokens ?? 0,
      response.usage?.completion_tokens ?? 0,
    );
    return { text, usage, model: this.chatModel };
  }

  async chatStream(params: ChatParams, onDelta: OnDelta): Promise<ChatResult> {
    const stream = await this.client.chat.completions.create({
      model: this.chatModel,
      messages: params.messages,
      temperature: params.temperature ?? 0,
      ...(params.maxTokens ? { max_tokens: params.maxTokens } : {}),
      stream: true,
      stream_options: { include_usage: true },
    });

    let text = '';
    let promptTokens = 0;
    let completionTokens = 0;

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content;
      if (delta) {
        text += delta;
        onDelta(delta);
      }
      // The final chunk carries usage when include_usage is set.
      if (chunk.usage) {
        promptTokens = chunk.usage.prompt_tokens;
        completionTokens = chunk.usage.completion_tokens;
      }
    }

    return {
      text,
      usage: this.usageFromChat(promptTokens, completionTokens),
      model: this.chatModel,
    };
  }

  async embed(texts: string[]): Promise<EmbedResult> {
    const response = await this.client.embeddings.create({
      model: this.embeddingModel,
      input: texts,
      dimensions: this.embeddingDimensions,
    });

    // Preserve input order (OpenAI returns items with an `index`).
    const vectors = response.data
      .slice()
      .sort((a, b) => a.index - b.index)
      .map((d) => d.embedding);

    const tokens = response.usage?.total_tokens ?? 0;
    const usage: TokenUsage = {
      promptTokens: tokens,
      completionTokens: 0,
      totalTokens: tokens,
      estimatedCostUsd: estimateEmbeddingCost(this.embeddingModel, tokens),
    };
    return { vectors, usage, model: this.embeddingModel };
  }

  private usageFromChat(promptTokens: number, completionTokens: number): TokenUsage {
    return {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      estimatedCostUsd: estimateChatCost(this.chatModel, promptTokens, completionTokens),
    };
  }
}
