import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export type PayoutReservationStatus = 'UNRESERVED' | 'RESERVED' | 'SETTLED';
export type PayoutReservationAction = 'CREATE' | 'REUSE' | 'ALREADY_SETTLED';

export interface LifecycleEvent {
  eventType: string;
}

export interface LifecycleEventPage<TEvent extends LifecycleEvent> {
  data: TEvent[];
  nextCursor: string | null;
  head?: { seq: string; eventHash: string } | null;
}

export type EventChainVerifier<TEvent extends LifecycleEvent> = (
  paymentId: string,
  events: readonly TEvent[],
  expectedPrevious: { seq: string; eventHash: string } | null
) =>
  | { ok: true; head: { seq: string; eventHash: string } | null }
  | { ok: false; index: number; reason: string };

export async function listVerifiedPaymentEvents<TEvent extends LifecycleEvent>(
  listPage: (cursor?: string) => Promise<LifecycleEventPage<TEvent>>,
  paymentId: string,
  verifyEventChain: EventChainVerifier<TEvent>,
  maxPages = 100
): Promise<TEvent[]> {
  const events: TEvent[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;
  let previous: { seq: string; eventHash: string } | null = null;
  let pageCount = 0;

  do {
    if (pageCount >= maxPages) {
      throw new Error('DOOIT payment event history exceeds the verification page limit');
    }
    const page = await listPage(cursor);
    const verified = verifyEventChain(paymentId, page.data, previous);
    if (!verified.ok) {
      throw new Error(`DOOIT payment event chain is invalid: ${verified.reason}`);
    }
    previous = verified.head ?? previous;
    events.push(...page.data);
    pageCount += 1;

    if (page.head && previous) {
      const headSequence = BigInt(page.head.seq);
      const verifiedSequence = BigInt(previous.seq);
      if (headSequence < verifiedSequence) {
        throw new Error('DOOIT signed event head is behind the verified payment events');
      }
      if (!page.nextCursor &&
        (page.head.seq !== previous.seq ||
          page.head.eventHash.toLowerCase() !== previous.eventHash.toLowerCase())) {
        throw new Error('DOOIT signed event head does not match the verified payment events');
      }
    } else if (page.head && !previous) {
      throw new Error('DOOIT signed event head has no corresponding verified payment events');
    }

    cursor = page.nextCursor ?? undefined;
    if (cursor && seenCursors.has(cursor)) {
      throw new Error('DOOIT payment event pagination repeated a cursor');
    }
    if (cursor) seenCursors.add(cursor);
  } while (cursor);

  return events;
}

export function missingPaymentAcknowledgements(
  events: readonly LifecycleEvent[],
  requiredEventTypes: readonly string[]
): string[] {
  const available = new Set(events.map((event) => event.eventType));
  return requiredEventTypes.filter((eventType) => !available.has(eventType));
}

export function encryptWebhookSecret(secret: string, keyHex: string): string {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error('DOOIT webhook encryption key must be 32 bytes encoded as 64 hex characters');
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return [
    'v1',
    iv.toString('hex'),
    cipher.getAuthTag().toString('hex'),
    encrypted.toString('hex')
  ].join(':');
}

export function decryptWebhookSecret(envelope: string, keyHex: string): string {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) {
    throw new Error('DOOIT webhook encryption key must be 32 bytes encoded as 64 hex characters');
  }
  const [version, ivHex, tagHex, ciphertextHex, extra] = envelope.split(':');
  if (
    version !== 'v1' ||
    !/^[0-9a-f]{24}$/.test(ivHex ?? '') ||
    !/^[0-9a-f]{32}$/.test(tagHex ?? '') ||
    !/^(?:[0-9a-f]{2})+$/.test(ciphertextHex ?? '') ||
    extra !== undefined
  ) {
    throw new Error('Stored DOOIT webhook secret is invalid');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(keyHex, 'hex'),
    Buffer.from(ivHex!, 'hex')
  );
  decipher.setAuthTag(Buffer.from(tagHex!, 'hex'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex!, 'hex')),
    decipher.final()
  ]).toString('utf8');
}

export interface PayoutGateInput {
  custodyState: string;
  hasTermsHash: boolean;
  hasProtocolTerms: boolean;
  transferType: string | null;
  transferCustomerEmail: string | null;
  transferAmount: string | null;
  expectedCustomerEmail: string;
  expectedAmount: string;
}

