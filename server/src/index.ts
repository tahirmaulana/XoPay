import { compare, hash } from 'bcryptjs';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createToken, requireAuth } from './auth';
import { config } from './config';
import { pool, query, transaction } from './database';
import { createQr, verifyQr } from './qr';
import {
  createGoogleOnboardingToken,
  verifyGoogleCredential,
  verifyGoogleOnboardingToken,
} from './google-auth';
import {
  authorizeInternalRequest,
  internalDepositSchema,
  internalWithdrawalSchema
} from './internal-withdrawal-helpers';
import {
  executeInternalDeposit,
  executeInternalWithdrawal,
  InternalDepositError,
  InternalWithdrawalError
} from './internal-withdrawals';
import { initializeSchema, seedFixtures } from './schema';
import tapCardRouter, {
  tapCardErrorHandler,
} from './tap-card';
import cryptoPayRouter, {
  cryptoPayErrorHandler
} from './crypto-pay';
import { smartDooitDaspRouter } from './smartdooit/dasp-routes';
import {
  smartDooitQrisAuthorizationRouter
} from './smartdooit/qris-authorizations';
import {
  smartDooitGpnDebitAuthorizationRouter
} from './smartdooit/gpn-debit-authorizations';
import {
  smartDooitGpnDebitErrorHandler,
  smartDooitGpnDebitRouter
} from './smartdooit/gpn-debit';
import { getSmartDooitTransactionDescription } from './smartdooit/history';
import type { AuthenticatedRequest } from './types';

interface WalletRow {
  user_id: string;
  wallet_id: string;
  username: string;
  display_name: string;
  password_hash: string;
  pin_hash: string;
  status: string;
  balance: string;
  currency: string;
}

interface IntentRow {
  id: string;
  nonce: string;
  fixed_amount: string | null;
  status: string;
  expires_at: Date;
  payee_wallet_id: string;
  payee_username: string;
  payee_display_name: string;
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

const loginSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .transform((value) => value.toLowerCase()),
  password: z
    .string()
    .regex(/^\d{8}$/, 'Password harus terdiri dari 8 digit')
});

const googleCredentialSchema = z.object({
  credential: z.string().min(1, 'Google credential wajib diisi')
});

const completeGoogleOnboardingSchema = z
  .object({
    onboardingToken: z.string().min(1),
    username: z
      .string()
      .trim()
      .regex(
        /^[a-z0-9_]{3,32}$/,
        'Username harus 3-32 karakter: huruf kecil, angka, atau underscore'
      )
      .transform((value) => value.toLowerCase()),
    password: z
      .string()
      .regex(
        /^\d{8}$/,
        'Password harus terdiri dari 8 digit'
      ),
    pin: z
      .string()
      .regex(/^\d{8}$/, 'PIN harus terdiri dari 8 digit'),
    confirmPin: z.string().regex(/^\d{8}$/)
  })
  .superRefine((value, context) => {
    if (value.pin !== value.confirmPin) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['confirmPin'],
        message: 'Konfirmasi PIN tidak sama'
      });
    }

    if (value.password === value.pin) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['pin'],
        message: 'Password dan PIN transaksi harus berbeda'
      });
    }
  });

const createQrSchema = z.object({
  amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
});

const qrSchema = z.object({
  qr: z.string().min(1)
});

const paymentSchema = z.object({
  qr: z.string().min(1),
  amount: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER)
    .optional(),
  pin: z.string().regex(/^\d{8}$/, 'PIN harus terdiri dari 8 digit')
});

const qrisPaymentSchema = paymentSchema.extend({
  paymentReference: z.string().uuid()
});

function publicWallet(row: WalletRow) {
  return {
    id: row.wallet_id,
    username: row.username,
    name: row.display_name,
    displayName: row.display_name,
    balance: Number(row.balance),
    currency: row.currency
  };
}

function requireRequestAuth(request: AuthenticatedRequest) {
  if (!request.auth) {
    throw new HttpError(401, 'Unauthorized');
  }

  return request.auth;
}

