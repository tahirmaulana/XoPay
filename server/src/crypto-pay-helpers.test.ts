import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateCryptoCheckoutWindow,
  canReserveMerchantIntent,
  cryptoPayoutIdempotencyKeys,
  decryptWebhookSecret,
  derivePspPinAuthorizationExpiry,
  encryptWebhookSecret,
  getPayoutGateFailure,
  isCryptoCheckoutExpired,
  listVerifiedPaymentEvents,
  missingPaymentAcknowledgements,
  nextFailedPinAttempt,
  registerCryptoPaymentIdempotently,
  resolvePayoutReservationAction
} from './crypto-pay-helpers.js';

test('checkout expiry leaves room for DOOIT registration and asset terms', () => {
  const now = 1_900_000_000;
  const window = calculateCryptoCheckoutWindow(now, 900, 300);
  assert.equal(window.instructionExpiresAt, String(now + 900));
  assert.equal(window.checkoutExpiresAt.getTime(), (now + 300) * 1000);
  assert.throws(
    () => calculateCryptoCheckoutWindow(now, 600, 300),
    /leave time for registration and payment/
  );
});

test('PSP PIN authorization expires within both route registration and instruction limits', () => {
  assert.equal(derivePspPinAuthorizationExpiry('1000', '300', '1900'), '1300');
  assert.equal(derivePspPinAuthorizationExpiry('1700', '300', '1900'), '1900');
});

test('a checkout reservation remains payable after the QR expiry, but unrelated checkouts do not', () => {
  const expiredAt = new Date(1_899_999_999_000);
  const common = {
    intentCheckoutId: 'checkout-1',
    checkoutId: 'checkout-1',
    intentExpiresAt: expiredAt,
    nowMilliseconds: 1_900_000_000_000
  };
  assert.equal(
    canReserveMerchantIntent({ ...common, intentStatus: 'CRYPTO_CHECKOUT' }),
    true
  );
  assert.equal(
    canReserveMerchantIntent({
      ...common,
      intentStatus: 'CRYPTO_CHECKOUT',
      checkoutId: 'checkout-2'
    }),
    false
  );
  assert.equal(
    canReserveMerchantIntent({ ...common, intentStatus: 'ACTIVE' }),
    false
  );
});

test('payout reservation replays reuse the reservation without another debit', () => {
  assert.equal(
    resolvePayoutReservationAction('UNRESERVED', null, 'withdrawal-1'),
    'CREATE'
  );
  assert.equal(
    resolvePayoutReservationAction('RESERVED', 'withdrawal-1', 'withdrawal-1'),
    'REUSE'
  );
});

test('settled reservations are idempotent and reject a different withdrawal', () => {
  assert.equal(
    resolvePayoutReservationAction('SETTLED', 'withdrawal-1', 'withdrawal-1'),
    'ALREADY_SETTLED'
  );
  assert.throws(
    () => resolvePayoutReservationAction('RESERVED', 'withdrawal-1', 'withdrawal-2'),
    /bound to another withdrawal/
  );
});

test('registration retries use a stable DOOIT idempotency key', async () => {
  const registrations = new Map<string, { paymentId: string }>();
  const calls: string[] = [];
  const register = async (_payload: unknown, idempotencyKey: string) => {
    calls.push(idempotencyKey);
    const existing = registrations.get(idempotencyKey);
    if (existing) {
      return existing;
    }
    const created = { paymentId: 'dooit-payment-1' };
    registrations.set(idempotencyKey, created);
    return created;
  };

  const first = await registerCryptoPaymentIdempotently(register, {}, 'indorax-1');
  const retry = await registerCryptoPaymentIdempotently(register, {}, 'indorax-1');
  assert.deepEqual(retry, first);
  assert.deepEqual(calls, [
    'xopay-cryptopay:indorax-1',
    'xopay-cryptopay:indorax-1'
  ]);
});

test('payout is gated on a locked DOOIT payment and matching completed credit', () => {
  const base = {
    custodyState: 'LOCKED',
    hasTermsHash: true,
    hasProtocolTerms: true,
    transferType: 'INDORAX_WITHDRAWAL',
    transferCustomerEmail: 'customer@example.test',
    transferAmount: '50000',
    expectedCustomerEmail: 'customer@example.test',
    expectedAmount: '50000'
  };
  assert.equal(getPayoutGateFailure(base), null);
  assert.match(
    getPayoutGateFailure({ ...base, custodyState: 'UNLOCKED' }) ?? '',
    /lock is not confirmed/
  );
  assert.match(
    getPayoutGateFailure({ ...base, transferType: null }) ?? '',
    /customer credit/
  );
});

test('hosted checkout session expiry and PIN attempt limits are bounded', () => {
  const now = 1_900_000_000_000;
  assert.equal(isCryptoCheckoutExpired(new Date(now - 1), now), true);
  assert.equal(isCryptoCheckoutExpired(new Date(now + 1), now), false);
  assert.deepEqual(nextFailedPinAttempt(3, 5), { attempts: 4, locked: false });
  assert.deepEqual(nextFailedPinAttempt(4, 5), { attempts: 5, locked: true });
});

