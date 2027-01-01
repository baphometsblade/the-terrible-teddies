// CCBill's response digest, from the Dynamic Pricing guide: an approval is
// MD5(subscriptionId + "1" + salt) and a denial is MD5(denialId + "0" + salt).
// Webhooks name the same value dynamicPricingValidationDigest or responseDigest.
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { approvalDigest, denialDigest } from '../ccbill-checkout/flexforms.js';
import { ACTION } from './webhook.js';
import {
  verifyResponseDigest, authenticateWebhook, routeEvent, saleCredit,
  fulfillmentSuccessResponse, fulfillmentErrorResponse, reversalResponse,
  parseWebhookIps, ipAllowed, ipEntryValid, ipInEntry, clientIpFromHeaders, mergeWebhookPayload,
  CCBILL_PUBLISHED_WEBHOOK_RANGES, priceToCents,
  DEFAULT_IP_HEADER, webhookConfigProblem,
} from './webhook.js';

const SALT = 'qwertyasdfgzxcvbnhyujm';
const SUB = '0913022401000012345';
const USER = '11111111-1111-4111-8111-111111111111';
const BUNDLES = {
  gems_large: { gems: 500, bonus: 50, price: 999 },
  starter_bundle: { gems: 300, bonus: 0, price: 499 },
};

const sale = (over = {}) => ({
  eventType: 'NewSaleSuccess',
  subscriptionId: SUB,
  transactionId: 'txn-100',
  billedInitialPrice: '9.99',
  billedCurrencyCode: '840',
  'X-userId': USER,
  'X-bundleId': 'gems_large',
  dynamicPricingValidationDigest: approvalDigest(SUB, SALT),
  timestamp: '2026-11-07 02:00:00',
  ...over,
});

describe('response digest', () => {
  it('accepts an approval digest MD5(subscriptionId + 1 + salt)', () => {
    expect(approvalDigest(SUB, SALT)).toMatch(/^[0-9a-f]{32}$/);
    expect(verifyResponseDigest(sale(), SALT)).toBe(true);
  });

  it('accepts the same digest under the responseDigest name', () => {
    const { dynamicPricingValidationDigest, ...rest } = sale();
    expect(verifyResponseDigest({ ...rest, responseDigest: dynamicPricingValidationDigest }, SALT)).toBe(true);
  });

  it('rejects a missing, truncated, or wrong digest', () => {
    const { dynamicPricingValidationDigest: _ignored, ...rest } = sale();
    expect(verifyResponseDigest(rest, SALT)).toBe(false);
    expect(verifyResponseDigest({ ...rest, dynamicPricingValidationDigest: 'abcd' }, SALT)).toBe(false);
    expect(verifyResponseDigest({ ...rest, dynamicPricingValidationDigest: approvalDigest(SUB, 'other') }, SALT)).toBe(false);
    expect(verifyResponseDigest(sale(), '')).toBe(false);
  });

  it('verifies a denial as MD5(denialId + 0 + salt), not the approval formula', () => {
    const denialId = 'deny-77';
    const failure = {
      eventType: 'NewSaleFailure',
      denialId,
      subscriptionId: SUB,
      transactionId: 'txn-fail',
      dynamicPricingValidationDigest: denialDigest(denialId, SALT),
    };
    expect(verifyResponseDigest(failure, SALT)).toBe(true);
    expect(verifyResponseDigest({
      ...failure,
      dynamicPricingValidationDigest: approvalDigest(SUB, SALT),
    }, SALT)).toBe(false);
  });

  it('compares hex case-insensitively and rejects a non-hex string of the right length', () => {
    const digest = approvalDigest(SUB, SALT).toUpperCase();
    expect(verifyResponseDigest(sale({ dynamicPricingValidationDigest: digest }), SALT)).toBe(true);
    expect(verifyResponseDigest(sale({ dynamicPricingValidationDigest: 'g'.repeat(32) }), SALT)).toBe(false);
  });
});

