import { compare } from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth';
import {
  cardFingerprint,
  settleTapCardPayment
} from '../tap-card';
import { query, transaction } from '../database';
import type { AuthenticatedRequest } from '../types';

const createRequestSchema = z.object({
  paymentIntentId: z.string().uuid(),
  cardIdentifier: z.string().trim().min(4).max(512)
});

const paymentSchema = z.object({
  paymentReference: z.string().uuid(),
  pin: z.string().regex(/^\d{8}$/, 'PIN harus terdiri dari 8 digit')
});

interface GpnDebitRequestRow {
  payment_reference: string;
  payment_intent_id: string;
  intent_status: string;
  fixed_amount: string | null;
  expires_at: Date;
  payee_wallet_id: string;
  payee_username: string;
  payee_display_name: string;
  payer_card_id: string;
  card_last4: string;
  card_status: string;
  payer_user_id: string;
  payer_wallet_id: string;
  payer_username: string;
  payer_display_name: string;
  payer_pin_hash: string;
  payer_status: string;
  payer_balance: string;
  request_status: 'PENDING' | 'COMPLETED' | 'EXPIRED';
  transaction_id: string | null;
}

class GpnDebitError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function requireRequestAuth(request: AuthenticatedRequest) {
  if (!request.auth) {
    throw new GpnDebitError(401, 'Unauthorized');
  }
  return request.auth;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new GpnDebitError(
      400,
      parsed.error.issues[0]?.message ?? 'Request tidak valid'
    );
  }
  return parsed.data;
}

function isEmptyObject(value: unknown): value is Record<string, never> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

async function findRequest(
  paymentReference: string,
  payerWalletId?: string
): Promise<GpnDebitRequestRow | null> {
  const result = await query<GpnDebitRequestRow>(
    `
      SELECT
        request.payment_reference::TEXT,
        intent.id AS payment_intent_id,
        intent.status AS intent_status,
        intent.fixed_amount::TEXT,
        intent.expires_at,
        intent.payee_wallet_id,
        payee.username AS payee_username,
        payee.display_name AS payee_display_name,
        card.id AS payer_card_id,
        card.card_last4,
        card.status AS card_status,
        payer.id AS payer_user_id,
        payer_wallet.id AS payer_wallet_id,
        payer.username AS payer_username,
        payer.display_name AS payer_display_name,
        payer.pin_hash AS payer_pin_hash,
        payer.status AS payer_status,
        payer_wallet.balance::TEXT AS payer_balance,
        request.status AS request_status,
        request.transaction_id::TEXT
      FROM gpn_debit_payment_requests request
      JOIN payment_intents intent
        ON intent.id = request.payment_intent_id
      JOIN tap_cards card
        ON card.id = request.payer_card_id
       AND card.service_name = 'gpn-debit'
      JOIN users payer ON payer.id = card.user_id
      JOIN wallets payer_wallet
        ON payer_wallet.user_id = payer.id
       AND payer_wallet.currency = 'IDR'
      JOIN wallets payee_wallet
        ON payee_wallet.id = intent.payee_wallet_id
      JOIN users payee ON payee.id = payee_wallet.user_id
      WHERE request.payment_reference = $1
        AND ($2::UUID IS NULL OR payer_wallet.id = $2)
      LIMIT 1
    `,
    [paymentReference, payerWalletId ?? null]
  );
  return result.rows[0] ?? null;
}

function publicResolvedRequest(request: GpnDebitRequestRow) {
  if (request.fixed_amount === null) {
    throw new GpnDebitError(409, 'Tagihan Tap Card harus memiliki nominal tetap');
  }
  const amount = Number(request.fixed_amount);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw new GpnDebitError(409, 'Nominal tagihan Tap Card tidak valid');
  }
  return {
    paymentReference: request.payment_reference,
    paymentIntent: {
      id: request.payment_intent_id,
      payee: {
        username: request.payee_username,
        displayName: request.payee_display_name
      },
      amount,
      expiresAt: request.expires_at
    },
    payer: {
      username: request.payer_username,
      displayName: request.payer_display_name
    },
    card: {
      last4: request.card_last4,
      serviceName: 'gpn-debit' as const
    },
    status: request.request_status
  };
}

