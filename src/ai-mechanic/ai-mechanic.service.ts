import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildMessages, ChatMessage, SYSTEM_PROMPT } from './ai-mechanic.prompt';
import { ChatDto } from './dto/chat.dto';

/** Why a chat turn could not be answered; the app shows its own text per code. */
export type AiMechanicFailure =
  | 'not_configured' // no AI key on the server, or the provider rejected it
  | 'rate_limited' // this user, or the provider's free quota, is over its limit
  | 'refused' // the model's safety filter stopped the reply
  | 'unavailable'; // anything else from the provider or the network

export class AiMechanicError extends Error {
  constructor(readonly failure: AiMechanicFailure, message?: string) {
    super(message ?? failure);
  }
}

/** One streamed chunk of an OpenAI-compatible chat completion. */
interface CompletionChunk {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  error?: { message?: string };
}

/**
 * Explains a car's trouble codes in a conversation with its owner.
 *
 * Talks to any OpenAI-compatible chat endpoint — by default Google's
 * Gemini, which has a free tier (a key from aistudio.google.com, no
 * billing). Groq, OpenRouter and others work the same way: set
 * AI_BASE_URL and AI_MODEL, no code change.
 *
 * Each request carries the whole conversation; nothing is stored here. The
 * reply streams back as text deltas, so the app can show it as it is
 * written instead of after a long pause.
 */
@Injectable()
export class AiMechanicService {
  private readonly logger = new Logger(AiMechanicService.name);

  /** Swapped in tests; the global fetch otherwise. */
  fetchImpl: typeof fetch = (input, init) => fetch(input, init);

  /** Turns per user per hour: a chat is a few turns, a script is not. */
  static readonly hourlyLimit = 40;
  private readonly turns = new Map<string, number[]>();

  constructor(private readonly config: ConfigService) {}

  /** Counts a turn for [userId]; throws once the hour's allowance is spent. */
  checkRateLimit(userId: string, now = Date.now()): void {
    const hourAgo = now - 60 * 60 * 1000;
    const recent = (this.turns.get(userId) ?? []).filter((t) => t > hourAgo);
    if (recent.length >= AiMechanicService.hourlyLimit) {
      this.turns.set(userId, recent);
      throw new AiMechanicError('rate_limited');
    }
    recent.push(now);
    this.turns.set(userId, recent);
  }

  /**
   * Streams the reply to the latest user message as text deltas. Throws
   * [AiMechanicError]; a throw after some text has been yielded means the
   * reply was cut short.
   */
  async *reply(dto: ChatDto, signal?: AbortSignal): AsyncGenerator<string> {
    const apiKey = this.config.get<string>('ai.apiKey');
    if (!apiKey) throw new AiMechanicError('not_configured');
    const baseUrl = (this.config.get<string>('ai.baseUrl') ?? '').replace(/\/+$/, '');
    const models = [
      ...new Set(
        [this.config.get<string>('ai.model'), this.config.get<string>('ai.fallbackModel')]
          .filter((m): m is string => !!m),
      ),
    ];
    const messages: ChatMessage[] = [
      { role: 'system', content: SYSTEM_PROMPT },
      ...buildMessages(dto),
    ];

    try {
      // A busy model (503, common on free tiers) hands over to the next
      // one; nothing has been sent to the app yet, so the switch is unseen.
      let res: Response | undefined;
      let model = models[0];
      for (model of models) {
        res = await this.fetchImpl(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({ model, messages, stream: true }),
          signal,
        });
        if (res.status !== 503) break;
        this.logger.warn(`${model} is busy (503)`);
      }
      if (!res || !res.ok || !res.body) {
        throw await this.httpFailure(res!);
      }

      let finish: string | null = null;
      for await (const chunk of this.chunks(res.body)) {
        if (chunk.error) {
          this.logger.error(`AI provider error mid-reply: ${chunk.error.message ?? ''}`);
          throw new AiMechanicError('unavailable');
        }
        const choice = chunk.choices?.[0];
        const text = choice?.delta?.content;
        if (text) yield text;
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
      if (finish === 'content_filter') throw new AiMechanicError('refused');
      this.logger.log(`reply: ${finish ?? 'no finish reason'} (${model})`);
    } catch (error) {
      throw this.failureFor(error);
    }
  }

  /** The JSON chunks of a Server-Sent Events body, until `[DONE]`. */
  private async *chunks(body: ReadableStream<Uint8Array>): AsyncGenerator<CompletionChunk> {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const bytes of body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(bytes, { stream: true });
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        try {
          yield JSON.parse(data) as CompletionChunk;
        } catch {
          // A malformed line is skipped, not fatal.
        }
      }
    }
  }

  /** What an error status from the provider means for the app. */
  private async httpFailure(res: Response): Promise<AiMechanicError> {
    const body = (await res.text().catch(() => '')).slice(0, 300);
    // Gemini answers a bad key with 400 "API key not valid", others 401/403.
    if (res.status === 401 || res.status === 403 || /api[ _-]?key/i.test(body)) {
      this.logger.error(`AI provider rejected the API key (${res.status})`);
      return new AiMechanicError('not_configured');
    }
    if (res.status === 429) {
      this.logger.warn('AI provider quota reached (429)');
      return new AiMechanicError('rate_limited');
    }
    this.logger.error(`AI provider error ${res.status}: ${body}`);
    return new AiMechanicError('unavailable');
  }

  private failureFor(error: unknown): unknown {
    if (error instanceof AiMechanicError) return error;
    // The driver left the screen: the controller drops the reply quietly.
    if (error instanceof Error && error.name === 'AbortError') return error;
    this.logger.error(`AI mechanic failed: ${String(error)}`);
    return new AiMechanicError('unavailable');
  }
}
