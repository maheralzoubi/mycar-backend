import Anthropic from '@anthropic-ai/sdk';
import { ConfigService } from '@nestjs/config';
import {
  buildMessages,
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
    const first = msgs[0].content as Anthropic.Beta.BetaTextBlockParam[];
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
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4AAQ' } },
      { type: 'text', text: 'What is this light?' },
    ]);
    // A photo in the very first turn still comes after the report.
    const first = buildMessages(
      dto({ messages: [{ role: 'user', content: 'What is this?', image }] }),
    )[0].content as Anthropic.Beta.BetaContentBlockParam[];
    expect(first.map((b) => b.type)).toEqual(['text', 'image', 'text']);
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
        ({ 'anthropic.apiKey': apiKey, 'anthropic.model': 'claude-opus-5-5' })[key],
    }) as unknown as ConfigService;

  /** A client whose stream yields [texts] then ends with [stopReason]. */
  const fakeClient = (texts: string[], stopReason = 'end_turn', fail?: Error) => {
    const calls: unknown[] = [];
    const client = {
      beta: {
        messages: {
          stream: (params: unknown) => {
            calls.push(params);
            return {
              async *[Symbol.asyncIterator]() {
                for (const text of texts) {
                  yield { type: 'content_block_delta', delta: { type: 'text_delta', text } };
                }
                if (fail) throw fail;
              },
              finalMessage: async () => ({
                stop_reason: stopReason,
                usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 },
              }),
            };
          },
        },
      },
    };
    return { client, calls };
  };

  const collect = async (gen: AsyncGenerator<string>) => {
    const out: string[] = [];
    for await (const t of gen) out.push(t);
    return out;
  };

  it('streams the text and asks for the default model with fallbacks', async () => {
    const service = new AiMechanicService(config('sk-test'));
    const { client, calls } = fakeClient(['Cylinder ', '1 misfires.']);
    (service as unknown as { client: unknown }).client = client;

    expect(await collect(service.reply(dto()))).toEqual(['Cylinder ', '1 misfires.']);
    expect(calls[0]).toMatchObject({
      model: 'claude-opus-5-5',
      system: SYSTEM_PROMPT,
      fallbacks: 'default',
      betas: ['server-side-fallback-2026-07-01'],
      cache_control: { type: 'ephemeral' },
    });
  });

  it('says it is not configured without an API key', async () => {
    const service = new AiMechanicService(config(null));
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'not_configured',
    });
  });

  it('reports a refusal that survived the fallback', async () => {
    const service = new AiMechanicService(config('sk-test'));
    (service as unknown as { client: unknown }).client = fakeClient([], 'refusal').client;
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'refused',
    });
  });

  it('maps an API rate limit to rate_limited', async () => {
    const service = new AiMechanicService(config('sk-test'));
    const limited = new Anthropic.RateLimitError(429, {}, 'slow down', new Headers());
    (service as unknown as { client: unknown }).client = fakeClient(['x'], 'end_turn', limited).client;
    await expect(collect(service.reply(dto()))).rejects.toMatchObject({
      failure: 'rate_limited',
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
