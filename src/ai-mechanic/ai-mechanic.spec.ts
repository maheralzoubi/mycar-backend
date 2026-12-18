import { ConfigService } from '@nestjs/config';
import {
  buildMessages,
  ChatPart,
  InvalidConversationError,
  SYSTEM_PROMPT,
  vehicleReport,
} from './ai-mechanic.prompt';
import { AiMechanicError, AiMechanicService } from './ai-mechanic.service';
import { ChatDto } from './dto/chat.dto';

const dto = (over: Partial<ChatDto> = {}): ChatDto => ({
  vehicle: { vin: 'WBA6B2C55ED129731', make: 'BMW', year: '2014' },
  codes: [
    {
      code: 'P0301',
      description: 'Cylinder 1 misfire',
      freezeFrame: { 'Coolant temp': '91°C', RPM: '850' },
    },
    {
      code: 'P0171',
      pending: true,
      advice: 'Often a vacuum leak.',
      clearedAt: '2026-12-01T08:00:00.000Z',
    },
  ],
  messages: [{ role: 'user', content: 'Explain my codes' }],
  language: 'en',
  ...over,
});

describe('vehicle report', () => {
  it('names the car, each code, its state, freeze frame and app advice', () => {
    const r = vehicleReport(dto());
    expect(r).toContain('VIN: WBA6B2C55ED129731');
    expect(r).toContain('Make: BMW');
    expect(r).toContain('- P0301 (confirmed)');
    expect(r).toContain('Freeze frame: Coolant temp=91°C, RPM=850');
    expect(r).toContain('- P0171 (pending)');
    expect(r).toContain('App advice: Often a vacuum leak.');
    expect(r).toContain('Came back after being cleared on 2026-12-01');
  });

  it('says so when the car reports no VIN (common on GCC cars)', () => {
    const r = vehicleReport(dto({ vehicle: { make: 'Toyota' } }));
    expect(r).toContain('VIN: not reported by the car');
    expect(r).toContain('Model year: unknown');
  });

  it('tells "not scanned yet" apart from "no codes found"', () => {
    expect(vehicleReport(dto({ codes: [], scanned: false }))).toContain('Not scanned yet');
    expect(vehicleReport(dto({ codes: [] }))).toContain('found no stored trouble codes');
  });

  it('a pre-purchase check says so and carries the inspection', () => {
    const r = vehicleReport(
      dto({
        purpose: 'pre_purchase',
        codes: [{ code: '480A12', module: 'airbag' }],
        inspection: {
          findings: ['Codes were cleared recently (12 km, 2 warm-ups ago).'],
          distanceSinceClearKm: 12,
          warmUpsSinceClear: 2,
          milOn: false,
          monitorsNotReady: ['Catalyst', 'EVAP'],
          modulesNotRead: ['steering'],
          batteryVolts: 12.18,
        },
      }),
    );
    expect(r).toContain('Purpose: pre-purchase check by a prospective buyer');
    expect(r).toContain('- 480A12 (confirmed), from the airbag module');
    expect(r).toContain('Since the codes were last cleared: 12 km, 2 warm-ups');
    expect(r).toContain('Readiness monitors not complete: Catalyst, EVAP');
    expect(r).toContain('Modules that could not be read: steering');
    expect(r).toContain('Battery: 12.2 V');
    expect(r).toContain('- Codes were cleared recently');
    // An ordinary diagnosis carries neither.
    expect(vehicleReport(dto())).not.toMatch(/Purpose:|<inspection>/);
  });

  it('keeps the system prompt free of anything per-request (cacheable)', () => {
    expect(SYSTEM_PROMPT).not.toMatch(/WBA|P0301|\d{4}-\d{2}-\d{2}/);
  });
});

describe('buildMessages', () => {
  it('puts the report in front of the first user turn only', () => {
    const msgs = buildMessages(
      dto({
        messages: [
          { role: 'user', content: 'Explain my codes' },
          { role: 'assistant', content: 'Cylinder 1 misfires…' },
          { role: 'user', content: 'Can I drive to Jeddah?' },
        ],
      }),
    );
    expect(msgs).toHaveLength(3);
    const first = msgs[0].content as { type: 'text'; text: string }[];
    expect(first[0].text).toContain('<vehicle_report>');
    expect(first[1].text).toBe('Explain my codes');
    expect(msgs[2]).toEqual({ role: 'user', content: 'Can I drive to Jeddah?' });
  });

  it('builds the same prefix on every turn, so the cache holds', () => {
    const one = buildMessages(dto());
    const two = buildMessages(
      dto({
        messages: [
          { role: 'user', content: 'Explain my codes' },
          { role: 'assistant', content: 'A' },
          { role: 'user', content: 'B' },
        ],
      }),
    );
    expect(JSON.stringify(two[0])).toBe(JSON.stringify(one[0]));
  });

  it('puts a photo before its question, in the right turn', () => {
    const image = { mediaType: 'image/jpeg' as const, data: '/9j/4AAQ' };
    const msgs = buildMessages(
      dto({
        messages: [
          { role: 'user', content: 'Explain my codes' },
          { role: 'assistant', content: 'A' },
          { role: 'user', content: 'What is this light?', image },
        ],
      }),
    );
    expect(msgs[2].content).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,/9j/4AAQ' } },
      { type: 'text', text: 'What is this light?' },
    ]);
    // A photo in the very first turn still comes after the report.
    const first = buildMessages(
      dto({ messages: [{ role: 'user', content: 'What is this?', image }] }),
    )[0].content as ChatPart[];
    expect(first.map((b) => b.type)).toEqual(['text', 'image_url', 'text']);
  });

  it('rejects a photo from the assistant, and too many photos', () => {
    const image = { mediaType: 'image/png' as const, data: 'iVBORw0K' };
    expect(() =>
      buildMessages(
        dto({
          messages: [
            { role: 'user', content: 'a' },
            { role: 'assistant', content: 'b', image },
            { role: 'user', content: 'c' },
          ],
        }),
      ),
    ).toThrow(InvalidConversationError);
    const many: ChatDto['messages'] = [];
    for (let i = 0; i < 5; i++) {
      if (i) many.push({ role: 'assistant' as const, content: 'ok' });
      many.push({ role: 'user' as const, content: `photo ${i}`, image });
    }
    expect(() => buildMessages(dto({ messages: many }))).toThrow(
      InvalidConversationError,
    );
  });

  it.each([
    [[{ role: 'assistant', content: 'hi' }]],
    [[{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]],
    [[{ role: 'user', content: 'a' }, { role: 'user', content: 'b' }]],
    [[{ role: 'user', content: '   ' }]],
  ])('rejects a malformed conversation %#', (messages) => {
    expect(() => buildMessages(dto({ messages } as Partial<ChatDto>))).toThrow(
      InvalidConversationError,
    );
  });
});

