import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toCatalog, findRoute } from '../src/catalog.ts';
import { GUEST_MODELS, guestPolicy, policyFromEnv } from '../src/policy.ts';
import { prepareChatBody, BadRequest } from '../src/shape.ts';
import { publicFailure, VISITOR_BUDGET_MESSAGE, BUDGET_MESSAGE } from '../src/failure.ts';
import { UpstreamError } from '../src/inference.ts';
import { connectionKey, hourWindow, hourlyTurnsMessage, limitFromEnv, promptEstimate, reservedTokens, spentTokens } from '../src/guest-limits.ts';

const live = JSON.parse(readFileSync(new URL('./fixtures/cail-models-2026-11-12.json', import.meta.url), 'utf8'));
const FLASH = 'deepseek-v4.1-flash-1214';

test('guests get exactly Gemma 4 26B, DeepSeek V4.1 Flash and GPT OSS 120B, with or without the key', () => {
  for (const key of [true, false]) {
    const catalog = toCatalog(live, FLASH, guestPolicy(key));
    assert.deepEqual(catalog.models.map(m => m.id).sort(), [...GUEST_MODELS].sort());
    assert.ok(catalog.models.every(m => m.provider === 'workers-ai'));
    assert.equal(catalog.default, FLASH);
  }
});

test('a guest cannot name a paid or unlisted model, by id or binding', () => {
  const catalog = toCatalog(live, FLASH, guestPolicy(true));
  for (const model of ['kimi-k3', 'moonshotai/kimi-k3', 'kimi-k2.5', 'minimax-m2.5', 'nemotron-super-3-120b', 'deepseek-v4-pro-0813', 'glm-5.3-flash', 'qwen3.8-27b']) {
    assert.equal(findRoute(catalog, model), undefined, model);
    assert.throws(() => prepareChatBody({ model, messages: [{ role: 'user', content: 'a line' }] }, catalog), BadRequest, model);
  }
});

test('signed-in players keep the full featured list', () => {
  assert.equal(toCatalog(live, FLASH, policyFromEnv('all', true)).models.length, 10);
});

test('the hour window names the UTC hour and the seconds left in it', () => {
  const w = hourWindow(new Date('2026-11-14T22:45:30.000Z'));
  assert.equal(w.hour, '2026-11-14T22');
  assert.equal(w.retryAfter, 14 * 60 + 30);
  assert.equal(hourWindow(new Date('2026-11-14T23:59:59.999Z')).retryAfter, 1);
  assert.match(hourlyTurnsMessage(15), /15 minutes/);
  assert.match(hourlyTurnsMessage(1), /1 minute,/);
});

test('reservations count the prompt as well as the reply', () => {
  const request = { messages: [{ role: 'system' as const, content: 'x'.repeat(300) }, { role: 'user' as const, content: 'y'.repeat(30) }], max_tokens: 80 };
  assert.equal(promptEstimate(request), 110 + 16);
  assert.equal(reservedTokens(request), 126 + 80);
  assert.equal(spentTokens(request, { prompt_tokens: 90, completion_tokens: 40 }), 130);
  assert.equal(spentTokens(request, { completion_tokens: 40 }), 126 + 40);
  assert.equal(spentTokens(request, {}), 126 + 80);
});

test('limits come from vars, falling back to the defaults', () => {
  assert.equal(limitFromEnv('100', 7), 100);
  for (const bad of [undefined, '', '0', '-5', '1.5', 'many']) assert.equal(limitFromEnv(bad, 7), 7);
});

test('a used-up share tells the guest to sign in or come back tomorrow, with no retry timer', () => {
  assert.deepEqual(publicFailure(new UpstreamError(VISITOR_BUDGET_MESSAGE, 429)), { status: 429, message: VISITOR_BUDGET_MESSAGE });
  assert.deepEqual(publicFailure(new UpstreamError(BUDGET_MESSAGE, 429)), { status: 429, message: BUDGET_MESSAGE });
  assert.equal(publicFailure(new UpstreamError('other', 429)).retryAfter, 60);
});

test('IPv4 counts as itself; IPv6 counts by its /48, so one person cannot rotate addresses for fresh limits', () => {
  for (const [input, key] of [
  ['203.0.113.7', '203.0.113.7'],
  ['2001:db8:abcd:12::1', '2001:db8:abcd::/48'],
  ['2001:db8:abcd:ffff:1:2:3:4', '2001:db8:abcd::/48'],
  ['2001:0DB8:ABCD:0012:0000:0000:0000:0001', '2001:db8:abcd::/48'],
  ['[2001:db8:abcd:12::1]', '2001:db8:abcd::/48'],
  ['fe80::1%eth0', 'fe80:0:0::/48'],
  ['::ffff:198.51.100.9', '198.51.100.9'],
  ['::ffff:c633:6409', '198.51.100.9'],
  ['2001:db8::', '2001:db8:0::/48'],
  ['', 'unknown'],
  ['not:an::ip::', 'not:an::ip::'],
]) assert.equal(connectionKey(input), key, input);
  assert.equal(connectionKey('2001:db8:abcd:1::1'), connectionKey('2001:db8:abcd:9999::2'));
  assert.notEqual(connectionKey('2001:db8:abcd::1'), connectionKey('2001:db8:abce::1'));
});