async function createRequest(
  paymentIntentId: string,
  cardIdentifier: string,
  payeeWalletId: string
): Promise<GpnDebitRequestRow> {
  const paymentReference = await transaction(async (client) => {
    const intentResult = await client.query<{
      id: string;
      status: string;
      channel: string;
      fixed_amount: string | null;
      expires_at: Date;
      payee_wallet_id: string;
    }>(
      `
        SELECT id, status, channel, fixed_amount::TEXT, expires_at,
          payee_wallet_id
        FROM payment_intents
        WHERE id = $1
        FOR UPDATE
      `,
      [paymentIntentId]
    );
    const intent = intentResult.rows[0];
    if (
      !intent ||
      intent.channel !== 'TAP_CARD' ||
      intent.payee_wallet_id !== payeeWalletId
    ) {
      throw new GpnDebitError(404, 'Tagihan Tap Card tidak ditemukan');
    }
    if (intent.status !== 'ACTIVE') {
      throw new GpnDebitError(409, 'Tagihan Tap Card sudah tidak aktif');
    }
    if (intent.expires_at.getTime() <= Date.now()) {
      await client.query(
        `UPDATE payment_intents SET status = 'EXPIRED' WHERE id = $1`,
        [intent.id]
      );
      throw new GpnDebitError(410, 'Tagihan Tap Card sudah kedaluwarsa');
    }
    if (
      intent.fixed_amount === null ||
      !Number.isSafeInteger(Number(intent.fixed_amount)) ||
      Number(intent.fixed_amount) <= 0
    ) {
      throw new GpnDebitError(409, 'Tagihan Tap Card harus memiliki nominal tetap');
    }

    const payerResult = await client.query<{
      card_id: string;
      card_last4: string;
      card_status: string;
      payer_wallet_id: string;
      payer_status: string;
    }>(
      `
        SELECT
          card.id AS card_id,
          card.card_last4,
          card.status AS card_status,
          wallet.id AS payer_wallet_id,
          payer.status AS payer_status
        FROM tap_cards card
        JOIN users payer ON payer.id = card.user_id
        JOIN wallets wallet
          ON wallet.user_id = payer.id
         AND wallet.currency = 'IDR'
        WHERE card.card_fingerprint = $1
          AND card.service_name = 'gpn-debit'
        LIMIT 1
        FOR UPDATE OF card, payer, wallet
      `,
      [cardFingerprint(cardIdentifier)]
    );
    const payer = payerResult.rows[0];
    if (!payer) {
      throw new GpnDebitError(404, 'Kartu gpn-debit belum terdaftar');
    }
    if (payer.card_status !== 'ACTIVE' || payer.payer_status !== 'ACTIVE') {
      throw new GpnDebitError(403, 'Kartu atau akun pembayar tidak aktif');
    }
    if (payer.payer_wallet_id === payeeWalletId) {
      throw new GpnDebitError(409, 'Pembayaran ke akun sendiri tidak diizinkan');
    }

    const existingResult = await client.query<{
      payment_reference: string;
      payer_card_id: string;
    }>(
      `
        SELECT payment_reference::TEXT, payer_card_id
        FROM gpn_debit_payment_requests
        WHERE payment_intent_id = $1
        LIMIT 1
        FOR UPDATE
      `,
      [intent.id]
    );
    let paymentReference = existingResult.rows[0]?.payment_reference;
    if (existingResult.rows[0]) {
      if (existingResult.rows[0].payer_card_id !== payer.card_id) {
        throw new GpnDebitError(
          409,
          'Tagihan sudah dimuat dengan kartu gpn-debit lain'
        );
      }
    } else {
      const inserted = await client.query<{ payment_reference: string }>(
        `
          INSERT INTO gpn_debit_payment_requests (
            payment_intent_id,
            payer_card_id
          )
          VALUES ($1, $2)
          RETURNING payment_reference::TEXT
        `,
        [intent.id, payer.card_id]
      );
      paymentReference = inserted.rows[0]?.payment_reference;
    }
    if (!paymentReference) {
      throw new Error('Referensi pembayaran gpn-debit gagal dibuat');
    }

    return paymentReference;
  });
  const request = await findRequest(paymentReference);
  if (!request) {
    throw new Error('Permintaan pembayaran gpn-debit tidak dapat dimuat');
  }
  return request;
}

