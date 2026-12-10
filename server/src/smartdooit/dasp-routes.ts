import { Router } from 'express';
import {
  authorizeInternalRequest,
  internalDepositSchema,
  internalWithdrawalSchema,
  type InternalDepositInput,
  type InternalWithdrawalInput
} from '../internal-withdrawal-helpers';
import {
  executeInternalDeposit,
  executeInternalWithdrawal,
  InternalDepositError,
  InternalWithdrawalError
} from '../internal-withdrawals';
import { config } from '../config';

type WithdrawalResult = Awaited<
  ReturnType<typeof executeInternalWithdrawal>
>;
type DepositResult = Awaited<
  ReturnType<typeof executeInternalDeposit>
>;

export interface SmartDooitDaspRouteDependencies {
  apiKey: string | undefined;
  treasuryUsername: string;
  executeWithdrawal: (
    input: InternalWithdrawalInput,
    treasuryUsername: string,
    transferType: 'DASP_WITHDRAWAL'
  ) => Promise<WithdrawalResult>;
  executeDeposit: (
    input: InternalDepositInput,
    treasuryUsername: string,
    transferType: 'DASP_DEPOSIT'
  ) => Promise<DepositResult>;
}

const defaultDependencies: SmartDooitDaspRouteDependencies = {
  apiKey: config.INDORAX_WITHDRAWAL_API_KEY,
  treasuryUsername: config.INDORAX_TREASURY_USERNAME,
  executeWithdrawal: executeInternalWithdrawal,
  executeDeposit: executeInternalDeposit
};

function isAuthorized(
  authorizationHeader: string | undefined,
  apiKey: string | undefined
): boolean {
  return Boolean(
    apiKey && authorizeInternalRequest(authorizationHeader, apiKey)
  );
}

export function createSmartDooitDaspRouter(
  dependencies: SmartDooitDaspRouteDependencies = defaultDependencies
): Router {
  const router = Router();

  router.post('/api/dasp/withdrawal', async (request, response, next) => {
    if (!dependencies.apiKey) {
      response.status(503).json({
        error: 'SmartDooit DASP routes are not configured'
      });
      return;
    }

    if (!isAuthorized(request.headers.authorization, dependencies.apiKey)) {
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
      const transfer = await dependencies.executeWithdrawal(
        parsed.data,
        dependencies.treasuryUsername,
        'DASP_WITHDRAWAL'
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
  });

  router.post('/api/dasp/deposit', async (request, response, next) => {
    if (!dependencies.apiKey) {
      response.status(503).json({
        error: 'SmartDooit DASP routes are not configured'
      });
      return;
    }

    if (!isAuthorized(request.headers.authorization, dependencies.apiKey)) {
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
      const transfer = await dependencies.executeDeposit(
        parsed.data,
        dependencies.treasuryUsername,
        'DASP_DEPOSIT'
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
  });

  return router;
}

export const smartDooitDaspRouter = createSmartDooitDaspRouter();