export function calculateCryptoCheckoutWindow(
  nowSeconds: number,
  instructionTtlSeconds: number,
  registrationTtlSeconds: number
): { instructionExpiresAt: string; checkoutExpiresAt: Date } {
  if (
    !Number.isSafeInteger(nowSeconds) ||
    !Number.isSafeInteger(instructionTtlSeconds) ||
    !Number.isSafeInteger(registrationTtlSeconds) ||
    !Number.isSafeInteger(registrationTtlSeconds * 2) ||
    nowSeconds <= 0 ||
    registrationTtlSeconds <= 0 ||
    instructionTtlSeconds <= registrationTtlSeconds * 2
  ) {
    throw new Error('DOOIT instruction TTL must leave time for registration and payment');
  }
  const instructionExpiry = nowSeconds + instructionTtlSeconds;
  const checkoutExpiry = instructionExpiry - registrationTtlSeconds * 2;
  if (!Number.isSafeInteger(instructionExpiry) || checkoutExpiry <= nowSeconds) {
    throw new Error('DOOIT checkout window is outside the supported range');
  }
  return {
    instructionExpiresAt: String(instructionExpiry),
    checkoutExpiresAt: new Date(checkoutExpiry * 1000)
  };
}

export function derivePspPinAuthorizationExpiry(
  authorizedAt: string,
  registrationTtlSeconds: string,
  instructionExpiresAt: string
): string {
  if (
    !/^[1-9]\d*$/.test(authorizedAt) ||
    !/^[1-9]\d*$/.test(registrationTtlSeconds) ||
    !/^[1-9]\d*$/.test(instructionExpiresAt)
  ) {
    throw new Error('DOOIT PSP authorization expiry inputs are invalid');
  }
  const authorizedAtSeconds = BigInt(authorizedAt);
  const registrationExpiry = authorizedAtSeconds + BigInt(registrationTtlSeconds);
  const instructionExpiry = BigInt(instructionExpiresAt);
  const validUntil = registrationExpiry < instructionExpiry
    ? registrationExpiry
    : instructionExpiry;
  if (validUntil <= authorizedAtSeconds) {
    throw new Error('DOOIT PSP authorization window has expired');
  }
  return validUntil.toString();
}

export function isCryptoCheckoutExpired(
  expiresAt: Date,
  nowMilliseconds = Date.now()
): boolean {
  return expiresAt.getTime() <= nowMilliseconds;
}

export function canReserveMerchantIntent(input: {
  intentStatus: string;
  intentCheckoutId: string | null;
  checkoutId: string;
  intentExpiresAt: Date;
  nowMilliseconds?: number;
}): boolean {
  if (
    input.intentStatus === 'CRYPTO_CHECKOUT' &&
    input.intentCheckoutId === input.checkoutId
  ) {
    return true;
  }
  return (
    input.intentStatus === 'ACTIVE' &&
    input.intentExpiresAt.getTime() > (input.nowMilliseconds ?? Date.now())
  );
}

export function nextFailedPinAttempt(
  currentAttempts: number,
  maxAttempts: number
): { attempts: number; locked: boolean } {
  const attempts = currentAttempts + 1;
  return { attempts, locked: attempts >= maxAttempts };
}

export function getPayoutGateFailure(input: PayoutGateInput): string | null {
  if (
    input.custodyState !== 'LOCKED' ||
    !input.hasTermsHash ||
    !input.hasProtocolTerms
  ) {
    return 'USDC lock is not confirmed by DOOIT';
  }
  if (
    input.transferType !== 'INDORAX_WITHDRAWAL' ||
    input.transferCustomerEmail !== input.expectedCustomerEmail ||
    input.transferAmount !== input.expectedAmount
  ) {
    return 'Completed XoPay customer credit was not found';
  }
  return null;
}

export function cryptoPayoutIdempotencyKeys(indoraxPaymentId: string) {
  return {
    hold: `xopay-cryptopay:${indoraxPaymentId}:hold`,
    payout: `xopay-cryptopay:${indoraxPaymentId}:payout`
  };
}

export async function registerCryptoPaymentIdempotently<TRegistration, TResponse>(
  register: (registration: TRegistration, idempotencyKey: string) => Promise<TResponse>,
  registration: TRegistration,
  indoraxPaymentId: string
): Promise<TResponse> {
  return register(
    registration,
    `xopay-cryptopay:${indoraxPaymentId}`
  );
}

export function resolvePayoutReservationAction(
  status: PayoutReservationStatus,
  storedWithdrawalId: string | null,
  requestedWithdrawalId: string
): PayoutReservationAction {
  if (status === 'UNRESERVED') {
    if (storedWithdrawalId) {
      throw new Error('Unreserved Crypto Pay checkout already has a withdrawal reference');
    }
    return 'CREATE';
  }

  if (!storedWithdrawalId || storedWithdrawalId !== requestedWithdrawalId) {
    throw new Error('Crypto Pay payout reservation is bound to another withdrawal');
  }

  return status === 'SETTLED' ? 'ALREADY_SETTLED' : 'REUSE';
}
