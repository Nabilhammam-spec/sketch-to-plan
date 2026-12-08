// Claude calls for sketch recognition (main process only; the API key never reaches the renderer).
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import { TriageSchema, PlanSchema, DetailSchema, ReadSchema } from '../core/ai/schemas';
import { SYSTEM, TRIAGE_PROMPT, PLAN_PROMPT, ENLARGED_PROMPT, DETAIL_PROMPT, READ_PROMPT } from '../core/ai/prompts';

export interface AiSettings {
  model: string;
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
}

export class AiError extends Error {
  constructor(
    message: string,
    public kind: 'auth' | 'rate' | 'overloaded' | 'refusal' | 'parse' | 'network' | 'other'
  ) {
    super(message);
  }
}

let clientKey: string | null | undefined;
let client: Anthropic | null = null;

/** apiKey null => use the SDK's default credentials (ANTHROPIC_API_KEY or `ant auth login`). */
export function getClient(apiKey: string | null): Anthropic {
  if (client && clientKey === apiKey) return client;
  client = apiKey ? new Anthropic({ apiKey, maxRetries: 3, timeout: 15 * 60 * 1000 }) : new Anthropic({ maxRetries: 3, timeout: 15 * 60 * 1000 });
  clientKey = apiKey;
  return client;
}

type Img = { base64: string; mediaType: 'image/jpeg' | 'image/png' };

function imageBlock(img: Img) {
  return { type: 'image' as const, source: { type: 'base64' as const, media_type: img.mediaType, data: img.base64 } };
}

async function structured<S extends z.ZodType>(apiKey: string | null, s: AiSettings, schema: S, content: Anthropic.Beta.Messages.BetaContentBlockParam[], maxTokens: number, signal?: AbortSignal): Promise<z.infer<S>> {
  const c = getClient(apiKey);
  try {
    const stream = c.beta.messages.stream(
      {
        model: s.model,
        max_tokens: maxTokens,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        output_config: { format: betaZodOutputFormat(schema), effort: s.effort },
        messages: [{ role: 'user', content }],
      },
      { signal }
    );
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') throw new AiError('The model declined to read this image. Try a clearer photo or crop.', 'refusal');
    if (msg.stop_reason === 'max_tokens') throw new AiError('The sketch had more content than fits in one response. Try splitting the photo.', 'parse');
    const parsed = msg.parsed_output as z.infer<S> | null;
    if (!parsed) throw new AiError('The response could not be read as structured data.', 'parse');
    return parsed;
  } catch (e) {
    if (e instanceof AiError) throw e;
    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) throw new AiError('The API key was rejected. Check it in Settings.', 'auth');
    if (e instanceof Anthropic.RateLimitError) throw new AiError('Rate limited by the API. Wait a minute and try again.', 'rate');
    if (e instanceof Anthropic.InternalServerError) throw new AiError('The API is overloaded or had an error. Try again shortly.', 'overloaded');
    if (e instanceof Anthropic.APIConnectionError) throw new AiError('Could not reach the API. Check the internet connection.', 'network');
    if (e instanceof Anthropic.APIError) throw new AiError(`API error ${e.status ?? ''}: ${e.message}`, 'other');
    const msg = e instanceof Error ? e.message : String(e);
    if (/api key|apiKey|authentication/i.test(msg)) throw new AiError('No API key found. Add one in Settings (or sign in with `ant auth login`).', 'auth');
    throw new AiError(msg, 'other');
  }
}

export function triage(apiKey: string | null, s: AiSettings, img: Img, signal?: AbortSignal) {
  return structured(apiKey, { ...s, effort: s.effort === 'max' ? 'high' : s.effort }, TriageSchema, [imageBlock(img), { type: 'text', text: TRIAGE_PROMPT }], 4000, signal);
}

export function recognizePlan(apiKey: string | null, s: AiSettings, img: Img, kind: 'floor-plan' | 'enlarged-plan' | 'site-plan', hint: string, signal?: AbortSignal) {
  const prompt = (kind === 'enlarged-plan' ? ENLARGED_PROMPT : PLAN_PROMPT) + (hint ? `\n\nThe designer's note about this sketch: ${hint}` : '') + (kind === 'site-plan' ? '\n\nThis is a SITE PLAN: the building outline plus yard features. Report the building walls and the site areas.' : '');
  return structured(apiKey, s, PlanSchema, [imageBlock(img), { type: 'text', text: prompt }], 32000, signal);
}

export function recognizeDetail(apiKey: string | null, s: AiSettings, img: Img, hint: string, signal?: AbortSignal) {
  return structured(apiKey, s, DetailSchema, [imageBlock(img), { type: 'text', text: DETAIL_PROMPT + (hint ? `\n\nThe designer's note: ${hint}` : '') }], 24000, signal);
}

export function readCrops(apiKey: string | null, s: AiSettings, crops: Img[], context: string[], signal?: AbortSignal) {
  const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [{ type: 'text', text: READ_PROMPT(crops.length) }];
  crops.forEach((c, i) => {
    content.push({ type: 'text', text: `Crop ${i}${context[i] ? ` (first reading: "${context[i]}")` : ''}:` });
    content.push(imageBlock(c));
  });
  return structured(apiKey, { ...s, effort: s.effort === 'low' ? 'medium' : s.effort }, ReadSchema, content, 8000, signal);
}

export async function testKey(apiKey: string | null, model: string): Promise<string> {
  const c = getClient(apiKey);
  try {
    const m = await c.models.retrieve(model);
    return m.display_name ?? model;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new AiError('The API key was rejected.', 'auth');
    if (e instanceof Anthropic.NotFoundError) throw new AiError(`Model ${model} is not available to this key.`, 'other');
    if (e instanceof Anthropic.APIConnectionError) throw new AiError('Could not reach the API.', 'network');
    throw new AiError(e instanceof Error ? e.message : String(e), 'other');
  }
}