async function findPendingRequest(
  payerWalletId: string
): Promise<GpnDebitRequestRow | null> {
  const result = await query<GpnDebitRequestRow>(
    `
      SELECT
        request.payment_reference::TEXT,
        intent.id AS payment_intent_id,
        intent.status AS intent_status,
        intent.fixed_amount::TEXT,
        intent.expires_at,
        intent.payee_wallet_id,
        payee.username AS payee_username,
        payee.display_name AS payee_display_name,
        card.id AS payer_card_id,
        card.card_last4,
        card.status AS card_status,
        payer.id AS payer_user_id,
        payer_wallet.id AS payer_wallet_id,
        payer.username AS payer_username,
        payer.display_name AS payer_display_name,
        payer.pin_hash AS payer_pin_hash,
        payer.status AS payer_status,
        payer_wallet.balance::TEXT AS payer_balance,
        request.status AS request_status,
        request.transaction_id::TEXT
      FROM gpn_debit_payment_requests request
      JOIN payment_intents intent
        ON intent.id = request.payment_intent_id
      JOIN tap_cards card
        ON card.id = request.payer_card_id
       AND card.service_name = 'gpn-debit'
      JOIN users payer ON payer.id = card.user_id
      JOIN wallets payer_wallet
        ON payer_wallet.user_id = payer.id
       AND payer_wallet.currency = 'IDR'
      JOIN wallets payee_wallet
        ON payee_wallet.id = intent.payee_wallet_id
      JOIN users payee ON payee.id = payee_wallet.user_id
      WHERE payer_wallet.id = $1
        AND card.status = 'ACTIVE'
        AND request.status = 'PENDING'
        AND intent.channel = 'TAP_CARD'
        AND intent.status = 'ACTIVE'
        AND intent.expires_at > NOW()
      ORDER BY request.created_at DESC
      LIMIT 1
    `,
    [payerWalletId]
  );
  return result.rows[0] ?? null;
}

