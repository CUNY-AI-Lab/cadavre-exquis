// Who pays for a model call. This file is the same, byte for byte, in all four Inference
// Arcade games (Cadavre Exquis, Jeopardy, Cloze Reader, CLI Adventures). Change all four together.
//
// 1. A signed-in player's call draws on that player's own CAIL allowance.
// 2. A guest's call draws on the lab's key, within the game's own guest limits.
//    A game without guest play turns guests away before it gets here.
// 3. The temporary CAIL_FALLBACK_KEY pays when that route is down or refused, and for a
//    guest once the lab's guest budget is spent (429 quota_exceeded). Whoever owns that
//    key pays for that guest play. It never pays for a signed-in player's spent allowance,
//    nor after a timeout (504) or an unusable reply, because those calls may already have
//    been charged.

const CHAT_URL = 'https://tools.ailab.gc.cuny.edu/v1/chat/completions';
const DOWN = [401, 403, 500, 502, 503];
/** The code for a reply that arrived but was empty or could not be read. */
export const UNUSABLE = 'unusable_reply';

export interface Payers<T> {
  /** The signed-in player's gateway credential. Null or undefined means a guest. */
  player?: string | null;
  /** The lab's key for guests, or a call that needs no key (the Workers AI binding). */
  guest?: string | (() => Promise<T>);
  fallback?: string;
}

/** A model call that did not succeed. `detail` is the gateway's own text: not for players. */
export class ModelCallError extends Error {
  status: number;
  code: string;
  detail: string;
  retryAfter: string;
  constructor(status: number, code: string, detail = '', retryAfter = '') {
    super(`Model call failed: ${status} ${code}`);
    this.status = status;
    this.code = code;
    this.detail = detail;
    this.retryAfter = retryAfter;
  }
}

/** True when the lab's guest budget is spent: the one limit the fallback key pays past. */
export function guestBudgetSpent(error: unknown): boolean {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  return status === 429 && code === 'quota_exceeded';
}

/** Judges any error that carries the status and code of a failed model call. */
export function routeIsDown(error: unknown): boolean {
  const { status, code } = (error ?? {}) as { status?: unknown; code?: unknown };
  return typeof status === 'number' && DOWN.includes(status) && code !== UNUSABLE;
}

export async function payForCall<T>(
  payers: Payers<T>,
  call: (credential: string) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  // A signed-in player is never moved onto the guest key, even with an empty credential.
  const usual = payers.player ?? payers.guest;
  const guest = payers.player === null || payers.player === undefined;
  try {
    if (!usual) throw new ModelCallError(503, 'not_configured');
    return await (typeof usual === 'string' ? call(usual) : usual());
  } catch (error) {
    const covered = routeIsDown(error) || (guest && guestBudgetSpent(error));
    if (!payers.fallback || signal?.aborted || !covered) throw error;
    return call(payers.fallback);
  }
}

/** Reads a refusal from the gateway into an error with its status, code and Retry-After. */
export async function readRefusal(response: Response): Promise<ModelCallError> {
  const body = (await response.json().catch(() => null)) as { error?: { code?: unknown; message?: unknown } } | null;
  const { code, message } = body?.error ?? {};
  return new ModelCallError(
    response.status,
    typeof code === 'string' ? code : 'gateway_error',
    typeof message === 'string' ? message : '',
    response.headers.get('retry-after') ?? '',
  );
}

/** One call through the private gateway binding. Resolves only with a successful response. */
export async function askGateway(
  gateway: { fetch(request: Request): Promise<Response> },
  credential: string,
  payload: string,
  signal: AbortSignal,
): Promise<Response> {
  let response: Response;
  try {
    response = await gateway.fetch(new Request(CHAT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}` },
      body: payload,
      signal,
    }));
  } catch (error) {
    throw (error as Error)?.name === 'TimeoutError'
      ? new ModelCallError(504, 'timeout')
      : new ModelCallError(503, 'unreachable');
  }
  if (!response.ok) throw await readRefusal(response);
  return response;
}

/** What a player is told about a 429. Null for any other failure. */
export function limitNotice(error: unknown, signedIn: boolean): { code: string; message: string } | null {
  if (!(error instanceof ModelCallError) || error.status !== 429) return null;
  if (error.code !== 'quota_exceeded') return { code: 'model_busy', message: 'The model is busy. Try again in a minute.' };
  return signedIn
    ? { code: 'allowance_spent', message: 'Your CAIL allowance is used up, or the lab has reached its shared limit. Try again after the limit resets.' }
    : { code: 'guest_budget_spent', message: "The lab's budget for guest play is used up for now. Sign in with CUNY Login to use your own CAIL allowance." };
}

export function limitResponse(error: unknown, signedIn: boolean): Response | null {
  const notice = limitNotice(error, signedIn);
  if (!notice) return null;
  const headers = new Headers({ 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  const { retryAfter } = error as ModelCallError;
  if (retryAfter) headers.set('retry-after', retryAfter);
  return Response.json({ error: notice }, { status: 429, headers });
}