test('payout retries retain stable hold and fact keys after a partial failure', () => {
  assert.deepEqual(cryptoPayoutIdempotencyKeys('indorax-1'), {
    hold: 'xopay-cryptopay:indorax-1:hold',
    payout: 'xopay-cryptopay:indorax-1:payout'
  });
  assert.equal(
    resolvePayoutReservationAction('RESERVED', 'withdrawal-1', 'withdrawal-1'),
    'REUSE'
  );
});

test('payment event listing verifies every page and carries chain state forward', async () => {
  const calls: Array<string | undefined> = [];
  const first = { eventType: 'payment.created', seq: '1', eventHash: '0x01' };
  const second = { eventType: 'payment.locked', seq: '2', eventHash: '0x02' };
  const events = await listVerifiedPaymentEvents(
    async (cursor) => {
      calls.push(cursor);
      return cursor
        ? { data: [second], nextCursor: null }
        : { data: [first], nextCursor: 'next' };
    },
    '0xpayment',
    (_paymentId, pageEvents, previous) => {
      if (pageEvents[0]?.seq !== (previous ? '2' : '1')) {
        return { ok: false, index: 0, reason: 'seq_gap' };
      }
      const event = pageEvents[0];
      return {
        ok: true,
        head: { seq: event!.seq as string, eventHash: event!.eventHash as string }
      };
    }
  );
  assert.deepEqual(calls, [undefined, 'next']);
  assert.deepEqual(events, [first, second]);
  assert.deepEqual(
    missingPaymentAcknowledgements(events, ['payment.created', 'payment.locked']),
    []
  );
  assert.deepEqual(
    missingPaymentAcknowledgements(events, ['payment.resolved']),
    ['payment.resolved']
  );
});

test('payment event acknowledgement uses the installed SDK event-chain verifier', async () => {
  const sdk = await import('@smartdooit/sdk');
  const paymentId = `0x${'1'.repeat(64)}`;
  const event = {
    eventId: '00000000-0000-4000-8000-000000000001',
    eventType: 'payment.locked',
    occurredAt: '2026-01-02T03:04:05.000Z',
    actorRole: 'PSP',
    payload: { custodyState: 'LOCKED' },
    seq: '1',
    prevHash: `0x${'0'.repeat(64)}`
  };
  const eventHash = sdk.eventLogHash({
    paymentId,
    seq: event.seq,
    prevHash: event.prevHash,
    eventId: event.eventId,
    eventType: event.eventType,
    occurredAt: event.occurredAt,
    actorRole: event.actorRole,
    payload: event.payload
  });
  const chainedEvent = { ...event, eventHash };
  const events = await listVerifiedPaymentEvents(
    async () => ({
      data: [chainedEvent],
      nextCursor: null,
      head: { seq: '1', eventHash }
    }),
    paymentId,
    (id, pageEvents, previous) => sdk.verifyEventChain(id, pageEvents, previous)
  );
  assert.deepEqual(
    missingPaymentAcknowledgements(events, ['payment.locked']),
    []
  );
});

test('payment event listing rejects broken chains, cursors, and mismatched signed heads', async () => {
  await assert.rejects(
    listVerifiedPaymentEvents(
      async () => ({ data: [{ eventType: 'payment.locked' }], nextCursor: null }),
      '0xpayment',
      () => ({ ok: false, index: 0, reason: 'seq_gap' })
    ),
    /event chain is invalid/
  );

  await assert.rejects(
    listVerifiedPaymentEvents(
      async () => ({
        data: [{ eventType: 'payment.created' }],
        nextCursor: 'same'
      }),
      '0xpayment',
      () => ({ ok: true, head: null })
    ),
    /repeated a cursor/
  );

  await assert.rejects(
    listVerifiedPaymentEvents(
      async () => ({
        data: [{ eventType: 'payment.created', seq: '1', eventHash: '0x01' }],
        nextCursor: null,
        head: { seq: '1', eventHash: '0x02' }
      }),
      '0xpayment',
      () => ({ ok: true, head: { seq: '1', eventHash: '0x01' } })
    ),
    /signed event head does not match/
  );
});

test('webhook secrets are authenticated-encrypted and reject tampering or invalid keys', () => {
  const key = 'a'.repeat(64);
  const secret = 'a-dooit-webhook-signing-secret';
  const ciphertext = encryptWebhookSecret(secret, key);
  assert.equal(decryptWebhookSecret(ciphertext, key), secret);
  assert.throws(() => decryptWebhookSecret(ciphertext, 'b'.repeat(64)), /Unsupported state|auth/i);
  assert.throws(() => encryptWebhookSecret(secret, 'short'), /32 bytes/);
});
