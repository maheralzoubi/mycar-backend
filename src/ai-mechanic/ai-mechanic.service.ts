import Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { buildMessages, SYSTEM_PROMPT } from './ai-mechanic.prompt';
import { ChatDto } from './dto/chat.dto';

/** Why a chat turn could not be answered; the app shows its own text per code. */
export type AiMechanicFailure =
  | 'not_configured' // no Anthropic credentials on the server
  | 'rate_limited' // this user, or the API, is over its limit
  | 'refused' // the model declined (and so did the fallback)
  | 'unavailable'; // anything else from the API or the network

export class AiMechanicError extends Error {
  constructor(readonly failure: AiMechanicFailure, message?: string) {
    super(message ?? failure);
  }
}

/**
 * Explains a car's trouble codes in a conversation with its owner.
 *
 * Each request carries the whole conversation; nothing is stored here. The
 * reply streams back as text deltas, so the app can show it as it is
 * written instead of after a long pause.
 */
@Injectable()
export class AiMechanicService {
  private readonly logger = new Logger(AiMechanicService.name);
  private client?: Anthropic;

  /** Turns per user per hour: a chat is a few turns, a script is not. */
  static readonly hourlyLimit = 40;
  private readonly turns = new Map<string, number[]>();

  constructor(private readonly config: ConfigService) {}

  private get anthropic(): Anthropic {
    if (!this.config.get<string>('anthropic.apiKey')) {
      throw new AiMechanicError('not_configured');
    }
    return (this.client ??= new Anthropic({
      apiKey: this.config.get<string>('anthropic.apiKey'),
    }));
  }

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
    const messages = buildMessages(dto);
    const stream = this.anthropic.beta.messages.stream(
      {
        model: this.config.get<string>('anthropic.model') ?? 'claude-opus-5-5',
        max_tokens: 64000,
        // Thinking is always on with this model; effort sets how much.
        // Medium: car faults need some reasoning, a chat needs speed.
        output_config: { effort: 'medium' },
        system: SYSTEM_PROMPT,
        // Caches the conversation so far: the next turn re-sends it as is.
        cache_control: { type: 'ephemeral' },
        messages,
        // If the model declines, the API retries on a fallback model it
        // picks for the decline category, inside this same call.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      },
      { signal },
    );

    try {
      for await (const event of stream) {
        if (
          event.type === 'content_block_delta' &&
          event.delta.type === 'text_delta'
        ) {
          yield event.delta.text;
        }
      }
      const final = await stream.finalMessage();
      if (final.stop_reason === 'refusal') {
        throw new AiMechanicError('refused');
      }
      const u = final.usage;
      this.logger.log(
        `reply: ${final.stop_reason}, in ${u.input_tokens} (+${u.cache_read_input_tokens ?? 0} cached), out ${u.output_tokens}`,
      );
    } catch (error) {
      throw this.failureFor(error);
    }
  }

  private failureFor(error: unknown): unknown {
    if (error instanceof AiMechanicError) return error;
    if (error instanceof Anthropic.APIUserAbortError) return error;
    if (error instanceof Anthropic.AuthenticationError) {
      this.logger.error('Anthropic rejected the API key');
      return new AiMechanicError('not_configured');
    }
    if (error instanceof Anthropic.RateLimitError) {
      return new AiMechanicError('rate_limited');
    }
    if (error instanceof Anthropic.APIError) {
      this.logger.error(`Anthropic API error ${error.status}: ${error.message}`);
      return new AiMechanicError('unavailable');
    }
    this.logger.error(`AI mechanic failed: ${String(error)}`);
    return new AiMechanicError('unavailable');
  }
}
