import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import express from 'express';
import test from 'node:test';
import { createToken } from '../auth';
import {
  createSmartDooitGpnDebitAuthorizationRouter,
  type SmartDooitGpnDebitAuthorizationDependencies
} from './gpn-debit-authorizations';

const authorization = {
  authorizationId: '123e4567-e89b-42d3-a456-426614174000',
  paymentIntentId: '123e4567-e89b-42d3-a456-426614174001',
  amount: 25_000,
  payeeUsername: 'merchant',
  expectedUsdcAmountAtomic: '25000000',
  rateSnapshot: 15000,
  snapshotAt: '2026-12-10T00:00:00.000Z',
  walletAddress: '0x1234567890123456789012345678901234567890'
};

async function withRouter<T>(
  dependencies: SmartDooitGpnDebitAuthorizationDependencies,
  run: (baseUrl: string) => Promise<T>
): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use(createSmartDooitGpnDebitAuthorizationRouter(dependencies));
  const server: Server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();

  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('GPN debit authorization test server did not bind to a port');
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

test('SmartDooit gpn-debit authorization validates the XoPay payer session', async () => {
  let payerWalletId = '';
  const dependencies: SmartDooitGpnDebitAuthorizationDependencies = {
    async authorize(walletId, input) {
      payerWalletId = walletId;
      assert.deepEqual(input, authorization);
    }
  };
  const token = createToken({
    userId: 'payer-user',
    walletId: 'payer-wallet',
    username: 'payer',
    displayName: 'Payer'
  });

  await withRouter(dependencies, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/protocol/cryptopay/gpn-debit/authorizations`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(authorization)
      }
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      authorizationId: authorization.authorizationId,
      status: 'AUTHORIZED'
    });
  });

  assert.equal(payerWalletId, 'payer-wallet');
});

test('SmartDooit gpn-debit authorization rejects invalid or unauthenticated requests', async () => {
  let authorizeCalls = 0;
  const dependencies: SmartDooitGpnDebitAuthorizationDependencies = {
    async authorize() {
      authorizeCalls += 1;
    }
  };
  const token = createToken({
    userId: 'payer-user',
    walletId: 'payer-wallet',
    username: 'payer',
    displayName: 'Payer'
  });

  await withRouter(dependencies, async (baseUrl) => {
    const unauthorized = await fetch(
      `${baseUrl}/api/protocol/cryptopay/gpn-debit/authorizations`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(authorization)
      }
    );
    const invalid = await fetch(
      `${baseUrl}/api/protocol/cryptopay/gpn-debit/authorizations`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ ...authorization, amount: 0 })
      }
    );

    assert.equal(unauthorized.status, 401);
    assert.equal(invalid.status, 400);
  });

  assert.equal(authorizeCalls, 0);
});
