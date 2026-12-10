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
  id: string;
  payee_wallet_id: string;
  payee_username: string;
  fixed_amount: string | null;
  status: string;
  expires_at: Date;
}

export interface SmartDooitQrisAuthorizationDependencies {
  authorize: (
    payerWalletId: string,
    input: z.infer<typeof authorizationSchema>
  ) => Promise<void>;
}

const defaultDependencies: SmartDooitQrisAuthorizationDependencies = {
  async authorize(payerWalletId, input) {
    const result = await query<AuthorizationRow>(
      `
        SELECT
          i.id,
          i.payee_wallet_id,
          u.username AS payee_username,
          i.fixed_amount::TEXT,
          i.status,
          i.expires_at
        FROM payment_intents i
        JOIN wallets w ON w.id = i.payee_wallet_id
        JOIN users u ON u.id = w.user_id
        WHERE i.id = $1
        LIMIT 1
      `,
      [input.paymentIntentId]
    );
    const intent = result.rows[0];
    if (
      !intent ||
      intent.status !== 'ACTIVE' ||
      intent.expires_at.getTime() <= Date.now() ||
      intent.payee_username !== input.payeeUsername ||
      intent.payee_wallet_id === payerWalletId ||
      (intent.fixed_amount !== null &&
        Number(intent.fixed_amount) !== input.amount)
    ) {
      throw new Error('The QRIS payment intent is not available for authorization.');
    }
  }
};

export function createSmartDooitQrisAuthorizationRouter(
  dependencies: SmartDooitQrisAuthorizationDependencies = defaultDependencies
): Router {
  const router = Router();

  router.post(
    '/api/protocol/cryptopay/qris/authorizations',
    requireAuth,
    async (request: AuthenticatedRequest, response, next) => {
      const parsed = authorizationSchema.safeParse(request.body);
      if (!parsed.success) {
        response.status(400).json({
          error: parsed.error.issues[0]?.message ??
            'The QRIS authorization request is invalid.'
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
            'The QRIS payment intent is not available for authorization.'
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

export const smartDooitQrisAuthorizationRouter =
  createSmartDooitQrisAuthorizationRouter();