describe('IP allowlist', () => {
  // This used to read "is optional" and was the whole story. It is now only
  // the helpers' own contract: with no list they let every source through,
  // which is what a signed test post from a dev machine needs. The production
  // rule lives one level up, in webhookConfigProblem ('production needs an
  // allowlist', below), and index.ts refuses to run before it gets here.
  it('an unset or blank list parses to no list, and no list allows every source (outside production)', () => {
    expect(parseWebhookIps(undefined)).toBeNull();
    expect(parseWebhookIps('')).toBeNull();
    expect(parseWebhookIps('  ')).toBeNull();
    expect(ipAllowed('1.2.3.4', null)).toBe(true);
    expect(ipAllowed(null, null)).toBe(true);
  });

  it('matches CCBill\'s published ranges and rejects everyone else, including a missing address', () => {
    const list = parseWebhookIps(CCBILL_PUBLISHED_WEBHOOK_RANGES.join(','));
    expect(CCBILL_PUBLISHED_WEBHOOK_RANGES).toEqual([
      '64.38.212.0/24',
      '64.38.215.0/24',
      '64.38.240.0/24',
      '64.38.241.0/24',
    ]);
    expect(ipAllowed('64.38.212.10', list)).toBe(true);
    expect(ipAllowed('64.38.215.255', list)).toBe(true);
    expect(ipAllowed('64.38.240.0', list)).toBe(true);
    expect(ipAllowed('64.38.241.1', list)).toBe(true);
    expect(ipAllowed('64.38.213.10', list)).toBe(false);
    expect(ipAllowed('8.8.8.8', list)).toBe(false);
    expect(ipAllowed(null, list)).toBe(false);
    expect(ipAllowed('64.38.212.10', parseWebhookIps('64.38.212.10'))).toBe(true);
  });

  // The prefix used to go through Number(), and Number('') and Number(' ') are
  // 0: `64.38.212.0/` read as a block of every address, and because a caller
  // is let in by ANY entry, that one typo opened the whole list to the whole
  // internet, with the digest as the only thing left.
  const MALFORMED = [
    '64.38.212.0/', '0.0.0.0/', '64.38.212.0/ ', '/24', '64.38.212.0/33', '64.38.212.0/x',
    '64.38.212.0/0', '0.0.0.0/0', '64.38.212.0/24/8', '64.38.212.0/-1', '64.38.212.0/0x10',
    '64.38.212.0/1e1', '64.38.212.0/+8', '64.38.212.0/024x', '64.38.212/24', '64.38.212.0.1/24',
    '300.38.212.0/24', '64.38.212.256', '', '/', 'cloudflare', '64.38.212.0/ 24',
  ];

  it.each(MALFORMED)('reads %j as no entry at all, and lets nobody in by it', (entry) => {
    expect(ipEntryValid(entry)).toBe(false);
    for (const ip of ['8.8.8.8', '64.38.212.10', '0.0.0.0', '255.255.255.255']) {
      expect(ipInEntry(ip, entry)).toBe(false);
    }
  });

  it('does not let one malformed member open a list whose other members are fine', () => {
    for (const bad of MALFORMED.filter((entry) => entry.trim() && !/\s/.test(entry))) {
      const list = parseWebhookIps(`${CCBILL_PUBLISHED_WEBHOOK_RANGES.join(',')},${bad}`);
      expect(ipAllowed('8.8.8.8', list)).toBe(false);
      expect(ipAllowed('64.38.212.10', list)).toBe(true);
    }
  });

  it('reads the blocks and addresses that are written properly, edges included', () => {
    for (const entry of ['64.38.212.0/24', '64.38.212.10', '10.0.0.0/8', '203.0.113.9/32', '128.0.0.0/1']) {
      expect(ipEntryValid(entry)).toBe(true);
    }
    expect(ipInEntry('64.38.212.255', '64.38.212.0/24')).toBe(true);
    expect(ipInEntry('64.38.213.0', '64.38.212.0/24')).toBe(false);
    expect(ipInEntry('203.0.113.9', '203.0.113.9/32')).toBe(true);
    expect(ipInEntry('203.0.113.8', '203.0.113.9/32')).toBe(false);
    expect(ipInEntry('10.255.255.255', '10.0.0.0/8')).toBe(true);
    expect(ipInEntry('11.0.0.0', '10.0.0.0/8')).toBe(false);
    // /1 is the widest block there is: the top half of the address space.
    expect(ipInEntry('200.1.1.1', '128.0.0.0/1')).toBe(true);
    expect(ipInEntry('100.1.1.1', '128.0.0.0/1')).toBe(false);
  });
});