async function payRequest(
  paymentReference: string,
  pin: string,
  payerWalletId: string
) {
  return transaction(async (client) => {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
      [paymentReference]
    );
    const found = await client.query<GpnDebitRequestRow>(
      `
        SELECT
          request.payment_reference::TEXT,
          intent.id AS payment_intent_id,
          intent.status AS intent_status,
          intent.fixed_amount::TEXT,
          intent.expires_at,
          intent.payee_wallet_id,
          payee.username AS payee_username,
          payee.display_name AS payee_display_name,
          card.id AS payer_card_id,
          card.card_last4,
          card.status AS card_status,
          payer.id AS payer_user_id,
          payer_wallet.id AS payer_wallet_id,
          payer.username AS payer_username,
          payer.display_name AS payer_display_name,
          payer.pin_hash AS payer_pin_hash,
          payer.status AS payer_status,
          payer_wallet.balance::TEXT AS payer_balance,
          request.status AS request_status,
          request.transaction_id::TEXT
        FROM gpn_debit_payment_requests request
        JOIN payment_intents intent
          ON intent.id = request.payment_intent_id
        JOIN tap_cards card
          ON card.id = request.payer_card_id
         AND card.service_name = 'gpn-debit'
        JOIN users payer ON payer.id = card.user_id
        JOIN wallets payer_wallet
          ON payer_wallet.user_id = payer.id
         AND payer_wallet.currency = 'IDR'
        JOIN wallets payee_wallet
          ON payee_wallet.id = intent.payee_wallet_id
        JOIN users payee ON payee.id = payee_wallet.user_id
        WHERE request.payment_reference = $1
          AND payer_wallet.id = $2
        LIMIT 1
        FOR UPDATE OF request, intent, card, payer, payer_wallet, payee_wallet
      `,
      [paymentReference, payerWalletId]
    );
    const request = found.rows[0];
    if (!request) {
      throw new GpnDebitError(404, 'Tagihan gpn-debit tidak ditemukan');
    }
    if (request.card_status !== 'ACTIVE' || request.payer_status !== 'ACTIVE') {
      throw new GpnDebitError(403, 'Kartu atau akun pembayar tidak aktif');
    }
    if (!(await compare(pin, request.payer_pin_hash))) {
      throw new GpnDebitError(401, 'PIN transaksi salah');
    }
    if (request.request_status === 'COMPLETED' && request.transaction_id) {
      const existing = await client.query<{
        id: string;
        amount: string;
        created_at: Date;
        payer_balance_after: string;
        payee_balance_after: string;
      }>(
        `
          SELECT
            transaction.id,
            transaction.amount::TEXT,
            transaction.created_at,
            payer_entry.balance_after::TEXT AS payer_balance_after,
            payee_entry.balance_after::TEXT AS payee_balance_after
          FROM transactions transaction
          JOIN ledger_entries payer_entry
            ON payer_entry.transaction_id = transaction.id
           AND payer_entry.wallet_id = transaction.payer_wallet_id
           AND payer_entry.direction = 'DEBIT'
          JOIN ledger_entries payee_entry
            ON payee_entry.transaction_id = transaction.id
           AND payee_entry.wallet_id = transaction.payee_wallet_id
           AND payee_entry.direction = 'CREDIT'
          WHERE transaction.id = $1
            AND transaction.payment_reference = $2
            AND transaction.transaction_type = 'GPN_DEBIT_PAYMENT'
          LIMIT 1
        `,
        [request.transaction_id, paymentReference]
      );
      const transactionRow = existing.rows[0];
      if (!transactionRow) {
        throw new GpnDebitError(
          503,
          'Hasil pembayaran gpn-debit tidak dapat dipulihkan'
        );
      }
      return {
        ok: true as const,
        paymentReference,
        transaction: {
          id: transactionRow.id,
          amount: Number(transactionRow.amount),
          status: 'COMPLETED' as const,
          createdAt: transactionRow.created_at
        },
        payer: {
          id: request.payer_wallet_id,
          username: request.payer_username,
          name: request.payer_display_name,
          displayName: request.payer_display_name,
          balance: Number(transactionRow.payer_balance_after),
          currency: 'IDR' as const
        },
        payee: {
          id: request.payee_wallet_id,
          username: request.payee_username,
          name: request.payee_display_name,
          displayName: request.payee_display_name,
          balance: Number(transactionRow.payee_balance_after),
          currency: 'IDR' as const
        }
      };
    }
    if (request.request_status !== 'PENDING' || request.intent_status !== 'ACTIVE') {
      throw new GpnDebitError(409, 'Tagihan gpn-debit sudah tidak aktif');
    }
    if (request.expires_at.getTime() <= Date.now()) {
      await client.query(
        `
          UPDATE gpn_debit_payment_requests
          SET status = 'EXPIRED', updated_at = NOW()
          WHERE payment_reference = $1 AND status = 'PENDING'
        `,
        [paymentReference]
      );
      await client.query(
        `UPDATE payment_intents SET status = 'EXPIRED' WHERE id = $1`,
        [request.payment_intent_id]
      );
      throw new GpnDebitError(410, 'Tagihan gpn-debit sudah kedaluwarsa');
    }
    if (
      request.fixed_amount === null ||
      !Number.isSafeInteger(Number(request.fixed_amount)) ||
      Number(request.fixed_amount) <= 0
    ) {
      throw new GpnDebitError(409, 'Nominal tagihan gpn-debit tidak valid');
    }

    const amount = Number(request.fixed_amount);
    const settlement = await settleTapCardPayment(client, {
      paymentIntentId: request.payment_intent_id,
      payerWalletId: request.payer_wallet_id,
      payeeWalletId: request.payee_wallet_id,
      payerCardId: request.payer_card_id,
      amount,
      paymentReference,
      transactionType: 'GPN_DEBIT_PAYMENT'
    });
    await client.query(
      `
        UPDATE gpn_debit_payment_requests
        SET status = 'COMPLETED', transaction_id = $2, updated_at = NOW()
        WHERE payment_reference = $1
      `,
      [paymentReference, settlement.transaction.id]
    );

    return {
      ok: true as const,
      paymentReference,
      transaction: settlement.transaction,
      payer: {
        id: request.payer_wallet_id,
        username: request.payer_username,
        name: request.payer_display_name,
        displayName: request.payer_display_name,
        balance: settlement.payerBalance,
        currency: 'IDR' as const
      },
      payee: {
        id: request.payee_wallet_id,
        username: request.payee_username,
        name: request.payee_display_name,
        displayName: request.payee_display_name,
        balance: settlement.payeeBalance,
        currency: 'IDR' as const
      }
    };
  });
}