describe('AiMechanicService', () => {
  const config = (apiKey: string | null) =>
    ({
      get: (key: string) =>
        ({
          'ai.apiKey': apiKey,
          'ai.baseUrl': 'https://ai.test/v1/',
          'ai.model': 'gemini-flash-lite-latest',
          'ai.fallbackModel': 'gemini-3.1-flash-lite',
        })[key],
    }) as unknown as ConfigService;

  /** An SSE body as an OpenAI-compatible provider streams it. */
  const sse = (lines: string[]) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          // Split across chunk boundaries on purpose: lines arrive in pieces.
          const all = new TextEncoder().encode(lines.map((l) => `${l}\n\n`).join(''));
          for (let i = 0; i < all.length; i += 7) c.enqueue(all.slice(i, i + 7));
          c.close();
        },
      }),
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
    );
  const delta = (content: string, finish: string | null = null) =>
    `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish }] })}`;

  const withFetch = (service: AiMechanicService, respond: () => Response) => {
    const calls: { url: string; init: RequestInit }[] = [];
    service.fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return respond();
    }) as unknown as typeof fetch;
    return calls;
  };

  const collect = async (gen: AsyncGenerator<string>) => {
    const out: string[] = [];
    for await (const t of gen) out.push(t);
    return out;
  };

  it('streams the text, with the system prompt, model and key it is configured with', async () => {
    const service = new AiMechanicService(config('free-key'));
    const calls = withFetch(service, () =>
      sse([delta('Cylinder '), delta('1 misfires.'), delta('', 'stop'), 'data: [DONE]']),
    );

    expect(await collect(service.reply(dto()))).toEqual(['Cylinder ', '1 misfires.']);
    expect(calls[0].url).toBe('https://ai.test/v1/chat/completions');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(
      'Bearer free-key',
    );
    const body = JSON.parse(calls[0].init.body as string);
    expect(body).toMatchObject({ model: 'gemini-flash-lite-latest', stream: true });
    expect(body.messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(body.messages[1].role).toBe('user');
  });

  it('says it is not configured without an API key, without calling out', async () => {
    const service = new AiMechanicService(config(null));
    const calls = withFetch(service, () => sse([]));
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'not_configured',
    });
    expect(calls).toHaveLength(0);
  });

  it('a key the provider rejects reads as not configured (Gemini: 400 "API key not valid")', async () => {
    const service = new AiMechanicService(config('bad'));
    withFetch(service, () =>
      new Response('{"error":{"message":"API key not valid. Please pass a valid API key."}}', {
        status: 400,
      }),
    );
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'not_configured',
    });
  });

  it('maps the free quota running out (429) to rate_limited', async () => {
    const service = new AiMechanicService(config('free-key'));
    withFetch(service, () => new Response('quota', { status: 429 }));
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'rate_limited',
    });
  });

  it('reports a reply stopped by the safety filter', async () => {
    const service = new AiMechanicService(config('free-key'));
    withFetch(service, () => sse([delta('', 'content_filter'), 'data: [DONE]']));
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'refused',
    });
  });

  it('a busy model (503) hands over to the fallback model', async () => {
    const service = new AiMechanicService(config('free-key'));
    let n = 0;
    const calls = withFetch(service, () =>
      n++ === 0
        ? new Response('high demand', { status: 503 })
        : sse([delta('ok'), delta('', 'stop'), 'data: [DONE]']),
    );
    expect(await collect(service.reply(dto()))).toEqual(['ok']);
    expect(calls.map((c) => JSON.parse(c.init.body as string).model)).toEqual([
      'gemini-flash-lite-latest',
      'gemini-3.1-flash-lite',
    ]);
  });

  it('every model busy is unavailable', async () => {
    const service = new AiMechanicService(config('free-key'));
    withFetch(service, () => new Response('high demand', { status: 503 }));
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'unavailable',
    });
  });

  it('any other provider error is unavailable', async () => {
    const service = new AiMechanicService(config('free-key'));
    withFetch(service, () => new Response('boom', { status: 500 }));
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'unavailable',
    });
  });

  it('limits each user to the hourly allowance, separately', () => {
    const service = new AiMechanicService(config('sk-test'));
    const t0 = 1_000_000;
    for (let i = 0; i < AiMechanicService.hourlyLimit; i++) {
      service.checkRateLimit('a', t0 + i);
    }
    expect(() => service.checkRateLimit('a', t0 + 100)).toThrow(AiMechanicError);
    expect(() => service.checkRateLimit('b', t0 + 100)).not.toThrow();
    // An hour later the allowance is back.
    expect(() => service.checkRateLimit('a', t0 + 60 * 60 * 1000 + 100)).not.toThrow();
  });
});
