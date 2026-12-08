import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import Anthropic from '@anthropic-ai/sdk';
import { toAiError } from '../src/main/ai';
import { photoToDataUrl } from '../src/main/photos';

const H = new Headers();
const body = (type: string, message: string) => ({ type: 'error', error: { type, message } });

test('every API failure becomes a plain-language message with an actionable kind', () => {
  const cases: [unknown, string][] = [
    [Object.assign(new Error('Could not resolve authentication method. Expected one of apiKey, authToken...'), { name: 'CredentialsError' }), 'nokey'],
    [new Anthropic.AuthenticationError(401, body('authentication_error', 'invalid x-api-key'), undefined, H), 'auth'],
    [new Anthropic.PermissionDeniedError(403, body('permission_error', 'not allowed'), undefined, H), 'auth'],
    [new Anthropic.BadRequestError(400, body('invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'), undefined, H), 'billing'],
    [new Anthropic.NotFoundError(404, body('not_found_error', 'model: nope'), undefined, H), 'model'],
    [new Anthropic.RateLimitError(429, body('rate_limit_error', 'slow down'), undefined, H), 'rate'],
    [new Anthropic.InternalServerError(529, body('overloaded_error', 'Overloaded'), undefined, H), 'overloaded'],
    [new Anthropic.APIConnectionError({ message: 'Connection error.' }), 'network'],
    [new Anthropic.APIConnectionTimeoutError(), 'network'],
    [new Anthropic.APIUserAbortError(), 'cancelled'],
    [new Error('something odd'), 'other'],
  ];
  for (const [e, kind] of cases) {
    const r = toAiError(e, 'claude-opus-5-5');
    expect(r.kind, String(e)).toBe(kind);
    // no developer jargon in what the user sees
    expect(r.message).not.toMatch(/apiKey|authToken|x-api-key|request_id|stack/i);
  }
});

test('iPhone HEIC photos are converted to JPEG', async () => {
  const url = await photoToDataUrl(readFileSync('tests/fixtures/sink.heic'), 'IMG_0001.HEIC');
  expect(url.startsWith('data:image/jpeg;base64,')).toBe(true);
  const jpg = Buffer.from(url.split(',')[1], 'base64');
  expect(jpg[0]).toBe(0xff);
  expect(jpg[1]).toBe(0xd8);
}, 60000);

test('HEIC detected by content even with a .jpg name; junk and unknown types are refused clearly', async () => {
  const heic = readFileSync('tests/fixtures/sink.heic');
  expect((await photoToDataUrl(heic, 'renamed.jpg')).startsWith('data:image/jpeg')).toBe(true);
  await expect(photoToDataUrl(Buffer.alloc(0), 'a.jpg')).rejects.toThrow(/empty/);
  await expect(photoToDataUrl(Buffer.from('hello'), 'notes.pdf')).rejects.toThrow(/not supported/);
  await expect(photoToDataUrl(Buffer.from('xxxxftypheicgarbage'), 'broken.heic')).rejects.toThrow(/could not be converted/);
}, 60000);
