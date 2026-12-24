// The payment rule every Arcade game shares. Keep this test the same in all four games.
import test from 'node:test';
import assert from 'node:assert/strict';
import { askGateway, limitNotice, limitResponse, ModelCallError, payForCall, UNUSABLE } from '../src/player-allowance.ts';

const signal = new AbortController().signal;
// A gateway where each credential answers with a fixed status (or never answers)
function gateway(replies: Record<string, number | Error>, code = 'refused') {
  const charged: string[] = [];
  return { charged, async fetch(request: Request) {
    const credential = request.headers.get('authorization')!.replace('Bearer ', '');
    charged.push(credential);
    const reply = replies[credential] ?? 200;
    if (reply instanceof Error) throw reply;
    return reply === 200 ? Response.json({ paidBy: credential }) : Response.json({ error: { code, message: 'internal detail' } }, { status: reply, headers: { 'retry-after': '90' } });
  } };
}
const ask = (g: ReturnType<typeof gateway>, payers: { player?: string | null; guest?: string; fallback?: string }) =>
  payForCall(payers, credential => askGateway(g, credential, '{}', signal), signal);
const everyone = { player: 'player', guest: 'guest', fallback: 'fallback' };

test('a signed-in player pays, even when the lab has keys', async () => {
  const g = gateway({});
  await ask(g, everyone);
  assert.deepEqual(g.charged, ['player']);
});

test('a guest draws on the guest key', async () => {
  const g = gateway({});
  await ask(g, { ...everyone, player: null });
  assert.deepEqual(g.charged, ['guest']);
});

test("a signed-in player's spent allowance is never paid by another key", async () => {
  const g = gateway({ player: 429 }, 'quota_exceeded');
  await assert.rejects(ask(g, everyone), { status: 429, code: 'quota_exceeded' });
  assert.deepEqual(g.charged, ['player']);
});

test('the fallback key pays once for a guest when the guest budget is spent', async () => {
  const g = gateway({ guest: 429 }, 'quota_exceeded');
  await ask(g, { ...everyone, player: null });
  assert.deepEqual(g.charged, ['guest', 'fallback']);
  const bare = gateway({ guest: 429 }, 'quota_exceeded');
  await assert.rejects(ask(bare, { guest: 'guest' }), { status: 429, code: 'quota_exceeded' });
  assert.deepEqual(bare.charged, ['guest']);
});

test('a busy model is not paid past for a guest', async () => {
  const g = gateway({ guest: 429 }, 'upstream_rate_limited');
  await assert.rejects(ask(g, { ...everyone, player: null }), { status: 429, code: 'upstream_rate_limited' });
  assert.deepEqual(g.charged, ['guest']);
});

test('the fallback key pays once when the route is down or refused, and the guest key never does', async () => {
  for (const down of [401, 403, 500, 502, 503, new TypeError('connection refused')]) {
    const g = gateway({ player: down });
    await ask(g, everyone);
    assert.deepEqual(g.charged, ['player', 'fallback'], String(down));
  }
  const bare = gateway({ player: 503 });
  await assert.rejects(ask(bare, { player: 'player', guest: 'guest' }), { status: 503 });
  assert.deepEqual(bare.charged, ['player']);
});

test('a call that may already have been charged is not paid for twice', async () => {
  for (const reply of [504, Object.assign(new Error('timed out'), { name: 'TimeoutError' })]) {
    const g = gateway({ player: reply });
    await assert.rejects(ask(g, everyone), { status: 504 });
    assert.deepEqual(g.charged, ['player']);
  }
  let calls = 0;
  await assert.rejects(payForCall(everyone, async () => { calls++; throw new ModelCallError(502, UNUSABLE); }), { code: UNUSABLE });
  assert.equal(calls, 1);
});

test('an empty player credential is an outage, not a reason to charge the guest key', async () => {
  const g = gateway({});
  await ask(g, { ...everyone, player: '' });
  assert.deepEqual(g.charged, ['fallback']);
  await assert.rejects(ask(g, { player: '', guest: 'guest' }), { status: 503, code: 'not_configured' });
});

test('the page learns which limit was reached, and never sees gateway detail', async () => {
  const spent = new ModelCallError(429, 'quota_exceeded', 'internal detail', '90');
  assert.equal(limitNotice(spent, true)?.code, 'allowance_spent');
  assert.equal(limitNotice(spent, false)?.code, 'guest_budget_spent');
  assert.equal(limitNotice(new ModelCallError(429, 'upstream_rate_limited'), true)?.code, 'model_busy');
  assert.equal(limitNotice(new ModelCallError(503, 'unreachable'), true), null);
  const response = limitResponse(spent, true)!;
  assert.deepEqual([response.status, response.headers.get('retry-after')], [429, '90']);
  assert.doesNotMatch(await response.text(), /internal detail/);
});
