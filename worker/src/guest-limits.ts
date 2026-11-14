/* Guests play without CUNY sign-in, on the Lab's server-side gateway key, so
 * these limits are what stand between an open page and the Lab's model bill.
 * They follow Stem Splitter's guest rules: guests get a short model list, app
 * allowances are counted per caller and separately from provider spend, and a
 * caller with no session is its connection, kept only as a keyed hash.
 *
 * - TURN_LIMIT (wrangler ratelimits): 15 turns a minute per connection. The
 *   same binding also throttles sign-in starts, ready checks and wall votes.
 * - CADAVRE_HOURLY_TURNS: 100 turns per connection per UTC hour, counted in
 *   the store. A refusal says when the hour turns over.
 * - CADAVRE_VISITOR_DAILY_TOKENS: one connection's share of the day, in prompt
 *   plus completion tokens, so a single address cannot spend the whole parlor.
 * - CADAVRE_DAILY_TOKEN_CEILING: the parlor's total for the day, all guests,
 *   prompt plus completion tokens.
 *
 * A connection can be a whole classroom behind one campus address; players
 * who sign in use their own path and none of these guest limits apply. */
import type { ChatRequest, Usage } from "./shape.ts";

export const DEFAULT_HOURLY_TURNS = 100;
export const DEFAULT_VISITOR_DAILY_TOKENS = 300_000;

export function hourlyTurnsMessage(minutes: number): string {
  return `this table has taken its turns for the hour; play resumes in ${minutes} minute${minutes === 1 ? "" : "s"}, or sign in with CUNY Login to keep playing`;
}

/** Positive integer from a wrangler var, or the default. */
export function limitFromEnv(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
}

/** The UTC hour a turn counts against, and seconds until the next one. */
export function hourWindow(now = new Date()): { hour: string; retryAfter: number } {
  const hour = now.toISOString().slice(0, 13);
  const next = new Date(`${hour}:00:00.000Z`).getTime() + 3_600_000;
  return { hour, retryAfter: Math.max(1, Math.ceil((next - now.getTime()) / 1000)) };
}

/** A generous prompt-token estimate (about three characters a token) for the
 * reservation; the ledger settles to the provider's reported usage. */
export function promptEstimate(request: Pick<ChatRequest, "messages">): number {
  const chars = request.messages.reduce((sum, m) => sum + m.content.length, 0);
  return Math.ceil(chars / 3) + 8 * request.messages.length;
}

export function reservedTokens(request: Pick<ChatRequest, "messages" | "max_tokens">): number {
  return promptEstimate(request) + request.max_tokens;
}

/** What a call cost: reported prompt and completion tokens, falling back to the reservation's parts. */
export function spentTokens(request: Pick<ChatRequest, "messages" | "max_tokens">, usage: Usage = {}): number {
  const prompt = Number.isFinite(usage.prompt_tokens) ? Number(usage.prompt_tokens) : promptEstimate(request);
  const completion = Number.isFinite(usage.completion_tokens) ? Number(usage.completion_tokens) : request.max_tokens;
  return Math.max(0, Math.round(prompt + completion));
}
