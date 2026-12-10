import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import express from 'express';
import test from 'node:test';
import {
  createSmartDooitDaspRouter,
  type SmartDooitDaspRouteDependencies
} from './dasp-routes';
import { getSmartDooitTransactionDescription } from './history';

const withdrawal = {
  withdrawalId: 'c0a80123-4567-489a-8abc-1234567890ab',
  email: 'customer@example.com',
  amount: '2500'
};
const deposit = {
  depositId: 'c0a80123-4567-489a-8abc-1234567890ac',
  email: 'customer@example.com',
  amount: '3500'
};

async function withDaspApi<T>(
  dependencies: SmartDooitDaspRouteDependencies,
  run: (baseUrl: string) => Promise<T>
): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use(createSmartDooitDaspRouter(dependencies));
  const server: Server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('DASP test server did not bind to a TCP port');
  }

  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }
}

function createDependencies(): SmartDooitDaspRouteDependencies {
  const result = {
    referenceKey: withdrawal.withdrawalId,
    status: 'COMPLETED' as const,
    amount: withdrawal.amount,
    description: 'CryptoPay: withdrawal dari Indorax',
    destination: {
      walletId: 'wallet-1',
      username: 'customer',
      displayName: 'Customer'
    },
    createdAt: new Date('2026-12-10T00:00:00.000Z'),
    replayed: false
  };

  return {
    apiKey: 'a'.repeat(48),
    treasuryUsername: 'indorax',
    executeWithdrawal: async () => result,
    executeDeposit: async () => ({
      ...result,
      referenceKey: deposit.depositId,
      amount: deposit.amount,
      description: null
    }),
  };
}

test('DASP withdrawal and deposit routes use their isolated transfer types', async () => {
  const calls: Array<{
    route: string;
    transferType: string;
    amount: string;
  }> = [];
  const dependencies = createDependencies();
  const baseResult = {
    referenceKey: withdrawal.withdrawalId,
    status: 'COMPLETED' as const,
    amount: withdrawal.amount,
    description: 'CryptoPay: withdrawal dari Indorax',
    destination: {
      walletId: 'wallet-1',
      username: 'customer',
      displayName: 'Customer'
    },
    createdAt: new Date('2026-12-10T00:00:00.000Z'),
    replayed: false
  };
  dependencies.executeWithdrawal = async (input, _treasury, transferType) => {
    calls.push({
      route: 'withdrawal',
      transferType,
      amount: input.amount
    });
    return {
      ...baseResult,
      referenceKey: input.withdrawalId,
      amount: input.amount
    };
  };
  dependencies.executeDeposit = async (input, _treasury, transferType) => {
    calls.push({
      route: 'deposit',
      transferType,
      amount: input.amount
    });
    return {
      ...baseResult,
      referenceKey: input.depositId,
      amount: input.amount
    };
  };

  await withDaspApi(dependencies, async (baseUrl) => {
    const withdrawalResponse = await fetch(`${baseUrl}/api/dasp/withdrawal`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dependencies.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(withdrawal)
    });
    const depositResponse = await fetch(`${baseUrl}/api/dasp/deposit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dependencies.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(deposit)
    });

    assert.equal(withdrawalResponse.status, 201);
    assert.equal(depositResponse.status, 201);
  });

  assert.deepEqual(calls, [
    {
      route: 'withdrawal',
      transferType: 'DASP_WITHDRAWAL',
      amount: withdrawal.amount
    },
    {
      route: 'deposit',
      transferType: 'DASP_DEPOSIT',
      amount: deposit.amount
    }
  ]);
});

test('DASP routes reject unauthorized and invalid requests before processing', async () => {
  let calls = 0;
  const base = createDependencies();
  const dependencies: SmartDooitDaspRouteDependencies = {
    ...base,
    executeWithdrawal: async (...args) => {
      calls += 1;
      return base.executeWithdrawal(...args);
    },
    executeDeposit: async (...args) => {
      calls += 1;
      return base.executeDeposit(...args);
    }
  };

  await withDaspApi(dependencies, async (baseUrl) => {
    const unauthorized = await fetch(`${baseUrl}/api/dasp/withdrawal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(withdrawal)
    });
    const invalid = await fetch(`${baseUrl}/api/dasp/deposit`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${dependencies.apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ ...deposit, amount: '0' })
    });

    assert.equal(unauthorized.status, 401);
    assert.equal(invalid.status, 400);
  });

  assert.equal(calls, 0);
});

test('DASP withdrawal history labels reflect each account perspective', () => {
  assert.equal(
    getSmartDooitTransactionDescription(
      'DASP_WITHDRAWAL',
      'OUTGOING',
      'Customer Name'
    ),
    'CryptoPay: withdrawal ke Customer Name'
  );
  assert.equal(
    getSmartDooitTransactionDescription(
      'DASP_WITHDRAWAL',
      'INCOMING',
      'Indorax'
    ),
    'CryptoPay: withdrawal dari Indorax'
  );
  assert.equal(
    getSmartDooitTransactionDescription(
      'INDORAX_WITHDRAWAL',
      'OUTGOING',
      'Customer Name'
    ),
    null
  );
  assert.equal(
    getSmartDooitTransactionDescription(
      'DASP_DEPOSIT',
      'OUTGOING',
      'Indorax'
    ),
    'CryptoPay: deposit ke Indorax'
  );
  assert.equal(
    getSmartDooitTransactionDescription(
      'DASP_DEPOSIT',
      'INCOMING',
      'Customer Name'
    ),
    'CryptoPay: deposit dari Customer Name'
  );
});

test('CryptoPay payment history labels identify the payment counterparty', () => {
  assert.equal(
    getSmartDooitTransactionDescription(
      'QRIS_PAYMENT',
      'OUTGOING',
      'Merchant Name',
      'merchant_user'
    ),
    'CryptoPay: pembayaran ke merchant_user'
  );
  assert.equal(
    getSmartDooitTransactionDescription(
      'QRIS_PAYMENT',
      'INCOMING',
      'Payer Name',
      'payer_user'
    ),
    'CryptoPay: pembayaran dari payer_user'
  );
  assert.equal(
    getSmartDooitTransactionDescription(
      'GPN_DEBIT_PAYMENT',
      'OUTGOING',
      'Merchant Name',
      'merchant_user'
    ),
    'CryptoPay: pembayaran ke merchant_user'
  );
  assert.equal(
    getSmartDooitTransactionDescription(
      'GPN_DEBIT_PAYMENT',
      'INCOMING',
      'Payer Name',
      'payer_user'
    ),
    'CryptoPay: pembayaran dari payer_user'
  );
});