// The version this replaces took x-real-ip first and the last x-forwarded-for
// hop second, and a test pinned x-real-ip winning. Both headers arrive exactly
// as the caller wrote them unless a proxy overwrites them, and nothing proved
// the platform's does, so an attacker presented an allowlisted address and
// walked past the list. Only a header the platform sets from the connection
// (Cloudflare's cf-connecting-ip, by default) is read now.
describe('where the caller\'s address comes from', () => {
  const CCBILL = '64.38.212.10';
  const ATTACKER = '203.0.113.9';
  const list = parseWebhookIps(CCBILL_PUBLISHED_WEBHOOK_RANGES.join(','));

  it('reads cf-connecting-ip by default', () => {
    expect(DEFAULT_IP_HEADER).toBe('cf-connecting-ip');
    expect(clientIpFromHeaders(new Headers({ 'cf-connecting-ip': CCBILL }))).toBe(CCBILL);
    expect(clientIpFromHeaders(new Headers({ 'CF-Connecting-IP': ` ${CCBILL} ` }))).toBe(CCBILL);
  });

  it('never reads x-real-ip, which the caller can write', () => {
    const forged = new Headers({ 'x-real-ip': CCBILL });
    expect(clientIpFromHeaders(forged)).toBeNull();
    // ...and a forged one cannot shadow the real address either.
    const both = new Headers({ 'x-real-ip': CCBILL, 'cf-connecting-ip': ATTACKER });
    expect(clientIpFromHeaders(both)).toBe(ATTACKER);
    expect(ipAllowed(clientIpFromHeaders(both), list)).toBe(false);
  });

  it('never reads x-forwarded-for, whether the caller wrote its first hop or its last', () => {
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': `${CCBILL}, ${ATTACKER}` }))).toBeNull();
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': `${ATTACKER}, ${CCBILL}` }))).toBeNull();
    const both = new Headers({ 'x-forwarded-for': CCBILL, 'cf-connecting-ip': ATTACKER });
    expect(ipAllowed(clientIpFromHeaders(both), list)).toBe(false);
  });

  it('is null, so the allowlist denies, when the header is missing or empty', () => {
    expect(clientIpFromHeaders(new Headers())).toBeNull();
    expect(clientIpFromHeaders(new Headers({ 'cf-connecting-ip': '  ' }))).toBeNull();
    expect(clientIpFromHeaders(null)).toBeNull();
    expect(clientIpFromHeaders(undefined)).toBeNull();
    expect(ipAllowed(clientIpFromHeaders(new Headers({ 'x-real-ip': CCBILL })), list)).toBe(false);
  });

  it('reads the header the operator names instead, in any letter case', () => {
    const headers = new Headers({ 'true-client-ip': CCBILL, 'cf-connecting-ip': ATTACKER });
    expect(clientIpFromHeaders(headers, 'True-Client-IP')).toBe(CCBILL);
    expect(clientIpFromHeaders(headers, '  true-client-ip ')).toBe(CCBILL);
    // A named header that is not on the request is a denial, not a fall back to the default.
    expect(clientIpFromHeaders(new Headers({ 'cf-connecting-ip': CCBILL }), 'true-client-ip')).toBeNull();
    // Blank or unset means the default.
    expect(clientIpFromHeaders(headers, '')).toBe(ATTACKER);
    expect(clientIpFromHeaders(headers, '   ')).toBe(ATTACKER);
    expect(clientIpFromHeaders(headers, undefined)).toBe(ATTACKER);
  });

  it('reads a chain from its right-hand end, the entry a proxy appended', () => {
    const headers = new Headers({ 'x-forwarded-for': `${CCBILL}, ${ATTACKER}` });
    expect(clientIpFromHeaders(headers, 'x-forwarded-for')).toBe(ATTACKER);
    expect(ipAllowed(clientIpFromHeaders(headers, 'x-forwarded-for'), list)).toBe(false);
  });

  it('denies, rather than throws, on a header name that cannot be a header name', () => {
    for (const bad of ['cf connecting ip', 'cf-connecting\nip', 'ip:', 'a/b', '(x)']) {
      expect(clientIpFromHeaders(new Headers({ 'cf-connecting-ip': CCBILL }), bad), JSON.stringify(bad)).toBeNull();
    }
    // The stray newline a secret set from a file carries is just trimmed off.
    expect(clientIpFromHeaders(new Headers({ 'cf-connecting-ip': CCBILL }), 'cf-connecting-ip\n')).toBe(CCBILL);
  });
});

