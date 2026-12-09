import { compare } from 'bcryptjs';
import { createHash, randomBytes } from 'node:crypto';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { authorizeInternalRequest } from './internal-withdrawal-helpers';
import { config } from './config';
import { query, transaction } from './database';
import { verifyQr } from './qr';
import {
  calculateCryptoCheckoutWindow,
  cryptoPayoutIdempotencyKeys,
  decryptWebhookSecret,
  derivePspPinAuthorizationExpiry,
  canReserveMerchantIntent,
  encryptWebhookSecret,
  getPayoutGateFailure,
  isCryptoCheckoutExpired,
  listVerifiedPaymentEvents,
  missingPaymentAcknowledgements,
  nextFailedPinAttempt,
  registerCryptoPaymentIdempotently,
  resolvePayoutReservationAction,
  type PayoutReservationStatus
} from './crypto-pay-helpers';

const router = Router();
type Hex = `0x${string}`;
type Address = `0x${string}`;
interface PspPaymentRegistrationRequest {
  settlementDirection: 'ASSET_TO_FIAT';
  daspPartnerCode: string;
  routeCode: 'QRIS';
  assetReference: string;
  fiatCurrency: 'IDR';
  fiatAmount: string;
  destinationCommitment: string;
  assetQuoteCommitment: string;
  instructionExpiresAt: string;
  customerAccountRef: string;
  clientReference: string;
  pinAuthorization: {
    paymentIntentId: string;
    paymentIntentNonce: string;
    authorizedAt: string;
    validUntil: string;
    nonce: string;
    scopes: string[];
    signature: string;
  };
}
interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}
interface StoredWebhookEndpoint {
  endpoint_id: string;
  endpoint_url: string;
  event_types: string[];
  signing_secret_ciphertext: string;
  enabled: boolean;
}
interface CryptoResolutionPayload {
  fact: Record<string, string>;
  pspSignature: string;
  authorization: {
    paymentId: string;
    termsHash: string;
    pspFactDigest: string;
    outcome: 'RELEASE' | 'REFUND';
    validUntil: string;
    signature: string;
  };
}
const importEsm = new Function(
  'specifier',
  'return import(specifier)'
) as (specifier: string) => Promise<Record<string, any>>;
const checkoutSchema = z.object({
  indoraxPaymentId: z.string().uuid(),
  qr: z.string().min(1).max(4096),
  amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  email: z.string().trim().email().max(254),
  fundingWallet: z.string().regex(/^0x[0-9a-fA-F]{40}$/),
  assetReference: z.string().min(1).max(128),
  assetAmount: z.string().regex(/^[1-9]\d{0,77}$/),
  rate: z.object({
    numerator: z.string().regex(/^[1-9]\d{0,77}$/),
    denominator: z.string().regex(/^[1-9]\d{0,77}$/),
    expiresAt: z.string().regex(/^[1-9]\d{0,19}$/)
  })
});
const cryptoQrResolveSchema = z.object({
  qr: z.string().min(1).max(4096)
});
const pinSchema = z.object({
  pin: z.string().regex(/^\d{8}$/)
});
const payoutSchema = z.object({
  withdrawalId: z.string().uuid()
});
const operatorCredentialSchema = z.object({
  label: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum([
    'credentials:manage',
    'payments:create',
    'payments:read',
    'funding:request_authorization',
    'facts:submit',
    'webhooks:manage',
    'sandbox:simulate'
  ])).min(1).max(7).refine((scopes) => new Set(scopes).size === scopes.length),
  expiresAt: z.string().regex(/^(0|[1-9]\d*)$/).optional()
});
const webhookEventTypes = [
  'payment.created',
  'payment.user_authorized',
  'payment.asset_terms_completed',
  'payment.locked',
  'payment.fiat_held',
  'payment.fact.accepted',
  'payment.resolved',
  'payment.claimable',
  'payment.reconciliation_required'
] as const;
const webhookManagementSchema = z.object({
  eventTypes: z.array(z.enum(webhookEventTypes)).min(1).max(webhookEventTypes.length)
    .refine((eventTypes) => new Set(eventTypes).size === eventTypes.length)
});
const sandboxFixtureSchema = z.object({
  paymentId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  scenario: z.enum(['SUCCESS', 'CLOSED_FAILURE', 'PENDING', 'INVALID', 'EXPIRED', 'DUPLICATE', 'DELAYED'])
});
const webhookEnvelopeSchema = z.object({
  eventId: z.string().uuid(),
  eventType: z.enum(webhookEventTypes),
  occurredAt: z.string().datetime({ offset: true }),
  paymentId: z.string().regex(/^0x[0-9a-fA-F]{64}$/),
  data: z.record(z.unknown())
});

interface CheckoutRow {
  id: string;
  indorax_payment_id: string;
  payment_intent_id: string;
  payment_intent_nonce: string;
  customer_email: string;
  amount: string;
  asset_reference: string;
  asset_amount: string;
  asset_quote_commitment: string;
  rate_numerator: string;
  rate_denominator: string;
  rate_expires_at: string;
  funding_wallet: string;
  destination_commitment: string;
  instruction_expires_at: string;
  checkout_expires_at: Date;
  failed_pin_attempts: number;
  status: string;
  registration_payload: PspPaymentRegistrationRequest | null;
  dooit_payment_id: string | null;
  withdrawal_id: string | null;
  payout_transaction_id: string | null;
  payout_reservation_status: PayoutReservationStatus;
  payout_payer_wallet_id: string | null;
  payout_payee_wallet_id: string | null;
  payout_payer_balance_after: string | null;
  resolution_payload: CryptoResolutionPayload | null;
  merchant_username?: string;
  merchant_display_name?: string;
}

class CryptoPayError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function isInternalRequest(request: Request): boolean {
  return Boolean(
    config.INDORAX_CRYPTOPAY_API_KEY &&
    authorizeInternalRequest(
      request.header('Authorization'),
      config.INDORAX_CRYPTOPAY_API_KEY
    )
  );
}

async function getPspConfiguration() {
  const { DOOIT_API_URL, SMARTDOOIT_API_TOKEN, DOOIT_CHAIN_ID, DOOIT_CONTRACT_ADDRESS, DOOIT_PSP_SIGNER_PRIVATE_KEY } = config;

  if (
    !DOOIT_API_URL ||
    !SMARTDOOIT_API_TOKEN ||
    !config.SMARTDOOIT_PARTNER_CODE ||
    !DOOIT_CHAIN_ID ||
    !DOOIT_CONTRACT_ADDRESS ||
    !DOOIT_PSP_SIGNER_PRIVATE_KEY
  ) {
    throw new CryptoPayError(503, 'DOOIT PSP is not configured');
  }

  const { kit, sdk, pspKit } = await getDooitPspKit();
  return {
    kit,
    sdk,
    pspKit,
    privateKey: DOOIT_PSP_SIGNER_PRIVATE_KEY as Hex,
    domain: {
      chainId: BigInt(DOOIT_CHAIN_ID),
      verifyingContract: DOOIT_CONTRACT_ADDRESS as Address
    }
  };
}

async function getDooitPspKit() {
  if (!config.DOOIT_API_URL || !config.SMARTDOOIT_API_TOKEN) {
    throw new CryptoPayError(503, 'DOOIT partner API is not configured');
  }
  const [sdk, pspKit] = await Promise.all([
    importEsm('@smartdooit/sdk'),
    importEsm('@smartdooit/psp-kit')
  ]);
  return {
    kit: new pspKit.PspKit({
      baseUrl: config.DOOIT_API_URL.replace(/\/+$/, ''),
      token: config.SMARTDOOIT_API_TOKEN
    }),
    sdk,
    pspKit
  };
}

function authorizeOperator(request: Request): void {
  if (!config.DOOIT_OPERATOR_API_KEY) {
    throw new CryptoPayError(503, 'DOOIT operator API is not configured');
  }
  if (!authorizeInternalRequest(
    request.header('Authorization'),
    config.DOOIT_OPERATOR_API_KEY
  )) {
    throw new CryptoPayError(401, 'DOOIT operator authorization required');
  }
}

function requireOperatorIdempotencyKey(request: Request): string {
  const key = request.header('Idempotency-Key')?.trim();
  if (!key || key.length < 16 || key.length > 128) {
    throw new CryptoPayError(400, 'A 16 to 128 character Idempotency-Key is required');
  }
  return key;
}

