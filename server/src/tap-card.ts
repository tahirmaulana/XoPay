import { compare } from 'bcryptjs';
import { createHmac } from 'node:crypto';
import {
  type NextFunction,
  type Request,
  type Response,
  Router,
} from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { requireAuth } from './auth';
import { config } from './config';
import { query, transaction } from './database';
import type { AuthenticatedRequest } from './types';

const router = Router();

interface TapCardRow {
  id: string;
  user_id: string;
  card_last4: string;
  service_name: 'native' | 'gpn-debit';
  status: 'ACTIVE' | 'INACTIVE';
  registered_at: Date;
  last_used_at: Date | null;
  deactivated_at: Date | null;
}

interface TapIntentRow {
  id: string;
  status: string;
  channel: string;
  fixed_amount: string | null;
  expires_at: Date;
  payee_wallet_id: string;
}

interface PayerCardRow {
  card_id: string;
  card_status: string;
  payer_user_id: string;
  payer_wallet_id: string;
  payer_username: string;
  payer_display_name: string;
  payer_pin_hash: string;
  payer_status: string;
  payer_balance: string;
}

type TapCardServiceName = TapCardRow['service_name'];

export class TapCardError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
  }
}

const cardIdentifierSchema = z.object({
  cardIdentifier: z.string().trim().min(4).max(512),
});

const tapIntentSchema = z.object({
  amount: z
    .number()
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER),
});

const tapPreflightSchema = z.object({
  paymentIntentId: z.string().uuid(),
  cardIdentifier: z.string().trim().min(4).max(512),
});

const tapPaymentSchema = tapPreflightSchema.extend({
  pin: z.string().regex(
    /^\d{8}$/,
    'PIN harus terdiri dari 8 digit'
  ),
});

function parseBody<T>(
  schema: z.ZodType<T>,
  body: unknown
): T {
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    throw new TapCardError(
      400,
      parsed.error.issues[0]?.message ??
        'Request tidak valid'
    );
  }

  return parsed.data;
}

function requireRequestAuth(request: AuthenticatedRequest) {
  if (!request.auth) {
    throw new TapCardError(401, 'Unauthorized');
  }

  return request.auth;
}

function getTapCardServiceName(service: unknown): TapCardServiceName {
  if (service === undefined) {
    return 'native';
  }
  if (service === 'gpn-debit') {
    return 'gpn-debit';
  }
  throw new TapCardError(404, 'Layanan Tap Card tidak ditemukan');
}

export function cardFingerprint(cardIdentifier: string): string {
  return createHmac('sha256', config.QR_SIGNING_SECRET)
    .update('xopay:tap-card:v1:')
    .update(cardIdentifier.trim())
    .digest('hex');
}

function cardLast4(cardIdentifier: string): string {
  const normalized = cardIdentifier
    .trim()
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase();

  return normalized.slice(-4).padStart(4, '•');
}

async function resolvePayerCard(
  executor: {
    query: typeof query;
  },
  fingerprint: string,
  lock = false,
  serviceName: TapCardServiceName = 'native'
): Promise<PayerCardRow | null> {
  const result = await executor.query<PayerCardRow>(
    `
      SELECT
        tc.id AS card_id,
        tc.status AS card_status,
        u.id AS payer_user_id,
        w.id AS payer_wallet_id,
        u.username AS payer_username,
        u.display_name AS payer_display_name,
        u.pin_hash AS payer_pin_hash,
        u.status AS payer_status,
        w.balance::TEXT AS payer_balance
      FROM tap_cards tc
      JOIN users u ON u.id = tc.user_id
      JOIN wallets w
        ON w.user_id = u.id
       AND w.currency = 'IDR'
      WHERE tc.card_fingerprint = $1
        AND tc.service_name = $2
      LIMIT 1
      ${lock ? 'FOR UPDATE OF tc, u, w' : ''}
    `,
    [fingerprint, serviceName]
  );

  return result.rows[0] ?? null;
}

