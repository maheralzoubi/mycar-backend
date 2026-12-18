import {
  BadRequestException,
  Body,
  Controller,
  HttpException,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { JwtPayload } from '../common/types/jwt-payload.type';
import { buildMessages, InvalidConversationError } from './ai-mechanic.prompt';
import { AiMechanicError, AiMechanicService } from './ai-mechanic.service';
import { ChatDto } from './dto/chat.dto';

const statusFor = {
  not_configured: HttpStatus.SERVICE_UNAVAILABLE,
  rate_limited: HttpStatus.TOO_MANY_REQUESTS,
  refused: HttpStatus.UNPROCESSABLE_ENTITY,
  unavailable: HttpStatus.BAD_GATEWAY,
} as const;

@Controller('ai-mechanic')
@UseGuards(JwtAuthGuard)
export class AiMechanicController {
  constructor(private readonly service: AiMechanicService) {}

  /**
   * One chat turn, answered as Server-Sent Events:
   *   data: {"type":"text","text":"…"}   (repeated, in order)
   *   data: {"type":"done"}
   * or, if it fails part-way, data: {"type":"error","code":"…"}.
   * Failures before the first byte are ordinary HTTP errors with
   * `{ code }` in the body.
   */
  @Post('chat')
  async chat(
    @CurrentUser() user: JwtPayload,
    @Body() dto: ChatDto,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    try {
      buildMessages(dto); // reject a malformed conversation before counting it
    } catch (e) {
      if (e instanceof InvalidConversationError) {
        throw new BadRequestException(e.message);
      }
      throw e;
    }
    try {
      this.service.checkRateLimit(user.sub);
    } catch (e) {
      throw this.httpError(e);
    }

    // The driver left the screen: stop paying for a reply nobody reads.
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });

    const replies = this.service.reply(dto, abort.signal);
    let started = false;
    const send = (payload: object) =>
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    try {
      for await (const text of replies) {
        if (!started) {
          res.status(200).set({
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no', // no proxy buffering
          });
          res.flushHeaders();
          started = true;
        }
        send({ type: 'text', text });
      }
      if (!started) {
        // A reply with no text at all: still a valid, empty stream.
        res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8' });
      }
      send({ type: 'done' });
      res.end();
    } catch (e) {
      if (abort.signal.aborted) return;
      if (!started) {
        const err = this.httpError(e);
        res.status(err.getStatus()).json(err.getResponse());
        return;
      }
      const code = e instanceof AiMechanicError ? e.failure : 'unavailable';
      send({ type: 'error', code });
      res.end();
    }
  }

  private httpError(e: unknown): HttpException {
    if (e instanceof AiMechanicError) {
      return new HttpException({ code: e.failure }, statusFor[e.failure]);
    }
    return new HttpException({ code: 'unavailable' }, HttpStatus.BAD_GATEWAY);
  }
}