function dooitConfigurationFailure(error: unknown, operation: string): CryptoPayError {
  if (error instanceof CryptoPayError) return error;
  const problem = error && typeof error === 'object' && 'problem' in error
    ? (error as { problem?: { code?: string } }).problem
    : undefined;
  const code = problem?.code;
  if (code === 'webhook_host_not_approved') {
    return new CryptoPayError(
      503,
      'DOOIT webhook host is not approved. Add this XoPay hostname to the active PSP capability webhookAllowedHosts configuration; XoPay cannot change that protocol-side configuration.'
    );
  }
  if (code === 'webhook_configuration_unavailable') {
    return new CryptoPayError(
      503,
      'DOOIT webhook encryption is not configured on the protocol service; ask its operator to configure it before creating endpoints.'
    );
  }
  if (code === 'insufficient_scope' || code === 'capability_not_granted') {
    return new CryptoPayError(
      403,
      `DOOIT denied ${operation}: the configured credential scope or active partner capability is not granted (${code}).`
    );
  }
  const status = error && typeof error === 'object' && 'status' in error &&
    typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status
    : 502;
  return new CryptoPayError(
    status >= 400 && status < 500 ? status : 502,
    `DOOIT ${operation} failed${code ? ` (${code})` : ''}`
  );
}