export async function settleTapCardPayment(
  client: PoolClient,
  input: {
    paymentIntentId: string;
    payerWalletId: string;
    payeeWalletId: string;
    payerCardId: string;
    amount: number;
    paymentReference?: string;
    transactionType?: string;
  }
): Promise<{
  transaction: {
    id: string;
    amount: number;
    status: 'COMPLETED';
    createdAt: Date;
  };
  payerBalance: number;
  payeeBalance: number;
}> {
  const walletIds = [input.payerWalletId, input.payeeWalletId].sort();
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
  const payerBalance = balances.get(input.payerWalletId);
  const payeeBalance = balances.get(input.payeeWalletId);
  if (
    payerBalance === undefined ||
    payeeBalance === undefined
  ) {
    throw new TapCardError(404, 'Wallet tidak ditemukan');
  }
  if (payerBalance < input.amount) {
    throw new TapCardError(
      409,
      'Saldo tidak mencukupi',
      {
        code: 'INSUFFICIENT_BALANCE',
        amount: input.amount,
        availableBalance: payerBalance,
        shortfall: input.amount - payerBalance
      }
    );
  }

  const payerBalanceAfter = payerBalance - input.amount;
  const payeeBalanceAfter = payeeBalance + input.amount;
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
      input.payerWalletId,
      input.payeeWalletId,
      payerBalanceAfter,
      payeeBalanceAfter
    ]
  );

  const inserted = await client.query<{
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
      input.paymentIntentId,
      input.payerWalletId,
      input.payeeWalletId,
      input.amount,
      input.paymentReference ?? null,
      input.transactionType ?? null
    ]
  );
  const transactionRow = inserted.rows[0];
  if (!transactionRow) {
    throw new Error('Transaksi Tap Card gagal dibuat');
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
      transactionRow.id,
      input.payerWalletId,
      input.payeeWalletId,
      input.amount,
      payerBalanceAfter,
      payeeBalanceAfter
    ]
  );
  await client.query(
    `UPDATE payment_intents SET status = 'PAID', paid_at = NOW() WHERE id = $1`,
    [input.paymentIntentId]
  );
  await client.query(
    `
      UPDATE tap_cards
      SET last_used_at = NOW(), updated_at = NOW()
      WHERE id = $1
    `,
    [input.payerCardId]
  );

  return {
    transaction: {
      id: transactionRow.id,
      amount: input.amount,
      status: 'COMPLETED',
      createdAt: transactionRow.created_at
    },
    payerBalance: payerBalanceAfter,
    payeeBalance: payeeBalanceAfter
  };
}

function publicTapCard(card: TapCardRow | undefined) {
  if (!card) {
    return null;
  }

  return {
    id: card.id,
    last4: card.card_last4,
    serviceName: card.service_name,
    status: card.status,
    registeredAt: card.registered_at,
    lastUsedAt: card.last_used_at,
    deactivatedAt: card.deactivated_at,
  };
}