describe('production needs an allowlist', () => {
  const list = parseWebhookIps(CCBILL_PUBLISHED_WEBHOOK_RANGES.join(','));

  it('refuses to take a post in production without one, however good the salt', () => {
    expect(webhookConfigProblem({ salt: SALT, allowlist: null, env: 'production' })).toMatch(/CCBILL_WEBHOOK_IPS/);
    expect(webhookConfigProblem({ salt: SALT, allowlist: parseWebhookIps(''), env: 'production' })).toMatch(/CCBILL_WEBHOOK_IPS/);
    expect(webhookConfigProblem({ salt: SALT, allowlist: parseWebhookIps('   '), env: ' Production ' })).toMatch(/CCBILL_WEBHOOK_IPS/);
  });

  it('is ready in production once a list is set', () => {
    expect(webhookConfigProblem({ salt: SALT, allowlist: list, env: 'production' })).toBeNull();
  });

  it('says out loud, in every environment, that an entry is not an address or a block', () => {
    for (const env of [undefined, 'development', 'production']) {
      for (const bad of ['64.38.212.0/', '64.38.212.0/0', '0.0.0.0/0', '64.38.212.0/33', 'nonsense', '64.38.212.0/ 24']) {
        const problem = webhookConfigProblem({
          salt: SALT, allowlist: parseWebhookIps(`${CCBILL_PUBLISHED_WEBHOOK_RANGES[0]},${bad}`), env,
        });
        expect(problem, `${bad} in ${env}`).toMatch(/^CCBILL_WEBHOOK_IPS entry ".*" is not an IPv4 address or an IPv4 block/);
      }
    }
  });

  it('names the entry it could not read, and no more of it than is useful', () => {
    const problem = webhookConfigProblem({ salt: SALT, allowlist: ['64.38.212.0/'], env: 'production' });
    expect(problem).toContain('"64.38.212.0/"');
    const long = webhookConfigProblem({ salt: SALT, allowlist: ['x'.repeat(500)], env: 'production' });
    expect(long.length).toBeLessThan(200);
  });

  it('leaves the list optional everywhere else, so a signed test post from a dev machine still works', () => {
    expect(webhookConfigProblem({ salt: SALT, allowlist: null, env: undefined })).toBeNull();
    expect(webhookConfigProblem({ salt: SALT, allowlist: null, env: null })).toBeNull();
    expect(webhookConfigProblem({ salt: SALT, allowlist: null, env: 'development' })).toBeNull();
  });

  it('still needs the salt in every environment', () => {
    for (const env of [undefined, 'development', 'production']) {
      expect(webhookConfigProblem({ salt: '', allowlist: list, env }), String(env)).toMatch(/CCBILL_SALT/);
      expect(webhookConfigProblem({ salt: undefined, allowlist: list, env }), String(env)).toMatch(/CCBILL_SALT/);
    }
  });
});

describe('authenticateWebhook', () => {
  // `allowlist: null` is accepted here on purpose and only here: this function
  // does not know the environment. In production index.ts has already refused
  // the post through webhookConfigProblem before it can reach this call.
  it('requires the digest, and the allowlist only when one is configured', () => {
    expect(authenticateWebhook(sale(), { salt: SALT, allowlist: null, ip: '8.8.8.8' }).ok).toBe(true);
    const list = parseWebhookIps(CCBILL_PUBLISHED_WEBHOOK_RANGES.join(','));
    expect(authenticateWebhook(sale(), { salt: SALT, allowlist: list, ip: '64.38.212.10' }).ok).toBe(true);
    expect(authenticateWebhook(sale(), { salt: SALT, allowlist: list, ip: '8.8.8.8' })).toMatchObject({ ok: false, status: 403 });
    const { dynamicPricingValidationDigest: _ignored, ...rest } = sale();
    expect(authenticateWebhook(rest, { salt: SALT, allowlist: null, ip: '64.38.212.10' })).toMatchObject({ ok: false, status: 400 });
  });
});