export function createSmartDooitGpnDebitRouter(): Router {
  const router = Router();

  router.post(
    '/api/psp/cryptopay/gpn-debit/resolve',
    requireAuth,
    async (request: AuthenticatedRequest, response, next) => {
      try {
        const auth = requireRequestAuth(request);
        if (isEmptyObject(request.body)) {
          const pending = await findPendingRequest(auth.walletId);
          response.json({
            request: pending ? publicResolvedRequest(pending) : null
          });
          return;
        }

        const input = parseBody(createRequestSchema, request.body);
        const resolved = await createRequest(
          input.paymentIntentId,
          input.cardIdentifier,
          auth.walletId
        );
        response.json({ request: publicResolvedRequest(resolved) });
      } catch (error) {
        next(error);
      }
    }
  );

  router.post(
    '/api/psp/cryptopay/gpn-debit/payments',
    requireAuth,
    async (request: AuthenticatedRequest, response, next) => {
      try {
        const auth = requireRequestAuth(request);
        const input = parseBody(paymentSchema, request.body);
        const result = await payRequest(
          input.paymentReference,
          input.pin,
          auth.walletId
        );
        response.status(201).json(result);
      } catch (error) {
        next(error);
      }
    }
  );

  router.get(
    '/api/psp/cryptopay/gpn-debit/payments/:paymentReference',
    requireAuth,
    async (request: AuthenticatedRequest, response, next) => {
      try {
        const auth = requireRequestAuth(request);
        const parsed = z.string().uuid().safeParse(
          request.params.paymentReference
        );
        if (!parsed.success) {
          throw new GpnDebitError(400, 'Payment reference tidak valid');
        }
        const found = await findRequest(parsed.data);
        if (
          !found ||
          (found.payer_wallet_id !== auth.walletId &&
            found.payee_wallet_id !== auth.walletId)
        ) {
          response.status(404).json({
            paymentReference: parsed.data,
            status: 'NOT_FOUND'
          });
          return;
        }
        if (found.request_status === 'PENDING' &&
            found.expires_at.getTime() <= Date.now()) {
          await query(
            `
              UPDATE gpn_debit_payment_requests
              SET status = 'EXPIRED', updated_at = NOW()
              WHERE payment_reference = $1 AND status = 'PENDING'
            `,
            [parsed.data]
          );
          await query(
            `UPDATE payment_intents SET status = 'EXPIRED' WHERE id = $1 AND status = 'ACTIVE'`,
            [found.payment_intent_id]
          );
          response.json({
            paymentReference: parsed.data,
            status: 'EXPIRED'
          });
          return;
        }
        if (found.request_status !== 'COMPLETED' || !found.transaction_id) {
          response.json({
            paymentReference: parsed.data,
            status: found.request_status
          });
          return;
        }
        const result = await query<{
          transaction_id: string;
          amount: string;
          created_at: Date;
          payer_balance: string;
          payee_balance: string;
        }>(
          `
            SELECT
              transaction.id AS transaction_id,
              transaction.amount::TEXT,
              transaction.created_at,
              payer_entry.balance_after::TEXT AS payer_balance,
              payee_entry.balance_after::TEXT AS payee_balance
            FROM transactions transaction
            JOIN ledger_entries payer_entry
              ON payer_entry.transaction_id = transaction.id
             AND payer_entry.wallet_id = transaction.payer_wallet_id
             AND payer_entry.direction = 'DEBIT'
            JOIN ledger_entries payee_entry
              ON payee_entry.transaction_id = transaction.id
             AND payee_entry.wallet_id = transaction.payee_wallet_id
             AND payee_entry.direction = 'CREDIT'
            WHERE transaction.id = $1
              AND transaction.payment_reference = $2
              AND transaction.transaction_type = 'GPN_DEBIT_PAYMENT'
          `,
          [found.transaction_id, parsed.data]
        );
        const completed = result.rows[0];
        if (!completed) {
          throw new GpnDebitError(
            503,
            'Hasil pembayaran gpn-debit tidak dapat dipulihkan'
          );
        }
        response.json({
          paymentReference: parsed.data,
          status: 'COMPLETED',
          transaction: {
            id: completed.transaction_id,
            amount: Number(completed.amount),
            status: 'COMPLETED',
            createdAt: completed.created_at
          },
          payer: {
            id: found.payer_wallet_id,
            username: found.payer_username,
            name: found.payer_display_name,
            displayName: found.payer_display_name,
            balance: Number(completed.payer_balance),
            currency: 'IDR'
          },
          payee: {
            id: found.payee_wallet_id,
            username: found.payee_username,
            name: found.payee_display_name,
            displayName: found.payee_display_name,
            balance: Number(completed.payee_balance),
            currency: 'IDR'
          }
        });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}

export function gpnDebitErrorHandler(
  error: unknown,
  _request: AuthenticatedRequest,
  response: { status: (code: number) => { json: (body: unknown) => void } },
  next: (error?: unknown) => void
): void {
  if (!(error instanceof GpnDebitError)) {
    next(error);
    return;
  }
  response.status(error.status).json({ error: error.message });
}

function tapCardRequestToError(
  error: unknown,
  _request: AuthenticatedRequest,
  response: { status: (code: number) => { json: (body: unknown) => void } },
  next: (error?: unknown) => void
): void {
  gpnDebitErrorHandler(error, _request, response, next);
}

export const smartDooitGpnDebitRouter = createSmartDooitGpnDebitRouter();
export const smartDooitGpnDebitErrorHandler = tapCardRequestToError;
