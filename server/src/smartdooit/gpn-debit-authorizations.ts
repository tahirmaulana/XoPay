import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { query } from '../database';
import type { AuthenticatedRequest } from '../types';

const authorizationSchema = z.object({
  authorizationId: z.string().uuid(),
  paymentIntentId: z.string().uuid(),
  amount: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  payeeUsername: z.string().regex(/^[a-z0-9_]{3,32}$/i),
  expectedUsdcAmountAtomic: z.string().regex(/^[1-9]\d*$/),
  rateSnapshot: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  snapshotAt: z.string().datetime(),
  walletAddress: z.string().regex(/^0x[0-9a-f]{40}$/i)
});

interface AuthorizationRow {
  payee_wallet_id: string;
  payee_username: string;
  fixed_amount: string | null;
  status: string;
  expires_at: Date;
  request_status: string;
}

export interface SmartDooitGpnDebitAuthorizationDependencies {
  authorize: (
    payerWalletId: string,
    input: z.infer<typeof authorizationSchema>
  ) => Promise<void>;
}

const defaultDependencies: SmartDooitGpnDebitAuthorizationDependencies = {
  async authorize(payerWalletId, input) {
    const result = await query<AuthorizationRow>(
      `
        SELECT
          i.payee_wallet_id,
          payee.username AS payee_username,
          i.fixed_amount::TEXT,
          i.status,
          i.expires_at,
          request.status AS request_status
        FROM payment_intents i
        JOIN gpn_debit_payment_requests request
          ON request.payment_intent_id = i.id
         AND request.payment_reference = $3
         AND request.status = 'PENDING'
        JOIN wallets payee_wallet ON payee_wallet.id = i.payee_wallet_id
        JOIN users payee ON payee.id = payee_wallet.user_id
        JOIN wallets payer_wallet ON payer_wallet.id = $2
        JOIN tap_cards card
          ON card.user_id = payer_wallet.user_id
         AND card.id = request.payer_card_id
         AND card.service_name = 'gpn-debit'
         AND card.status = 'ACTIVE'
        WHERE i.id = $1
          AND i.channel = 'TAP_CARD'
        LIMIT 1
      `,
      [input.paymentIntentId, payerWalletId, input.authorizationId]
    );
    const intent = result.rows[0];
    if (
      !intent ||
      intent.request_status !== 'PENDING' ||
      intent.status !== 'ACTIVE' ||
      intent.expires_at.getTime() <= Date.now() ||
      intent.payee_username !== input.payeeUsername ||
      intent.payee_wallet_id === payerWalletId ||
      (intent.fixed_amount !== null &&
        Number(intent.fixed_amount) !== input.amount)
    ) {
      throw new Error(
        'The gpn-debit payment intent is not available for authorization.'
      );
    }
  }
};

export function createSmartDooitGpnDebitAuthorizationRouter(
  dependencies: SmartDooitGpnDebitAuthorizationDependencies =
    defaultDependencies
): Router {
  const router = Router();

  router.post(
    '/api/protocol/cryptopay/gpn-debit/authorizations',
    requireAuth,
    async (request: AuthenticatedRequest, response, next) => {
      const parsed = authorizationSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({
          error: parsed.error.issues[0]?.message ??
            'The gpn-debit authorization request is invalid.'
        });
        return;
      }

      if (!request.auth) {
        response.status(401).json({ error: 'Unauthorized' });
        return;
      }

      try {
        await dependencies.authorize(request.auth.walletId, parsed.data);
        response.json({
          authorizationId: parsed.data.authorizationId,
          status: 'AUTHORIZED'
        });
      } catch (error) {
        if (
          error instanceof Error &&
          error.message ===
            'The gpn-debit payment intent is not available for authorization.'
        ) {
          response.status(409).json({ error: error.message });
          return;
        }
        next(error);
      }
    }
  );

  return router;
}

export const smartDooitGpnDebitAuthorizationRouter =
  createSmartDooitGpnDebitAuthorizationRouter();