async function getActiveWalletByUserId(userId: string): Promise<WalletRow | null> {
  const result = await query<WalletRow>(
    `
      SELECT
        u.id AS user_id,
        w.id AS wallet_id,
        u.username,
        u.display_name,
        u.password_hash,
        u.pin_hash,
        u.status,
        w.balance::TEXT,
        w.currency
      FROM users u
      JOIN wallets w ON w.user_id = u.id AND w.currency = 'IDR'
      WHERE u.id = $1 AND u.status = 'ACTIVE'
      LIMIT 1
    `,
    [userId]
  );

  return result.rows[0] ?? null;
}

function parseBody<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    throw new HttpError(
      400,
      parsed.error.issues[0]?.message ?? 'Request tidak valid'
    );
  }

  return parsed.data;
}

const app = express();

app.disable('x-powered-by');
app.use(
  cors({
    origin: config.CORS_ORIGIN.split(',').map((value) => value.trim()),
    credentials: false
  })
);
app.use(express.json({
  limit: '32kb',
  verify: (request, _response, body) => {
    (request as Request & { rawBody?: Buffer }).rawBody = Buffer.from(body);
  }
}));

app.get('/api', (_request, response) => {
  response.json({
    ok: true,
    name: 'XoPay',
    mode: 'closed-loop-dummy'
  });
});

app.get('/api/health', async (_request, response, next) => {
  try {
    await query('SELECT 1');
    response.json({ ok: true, database: 'connected' });
  } catch (error) {
    next(error);
  }
});

app.post(
  '/api/partner/withdrawals',
  async (request, response, next) => {
    if (!config.INDORAX_WITHDRAWAL_API_KEY) {
      response.status(503).json({
        error: 'Indorax withdrawals are not configured'
      });
      return;
    }

    if (
      !authorizeInternalRequest(
        request.headers.authorization,
        config.INDORAX_WITHDRAWAL_API_KEY
      )
    ) {
      response.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const parsed = internalWithdrawalSchema.safeParse(request.body);

    if (!parsed.success) {
      response.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Request tidak valid'
      });
      return;
    }

    try {
      const transfer = await executeInternalWithdrawal(
        parsed.data,
        config.INDORAX_TREASURY_USERNAME
      );

      response.status(transfer.replayed ? 200 : 201).json({
        ok: true,
        transfer
      });
    } catch (error) {
      if (error instanceof InternalWithdrawalError) {
        response.status(error.status).json({ error: error.message });
        return;
      }

      next(error);
    }
  }
);

app.post(
  '/api/partner/deposits',
  async (request, response, next) => {
    if (!config.INDORAX_WITHDRAWAL_API_KEY) {
      response.status(503).json({
        error: 'Indorax deposits are not configured'
      });
      return;
    }

    if (
      !authorizeInternalRequest(
        request.headers.authorization,
        config.INDORAX_WITHDRAWAL_API_KEY
      )
    ) {
      response.status(401).json({ error: 'Unauthorized' });
      return;
    }

    const parsed = internalDepositSchema.safeParse(request.body);

    if (!parsed.success) {
      response.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Request tidak valid'
      });
      return;
    }

    try {
      const transfer = await executeInternalDeposit(
        parsed.data,
        config.INDORAX_TREASURY_USERNAME
      );

      response.status(transfer.replayed ? 200 : 201).json({
        ok: true,
        transfer
      });
    } catch (error) {
      if (error instanceof InternalDepositError) {
        response.status(error.status).json({ error: error.message });
        return;
      }

      next(error);
    }
  }
);

app.use(smartDooitDaspRouter);
app.use(smartDooitQrisAuthorizationRouter);
app.use(smartDooitGpnDebitAuthorizationRouter);