describe('event routing', () => {
  it('credits a NewSaleSuccess and ignores a failure or an unknown event', () => {
    expect(routeEvent(sale()).action).toBe(ACTION.FULFILL);
    expect(routeEvent({ eventType: 'NewSaleFailure', denialId: 'd' }).action).toBe(ACTION.IGNORE);
    expect(routeEvent({ eventType: 'RenewalSuccess' })).toMatchObject({ action: ACTION.IGNORE, ignored: 'unhandled' });
    expect(routeEvent({})).toMatchObject({ action: ACTION.IGNORE, ignored: 'unhandled' });
  });

  it('claws back a full refund, a chargeback and a void, and leaves a partial refund', () => {
    const refund = {
      eventType: 'Refund',
      subscriptionId: SUB,
      billedInitialPrice: '9.99',
      billedAmount: '9.99',
      billedCurrencyCode: '840',
    };
    expect(routeEvent(refund)).toEqual({ action: ACTION.REVERSE, paymentIntent: SUB, reversalReason: 'refunded' });
    expect(routeEvent({ ...refund, billedAmount: '1.00' })).toMatchObject({ action: ACTION.IGNORE, ignored: 'partial_refund' });
    expect(routeEvent({ eventType: 'Refund', subscriptionId: SUB })).toMatchObject({ action: ACTION.IGNORE, ignored: 'refund_amount_unknown' });
    expect(routeEvent({ eventType: 'Chargeback', subscriptionId: SUB })).toEqual({
      action: ACTION.REVERSE, paymentIntent: SUB, reversalReason: 'disputed',
    });
    expect(routeEvent({ eventType: 'Void', subscriptionId: SUB })).toEqual({
      action: ACTION.REVERSE, paymentIntent: SUB, reversalReason: 'refunded',
    });
    expect(routeEvent({ eventType: 'Chargeback' })).toMatchObject({ action: ACTION.IGNORE, ignored: 'no_subscription' });
  });

  it('does not claw back a refund in another currency', () => {
    expect(routeEvent({
      eventType: 'Refund',
      subscriptionId: SUB,
      billedInitialPrice: '9.99',
      billedAmount: '9.99',
      billedCurrencyCode: '978',
    })).toMatchObject({ action: ACTION.IGNORE, ignored: 'currency_mismatch' });
  });
});

describe('crediting', () => {
  it('checks the billed amount and currency against the bundle before naming a credit', () => {
    const credit = saleCredit(sale(), BUNDLES);
    expect(credit.ok).toBe(true);
    expect(credit.rpc).toEqual({
      p_user_id: USER,
      p_bundle_id: 'gems_large',
      p_gems: 550,
      p_session_id: 'txn-100',
      p_amount: 999,
      p_payment_intent: SUB,
    });
    expect(saleCredit(sale({ billedInitialPrice: '1.00' }), BUNDLES)).toMatchObject({ ok: false, error: 'Amount mismatch' });
    expect(saleCredit(sale({ billedCurrencyCode: '978' }), BUNDLES)).toMatchObject({ ok: false, error: 'Currency mismatch' });
    expect(saleCredit(sale({ billedCurrencyCode: 'USD' }), BUNDLES).ok).toBe(true);
    expect(saleCredit(sale({ 'X-bundleId': 'nope' }), BUNDLES)).toMatchObject({ ok: false, error: 'Unknown bundle' });
    expect(saleCredit(sale({ 'X-userId': 'not-a-uuid' }), BUNDLES)).toMatchObject({ ok: false, error: 'Invalid user binding' });
  });

  it('reads the custom fields CCBill echoes with or without the X- prefix', () => {
    const echoed = sale();
    delete echoed['X-userId'];
    delete echoed['X-bundleId'];
    echoed.userId = USER;
    echoed.bundleId = 'gems_large';
    expect(saleCredit(echoed, BUNDLES).ok).toBe(true);
  });

  it('keys the credit on the transaction id, so a redelivery is the same purchase', () => {
    const first = saleCredit(sale(), BUNDLES);
    const again = saleCredit(sale(), BUNDLES);
    expect(again.rpc.p_session_id).toBe(first.rpc.p_session_id);
    expect(again.rpc.p_session_id).toBe('txn-100');
    expect(fulfillmentSuccessResponse('credited')).toMatchObject({ status: 200, body: { outcome: 'credited' } });
    expect(fulfillmentSuccessResponse('duplicate')).toMatchObject({ status: 200, body: { outcome: 'duplicate' } });
  });

  it('does not credit a second one-per-account sale, and does not pretend it was refunded', () => {
    const refusal = { code: 'PT409', message: 'one_per_account_already_held' };
    const decision = fulfillmentErrorResponse(refusal);
    expect(decision).toEqual({ status: 500, outcome: 'one_per_account_refund_required', credited: false });
    expect(fulfillmentErrorResponse({ code: 'PT409', message: 'something else' }).outcome).toBe('fulfillment_failed');
  });

  it('parses CCBill decimal amounts as cents', () => {
    expect(priceToCents('9.99')).toBe(999);
    expect(priceToCents('0.99')).toBe(99);
    expect(priceToCents('10')).toBe(1000);
    expect(priceToCents('10.9')).toBe(1090);
    expect(priceToCents('10.999')).toBeNull();
    expect(priceToCents('')).toBeNull();
  });
});