router.get(
  ['/api/me/tap-card', '/api/me/tap-card/:serviceName'],
  requireAuth,
  async (
    request: AuthenticatedRequest,
    response: Response,
    next: NextFunction
  ) => {
    try {
      const auth = requireRequestAuth(request);
      const serviceName = getTapCardServiceName(
        request.params.serviceName
      );

      const result = await query<TapCardRow>(
        `
          SELECT
            id,
            user_id,
            card_last4,
            service_name,
            status,
            registered_at,
            last_used_at,
            deactivated_at
          FROM tap_cards
          WHERE user_id = $1 AND service_name = $2
          ORDER BY created_at DESC
          LIMIT 1
        `,
        [auth.userId, serviceName]
      );

      response.json({
        card: publicTapCard(result.rows[0]),
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  ['/api/me/tap-card/register', '/api/me/tap-card/:serviceName/register'],
  requireAuth,
  async (
    request: AuthenticatedRequest,
    response: Response,
    next: NextFunction
  ) => {
    try {
      const auth = requireRequestAuth(request);
      const serviceName = getTapCardServiceName(
        request.params.serviceName
      );
      const input = parseBody(
        cardIdentifierSchema,
        request.body
      );

      const fingerprint = cardFingerprint(
        input.cardIdentifier
      );

      const card = await transaction(async (client) => {
        const cardOwner = await client.query<{
          user_id: string;
          service_name: TapCardServiceName;
        }>(
          `
            SELECT user_id, service_name
            FROM tap_cards
            WHERE card_fingerprint = $1
            LIMIT 1
            FOR UPDATE
          `,
          [fingerprint]
        );

        const existingOwner = cardOwner.rows[0];

        if (
          existingOwner &&
          (existingOwner.user_id !== auth.userId ||
            existingOwner.service_name !== serviceName)
        ) {
          throw new TapCardError(
            409,
            'Kartu sudah terhubung ke layanan Tap Card lain'
          );
        }

        await client.query(
          `
            UPDATE tap_cards
            SET
              status = 'INACTIVE',
              deactivated_at = NOW(),
              updated_at = NOW()
            WHERE
              user_id = $1
              AND status = 'ACTIVE'
              AND service_name = $3
              AND card_fingerprint <> $2
          `,
          [auth.userId, fingerprint, serviceName]
        );

        const result = await client.query<TapCardRow>(
          `
            INSERT INTO tap_cards (
              user_id,
              card_fingerprint,
              card_last4,
              service_name,
              status,
              registered_at,
              deactivated_at,
              updated_at
            )
            VALUES (
              $1,
              $2,
              $3,
              $4,
              'ACTIVE',
              NOW(),
              NULL,
              NOW()
            )
            ON CONFLICT (card_fingerprint)
            DO UPDATE SET
              status = 'ACTIVE',
              card_last4 = EXCLUDED.card_last4,
              service_name = EXCLUDED.service_name,
              deactivated_at = NULL,
              updated_at = NOW()
            RETURNING
              id,
              user_id,
              card_last4,
              service_name,
              status,
              registered_at,
              last_used_at,
              deactivated_at
          `,
          [
            auth.userId,
            fingerprint,
            cardLast4(input.cardIdentifier),
            serviceName,
          ]
        );

        const registeredCard = result.rows[0];

        if (!registeredCard) {
          throw new Error('Tap Card gagal didaftarkan');
        }

        return registeredCard;
      });

      response.status(201).json({
        card: publicTapCard(card),
      });
    } catch (error: any) {
      if (error?.code === '23505') {
        next(
          new TapCardError(
            409,
            'Kartu sudah terdaftar atau user sudah memiliki kartu aktif'
          )
        );
        return;
      }

      next(error);
    }
  }
);

router.post(
  ['/api/me/tap-card/deactivate', '/api/me/tap-card/:serviceName/deactivate'],
  requireAuth,
  async (
    request: AuthenticatedRequest,
    response: Response,
    next: NextFunction
  ) => {
    try {
      const auth = requireRequestAuth(request);
      const serviceName = getTapCardServiceName(
        request.params.serviceName
      );

      const result = await query<TapCardRow>(
        `
          UPDATE tap_cards
          SET
            status = 'INACTIVE',
            deactivated_at = NOW(),
            updated_at = NOW()
          WHERE
            user_id = $1
            AND service_name = $2
            AND status = 'ACTIVE'
          RETURNING
            id,
            user_id,
            card_last4,
            service_name,
            status,
            registered_at,
            last_used_at,
            deactivated_at
        `,
        [auth.userId, serviceName]
      );

      response.json({
        card: publicTapCard(result.rows[0]),
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/api/tap-card/intents',
  requireAuth,
  async (
    request: AuthenticatedRequest,
    response: Response,
    next: NextFunction
  ) => {
    try {
      const auth = requireRequestAuth(request);
      const input = parseBody(
        tapIntentSchema,
        request.body
      );

      const result = await query<{
        id: string;
        fixed_amount: string;
        expires_at: Date;
        status: string;
        channel: string;
      }>(
        `
          INSERT INTO payment_intents (
            payee_wallet_id,
            fixed_amount,
            channel,
            status,
            expires_at
          )
          VALUES (
            $1,
            $2,
            'TAP_CARD',
            'ACTIVE',
            NOW() + ($3 * INTERVAL '1 second')
          )
          RETURNING
            id,
            fixed_amount::TEXT,
            expires_at,
            status,
            channel
        `,
        [
          auth.walletId,
          input.amount,
          config.QR_TTL_SECONDS,
        ]
      );

      const intent = result.rows[0];

      if (!intent) {
        throw new Error(
          'Tap Card payment intent gagal dibuat'
        );
      }

      response.status(201).json({
        paymentIntent: {
          id: intent.id,
          amount: Number(intent.fixed_amount),
          status: intent.status,
          channel: intent.channel,
          expiresAt: intent.expires_at,
        },
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/api/tap-card/preflight',
  requireAuth,
  async (
    request: AuthenticatedRequest,
    response: Response,
    next: NextFunction
  ) => {
    try {
      const auth = requireRequestAuth(request);
      const input = parseBody(
        tapPreflightSchema,
        request.body
      );

      const intentResult = await query<TapIntentRow>(
        `
          SELECT
            id,
            status,
            channel,
            fixed_amount::TEXT,
            expires_at,
            payee_wallet_id
          FROM payment_intents
          WHERE id = $1
          LIMIT 1
        `,
        [input.paymentIntentId]
      );

      const intent = intentResult.rows[0];

      if (
        !intent ||
        intent.channel !== 'TAP_CARD' ||
        intent.payee_wallet_id !== auth.walletId
      ) {
        throw new TapCardError(
          404,
          'Tagihan Tap Card tidak ditemukan'
        );
      }

      if (intent.status !== 'ACTIVE') {
        throw new TapCardError(
          409,
          'Tagihan Tap Card sudah tidak aktif'
        );
      }

      if (new Date(intent.expires_at).getTime() <= Date.now()) {
        await query(
          `
            UPDATE payment_intents
            SET status = 'EXPIRED'
            WHERE id = $1 AND status = 'ACTIVE'
          `,
          [intent.id]
        );

        throw new TapCardError(
          410,
          'Tagihan Tap Card sudah kedaluwarsa'
        );
      }

      const payer = await resolvePayerCard(
        { query },
        cardFingerprint(input.cardIdentifier)
      );

      if (!payer) {
        throw new TapCardError(
          404,
          'Kartu belum terdaftar di XoPay'
        );
      }

      if (
        payer.card_status !== 'ACTIVE' ||
        payer.payer_status !== 'ACTIVE'
      ) {
        throw new TapCardError(
          403,
          'Kartu atau akun pembayar tidak aktif'
        );
      }

      if (payer.payer_wallet_id === auth.walletId) {
        throw new TapCardError(
          409,
          'Kartu milik penerima tidak dapat digunakan untuk membayar tagihan sendiri'
        );
      }

      const amount = Number(intent.fixed_amount);
      const availableBalance = Number(
        payer.payer_balance
      );
      const shortfall = Math.max(
        amount - availableBalance,
        0
      );

      if (availableBalance < amount) {
        throw new TapCardError(
          409,
          'Saldo tidak mencukupi',
          {
            code: 'INSUFFICIENT_BALANCE',
            amount,
            availableBalance,
            shortfall,
          }
        );
      }

      response.json({
        ready: true,
        payer: {
          username: payer.payer_username,
          displayName: payer.payer_display_name,
        },
        amount,
        availableBalance,
      });
    } catch (error) {
      next(error);
    }
  }
);

router.post(
  '/api/tap-card/payments',
  requireAuth,
  async (
    request: AuthenticatedRequest,
    response: Response,
    next: NextFunction
  ) => {
    try {
      const auth = requireRequestAuth(request);
      const input = parseBody(
        tapPaymentSchema,
        request.body
      );

      const result = await transaction(async (client) => {
        const intentResult =
          await client.query<TapIntentRow>(
            `
              SELECT
                id,
                status,
                channel,
                fixed_amount::TEXT,
                expires_at,
                payee_wallet_id
              FROM payment_intents
              WHERE id = $1
              LIMIT 1
              FOR UPDATE
            `,
            [input.paymentIntentId]
          );

        const intent = intentResult.rows[0];

        if (
          !intent ||
          intent.channel !== 'TAP_CARD' ||
          intent.payee_wallet_id !== auth.walletId
        ) {
          throw new TapCardError(
            404,
            'Tagihan Tap Card tidak ditemukan'
          );
        }

        if (intent.status !== 'ACTIVE') {
          throw new TapCardError(
            409,
            'Tagihan Tap Card sudah tidak aktif'
          );
        }

        if (
          new Date(intent.expires_at).getTime() <= Date.now()
        ) {
          await client.query(
            `
              UPDATE payment_intents
              SET status = 'EXPIRED'
              WHERE id = $1
            `,
            [intent.id]
          );

          throw new TapCardError(
            410,
            'Tagihan Tap Card sudah kedaluwarsa'
          );
        }

        const payer = await resolvePayerCard(
          {
            query: client.query.bind(client) as typeof query,
          },
          cardFingerprint(input.cardIdentifier),
          true
        );

        if (!payer) {
          throw new TapCardError(
            404,
            'Kartu belum terdaftar di XoPay'
          );
        }

        if (
          payer.card_status !== 'ACTIVE' ||
          payer.payer_status !== 'ACTIVE'
        ) {
          throw new TapCardError(
            403,
            'Kartu atau akun pembayar tidak aktif'
          );
        }

        if (payer.payer_wallet_id === auth.walletId) {
          throw new TapCardError(
            409,
            'Pembayaran ke akun sendiri tidak diizinkan'
          );
        }

        if (
          !(await compare(
            input.pin,
            payer.payer_pin_hash
          ))
        ) {
          throw new TapCardError(
            401,
            'PIN transaksi salah'
          );
        }

        const amount = Number(intent.fixed_amount);
        const settlement = await settleTapCardPayment(client, {
          paymentIntentId: intent.id,
          payerWalletId: payer.payer_wallet_id,
          payeeWalletId: auth.walletId,
          payerCardId: payer.card_id,
          amount
        });

        return {
          transaction: settlement.transaction,
          payer: {
            id: payer.payer_wallet_id,
            username: payer.payer_username,
            name: payer.payer_display_name,
            displayName:
              payer.payer_display_name,
            balance: settlement.payerBalance,
            currency: 'IDR' as const,
          },
          payee: {
            id: auth.walletId,
            username: auth.username,
            name: auth.displayName,
            displayName: auth.displayName,
            balance: settlement.payeeBalance,
            currency: 'IDR' as const,
          },
        };
      });

      response.status(201).json({
        ok: true,
        ...result,
      });
    } catch (error) {
      next(error);
    }
  }
);

export function tapCardErrorHandler(
  error: unknown,
  _request: Request,
  response: Response,
  next: NextFunction
): void {
  if (!(error instanceof TapCardError)) {
    next(error);
    return;
  }

  response.status(error.status).json({
    error: error.message,
    ...(error.details ?? {}),
  });
}

export default router;
