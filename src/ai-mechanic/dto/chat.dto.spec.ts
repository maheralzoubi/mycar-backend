import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ChatDto } from './chat.dto';

const body = (over: Record<string, unknown> = {}) => ({
  vehicle: { make: 'Toyota' },
  codes: [],
  messages: [{ role: 'user', content: 'What is this light?' }],
  language: 'ar',
  ...over,
});

const errors = async (plain: object) =>
  validate(plainToInstance(ChatDto, plain), { whitelist: true });

describe('ChatDto', () => {
  it('accepts a photo on a user turn', async () => {
    const plain = body({
      messages: [
        {
          role: 'user',
          content: 'What is this light?',
          image: { mediaType: 'image/jpeg', data: '/9j/4AAQSkZJRg==' },
        },
      ],
    });
    expect(await errors(plain)).toHaveLength(0);
  });

  it.each([
    [{ mediaType: 'image/gif', data: 'R0lGODlh' }, 'an unsupported type'],
    [{ mediaType: 'image/jpeg', data: 'not base64!' }, 'data that is not base64'],
  ])('rejects %j (%s)', async (image) => {
    const plain = body({
      messages: [{ role: 'user', content: 'x', image }],
    });
    expect(await errors(plain)).not.toHaveLength(0);
  });

  it('accepts a maker raw module code (BMW 480A12)', async () => {
    expect(await errors(body({ codes: [{ code: '480A12' }] }))).toHaveLength(0);
    expect(await errors(body({ codes: [{ code: 'XYZ' }] }))).not.toHaveLength(0);
  });
});