describe('refund clawback idempotency', () => {
  const now = 1_700_000_000;

  it('acks a reversal that already happened and asks for a retry when the purchase is not there yet', () => {
    expect(reversalResponse('reversed', now, now)).toMatchObject({ status: 200, body: { outcome: 'reversed' } });
    expect(reversalResponse('already_reversed', now, now)).toMatchObject({ status: 200, body: { outcome: 'already_reversed' } });
    expect(reversalResponse('not_found', now - 10, now)).toMatchObject({ status: 409 });
    expect(reversalResponse('not_found', now - 7200, now)).toMatchObject({ status: 200, body: { outcome: 'not_found' } });
  });
});

describe('payload shape', () => {
  it('merges a query event type with a JSON or form body, and refuses a contradiction', () => {
    expect(mergeWebhookPayload({ eventType: 'NewSaleSuccess' }, { transactionId: 't' }).payload).toEqual({
      eventType: 'NewSaleSuccess', transactionId: 't',
    });
    expect(mergeWebhookPayload({ eventType: 'Refund' }, { eventType: 'NewSaleSuccess' }).error).toBe('event_type_mismatch');
  });
});

// The digest is MD5(subscriptionId + "1" + salt), and the rest of the post (the
// user, the bundle, the price, the transaction id) is unsigned. These pin that
// as a fact about the decision layer, so the go-live gate below never reads as
// pessimism: if one of them starts failing, the digest began to cover more, and
// the gate in index.ts and docs/payments-ccbill.md has to be rewritten with it.
describe('what the digest does not cover', () => {
  // A valid (subscriptionId, digest) pair, however it was come by, with every
  // other field chosen by whoever posts it.
  const forged = (over = {}) => sale({
    'X-userId': '22222222-2222-4222-8222-222222222222',
    'X-bundleId': 'gems_large',
    billedInitialPrice: '9.99',
    transactionId: 'forged-txn-0001',
    ...over,
  });

  it('passes the digest check for any user, bundle, price and transaction id', () => {
    for (const post of [
      forged(),
      forged({ transactionId: 'forged-txn-0002' }),
      forged({ 'X-userId': '33333333-3333-4333-8333-333333333333' }),
      forged({ 'X-bundleId': 'starter_bundle', billedInitialPrice: '4.99' }),
    ]) {
      expect(verifyResponseDigest(post, SALT)).toBe(true);
    }
  });

  it('credits the bundle the post names, at the price the post claims', () => {
    const bundles = { ...BUNDLES, gems_mega: { gems: 3000, bonus: 750, price: 4999 } };
    const credit = saleCredit(forged({ 'X-bundleId': 'gems_mega', billedInitialPrice: '49.99' }), bundles);
    expect(credit.ok).toBe(true);
    expect(credit.rpc).toMatchObject({
      p_user_id: '22222222-2222-4222-8222-222222222222',
      p_bundle_id: 'gems_mega',
      p_gems: 3750,
      p_payment_intent: SUB,
    });
  });

  it('lets the same pair authenticate a clawback of someone else\'s purchase', () => {
    for (const eventType of ['Refund', 'Chargeback', 'Void']) {
      const post = { ...forged(), eventType };
      expect(authenticateWebhook(post, { salt: SALT, allowlist: null, ip: null }).ok, eventType).toBe(true);
    }
  });
});