app.post('/api/auth/login', async (request, response, next) => {
  try {
    const input = parseBody(loginSchema, request.body);

    const result = await query<WalletRow>(
      `
        SELECT
          u.id AS user_id,
          w.id AS wallet_id,
          u.username,
          u.display_name,
          u.password_hash,
          u.pin_hash,
          u.status,
          w.balance::TEXT,
          w.currency
        FROM users u
        JOIN wallets w ON w.user_id = u.id AND w.currency = 'IDR'
        WHERE u.username = $1
        LIMIT 1
      `,
      [input.username]
    );

    const wallet = result.rows[0];

    if (
      !wallet ||
      wallet.status !== 'ACTIVE' ||
      !(await compare(input.password, wallet.password_hash))
    ) {
      throw new HttpError(401, 'Username atau password salah');
    }

    const token = createToken({
      userId: wallet.user_id,
      walletId: wallet.wallet_id,
      username: wallet.username,
      displayName: wallet.display_name
    });

    response.json({
      token,
      wallet: publicWallet(wallet)
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/config/public', (_request, response) => {
  response.json({
    googleClientId: config.GOOGLE_CLIENT_ID
  });
});

app.post('/api/auth/google', async (request, response, next) => {
  try {
    const input = parseBody(
      googleCredentialSchema,
      request.body
    );

    let identity;

    try {
      identity = await verifyGoogleCredential(input.credential);
    } catch {
      throw new HttpError(
        401,
        'Google credential tidak valid atau kedaluwarsa'
      );
    }

    const result = await query<WalletRow>(
      `
        SELECT
          u.id AS user_id,
          w.id AS wallet_id,
          u.username,
          u.display_name,
          u.password_hash,
          u.pin_hash,
          u.status,
          w.balance::TEXT,
          w.currency
        FROM user_identities ui
        JOIN users u ON u.id = ui.user_id
        JOIN wallets w
          ON w.user_id = u.id
         AND w.currency = 'IDR'
        WHERE
          ui.provider = 'GOOGLE'
          AND ui.provider_subject = $1
        LIMIT 1
      `,
      [identity.subject]
    );

    const wallet = result.rows[0];

    if (wallet) {
      if (wallet.status !== 'ACTIVE') {
        throw new HttpError(403, 'Akun XoPay tidak aktif');
      }

      const token = createToken({
        userId: wallet.user_id,
        walletId: wallet.wallet_id,
        username: wallet.username,
        displayName: wallet.display_name
      });

      response.json({
        status: 'AUTHENTICATED',
        token,
        wallet: publicWallet(wallet)
      });
      return;
    }

    response.json({
      status: 'ONBOARDING_REQUIRED',
      onboardingToken:
        createGoogleOnboardingToken(identity),
      suggestedDisplayName: identity.displayName
    });
  } catch (error) {
    next(error);
  }
});

app.post(
  '/api/auth/google/complete',
  async (request, response, next) => {
    try {
      const input = parseBody(
        completeGoogleOnboardingSchema,
        request.body
      );

      let onboarding;

      try {
        onboarding = verifyGoogleOnboardingToken(
          input.onboardingToken
        );
      } catch {
        throw new HttpError(
          401,
          'Sesi onboarding tidak valid atau kedaluwarsa'
        );
      }

      const passwordHash = await hash(input.password, 12);
      const pinHash = await hash(input.pin, 12);

      const wallet = await transaction(async (client) => {
        const existingIdentity = await client.query(
          `
            SELECT user_id
            FROM user_identities
            WHERE
              provider = 'GOOGLE'
              AND provider_subject = $1
            LIMIT 1
            FOR UPDATE
          `,
          [onboarding.googleSub]
        );

        if (existingIdentity.rowCount) {
          throw new HttpError(
            409,
            'Akun Google sudah terhubung ke XoPay'
          );
        }

        const usernameExists = await client.query(
          `
            SELECT 1
            FROM users
            WHERE LOWER(username) = LOWER($1)
            LIMIT 1
          `,
          [input.username]
        );

        if (usernameExists.rowCount) {
          throw new HttpError(
            409,
            'Username sudah digunakan'
          );
        }

        const userResult = await client.query<{
          id: string;
          username: string;
          display_name: string;
          status: string;
        }>(
          `
            INSERT INTO users (
              username,
              display_name,
              password_hash,
              pin_hash,
              status
            )
            VALUES ($1, $2, $3, $4, 'ACTIVE')
            RETURNING
              id,
              username,
              display_name,
              status
          `,
          [
            input.username,
            onboarding.displayName,
            passwordHash,
            pinHash
          ]
        );

        const user = userResult.rows[0];

        if (!user) {
          throw new Error('User Google gagal dibuat');
        }

        await client.query(
          `
            INSERT INTO user_identities (
              user_id,
              provider,
              provider_subject,
              email,
              email_verified
            )
            VALUES ($1, 'GOOGLE', $2, $3, TRUE)
          `,
          [
            user.id,
            onboarding.googleSub,
            onboarding.email
          ]
        );

        const initialBalance = 200_000;

        const walletResult = await client.query<{
          id: string;
          balance: string;
          currency: string;
        }>(
          `
            INSERT INTO wallets (
              user_id,
              currency,
              balance
            )
            VALUES ($1, 'IDR', $2)
            RETURNING
              id,
              balance::TEXT,
              currency
          `,
          [user.id, initialBalance]
        );

        const createdWallet = walletResult.rows[0];

        if (!createdWallet) {
          throw new Error('Wallet Google gagal dibuat');
        }

        await client.query(
          `
            INSERT INTO wallet_credits (
              wallet_id,
              credit_type,
              reference_key,
              amount,
              balance_after
            )
            VALUES (
              $1,
              'GOOGLE_ONBOARDING',
              $2,
              $3::BIGINT,
              $3::BIGINT
            )
          `,
          [
            createdWallet.id,
            `google:${onboarding.googleSub}:onboarding`,
            initialBalance
          ]
        );

        return {
          user_id: user.id,
          wallet_id: createdWallet.id,
          username: user.username,
          display_name: user.display_name,
          password_hash: passwordHash,
          pin_hash: pinHash,
          status: user.status,
          balance: createdWallet.balance,
          currency: createdWallet.currency
        } satisfies WalletRow;
      });

      const token = createToken({
        userId: wallet.user_id,
        walletId: wallet.wallet_id,
        username: wallet.username,
        displayName: wallet.display_name
      });

      response.status(201).json({
        status: 'AUTHENTICATED',
        token,
        wallet: publicWallet(wallet)
      });
    } catch (error: any) {
      if (error?.code === '23505') {
        next(
          new HttpError(
            409,
            'Username atau akun Google sudah digunakan'
          )
        );
        return;
      }

      next(error);
    }
  }
);

app.get('/api/me', requireAuth, async (request: AuthenticatedRequest, response, next) => {
  try {
    const auth = requireRequestAuth(request);
    const wallet = await getActiveWalletByUserId(auth.userId);

    if (!wallet) {
      throw new HttpError(401, 'Unauthorized');
    }

    response.json({ wallet: publicWallet(wallet) });
  } catch (error) {
    next(error);
  }
});

app.post(
  '/api/me/qr',
  requireAuth,
  async (request: AuthenticatedRequest, response, next) => {
    try {
      const auth = requireRequestAuth(request);
      const input = parseBody(createQrSchema, request.body ?? {});
      const nonce = randomUUID();

      const result = await query<{
        id: string;
        expires_at: Date;
      }>(
        `
          INSERT INTO payment_intents (
            payee_wallet_id,
            nonce,
            fixed_amount,
            expires_at
          )
          VALUES (
            $1,
            $2,
            $3,
            NOW() + ($4 * INTERVAL '1 second')
          )
          RETURNING id, expires_at
        `,
        [
          auth.walletId,
          nonce,
          input.amount ?? null,
          config.QR_TTL_SECONDS
        ]
      );

      const intent = result.rows[0];

      if (!intent) {
        throw new Error('Payment intent gagal dibuat');
      }

      const qr = createQr({
        v: 1,
        paymentIntentId: intent.id,
        nonce
      });

      response.status(201).json({
        qr,
        paymentIntent: {
          id: intent.id,
          amount: input.amount ?? null,
          expiresAt: intent.expires_at
        },
        payload: {
          exp: intent.expires_at.getTime()
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

app.post(
  ['/api/qr/resolve', '/api/psp/cryptopay/qris/resolve'],
  requireAuth,
  async (request: AuthenticatedRequest, response, next) => {
    try {
      const auth = requireRequestAuth(request);
      const input = parseBody(qrSchema, request.body);
      const payload = verifyQr(input.qr);

      if (!payload) {
        throw new HttpError(400, 'QR tidak valid');
      }

      const result = await query<IntentRow>(
        `
          SELECT
            pi.id,
            pi.nonce::TEXT,
            pi.fixed_amount::TEXT,
            pi.status,
            pi.expires_at,
            pi.payee_wallet_id,
            u.username AS payee_username,
            u.display_name AS payee_display_name
          FROM payment_intents pi
          JOIN wallets w ON w.id = pi.payee_wallet_id
          JOIN users u ON u.id = w.user_id
          WHERE pi.id = $1 AND pi.nonce = $2
          LIMIT 1
        `,
        [payload.paymentIntentId, payload.nonce]
      );

      const intent = result.rows[0];

      if (!intent) {
        throw new HttpError(404, 'QR tidak ditemukan');
      }

      if (intent.payee_wallet_id === auth.walletId) {
        throw new HttpError(400, 'Tidak bisa membayar QR milik sendiri');
      }

      if (intent.status !== 'ACTIVE') {
        throw new HttpError(409, 'QR sudah tidak aktif');
      }

      if (intent.expires_at.getTime() <= Date.now()) {
        await query(
          `
            UPDATE payment_intents
            SET status = 'EXPIRED'
            WHERE id = $1 AND status = 'ACTIVE'
          `,
          [intent.id]
        );

        throw new HttpError(410, 'QR sudah kedaluwarsa');
      }

      response.json({
        paymentIntent: {
          id: intent.id,
          payee: {
            username: intent.payee_username,
            displayName: intent.payee_display_name
          },
          amount:
            intent.fixed_amount === null ? null : Number(intent.fixed_amount),
          expiresAt: intent.expires_at
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

app.post(
  ['/api/payments', '/api/psp/cryptopay/qris/payments'],
  requireAuth,
  async (request: AuthenticatedRequest, response, next) => {
    try {
      const auth = requireRequestAuth(request);
      const isQrisPayment =
        request.path === '/api/psp/cryptopay/qris/payments';
      const input = isQrisPayment
        ? parseBody(qrisPaymentSchema, request.body)
        : parseBody(paymentSchema, request.body);
      const paymentReference =
        'paymentReference' in input ? input.paymentReference : undefined;
      const payload = verifyQr(input.qr);

      const payerCredential = await getActiveWalletByUserId(auth.userId);

      if (
        !payerCredential ||
        !(await compare(input.pin, payerCredential.pin_hash))
      ) {
        throw new HttpError(401, 'PIN transaksi salah');
      }

      if (!payload) {
        throw new HttpError(400, 'QR tidak valid');
      }

      const result = await transaction(async (client) => {
        if (paymentReference) {
          await client.query(
            'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
            [paymentReference]
          );
        }

        const intentResult = await client.query<IntentRow>(
          `
            SELECT
              pi.id,
              pi.nonce::TEXT,
              pi.fixed_amount::TEXT,
              pi.status,
              pi.expires_at,
              pi.payee_wallet_id,
              u.username AS payee_username,
              u.display_name AS payee_display_name
            FROM payment_intents pi
            JOIN wallets w ON w.id = pi.payee_wallet_id
            JOIN users u ON u.id = w.user_id
            WHERE pi.id = $1 AND pi.nonce = $2
            FOR UPDATE OF pi
          `,
          [payload.paymentIntentId, payload.nonce]
        );

        const intent = intentResult.rows[0];

        if (!intent) {
          throw new HttpError(404, 'QR tidak ditemukan');
        }

        if (intent.payee_wallet_id === auth.walletId) {
          throw new HttpError(400, 'Tidak bisa membayar QR milik sendiri');
        }

        const amount =
          intent.fixed_amount === null
            ? input.amount
            : Number(intent.fixed_amount);

        if (!amount || !Number.isSafeInteger(amount) || amount <= 0) {
          throw new HttpError(400, 'Nominal pembayaran tidak valid');
        }

        if (paymentReference) {
          const existingResult = await client.query<{
            id: string;
            payment_intent_id: string;
            payer_wallet_id: string;
            payee_wallet_id: string;
            transaction_type: string | null;
            amount: string;
            created_at: Date;
            payer_balance_after: string;
            payee_balance_after: string;
          }>(
            `
              SELECT
                t.id,
                t.payment_intent_id,
                t.payer_wallet_id,
                t.payee_wallet_id,
                t.transaction_type,
                t.amount::TEXT,
                t.created_at,
                payer_entry.balance_after::TEXT AS payer_balance_after,
                payee_entry.balance_after::TEXT AS payee_balance_after
              FROM transactions t
              JOIN ledger_entries payer_entry
                ON payer_entry.transaction_id = t.id
                AND payer_entry.wallet_id = t.payer_wallet_id
                AND payer_entry.direction = 'DEBIT'
              JOIN ledger_entries payee_entry
                ON payee_entry.transaction_id = t.id
                AND payee_entry.wallet_id = t.payee_wallet_id
                AND payee_entry.direction = 'CREDIT'
              WHERE t.payment_reference = $1
              FOR UPDATE OF t
            `,
            [paymentReference]
          );
          const existing = existingResult.rows[0];

          if (existing) {
            if (
              existing.transaction_type !== 'QRIS_PAYMENT' ||
              existing.payer_wallet_id !== auth.walletId ||
              existing.payment_intent_id !== intent.id ||
              Number(existing.amount) !== amount
            ) {
              throw new HttpError(
                409,
                'Payment reference sudah digunakan untuk transaksi lain'
              );
            }

            return {
              replayed: true,
              transaction: {
                id: existing.id,
                amount,
                status: 'COMPLETED' as const,
                createdAt: existing.created_at
              },
              payer: {
                id: auth.walletId,
                username: auth.username,
                name: auth.displayName,
                displayName: auth.displayName,
                balance: Number(existing.payer_balance_after),
                currency: 'IDR' as const
              },
              payee: {
                id: intent.payee_wallet_id,
                username: intent.payee_username,
                name: intent.payee_display_name,
                displayName: intent.payee_display_name,
                balance: Number(existing.payee_balance_after),
                currency: 'IDR' as const
              }
            };
          }
        }

        if (intent.status !== 'ACTIVE') {
          throw new HttpError(409, 'QR sudah dipakai atau tidak aktif');
        }

        if (intent.expires_at.getTime() <= Date.now()) {
          await client.query(
            `
              UPDATE payment_intents
              SET status = 'EXPIRED'
              WHERE id = $1
            `,
            [intent.id]
          );

          throw new HttpError(410, 'QR sudah kedaluwarsa');
        }

        const walletIds = [auth.walletId, intent.payee_wallet_id].sort();

        const walletResult = await client.query<{
          id: string;
          balance: string;
        }>(
          `
            SELECT id, balance::TEXT
            FROM wallets
            WHERE id = ANY($1::UUID[])
            ORDER BY id
            FOR UPDATE
          `,
          [walletIds]
        );

        const balances = new Map(
          walletResult.rows.map((wallet) => [
            wallet.id,
            Number(wallet.balance)
          ])
        );

        const payerBalance = balances.get(auth.walletId);
        const payeeBalance = balances.get(intent.payee_wallet_id);

        if (payerBalance === undefined || payeeBalance === undefined) {
          throw new HttpError(404, 'Wallet tidak ditemukan');
        }

        if (payerBalance < amount) {
          throw new HttpError(409, 'Saldo tidak cukup');
        }

        const payerBalanceAfter = payerBalance - amount;
        const payeeBalanceAfter = payeeBalance + amount;

        await client.query(
          `
            UPDATE wallets
            SET
              balance = CASE
                WHEN id = $1 THEN $3::BIGINT
                WHEN id = $2 THEN $4::BIGINT
              END,
              version = version + 1,
              updated_at = NOW()
            WHERE id IN ($1, $2)
          `,
          [
            auth.walletId,
            intent.payee_wallet_id,
            payerBalanceAfter,
            payeeBalanceAfter
          ]
        );

        const transactionResult = await client.query<{
          id: string;
          created_at: Date;
        }>(
          `
            INSERT INTO transactions (
              payment_intent_id,
              payer_wallet_id,
              payee_wallet_id,
              amount,
              payment_reference,
              transaction_type
            )
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, created_at
          `,
          [
            intent.id,
            auth.walletId,
            intent.payee_wallet_id,
            amount,
            paymentReference ?? null,
            isQrisPayment ? 'QRIS_PAYMENT' : null
          ]
        );

        const completedTransaction = transactionResult.rows[0];

        if (!completedTransaction) {
          throw new Error('Transaction record gagal dibuat');
        }

        await client.query(
          `
            INSERT INTO ledger_entries (
              transaction_id,
              wallet_id,
              direction,
              amount,
              balance_after
            )
            VALUES
              ($1, $2, 'DEBIT', $4, $5),
              ($1, $3, 'CREDIT', $4, $6)
          `,
          [
            completedTransaction.id,
            auth.walletId,
            intent.payee_wallet_id,
            amount,
            payerBalanceAfter,
            payeeBalanceAfter
          ]
        );

        await client.query(
          `
            UPDATE payment_intents
            SET status = 'PAID', paid_at = NOW()
            WHERE id = $1
          `,
          [intent.id]
        );

        return {
          replayed: false,
          transaction: {
            id: completedTransaction.id,
            amount,
            status: 'COMPLETED',
            createdAt: completedTransaction.created_at
          },
          payer: {
            id: auth.walletId,
            username: auth.username,
            name: auth.displayName,
            displayName: auth.displayName,
            balance: payerBalanceAfter,
            currency: 'IDR'
          },
          payee: {
            id: intent.payee_wallet_id,
            username: intent.payee_username,
            name: intent.payee_display_name,
            displayName: intent.payee_display_name,
            balance: payeeBalanceAfter,
            currency: 'IDR'
          }
        };
      });

      const { replayed, ...paymentResult } = result;
      response.status(replayed ? 200 : 201).json({
        ok: true,
        ...(paymentReference ? { paymentReference } : {}),
        ...paymentResult
      });
    } catch (error) {
      next(error);
    }
  }
);

app.get(
  '/api/psp/cryptopay/qris/payments/:paymentReference',
  requireAuth,
  async (request: AuthenticatedRequest, response, next) => {
    try {
      const auth = requireRequestAuth(request);
      const paymentReference = z.string().uuid().safeParse(
        request.params.paymentReference
      );
      if (!paymentReference.success) {
        throw new HttpError(400, 'Payment reference tidak valid');
      }

      const result = await query<{
        id: string;
        amount: string;
        created_at: Date;
        payer_balance_after: string;
        payee_wallet_id: string;
        payee_username: string;
        payee_display_name: string;
        payee_balance_after: string;
      }>(
        `
          SELECT
            t.id,
            t.amount::TEXT,
            t.created_at,
            payer_entry.balance_after::TEXT AS payer_balance_after,
            t.payee_wallet_id,
            payee.username AS payee_username,
            payee.display_name AS payee_display_name,
            payee_entry.balance_after::TEXT AS payee_balance_after
          FROM transactions t
          JOIN ledger_entries payer_entry
            ON payer_entry.transaction_id = t.id
            AND payer_entry.wallet_id = t.payer_wallet_id
            AND payer_entry.direction = 'DEBIT'
          JOIN ledger_entries payee_entry
            ON payee_entry.transaction_id = t.id
            AND payee_entry.wallet_id = t.payee_wallet_id
            AND payee_entry.direction = 'CREDIT'
          JOIN wallets payee_wallet ON payee_wallet.id = t.payee_wallet_id
          JOIN users payee ON payee.id = payee_wallet.user_id
          WHERE t.payment_reference = $1
            AND t.payer_wallet_id = $2
            AND t.transaction_type = 'QRIS_PAYMENT'
          LIMIT 1
        `,
        [paymentReference.data, auth.walletId]
      );
      const payment = result.rows[0];

      if (!payment) {
        response.status(404).json({
          paymentReference: paymentReference.data,
          status: 'NOT_FOUND'
        });
        return;
      }

      response.json({
        paymentReference: paymentReference.data,
        status: 'COMPLETED',
        transaction: {
          id: payment.id,
          amount: Number(payment.amount),
          status: 'COMPLETED',
          createdAt: payment.created_at
        },
        payer: {
          id: auth.walletId,
          username: auth.username,
          name: auth.displayName,
          displayName: auth.displayName,
          balance: Number(payment.payer_balance_after),
          currency: 'IDR'
        },
        payee: {
          id: payment.payee_wallet_id,
          username: payment.payee_username,
          name: payment.payee_display_name,
          displayName: payment.payee_display_name,
          balance: Number(payment.payee_balance_after),
          currency: 'IDR'
        }
      });
    } catch (error) {
      next(error);
    }
  }
);

app.use(smartDooitGpnDebitRouter);
app.use(smartDooitGpnDebitErrorHandler);
app.use(tapCardRouter);
app.use(tapCardErrorHandler);
app.use(cryptoPayRouter);
app.use(cryptoPayErrorHandler);

app.get(
  '/api/transactions',
  requireAuth,
  async (request: AuthenticatedRequest, response, next) => {
    try {
      const auth = requireRequestAuth(request);

      const result = await query<{
        id: string;
        amount: string;
        status: string;
        created_at: Date;
        payer_wallet_id: string;
        payee_wallet_id: string;
        transfer_type: string | null;
        payer_username: string;
        payer_display_name: string;
        payee_username: string;
        payee_display_name: string;
      }>(
        `
        WITH activity AS (
          SELECT
            id,
            amount,
            status,
            created_at,
            payer_wallet_id,
            payee_wallet_id,
            transaction_type AS transfer_type
          FROM transactions
          UNION ALL
          SELECT
            id,
            amount,
            'COMPLETED' AS status,
            created_at,
            source_wallet_id AS payer_wallet_id,
            destination_wallet_id AS payee_wallet_id,
            transfer_type
          FROM internal_transfers
        )
          SELECT
            t.id,
            t.amount::TEXT,
            t.status,
            t.created_at,
            t.payer_wallet_id,
            t.payee_wallet_id,
            t.transfer_type,
            payer.username AS payer_username,
            payer.display_name AS payer_display_name,
            payee.username AS payee_username,
            payee.display_name AS payee_display_name
          FROM activity t
          JOIN wallets payer_wallet ON payer_wallet.id = t.payer_wallet_id
          JOIN users payer ON payer.id = payer_wallet.user_id
          JOIN wallets payee_wallet ON payee_wallet.id = t.payee_wallet_id
          JOIN users payee ON payee.id = payee_wallet.user_id
          WHERE t.payer_wallet_id = $1 OR t.payee_wallet_id = $1
          ORDER BY t.created_at DESC
          LIMIT 50
        `,
        [auth.walletId]
      );

      response.json({
        transactions: result.rows.map((row) => {
          const outgoing = row.payer_wallet_id === auth.walletId;
          const direction = outgoing ? 'OUTGOING' : 'INCOMING';
          const counterparty = outgoing
            ? {
                username: row.payee_username,
                displayName: row.payee_display_name
              }
            : {
                username: row.payer_username,
                displayName: row.payer_display_name
              };

          return {
            id: row.id,
            at: row.created_at.getTime(),
            createdAt: row.created_at,
            amount: Number(row.amount),
            status: row.status,
            from: row.payer_wallet_id,
            to: row.payee_wallet_id,
            direction,
            description: getSmartDooitTransactionDescription(
              row.transfer_type,
              direction,
              counterparty.displayName,
              counterparty.username
            ),
            counterparty
          };
        })
      });
    } catch (error) {
      next(error);
    }
  }
);

const webDistPath = path.resolve(process.cwd(), 'public');
const webIndexPath = path.join(webDistPath, 'index.html');

app.use(express.static(webDistPath));

app.get('*', (request, response) => {
  if (
    request.path === '/api' ||
    request.path.startsWith('/api/')
  ) {
    response.status(404).json({
      error: 'Endpoint tidak ditemukan'
    });
    return;
  }

  if (!fs.existsSync(webIndexPath)) {
    response.status(404).json({
      error: 'XoPay Web belum tersedia'
    });
    return;
  }

  response.sendFile(webIndexPath);
});

app.use(
  (
    error: unknown,
    _request: Request,
    response: Response,
    _next: NextFunction
  ) => {
    if (error instanceof HttpError) {
      response.status(error.status).json({ error: error.message });
      return;
    }

    console.error(error);
    response.status(500).json({ error: 'Internal server error' });
  }
);

async function start(): Promise<void> {
  await initializeSchema();
  await seedFixtures();

  app.listen(config.PORT, config.HOST, () => {
    console.log(
      `XoPay backend berjalan di http://${config.HOST}:${config.PORT}`
    );
  });
}

start().catch(async (error) => {
  console.error('XoPay gagal dijalankan:', error);
  await pool.end();
  process.exit(1);
});