async function requestDooitCredentials(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  idempotencyKey?: string
): Promise<unknown> {
  if (!config.DOOIT_API_URL || !config.SMARTDOOIT_API_TOKEN) {
    throw new CryptoPayError(503, 'DOOIT credential management is not configured');
  }
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.SMARTDOOIT_API_TOKEN}`,
    Accept: 'application/json, application/problem+json'
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  let response: globalThis.Response;
  try {
    response = await fetch(
      `${config.DOOIT_API_URL.replace(/\/+$/, '')}${path}`,
      {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000)
      }
    );
  } catch {
    throw new CryptoPayError(502, 'DOOIT credential-management request failed before a response was received');
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  if (!response.ok) {
    const code = payload && typeof payload === 'object' && 'code' in payload &&
      typeof payload.code === 'string'
      ? payload.code
      : undefined;
    if (code === 'insufficient_scope' || code === 'capability_not_granted') {
      throw new CryptoPayError(
        403,
        `DOOIT denied credential management: the configured credential scope or active partner capability is not granted (${code}).`
      );
    }
    throw new CryptoPayError(
      response.status >= 400 && response.status < 500 ? response.status : 502,
      `DOOIT credential management failed${code ? ` (${code})` : ''}`
    );
  }
  return payload;
}

async function getVerifiedPaymentEvents(
  kit: { listPaymentEvents: (paymentId: string, options?: { cursor?: string; limit?: number }) => Promise<any> },
  sdk: Record<string, any>,
  paymentId: string
): Promise<any[]> {
  return listVerifiedPaymentEvents(
    (cursor) => kit.listPaymentEvents(paymentId, {
      ...(cursor ? { cursor } : {}),
      limit: 100
    }),
    paymentId,
    (id, events, previous) => sdk.verifyEventChain(id, events, previous)
  );
}

async function requirePaymentAcknowledgements(
  kit: { listPaymentEvents: (paymentId: string, options?: { cursor?: string; limit?: number }) => Promise<any> },
  sdk: Record<string, any>,
  paymentId: string,
  requiredEventTypes: string[],
  context: string
): Promise<any[]> {
  let events: any[];
  try {
    events = await getVerifiedPaymentEvents(kit, sdk, paymentId);
  } catch {
    throw new CryptoPayError(
      503,
      `DOOIT ${context} event history could not be verified; retry after protocol events are available.`
    );
  }
  const missing = missingPaymentAcknowledgements(events, requiredEventTypes);
  if (missing.length > 0) {
    throw new CryptoPayError(
      503,
      `DOOIT ${context} acknowledgement is pending: ${missing.join(', ')}.`
    );
  }
  return events;
}

function getWebhookReceiverUrl(): string {
  if (!config.CRYPTO_CHECKOUT_PUBLIC_URL) {
    throw new CryptoPayError(503, 'Public XoPay URL is required to manage DOOIT webhooks');
  }
  let origin: URL;
  try {
    origin = new URL(config.CRYPTO_CHECKOUT_PUBLIC_URL);
  } catch {
    throw new CryptoPayError(503, 'Public XoPay URL is invalid');
  }
  if (origin.protocol !== 'https:' || origin.username || origin.password) {
    throw new CryptoPayError(503, 'DOOIT webhook receiver requires a public HTTPS XoPay URL');
  }
  return new URL('/api/dooit/webhooks/crypto-pay', origin).toString();
}

function getWebhookEncryptionKey(): string {
  if (!config.DOOIT_WEBHOOK_ENCRYPTION_KEY) {
    throw new CryptoPayError(
      503,
      'DOOIT_WEBHOOK_ENCRYPTION_KEY must be configured before webhook endpoints can be managed'
    );
  }
  return config.DOOIT_WEBHOOK_ENCRYPTION_KEY;
}

function publicCheckout(checkout: CheckoutRow) {
  return {
    id: checkout.id,
    indoraxPaymentId: checkout.indorax_payment_id,
    status: checkout.status,
    paymentId: checkout.dooit_payment_id,
    instructionExpiresAt: checkout.instruction_expires_at,
    amount: Number(checkout.amount),
    ...(checkout.merchant_username && checkout.merchant_display_name
      ? {
          merchant: {
            username: checkout.merchant_username,
            displayName: checkout.merchant_display_name
          }
        }
      : {}),
    assetQuote: {
      assetReference: checkout.asset_reference,
      assetAmount: checkout.asset_amount,
      fiatCurrency: 'IDR',
      fiatAmount: checkout.amount,
      rate: {
        numerator: checkout.rate_numerator,
        denominator: checkout.rate_denominator,
        expiresAt: checkout.rate_expires_at
      },
      destinationCommitment: checkout.destination_commitment,
      assetQuoteCommitment: checkout.asset_quote_commitment,
      fundingWallet: checkout.funding_wallet
    }
  };
}

function partnerCheckout(checkout: CheckoutRow) {
  return {
    ...publicCheckout(checkout),
    ...(checkout.resolution_payload
      ? { resolution: checkout.resolution_payload }
      : {})
  };
}

function bytes32Commitment(value: string): Hex {
  return `0x${createHash('sha256').update(value).digest('hex')}`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  })[character]!);
}

router.post('/api/crypto-payments/resolve', async (request, response, next) => {
  if (!isInternalRequest(request)) {
    response.status(401).json({ error: 'Partner authorization required' });
    return;
  }

  try {
    const parsed = cryptoQrResolveSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new CryptoPayError(400, 'Invalid XoPay QR');
    }
    const payload = verifyQr(parsed.data.qr);
    if (!payload) {
      throw new CryptoPayError(400, 'Invalid XoPay QR');
    }

    const result = await query<{
      fixed_amount: string | null;
      status: string;
      expires_at: Date;
      username: string;
      display_name: string;
    }>(
      `
        SELECT
          intent.fixed_amount::TEXT,
          intent.status,
          intent.expires_at,
          users.username,
          users.display_name
        FROM payment_intents intent
        JOIN wallets ON wallets.id = intent.payee_wallet_id
        JOIN users ON users.id = wallets.user_id
        WHERE intent.id = $1 AND intent.nonce = $2 AND intent.channel = 'QR'
        LIMIT 1
      `,
      [payload.paymentIntentId, payload.nonce]
    );
    const intent = result.rows[0];
    if (!intent) {
      throw new CryptoPayError(404, 'XoPay QR was not found');
    }
    if (intent.status !== 'ACTIVE' && intent.status !== 'CRYPTO_CHECKOUT') {
      throw new CryptoPayError(409, 'XoPay QR is no longer active');
    }
    if (
      intent.status === 'ACTIVE' &&
      intent.expires_at.getTime() <= Date.now()
    ) {
      throw new CryptoPayError(410, 'XoPay QR has expired');
    }
    if (intent.fixed_amount === null) {
      throw new CryptoPayError(
        400,
        'Crypto Pay requires a merchant QR with a fixed amount'
      );
    }

    const amount = Number(intent.fixed_amount);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new CryptoPayError(409, 'XoPay QR has an invalid payment amount');
    }
    response.json({
      amount,
      merchant: {
        username: intent.username,
        displayName: intent.display_name
      }
    });
  } catch (error) {
    next(error);
  }
});

router.post('/api/crypto-payments/checkouts', async (request, response, next) => {
  if (!isInternalRequest(request)) {
    response.status(401).json({ error: 'Partner authorization required' });
    return;
  }

  try {
    if (!config.CRYPTO_CHECKOUT_PUBLIC_URL) {
      throw new CryptoPayError(503, 'Hosted checkout URL is not configured');
    }
    const parsed = checkoutSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new CryptoPayError(400, 'Invalid Crypto Pay checkout request');
    }
    const input = {
      ...parsed.data,
      email: parsed.data.email.trim().toLowerCase()
    };
    const qrPayload = verifyQr(input.qr);
    if (!qrPayload) {
      throw new CryptoPayError(400, 'Invalid XoPay QR');
    }

    const { sdk } = await getPspConfiguration();
    const result = await transaction(async (client) => {
      await client.query(
        'SELECT pg_advisory_xact_lock(hashtext($1))',
        [input.indoraxPaymentId]
      );
      const existing = await client.query<CheckoutRow>(
        `
          SELECT
            checkout.*,
            users.username AS merchant_username,
            users.display_name AS merchant_display_name
          FROM crypto_payment_checkouts checkout
          JOIN payment_intents intent ON intent.id = checkout.payment_intent_id
          JOIN wallets ON wallets.id = intent.payee_wallet_id
          JOIN users ON users.id = wallets.user_id
          WHERE checkout.indorax_payment_id = $1
          LIMIT 1
        `,
        [input.indoraxPaymentId]
      );
      if (existing.rows[0]) {
        const checkout = existing.rows[0];
        if (
          checkout.payment_intent_id !== qrPayload.paymentIntentId ||
          checkout.payment_intent_nonce !== qrPayload.nonce ||
          checkout.customer_email !== input.email ||
          Number(checkout.amount) !== input.amount
        ) {
          throw new CryptoPayError(409, 'Crypto Pay reference already exists with different details');
        }
        return { checkout, created: false };
      }

      const intentResult = await client.query<{
        id: string;
        nonce: string;
        fixed_amount: string | null;
        status: string;
        expires_at: Date;
        payee_wallet_id: string;
        username: string;
        display_name: string;
      }>(
        `
          SELECT
            intent.id,
            intent.nonce::TEXT,
            intent.fixed_amount::TEXT,
            intent.status,
            intent.expires_at,
            intent.payee_wallet_id,
            users.username,
            users.display_name
          FROM payment_intents intent
          JOIN wallets ON wallets.id = intent.payee_wallet_id
          JOIN users ON users.id = wallets.user_id
          WHERE intent.id = $1 AND intent.nonce = $2 AND intent.channel = 'QR'
          FOR UPDATE
        `,
        [qrPayload.paymentIntentId, qrPayload.nonce]
      );
      const intent = intentResult.rows[0];
      if (!intent || intent.status !== 'ACTIVE' || intent.expires_at.getTime() <= Date.now()) {
        throw new CryptoPayError(409, 'XoPay merchant QR is no longer active');
      }
      if (intent.fixed_amount !== null && Number(intent.fixed_amount) !== input.amount) {
        throw new CryptoPayError(409, 'Payment amount does not match the merchant QR');
      }

      const destinationCommitment = `0x${createHash('sha256')
        .update(`xopay-qr:${intent.payee_wallet_id.toLowerCase()}:${input.amount}`)
        .digest('hex')}`;
      const registrationTtlSeconds = Number(
        sdk.PAYMENT_ROUTE_DEFINITIONS.QRIS.registrationTtlSeconds
      );
      let checkoutWindow: ReturnType<typeof calculateCryptoCheckoutWindow>;
      try {
        checkoutWindow = calculateCryptoCheckoutWindow(
          Math.floor(Date.now() / 1000),
          config.DOOIT_INSTRUCTION_TTL_SECONDS,
          registrationTtlSeconds
        );
      } catch {
        throw new CryptoPayError(
          503,
          'DOOIT instruction TTL must allow registration and payment windows'
        );
      }
      const instructionExpiresAt = checkoutWindow.instructionExpiresAt;
      const checkoutExpiresAt = checkoutWindow.checkoutExpiresAt;
      const assetQuoteCommitment = sdk.assetQuoteCommitment({
        assetReference: input.assetReference,
        assetAmount: input.assetAmount,
        fiatCurrency: 'IDR',
        fiatAmount: String(input.amount),
        destinationCommitment,
        rate: input.rate
      });
      const created = await client.query<CheckoutRow>(
        `
          INSERT INTO crypto_payment_checkouts (
            indorax_payment_id, payment_intent_id, payment_intent_nonce,
            customer_email, amount, asset_reference, asset_amount, asset_quote_commitment,
            rate_numerator, rate_denominator, rate_expires_at,
            funding_wallet, destination_commitment, instruction_expires_at,
            checkout_expires_at
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
          RETURNING *
        `,
        [
          input.indoraxPaymentId,
          intent.id,
          intent.nonce,
          input.email,
          input.amount,
          input.assetReference,
          input.assetAmount,
          assetQuoteCommitment,
          input.rate.numerator,
          input.rate.denominator,
          input.rate.expiresAt,
          input.fundingWallet,
          destinationCommitment,
          instructionExpiresAt,
          checkoutExpiresAt
        ]
      );
      const checkoutRow = created.rows[0];
      const checkout = checkoutRow
        ? {
            ...checkoutRow,
            merchant_username: intent.username,
            merchant_display_name: intent.display_name
          }
        : null;
      if (!checkout) {
        throw new CryptoPayError(409, 'Crypto Pay checkout could not be created');
      }
      const intentReserved = await client.query(
        `
          UPDATE payment_intents
          SET status = 'CRYPTO_CHECKOUT', crypto_checkout_id = $2
          WHERE id = $1 AND status = 'ACTIVE'
        `,
        [intent.id, checkout.id]
      );
      if (intentReserved.rowCount !== 1) {
        throw new CryptoPayError(409, 'XoPay merchant QR was reserved by another payment');
      }
      return { checkout, created: true };
    });
    const { checkout } = result;

    response.status(result.created ? 201 : 200).json({
      checkout: partnerCheckout(checkout),
      checkoutUrl: `${config.CRYPTO_CHECKOUT_PUBLIC_URL}/crypto-pay/checkout/${checkout.id}`
    });
  } catch (error) {
    next(error);
  }
});

router.get('/crypto-pay/checkout/:checkoutId', async (request, response, next) => {
  try {
    const checkoutId = request.params.checkoutId;
    if (!z.string().uuid().safeParse(checkoutId).success) {
      throw new CryptoPayError(404, 'Checkout not found');
    }
    let checkout = await transaction(async (client) => {
      const found = await client.query<CheckoutRow>(
        `
          SELECT checkout.*, account.username AS merchant_username,
            account.display_name AS merchant_display_name
          FROM crypto_payment_checkouts checkout
          JOIN payment_intents intent ON intent.id = checkout.payment_intent_id
          JOIN wallets wallet ON wallet.id = intent.payee_wallet_id
          JOIN users account ON account.id = wallet.user_id
          WHERE checkout.id = $1
          FOR UPDATE OF checkout
        `,
        [checkoutId]
      );
      let row = found.rows[0];
      if (
        row &&
        row.status === 'PENDING_PIN' &&
        (isCryptoCheckoutExpired(row.checkout_expires_at) ||
          row.failed_pin_attempts >= config.CRYPTO_CHECKOUT_PIN_ATTEMPTS)
      ) {
        const expired = isCryptoCheckoutExpired(row.checkout_expires_at);
        const updated = await client.query<CheckoutRow>(
          `
            UPDATE crypto_payment_checkouts
            SET status = 'FAILED',
              failure_reason = CASE WHEN $2 THEN 'CHECKOUT_EXPIRED' ELSE 'PIN_ATTEMPTS_EXHAUSTED' END,
              updated_at = NOW()
            WHERE id = $1 AND status = 'PENDING_PIN'
            RETURNING *
          `,
          [row.id, expired]
        );
        row = updated.rows[0] ?? row;
        await client.query(
          `
            UPDATE payment_intents
            SET status = CASE WHEN expires_at > NOW() THEN 'ACTIVE' ELSE 'EXPIRED' END,
              crypto_checkout_id = NULL
            WHERE id = $1 AND status = 'CRYPTO_CHECKOUT' AND crypto_checkout_id = $2
          `,
          [row.payment_intent_id, row.id]
        );
      }
      return row;
    });
    if (!checkout) {
      throw new CryptoPayError(404, 'Checkout not found');
    }
    const expired = isCryptoCheckoutExpired(checkout.checkout_expires_at);
    const failed = checkout.status === 'FAILED';
    const merchant = escapeHtml(
      `${checkout.merchant_display_name} (@${checkout.merchant_username})`
    );
    const formattedAmount = Number(checkout.amount).toLocaleString('id-ID');
    const formHtml = expired || failed || checkout.status !== 'PENDING_PIN'
      ? `<p id="message" role="status">${expired ? 'This hosted checkout has expired.' : failed ? 'This hosted checkout is locked or failed.' : 'This checkout has already been authorized or is no longer payable.'}</p>`
      : `<form id="form">
          <label for="pin">XoPay transaction PIN</label>
          <input id="pin" name="pin" type="password" inputmode="numeric" autocomplete="current-password" maxlength="8" pattern="[0-9]{8}" required>
          <button id="submit" type="submit">Authorize payment</button>
        </form>
        <p id="message" role="status"></p>`;
    response.type('html').send(`<!doctype html>
      <html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
      <title>XoPay hosted checkout</title>
      <style>
        body{font:16px system-ui;background:#f4f7fa;color:#14212b;margin:0;padding:24px}
        main{max-width:420px;margin:8vh auto;background:white;border-radius:20px;padding:28px;box-shadow:0 12px 40px #10283818}
        label{display:block;margin:20px 0 8px}input,button{box-sizing:border-box;width:100%;padding:14px;border:1px solid #ccd5dc;border-radius:10px;font:inherit}
        button{margin-top:16px;border:0;background:#087f8c;color:white;font-weight:700}p{line-height:1.5;color:#53636e}
        #message{min-height:24px}
      </style>
      <main>
        <h1>Pay with XoPay</h1>
        <p>Authorize the QR payment securely on XoPay. Your PIN is sent only to XoPay.</p>
        <section>
          <p>Merchant: <strong>${merchant}</strong></p>
          <p>Amount: <strong>${formattedAmount} IDR</strong></p>
          <p>Checkout expires: <strong>${escapeHtml(checkout.checkout_expires_at.toISOString())}</strong></p>
        </section>
        ${formHtml}
      </main>
      <script>
        const form=document.querySelector('#form'),button=document.querySelector('#submit'),message=document.querySelector('#message');
        if(form)form.addEventListener('submit',async(event)=>{
          event.preventDefault();button.disabled=true;message.textContent='Verifying with XoPay…';
          try{
            const response=await fetch('/api/crypto-payments/checkouts/${checkoutId}/authorize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pin:document.querySelector('#pin').value})});
            const body=await response.json();if(!response.ok)throw new Error(body.error||'Authorization failed');
            form.remove();message.textContent='XoPay PIN verified. Return to INDORAX and continue the USDC lock.';
          }catch(error){message.textContent=error instanceof Error?error.message:'Authorization failed';document.querySelector('#pin').value='';button.disabled=false;}
        });
      </script></html>`);
  } catch (error) {
    next(error);
  }
});

router.post('/api/crypto-payments/checkouts/:checkoutId/authorize', async (request, response, next) => {
  try {
    const checkoutId = request.params.checkoutId;
    if (!z.string().uuid().safeParse(checkoutId).success) {
      throw new CryptoPayError(404, 'Checkout not found');
    }
    const parsed = pinSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new CryptoPayError(400, 'Enter the 8-digit XoPay PIN');
    }
    const { kit, privateKey, domain, pspKit, sdk } = await getPspConfiguration();

    const prepared = await transaction(async (client) => {
      const result = await client.query<CheckoutRow>(
        'SELECT * FROM crypto_payment_checkouts WHERE id = $1 FOR UPDATE',
        [checkoutId]
      );
      const checkout = result.rows[0];
      if (!checkout) {
        throw new CryptoPayError(404, 'Checkout not found');
      }
      if (
        checkout.status === 'AUTHORIZED' ||
        checkout.status === 'PAYOUT_PENDING' ||
        checkout.status === 'RESOLUTION_PENDING' ||
        checkout.status === 'COMPLETED'
      ) {
        return { checkout, registration: checkout.registration_payload };
      }
      if (checkout.status === 'REGISTERING' && checkout.registration_payload) {
        return { checkout, registration: checkout.registration_payload };
      }
      if (checkout.status !== 'PENDING_PIN') {
        throw new CryptoPayError(409, 'Checkout is no longer payable');
      }
      if (isCryptoCheckoutExpired(checkout.checkout_expires_at)) {
        await client.query(
          `
            UPDATE crypto_payment_checkouts
            SET status = 'FAILED', failure_reason = 'CHECKOUT_EXPIRED', updated_at = NOW()
            WHERE id = $1 AND status = 'PENDING_PIN'
          `,
          [checkout.id]
        );
        await client.query(
          `
            UPDATE payment_intents
            SET status = CASE WHEN expires_at > NOW() THEN 'ACTIVE' ELSE 'EXPIRED' END,
              crypto_checkout_id = NULL
            WHERE id = $1 AND status = 'CRYPTO_CHECKOUT' AND crypto_checkout_id = $2
          `,
          [checkout.payment_intent_id, checkout.id]
        );
        return {
          checkout: { ...checkout, status: 'FAILED' },
          registration: null,
          error: {
            status: 410,
            message: 'Hosted checkout has expired'
          }
        };
      }
      if (checkout.failed_pin_attempts >= config.CRYPTO_CHECKOUT_PIN_ATTEMPTS) {
        await client.query(
          `
            UPDATE crypto_payment_checkouts
            SET status = 'FAILED', failure_reason = 'PIN_ATTEMPTS_EXHAUSTED', updated_at = NOW()
            WHERE id = $1 AND status = 'PENDING_PIN'
          `,
          [checkout.id]
        );
        await client.query(
          `
            UPDATE payment_intents
            SET status = CASE WHEN expires_at > NOW() THEN 'ACTIVE' ELSE 'EXPIRED' END,
              crypto_checkout_id = NULL
            WHERE id = $1 AND status = 'CRYPTO_CHECKOUT' AND crypto_checkout_id = $2
          `,
          [checkout.payment_intent_id, checkout.id]
        );
        return {
          checkout: { ...checkout, status: 'FAILED' },
          registration: null,
          error: {
            status: 429,
            message: 'Hosted checkout is locked after too many failed PIN attempts'
          }
        };
      }

      const payerResult = await client.query<{
        id: string;
        pin_hash: string;
        status: string;
      }>(
        `
          SELECT account.id, account.pin_hash, account.status
          FROM user_identities identity
          JOIN users account ON account.id = identity.user_id
          WHERE identity.provider = 'GOOGLE'
            AND identity.email_verified = TRUE
            AND LOWER(BTRIM(identity.email)) = $1
          LIMIT 2
        `,
        [checkout.customer_email]
      );
      const payer = payerResult.rows[0];
      if (payerResult.rows.length !== 1 || !payer || payer.status !== 'ACTIVE' || !(await compare(parsed.data.pin, payer.pin_hash))) {
        const { attempts: failedAttempts, locked } = nextFailedPinAttempt(
          checkout.failed_pin_attempts,
          config.CRYPTO_CHECKOUT_PIN_ATTEMPTS
        );
        await client.query(
          `
            UPDATE crypto_payment_checkouts
            SET failed_pin_attempts = $2,
              status = CASE WHEN $3 THEN 'FAILED' ELSE status END,
              failure_reason = CASE WHEN $3 THEN 'PIN_ATTEMPTS_EXHAUSTED' ELSE failure_reason END,
              updated_at = NOW()
            WHERE id = $1 AND status = 'PENDING_PIN'
          `,
          [checkout.id, failedAttempts, locked]
        );
        if (locked) {
          await client.query(
            `
              UPDATE payment_intents
              SET status = CASE WHEN expires_at > NOW() THEN 'ACTIVE' ELSE 'EXPIRED' END,
                crypto_checkout_id = NULL
              WHERE id = $1 AND status = 'CRYPTO_CHECKOUT' AND crypto_checkout_id = $2
            `,
            [checkout.payment_intent_id, checkout.id]
          );
        }
        return {
          checkout: {
            ...checkout,
            failed_pin_attempts: failedAttempts,
            status: locked ? 'FAILED' : checkout.status
          },
          registration: null,
          error: {
            status: locked ? 429 : 401,
            message: locked
              ? 'Hosted checkout is locked after too many failed PIN attempts'
              : `XoPay PIN is incorrect or account is unavailable. ${config.CRYPTO_CHECKOUT_PIN_ATTEMPTS - failedAttempts} attempts remain.`
          }
        };
      }

      const registration = {
        settlementDirection: 'ASSET_TO_FIAT' as const,
        daspPartnerCode: config.SMARTDOOIT_PARTNER_CODE!,
        routeCode: 'QRIS' as const,
        assetReference: checkout.asset_reference,
        fiatCurrency: 'IDR',
        fiatAmount: checkout.amount,
        destinationCommitment: checkout.destination_commitment,
        assetQuoteCommitment: checkout.asset_quote_commitment,
        instructionExpiresAt: checkout.instruction_expires_at,
        customerAccountRef: checkout.customer_email,
        clientReference: checkout.indorax_payment_id
      };
      const now = String(Math.floor(Date.now() / 1000));
      let validUntil: string;
      try {
        validUntil = derivePspPinAuthorizationExpiry(
          now,
          sdk.PAYMENT_ROUTE_DEFINITIONS.QRIS.registrationTtlSeconds,
          checkout.instruction_expires_at
        );
      } catch {
        throw new CryptoPayError(409, 'DOOIT registration authorization window has expired');
      }
      const signed = await pspKit.signPspPinAuthorization({
        registration,
        authorization: {
          paymentIntentId: checkout.payment_intent_id,
          paymentIntentNonce: checkout.payment_intent_nonce,
          authorizedAt: now,
          validUntil,
          nonce: BigInt(`0x${randomBytes(32).toString('hex')}`).toString(),
          scopes: ['LOCK', 'WITHDRAWAL', 'PAYOUT', 'PAYBACK']
        },
        privateKey,
        domain
      });
      await client.query(
        `
          UPDATE crypto_payment_checkouts
          SET status = 'REGISTERING', registration_payload = $2, updated_at = NOW()
          WHERE id = $1
        `,
        [checkout.id, JSON.stringify(signed)]
      );
      return { checkout, registration: signed };
    });

    if ('error' in prepared && prepared.error) {
      throw new CryptoPayError(prepared.error.status, prepared.error.message);
    }

    if (
      prepared.checkout.status === 'AUTHORIZED' ||
      prepared.checkout.status === 'PAYOUT_PENDING' ||
      prepared.checkout.status === 'RESOLUTION_PENDING' ||
      prepared.checkout.status === 'COMPLETED'
    ) {
      response.json({ checkout: publicCheckout(prepared.checkout) });
      return;
    }
    const registration = prepared.registration;
    if (!registration) {
      throw new CryptoPayError(409, 'PIN authorization is not available for this checkout');
    }
    const payment = await registerCryptoPaymentIdempotently<
      PspPaymentRegistrationRequest,
      { paymentId: string }
    >(
      (payload: PspPaymentRegistrationRequest, key: string) =>
        kit.registerPayment(payload, key),
      registration,
      prepared.checkout.indorax_payment_id
    );
    await requirePaymentAcknowledgements(
      kit,
      sdk,
      payment.paymentId,
      ['payment.created'],
      'payment registration'
    );
    const updated = await query<CheckoutRow>(
      `
        UPDATE crypto_payment_checkouts
        SET status = 'AUTHORIZED', dooit_payment_id = $2, updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `,
      [prepared.checkout.id, payment.paymentId]
    );
    response.json({ checkout: publicCheckout(updated.rows[0]!) });
  } catch (error) {
    next(error);
  }
});

router.get('/api/crypto-payments/checkouts/:checkoutId', async (request, response, next) => {
  if (!isInternalRequest(request)) {
    response.status(401).json({ error: 'Partner authorization required' });
    return;
  }
  try {
    const found = await query<CheckoutRow>(
      `
        SELECT
          checkout.*,
          users.username AS merchant_username,
          users.display_name AS merchant_display_name
        FROM crypto_payment_checkouts checkout
        JOIN payment_intents intent ON intent.id = checkout.payment_intent_id
        JOIN wallets ON wallets.id = intent.payee_wallet_id
        JOIN users ON users.id = wallets.user_id
        WHERE checkout.id = $1
        LIMIT 1
      `,
      [request.params.checkoutId]
    );
    if (!found.rows[0]) {
      throw new CryptoPayError(404, 'Checkout not found');
    }
    let checkout = found.rows[0];
    if (
      checkout.status === 'AUTHORIZED' &&
      checkout.payout_reservation_status === 'UNRESERVED' &&
      checkout.dooit_payment_id
    ) {
      const { kit, sdk } = await getDooitPspKit();
      const payment = await kit.getPayment(checkout.dooit_payment_id);
      if (payment.custodyState === 'REFUNDED') {
        const requiredEvents = [
          'payment.created',
          'payment.asset_terms_completed',
          'payment.user_authorized',
          'payment.locked',
          'payment.resolved'
        ];
        const events = await requirePaymentAcknowledgements(
          kit,
          sdk,
          payment.paymentId,
          requiredEvents,
          'refunded asset-to-fiat lifecycle'
        );
        if (events.some((event) => event.eventType === 'payment.claimable')) {
          await requirePaymentAcknowledgements(
            kit,
            sdk,
            payment.paymentId,
            [...requiredEvents.slice(0, -1), 'payment.claimable', 'payment.resolved'],
            'claimable refunded asset-to-fiat lifecycle'
          );
        }
        checkout = await transaction(async (client) => {
          const failed = await client.query<CheckoutRow>(
            `
              UPDATE crypto_payment_checkouts
              SET status = 'FAILED', failure_reason = 'DOOIT_REFUNDED', updated_at = NOW()
              WHERE id = $1 AND status = 'AUTHORIZED'
                AND payout_reservation_status = 'UNRESERVED'
              RETURNING *
            `,
            [checkout.id]
          );
          if (failed.rows[0]) {
            await client.query(
              `
                UPDATE payment_intents
                SET status = CASE WHEN expires_at > NOW() THEN 'ACTIVE' ELSE 'EXPIRED' END,
                  crypto_checkout_id = NULL
                WHERE id = $1 AND status = 'CRYPTO_CHECKOUT' AND crypto_checkout_id = $2
              `,
              [checkout.payment_intent_id, checkout.id]
            );
          }
          return failed.rows[0] ?? checkout;
        });
      }
    }
    if (checkout.status === 'RESOLUTION_PENDING' && checkout.dooit_payment_id) {
      const { kit, sdk } = await getDooitPspKit();
      const payment = await kit.getPayment(checkout.dooit_payment_id);
      if (payment.custodyState === 'RELEASED') {
        const requiredEvents = [
          'payment.created',
          'payment.asset_terms_completed',
          'payment.user_authorized',
          'payment.locked',
          'payment.fiat_held',
          'payment.fact.accepted',
          'payment.resolved'
        ];
        const events = await requirePaymentAcknowledgements(
          kit,
          sdk,
          payment.paymentId,
          requiredEvents,
          'resolved asset-to-fiat lifecycle'
        );
        if (events.some((event) => event.eventType === 'payment.claimable')) {
          await requirePaymentAcknowledgements(
            kit,
            sdk,
            payment.paymentId,
            [...requiredEvents.slice(0, -1), 'payment.claimable', 'payment.resolved'],
            'claimable resolved asset-to-fiat lifecycle'
          );
        }
        const completed = await query<CheckoutRow>(
          `
            UPDATE crypto_payment_checkouts
            SET status = 'COMPLETED', updated_at = NOW()
            WHERE id = $1 AND status = 'RESOLUTION_PENDING'
            RETURNING *
          `,
          [checkout.id]
        );
        checkout = completed.rows[0] ?? checkout;
      }
    }
    response.json({ checkout: partnerCheckout(checkout) });
  } catch (error) {
    next(error);
  }
});

const maxPostgresBigint = 9_223_372_036_854_775_807n;

async function reserveCustomerPayout(
  checkoutId: string,
  withdrawalId: string
): Promise<PayoutReservationStatus> {
  return transaction(async (client) => {
    const checkoutResult = await client.query<CheckoutRow>(
      'SELECT * FROM crypto_payment_checkouts WHERE id = $1 FOR UPDATE',
      [checkoutId]
    );
    const checkout = checkoutResult.rows[0];
    if (!checkout) {
      throw new CryptoPayError(404, 'Checkout not found');
    }

    const action = resolvePayoutReservationAction(
      checkout.payout_reservation_status,
      checkout.withdrawal_id,
      withdrawalId
    );
    if (action === 'REUSE') {
      return 'RESERVED';
    }
    if (action === 'ALREADY_SETTLED') {
      return 'SETTLED';
    }
    if (checkout.status === 'PAYOUT_PENDING' && checkout.withdrawal_id) {
      throw new CryptoPayError(
        409,
        'Legacy payout hold requires manual reconciliation before safe retry'
      );
    }
    if (checkout.status !== 'AUTHORIZED' && checkout.status !== 'PAYOUT_PENDING') {
      throw new CryptoPayError(409, 'Hosted checkout is not ready for merchant payout');
    }

    const intentResult = await client.query<{
      status: string;
      crypto_checkout_id: string | null;
      fixed_amount: string | null;
      expires_at: Date;
      payee_wallet_id: string;
    }>(
      `
        SELECT status, crypto_checkout_id::TEXT, fixed_amount::TEXT, expires_at, payee_wallet_id
        FROM payment_intents
        WHERE id = $1
        FOR UPDATE
      `,
      [checkout.payment_intent_id]
    );
    const intent = intentResult.rows[0];
    if (
      !intent ||
      !canReserveMerchantIntent({
        intentStatus: intent.status,
        intentCheckoutId: intent.crypto_checkout_id,
        checkoutId: checkout.id,
        intentExpiresAt: intent.expires_at
      }) ||
      (intent.fixed_amount !== null && intent.fixed_amount !== checkout.amount)
    ) {
      throw new CryptoPayError(409, 'Merchant QR is no longer payable');
    }

    const payerResult = await client.query<{
      id: string;
      user_id: string;
    }>(
      `
        SELECT wallet.id, account.id AS user_id
        FROM user_identities identity
        JOIN users account ON account.id = identity.user_id
        JOIN wallets wallet ON wallet.user_id = account.id AND wallet.currency = 'IDR'
        WHERE identity.provider = 'GOOGLE'
          AND identity.email_verified = TRUE
          AND LOWER(BTRIM(identity.email)) = $1
          AND account.status = 'ACTIVE'
        LIMIT 2
      `,
      [checkout.customer_email]
    );
    if (payerResult.rows.length !== 1 || !payerResult.rows[0]) {
      throw new CryptoPayError(409, 'XoPay customer wallet is unavailable');
    }
    const payerId = payerResult.rows[0].id;
    const payeeId = intent.payee_wallet_id;
    if (payerId === payeeId) {
      throw new CryptoPayError(409, 'Customer and merchant wallets must be different');
    }

    const walletIds = [payerId, payeeId].sort();
    const walletResult = await client.query<{
      id: string;
      balance: string;
    }>(
      `
        SELECT wallet.id, wallet.balance::TEXT
        FROM wallets wallet
        JOIN users account ON account.id = wallet.user_id
        WHERE wallet.id = ANY($1::UUID[])
          AND wallet.currency = 'IDR'
          AND account.status = 'ACTIVE'
        ORDER BY wallet.id
        FOR UPDATE OF wallet
      `,
      [walletIds]
    );
    if (walletResult.rows.length !== 2) {
      throw new CryptoPayError(409, 'XoPay payout wallets are unavailable');
    }
    const balances = new Map(
      walletResult.rows.map((wallet) => [wallet.id, BigInt(wallet.balance)])
    );
    const payerBalance = balances.get(payerId);
    if (payerBalance === undefined) {
      throw new CryptoPayError(409, 'XoPay customer wallet is unavailable');
    }
    const amount = BigInt(checkout.amount);
    if (payerBalance < amount) {
      throw new CryptoPayError(409, 'Customer XoPay balance is insufficient for the merchant payout');
    }
    const payerBalanceAfter = payerBalance - amount;
    await client.query(
      `
        UPDATE wallets
        SET balance = $2, version = version + 1, updated_at = NOW()
        WHERE id = $1
      `,
      [payerId, payerBalanceAfter.toString()]
    );
    const intentUpdated = await client.query(
      `
        UPDATE payment_intents
        SET status = 'CRYPTO_PENDING', crypto_checkout_id = $2
        WHERE id = $1 AND (
          (status = 'CRYPTO_CHECKOUT' AND crypto_checkout_id = $2)
          OR (status = 'ACTIVE' AND expires_at > NOW())
        )
      `,
      [checkout.payment_intent_id, checkout.id]
    );
    if (intentUpdated.rowCount !== 1) {
      throw new CryptoPayError(409, 'Merchant QR was reserved by another payment');
    }
    await client.query(
      `
        UPDATE crypto_payment_checkouts
        SET status = 'PAYOUT_PENDING',
          withdrawal_id = $2,
          payout_reservation_status = 'RESERVED',
          payout_payer_wallet_id = $3,
          payout_payee_wallet_id = $4,
          payout_payer_balance_after = $5,
          updated_at = NOW()
        WHERE id = $1 AND payout_reservation_status = 'UNRESERVED'
      `,
      [
        checkout.id,
        withdrawalId,
        payerId,
        payeeId,
        payerBalanceAfter.toString()
      ]
    );
    return 'RESERVED';
  });
}

async function settleReservedCustomerPayout(
  checkoutId: string,
  withdrawalId: string
): Promise<{ id: string; createdAt: Date }> {
  return transaction(async (client) => {
    const checkoutResult = await client.query<CheckoutRow>(
      'SELECT * FROM crypto_payment_checkouts WHERE id = $1 FOR UPDATE',
      [checkoutId]
    );
    const checkout = checkoutResult.rows[0];
    if (!checkout) {
      throw new CryptoPayError(404, 'Checkout not found');
    }
    const action = resolvePayoutReservationAction(
      checkout.payout_reservation_status,
      checkout.withdrawal_id,
      withdrawalId
    );
    if (action === 'ALREADY_SETTLED' && checkout.payout_transaction_id) {
      const existing = await client.query<{ created_at: Date }>(
        'SELECT created_at FROM transactions WHERE id = $1',
        [checkout.payout_transaction_id]
      );
      if (!existing.rows[0]) {
        throw new CryptoPayError(503, 'Settled payout transaction could not be recovered');
      }
      return {
        id: checkout.payout_transaction_id,
        createdAt: existing.rows[0].created_at
      };
    }
    if (
      action !== 'REUSE' ||
      !checkout.payout_payer_wallet_id ||
      !checkout.payout_payee_wallet_id ||
      checkout.payout_payer_balance_after === null
    ) {
      throw new CryptoPayError(409, 'A customer payout reservation is required before settlement');
    }

    const intentResult = await client.query<{
      status: string;
      crypto_checkout_id: string | null;
    }>(
      'SELECT status, crypto_checkout_id::TEXT FROM payment_intents WHERE id = $1 FOR UPDATE',
      [checkout.payment_intent_id]
    );
    if (
      intentResult.rows[0]?.status !== 'CRYPTO_PENDING' ||
      intentResult.rows[0]?.crypto_checkout_id !== checkout.id
    ) {
      throw new CryptoPayError(409, 'Merchant QR reservation is not active');
    }
    const payeeResult = await client.query<{ balance: string }>(
      'SELECT balance::TEXT FROM wallets WHERE id = $1 FOR UPDATE',
      [checkout.payout_payee_wallet_id]
    );
    const payeeBalance = payeeResult.rows[0]
      ? BigInt(payeeResult.rows[0].balance)
      : undefined;
    if (payeeBalance === undefined) {
      throw new CryptoPayError(409, 'Merchant wallet is unavailable');
    }
    const amount = BigInt(checkout.amount);
    const payeeBalanceAfter = payeeBalance + amount;
    if (payeeBalanceAfter > maxPostgresBigint) {
      throw new CryptoPayError(409, 'Merchant balance exceeds the supported wallet range');
    }
    await client.query(
      `
        UPDATE wallets
        SET balance = $2, version = version + 1, updated_at = NOW()
        WHERE id = $1
      `,
      [checkout.payout_payee_wallet_id, payeeBalanceAfter.toString()]
    );
    const completed = await client.query<{ id: string; created_at: Date }>(
      `
        INSERT INTO transactions (payment_intent_id, payer_wallet_id, payee_wallet_id, amount)
        VALUES ($1, $2, $3, $4)
        RETURNING id, created_at
      `,
      [
        checkout.payment_intent_id,
        checkout.payout_payer_wallet_id,
        checkout.payout_payee_wallet_id,
        checkout.amount
      ]
    );
    const payoutTransaction = completed.rows[0];
    if (!payoutTransaction) {
      throw new Error('XoPay Crypto Pay ledger transfer failed');
    }
    await client.query(
      `
        INSERT INTO ledger_entries (transaction_id, wallet_id, direction, amount, balance_after)
        VALUES
          ($1, $2, 'DEBIT', $4, $5),
          ($1, $3, 'CREDIT', $4, $6)
      `,
      [
        payoutTransaction.id,
        checkout.payout_payer_wallet_id,
        checkout.payout_payee_wallet_id,
        checkout.amount,
        checkout.payout_payer_balance_after,
        payeeBalanceAfter.toString()
      ]
    );
    await client.query(
      `UPDATE payment_intents SET status = 'PAID', paid_at = NOW() WHERE id = $1 AND status = 'CRYPTO_PENDING'`,
      [checkout.payment_intent_id]
    );
    await client.query(
      `
        UPDATE crypto_payment_checkouts
        SET payout_transaction_id = $2,
          payout_reservation_status = 'SETTLED',
          updated_at = NOW()
        WHERE id = $1
      `,
      [checkout.id, payoutTransaction.id]
    );
    return { id: payoutTransaction.id, createdAt: payoutTransaction.created_at };
  });
}

router.post('/api/crypto-payments/checkouts/:checkoutId/payout', async (request, response, next) => {
  if (!isInternalRequest(request)) {
    response.status(401).json({ error: 'Partner authorization required' });
    return;
  }

  try {
    const checkoutId = request.params.checkoutId;
    const parsed = payoutSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new CryptoPayError(400, 'Invalid withdrawal reference');
    }
    const { kit, privateKey, domain, pspKit, sdk } = await getPspConfiguration();
    const initial = await query<CheckoutRow>(
      'SELECT * FROM crypto_payment_checkouts WHERE id = $1 LIMIT 1',
      [checkoutId]
    );
    const checkout = initial.rows[0];
    if (!checkout || !checkout.dooit_payment_id) {
      throw new CryptoPayError(404, 'Authorized Crypto Pay checkout not found');
    }
    if (checkout.status === 'COMPLETED' || checkout.status === 'RESOLUTION_PENDING') {
      response.json({ checkout: partnerCheckout(checkout) });
      return;
    }
    if (checkout.status !== 'AUTHORIZED' && checkout.status !== 'PAYOUT_PENDING') {
      throw new CryptoPayError(409, 'Hosted checkout has not authorized the payment');
    }

    const payment = await kit.getPayment(checkout.dooit_payment_id);
    await requirePaymentAcknowledgements(
      kit,
      sdk,
      payment.paymentId,
      [
        'payment.created',
        'payment.asset_terms_completed',
        'payment.user_authorized',
        'payment.locked'
      ],
      'asset-to-fiat lifecycle'
    );
    const transferResult = await query<{
      reference_key: string;
      transfer_type: string;
      customer_email: string;
      amount: string;
      created_at: Date;
    }>(
      `
        SELECT reference_key, transfer_type, customer_email, amount::TEXT, created_at
        FROM internal_transfers
        WHERE reference_key = $1
        LIMIT 1
      `,
      [parsed.data.withdrawalId]
    );
    const transfer = transferResult.rows[0];
    const gateFailure = getPayoutGateFailure({
      custodyState: payment.custodyState,
      hasTermsHash: Boolean(payment.termsHash),
      hasProtocolTerms: Boolean(payment.protocolTermsEnvelope),
      transferType: transfer?.transfer_type ?? null,
      transferCustomerEmail: transfer?.customer_email ?? null,
      transferAmount: transfer?.amount ?? null,
      expectedCustomerEmail: checkout.customer_email,
      expectedAmount: checkout.amount
    });
    if (gateFailure) {
      throw new CryptoPayError(409, gateFailure);
    }

    const terms = payment.protocolTermsEnvelope.terms;
    if (!payment.pairingId) {
      throw new CryptoPayError(409, 'DOOIT PSP/DASP pairing is unavailable');
    }
    const nowSeconds = Math.floor(Date.now() / 1000);
    const observedAt = String(Math.floor(transfer!.created_at.getTime() / 1000));
    const validUntil = String(Number(terms.longStopAt));
    if (Number(validUntil) <= nowSeconds || Number(validUntil) < Number(observedAt)) {
      throw new CryptoPayError(409, 'DOOIT payout authorization has expired');
    }
    const holdRequest = await pspKit.signPspFiatHold({
      hold: {
        paymentId: payment.paymentId,
        termsHash: payment.termsHash,
        executionTermsHash: terms.executionTermsHash,
        pairingId: payment.pairingId,
        creditedAmount: checkout.amount,
        pspTransactionReference: bytes32Commitment(`indorax-withdrawal:${parsed.data.withdrawalId}`),
        observedAt,
        validUntil
      },
      privateKey,
      domain
    });
    const reservationStatus = await reserveCustomerPayout(
      checkout.id,
      parsed.data.withdrawalId
    );
    const keys = cryptoPayoutIdempotencyKeys(checkout.indorax_payment_id);
    let hold: { holdDigest: string };
    try {
      hold = await kit.submitFiatHold(
        payment.paymentId,
        holdRequest,
        keys.hold
      );
      await requirePaymentAcknowledgements(
        kit,
        sdk,
        payment.paymentId,
        ['payment.fiat_held'],
        'fiat hold'
      );
    } catch {
      throw new CryptoPayError(
        503,
        'Customer funds are reserved; DOOIT hold confirmation is pending. Retry this payout to recover safely.'
      );
    }

    let payout: { id: string; createdAt: Date };
    try {
      payout = await settleReservedCustomerPayout(
        checkout.id,
        parsed.data.withdrawalId
      );
      const observedPayoutAt = String(Math.floor(payout.createdAt.getTime() / 1000));
      const reference = bytes32Commitment(`xopay-payout:${payout.id}`);
      const evidence = {
        kind: 'PAYOUT_COMPLETED' as const,
        paymentId: payment.paymentId,
        termsHash: payment.termsHash!,
        holdDigest: hold.holdDigest,
        payoutReference: reference
      };
      const factRequest = await pspKit.signPspFact({
        fact: {
          paymentId: payment.paymentId,
          termsHash: payment.termsHash!,
          executionTermsHash: terms.executionTermsHash,
          evidenceSchemaVersion: terms.evidenceSchemaVersion,
          closureReference: reference,
          factClass: 'SUCCESS',
          fiatAmount: checkout.amount,
          nativeTransactionReference: reference,
          observedAt: observedPayoutAt,
          closureAt: observedPayoutAt,
          validUntil
        },
        evidence,
        privateKey,
        domain
      });
      const factSubmission = await kit.submitFact(
        payment.paymentId,
        factRequest,
        keys.payout
      );
      await requirePaymentAcknowledgements(
        kit,
        sdk,
        payment.paymentId,
        ['payment.fact.accepted'],
        'payout fact'
      );
      if (
        !factRequest.fact ||
        typeof factRequest.signature !== 'string' ||
        !factSubmission.resolutionAuthorization
      ) {
        throw new CryptoPayError(
          502,
          'DOOIT accepted the payout fact without returning resolution data'
        );
      }
      const resolutionPayload: CryptoResolutionPayload = {
        fact: factRequest.fact,
        pspSignature: factRequest.signature,
        authorization: factSubmission.resolutionAuthorization
      };
      const awaitingResolution = await query<CheckoutRow>(
        `
          UPDATE crypto_payment_checkouts
          SET status = 'RESOLUTION_PENDING',
            resolution_payload = $2,
            updated_at = NOW()
          WHERE id = $1 AND status = 'PAYOUT_PENDING'
          RETURNING *
        `,
        [checkout.id, JSON.stringify(resolutionPayload)]
      );
      if (!awaitingResolution.rows[0]) {
        throw new CryptoPayError(
          503,
          'DOOIT fact was accepted but resolution data could not be saved'
        );
      }
      const finished = awaitingResolution.rows[0];
      response.json({ checkout: partnerCheckout(finished) });
      return;
    } catch {
      throw new CryptoPayError(
        503,
        `Customer payout is ${reservationStatus === 'SETTLED' ? 'settled locally' : 'reserved'}; DOOIT payout confirmation is pending. Retry this payout to recover safely.`
      );
    }

  } catch (error) {
    next(error);
  }
});

router.get('/api/crypto-pay/operator/credentials', async (request, response, next) => {
  try {
    authorizeOperator(request);
    const credentials = await requestDooitCredentials('GET', '/v1/credentials');
    response.set('Cache-Control', 'no-store').json(credentials);
  } catch (error) {
    next(error);
  }
});

router.post('/api/crypto-pay/operator/credentials', async (request, response, next) => {
  try {
    authorizeOperator(request);
    const parsed = operatorCredentialSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new CryptoPayError(400, 'Invalid DOOIT credential request');
    }
    const credential = await requestDooitCredentials(
      'POST',
      '/v1/credentials',
      parsed.data
    );
    response.status(201).set('Cache-Control', 'no-store').json(credential);
  } catch (error) {
    next(error);
  }
});

router.post('/api/crypto-pay/operator/credentials/:credentialId/revoke', async (request, response, next) => {
  try {
    authorizeOperator(request);
    const credentialId = request.params.credentialId;
    if (!z.string().uuid().safeParse(credentialId).success) {
      throw new CryptoPayError(400, 'Invalid DOOIT credential ID');
    }
    const credential = await requestDooitCredentials(
      'POST',
      `/v1/credentials/${encodeURIComponent(credentialId)}/revoke`
    );
    response.set('Cache-Control', 'no-store').json(credential);
  } catch (error) {
    next(error);
  }
});

router.get('/api/crypto-pay/operator/webhooks', async (request, response, next) => {
  try {
    authorizeOperator(request);
    const { kit } = await getDooitPspKit();
    response.set('Cache-Control', 'no-store').json(await kit.listWebhookEndpoints());
  } catch (error) {
    next(dooitConfigurationFailure(error, 'webhook endpoint listing'));
  }
});

router.post('/api/crypto-pay/operator/webhooks', async (request, response, next) => {
  try {
    authorizeOperator(request);
    const parsed = webhookManagementSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new CryptoPayError(400, 'Invalid DOOIT webhook subscription');
    }
    const receiverUrl = getWebhookReceiverUrl();
    const encryptionKey = getWebhookEncryptionKey();
    const idempotencyKey = requireOperatorIdempotencyKey(request);
    const { kit } = await getDooitPspKit();
    const endpoint = await kit.createWebhookEndpoint({
      url: receiverUrl,
      eventTypes: parsed.data.eventTypes
    }, idempotencyKey);
    const encryptedSecret = encryptWebhookSecret(endpoint.signingSecret, encryptionKey);
    await query(
      `
        INSERT INTO crypto_pay_webhook_endpoints (
          endpoint_id, endpoint_url, event_types, signing_secret_ciphertext, enabled
        )
        VALUES ($1, $2, $3, $4, TRUE)
        ON CONFLICT (endpoint_id) DO UPDATE SET
          endpoint_url = EXCLUDED.endpoint_url,
          event_types = EXCLUDED.event_types,
          signing_secret_ciphertext = EXCLUDED.signing_secret_ciphertext,
          enabled = TRUE,
          updated_at = NOW()
      `,
      [endpoint.endpointId, endpoint.url, endpoint.eventTypes, encryptedSecret]
    );
    const { signingSecret: _signingSecret, ...publicEndpoint } = endpoint;
    response.status(201).set('Cache-Control', 'no-store').json(publicEndpoint);
  } catch (error) {
    next(dooitConfigurationFailure(error, 'webhook endpoint creation'));
  }
});

router.post('/api/crypto-pay/operator/webhooks/:endpointId/disable', async (request, response, next) => {
  try {
    authorizeOperator(request);
    const endpointId = request.params.endpointId;
    if (!z.string().uuid().safeParse(endpointId).success) {
      throw new CryptoPayError(400, 'Invalid DOOIT webhook endpoint ID');
    }
    const idempotencyKey = requireOperatorIdempotencyKey(request);
    const { kit } = await getDooitPspKit();
    const endpoint = await kit.disableWebhookEndpoint(endpointId, idempotencyKey);
    await query(
      `
        UPDATE crypto_pay_webhook_endpoints
        SET enabled = FALSE, updated_at = NOW()
        WHERE endpoint_id = $1
      `,
      [endpointId]
    );
    response.set('Cache-Control', 'no-store').json(endpoint);
  } catch (error) {
    next(dooitConfigurationFailure(error, 'webhook endpoint disable'));
  }
});

router.post('/api/crypto-pay/operator/test-fixtures', async (request, response, next) => {
  try {
    authorizeOperator(request);
    if (!config.DOOIT_ENABLE_SANDBOX_FIXTURES) {
      throw new CryptoPayError(
        404,
        'DOOIT sandbox fixtures are disabled; enable only in an isolated test environment'
      );
    }
    const parsed = sandboxFixtureSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new CryptoPayError(400, 'Invalid DOOIT sandbox fixture request');
    }
    const idempotencyKey = requireOperatorIdempotencyKey(request);
    if (!config.DOOIT_API_URL || !config.SMARTDOOIT_API_TOKEN) {
      throw new CryptoPayError(503, 'DOOIT sandbox fixture client is not configured');
    }
    const sdk = await importEsm('@smartdooit/sdk');
    const client = new sdk.PartnerClient({
      baseUrl: config.DOOIT_API_URL.replace(/\/+$/, ''),
      token: config.SMARTDOOIT_API_TOKEN
    });
    const result = await client.runSandboxFixture(
      parsed.data.paymentId,
      { scenario: parsed.data.scenario },
      idempotencyKey
    );
    response.set('Cache-Control', 'no-store').json(result);
  } catch (error) {
    next(dooitConfigurationFailure(error, 'sandbox fixture invocation'));
  }
});

router.post('/api/dooit/webhooks/crypto-pay', async (request: RawBodyRequest, response, next) => {
  try {
    const envelope = webhookEnvelopeSchema.safeParse(request.body);
    const eventIdHeader = request.header('x-dooit-event-id');
    const timestamp = request.header('x-dooit-timestamp');
    const signature = request.header('x-dooit-signature');
    if (
      !envelope.success ||
      !request.rawBody ||
      eventIdHeader !== envelope.data.eventId ||
      !timestamp ||
      !signature
    ) {
      throw new CryptoPayError(400, 'Invalid DOOIT webhook request');
    }
    const encryptionKey = getWebhookEncryptionKey();
    const endpoints = await query<StoredWebhookEndpoint>(
      `
        SELECT endpoint_id, endpoint_url, event_types, signing_secret_ciphertext, enabled
        FROM crypto_pay_webhook_endpoints
        WHERE enabled = TRUE
      `
    );
    if (endpoints.rows.length === 0) {
      throw new CryptoPayError(401, 'No active DOOIT webhook signing key is configured');
    }
    const sdk = await importEsm('@smartdooit/sdk');
    let verified = false;
    for (const endpoint of endpoints.rows) {
      if (!endpoint.event_types.includes(envelope.data.eventType)) continue;
      const secret = decryptWebhookSecret(
        endpoint.signing_secret_ciphertext,
        encryptionKey
      );
      if (await sdk.verifyWebhookSignature({
        secret,
        timestamp,
        signature,
        rawBody: request.rawBody
      })) {
        verified = true;
        break;
      }
    }
    if (!verified) {
      throw new CryptoPayError(401, 'DOOIT webhook signature is invalid or expired');
    }

    const inserted = await query(
      `
        INSERT INTO crypto_pay_webhook_events (
          event_id, event_type, payment_id, occurred_at, event_payload
        )
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (event_id) DO NOTHING
        RETURNING event_id
      `,
      [
        envelope.data.eventId,
        envelope.data.eventType,
        envelope.data.paymentId,
        envelope.data.occurredAt,
        JSON.stringify(envelope.data.data)
      ]
    );
    if (inserted.rowCount === 0) {
      const duplicate = await query(
        `
          SELECT 1
          FROM crypto_pay_webhook_events
          WHERE event_id = $1
            AND event_type = $2
            AND payment_id = $3
            AND occurred_at = $4
            AND event_payload = $5::JSONB
        `,
        [
          envelope.data.eventId,
          envelope.data.eventType,
          envelope.data.paymentId,
          envelope.data.occurredAt,
          JSON.stringify(envelope.data.data)
        ]
      );
      if (duplicate.rowCount !== 1) {
        throw new CryptoPayError(409, 'DOOIT webhook event ID conflicts with a previously received event');
      }
    }
    response.status(inserted.rowCount === 1 ? 202 : 200).json({
      accepted: true,
      duplicate: inserted.rowCount !== 1
    });
  } catch (error) {
    next(error);
  }
});

export function cryptoPayErrorHandler(
  error: unknown,
  _request: Request,
  response: Response,
  next: NextFunction
): void {
  if (!(error instanceof CryptoPayError)) {
    next(error);
    return;
  }

  response.status(error.status).json({ error: error.message });
}

export default router;