describe('the webhook function uses this decision layer', () => {
  const source = readFileSync(resolve(process.cwd(), 'supabase/functions/ccbill-webhook/index.ts'), 'utf8');
  // The webhook module and the function, with their comments cut: a comment
  // may name the headers this must never read; code may not.
  const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const code = stripComments(source);
  const moduleCode = stripComments(readFileSync(resolve(process.cwd(), 'supabase/functions/ccbill-webhook/webhook.js'), 'utf8'));

  it('authenticates, then credits or claws back through the existing RPCs', () => {
    const auth = source.indexOf('authenticateWebhook(');
    const route = source.indexOf('routeEvent(');
    const credit = source.indexOf('"fulfill_gem_purchase"');
    const reverse = source.indexOf('"reverse_gem_purchase"');
    expect(auth).toBeGreaterThan(-1);
    expect(auth).toBeLessThan(route);
    expect(route).toBeLessThan(credit);
    expect(credit).toBeLessThan(reverse);
    expect(source).toMatch(/saleCredit\(/);
    expect(source).toMatch(/fulfillmentSuccessResponse\(/);
    expect(source).toMatch(/fulfillmentErrorResponse\(/);
    expect(source).toMatch(/reversalResponse\(/);
    expect(source).toMatch(/SUPABASE_SERVICE_ROLE_KEY/);
    expect(source).not.toMatch(/record_refunded_duplicate/);
  });

  it('refuses an unconfigured deployment before it reads a single byte of the post', () => {
    const ready = code.indexOf('webhookConfigProblem(');
    const read = code.indexOf('readTextBody(');
    expect(ready).toBeGreaterThan(-1);
    expect(ready).toBeLessThan(read);
    // Production is what DENO_ENV says, and the refusal is the same plain 500.
    expect(code).toMatch(/env:\s*Deno\.env\.get\("DENO_ENV"\)/);
    const refusal = code.slice(ready, read);
    expect(refusal).toMatch(/"Webhook not configured",\s*\{\s*status:\s*500\s*\}/);
    // The allowlist is parsed once and the same list is both required and applied.
    expect(code.match(/parseWebhookIps\(/g)).toHaveLength(1);
    expect(code).toMatch(/authenticateWebhook\(payload,\s*\{\s*salt,\s*allowlist,\s*ip\s*\}\)/);
  });

  it('takes the caller\'s address from the one configured header and nowhere else', () => {
    expect(code).toMatch(/clientIpFromHeaders\(req\.headers,\s*Deno\.env\.get\("CCBILL_WEBHOOK_IP_HEADER"\)\)/);
    for (const text of [code, moduleCode]) {
      expect(text).not.toMatch(/['"`]x-real-ip['"`]/i);
      expect(text).not.toMatch(/['"`]x-forwarded-for['"`]/i);
    }
  });

  // Part 4 of the audit's fix (credit only once CCBill confirms the amount) is
  // not built, so the till stays shut by a gate somebody has to read. It is
  // pinned where they will read it: this function's first lines, and the doc.
  it('states the go-live gate where the owner will meet it', () => {
    const head = source.slice(0, source.indexOf('import '));
    const doc = readFileSync(resolve(process.cwd(), 'docs/payments-ccbill.md'), 'utf8');
    for (const text of [head, doc]) {
      expect(text).toMatch(/GO-LIVE GATE/);
      expect(text).toMatch(/DataLink/);
      expect(text).toMatch(/CCBILL_WEBHOOK_IPS/);
      expect(text).toMatch(/subscriptionId/);
    }
    // The doc's box comes before the first setup step, so it is read first.
    expect(doc.indexOf('GO-LIVE GATE')).toBeLessThan(doc.indexOf('## 1. Supabase secrets'));
  });
});
