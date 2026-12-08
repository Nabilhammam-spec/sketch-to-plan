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
    public kind: AiErrorKind
  ) {
    super(message);
  }
}

export type AiErrorKind = 'nokey' | 'auth' | 'billing' | 'rate' | 'overloaded' | 'network' | 'model' | 'too-large' | 'refusal' | 'parse' | 'cancelled' | 'other';

/** Turn anything the SDK or network can throw into a plain-language AiError with a kind the UI can act on. */
export function toAiError(e: unknown, model?: string): AiError {
  if (e instanceof AiError) return e;
  const msg = e instanceof Error ? e.message : String(e);
  const name = e instanceof Error ? e.name : '';
  if (e instanceof Anthropic.APIUserAbortError || name === 'AbortError' || /aborted/i.test(msg)) return new AiError('Cancelled.', 'cancelled');
  if (name === 'CredentialsError' || /could not resolve authentication|api[_ ]?key.*(missing|empty)/i.test(msg))
    return new AiError('Sketch to Plan is not connected to Claude yet. Add your Anthropic API key in Settings.', 'nokey');
  if (/credit balance|billing|purchase credits|plan limit/i.test(msg))
    return new AiError('Your Anthropic account is out of credits. Add credits in the Anthropic Console (Billing), then try again.', 'billing');
  if (e instanceof Anthropic.AuthenticationError) return new AiError('Your API key was not accepted. It may be mistyped, revoked or expired. Paste a new key in Settings.', 'auth');
  if (e instanceof Anthropic.PermissionDeniedError) return new AiError('This API key is not allowed to use Claude for this request. Check the key and your account permissions in the Anthropic Console.', 'auth');
  if (e instanceof Anthropic.NotFoundError) return new AiError(`The model "${model ?? 'selected'}" is not available on your account. Choose another model in Settings.`, 'model');
  if (e instanceof Anthropic.RateLimitError) return new AiError('Claude is receiving too many requests from your account right now. Wait a minute and try again.', 'rate');
  if (e instanceof Anthropic.APIError && e.status === 413) return new AiError('This photo is too large to send. Try a smaller photo or crop it.', 'too-large');
  if (e instanceof Anthropic.InternalServerError || (e instanceof Anthropic.APIError && (e.status === 529 || e.status === 503)))
    return new AiError('Claude is busy right now. Wait a few minutes and try again.', 'overloaded');
  if (e instanceof Anthropic.APIConnectionTimeoutError) return new AiError('Claude took too long to answer. Check your internet connection and try again.', 'network');
  if (e instanceof Anthropic.APIConnectionError || /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|network|fetch failed/i.test(msg))
    return new AiError('Could not reach Claude. Check your internet connection and try again.', 'network');
  if (e instanceof Anthropic.BadRequestError) return new AiError(`Claude could not accept this request: ${msg.replace(/\s*\(request_id[^)]*\)/, '')}`, 'other');
  return new AiError(`Something went wrong while talking to Claude: ${msg}`, 'other');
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
  try {
    const c = getClient(apiKey);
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
    if (msg.stop_reason === 'refusal') throw new AiError('Claude declined to read this image. Try a clearer photo, or crop it to just the drawing.', 'refusal');
    if (msg.stop_reason === 'max_tokens') throw new AiError('This sketch has more on it than can be read in one go. Try cropping it into separate photos (for example one floor or one detail per photo).', 'parse');
    const parsed = msg.parsed_output as z.infer<S> | null;
    if (!parsed) throw new AiError('Claude\'s answer could not be understood. Please try again.', 'parse');
    return parsed;
  } catch (e) {
    throw toAiError(e, s.model);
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
  try {
    const m = await getClient(apiKey).models.retrieve(model);
    return m.display_name ?? model;
  } catch (e) {
    throw toAiError(e, model);
  }
}
