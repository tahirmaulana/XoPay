import type { PoolClient } from 'pg';
import { transaction } from './database';
import {
  normalizeWithdrawalEmail,
  type InternalWithdrawalInput
} from './internal-withdrawal-helpers';

const maxPostgresBigint = 9_223_372_036_854_775_807n;

interface WalletRow {
  id: string;
  user_id: string;
  username: string;
  display_name: string;
  balance: string;
}

interface TransferRow {
  id: string;
  reference_key: string;
  transfer_type: string;
  customer_email: string;
  amount: string;
  created_at: Date;
  source_wallet_id: string;
  destination_wallet_id: string;
  destination_username: string;
  destination_display_name: string;
}

type WithdrawalTransferType =
  | 'INDORAX_WITHDRAWAL'
  | 'DASP_WITHDRAWAL';
type DepositTransferType = 'INDORAX_DEPOSIT' | 'DASP_DEPOSIT';

export interface InternalTransferResult {
  referenceKey: string;
  status: 'COMPLETED';
  amount: string;
  description: string | null;
  destination: {
    walletId: string;
    username: string;
    displayName: string;
  };
  createdAt: Date;
  replayed: boolean;
}

export class InternalWithdrawalError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export class InternalDepositError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

function mapTransfer(
  row: TransferRow,
  replayed: boolean
): InternalTransferResult {
  return {
    referenceKey: row.reference_key,
    status: 'COMPLETED',
    amount: row.amount,
    description:
      row.transfer_type === 'DASP_WITHDRAWAL'
        ? 'CryptoPay: withdrawal dari Indorax'
        : null,
    destination: {
      walletId: row.destination_wallet_id,
      username: row.destination_username,
      displayName: row.destination_display_name
    },
    createdAt: row.created_at,
    replayed
  };
}

async function findTransfer(
  client: PoolClient,
  referenceKey: string
): Promise<TransferRow | null> {
  const result = await client.query<TransferRow>(
    `
      SELECT
        internal_transfer.id,
        internal_transfer.reference_key,
        internal_transfer.transfer_type,
        internal_transfer.customer_email,
        internal_transfer.amount::TEXT,
        internal_transfer.created_at,
        internal_transfer.source_wallet_id,
        internal_transfer.destination_wallet_id,
        destination.username AS destination_username,
        destination.display_name AS destination_display_name
      FROM internal_transfers internal_transfer
      JOIN wallets destination_wallet
        ON destination_wallet.id = internal_transfer.destination_wallet_id
      JOIN users destination
        ON destination.id = destination_wallet.user_id
      WHERE internal_transfer.reference_key = $1
      FOR UPDATE OF internal_transfer
    `,
    [referenceKey]
  );

  return result.rows[0] ?? null;
}

async function findVerifiedCustomer(
  client: PoolClient,
  email: string
): Promise<WalletRow[]> {
  const result = await client.query<WalletRow>(
    `
      SELECT
        wallet.id,
        user_account.id AS user_id,
        user_account.username,
        user_account.display_name,
        wallet.balance::TEXT
      FROM user_identities google_identity
      JOIN users user_account
        ON user_account.id = google_identity.user_id
      JOIN wallets wallet
        ON wallet.user_id = user_account.id AND wallet.currency = 'IDR'
      WHERE google_identity.provider = 'GOOGLE'
        AND google_identity.email_verified = TRUE
        AND LOWER(BTRIM(google_identity.email)) = $1
        AND user_account.status = 'ACTIVE'
      ORDER BY user_account.id
      LIMIT 2
    `,
    [email]
  );

  return result.rows;
}

async function findTreasury(
  client: PoolClient,
  username: string
): Promise<WalletRow | null> {
  const result = await client.query<WalletRow>(
    `
      SELECT
        wallet.id,
        user_account.id AS user_id,
        user_account.username,
        user_account.display_name,
        wallet.balance::TEXT
      FROM users user_account
      JOIN wallets wallet
        ON wallet.user_id = user_account.id AND wallet.currency = 'IDR'
      WHERE user_account.username = $1
        AND user_account.status = 'ACTIVE'
      LIMIT 1
    `,
    [username]
  );

  return result.rows[0] ?? null;
}

export async function executeInternalWithdrawal(
  input: InternalWithdrawalInput,
  treasuryUsername: string,
  transferType: WithdrawalTransferType = 'INDORAX_WITHDRAWAL'
) {
  const email = normalizeWithdrawalEmail(input.email);

  return transaction(async (client) => {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      [input.withdrawalId]
    );

    const existing = await findTransfer(client, input.withdrawalId);

    if (existing) {
      if (
        existing.transfer_type !== transferType ||
        existing.customer_email !== email ||
        existing.amount !== input.amount
      ) {
        throw new InternalWithdrawalError(
          409,
          'Withdrawal reference was already used with different details'
        );
      }

      return mapTransfer(existing, true);
    }

    const customer = await findVerifiedCustomer(client, email);
    const treasury = await findTreasury(client, treasuryUsername);

    if (!treasury) {
      throw new InternalWithdrawalError(
        503,
        'XoPay Indorax treasury wallet is unavailable'
      );
    }

    if (customer.length === 0) {
      throw new InternalWithdrawalError(
        404,
        'No active XoPay account has this verified email'
      );
    }

    if (customer.length > 1) {
      throw new InternalWithdrawalError(
        409,
        'The verified email is linked to multiple XoPay accounts'
      );
    }

    const target = customer[0];

    if (!target || target.user_id === treasury.user_id) {
      throw new InternalWithdrawalError(
        409,
        'Withdrawal destination cannot be the Indorax treasury'
      );
    }

    const walletIds = [target.id, treasury.id].sort();
    const lockedWallets = await client.query<WalletRow>(
      `
        SELECT
          wallet.id,
          user_account.id AS user_id,
          user_account.username,
          user_account.display_name,
          wallet.balance::TEXT
        FROM wallets wallet
        JOIN users user_account ON user_account.id = wallet.user_id
        WHERE wallet.id = ANY($1::UUID[])
          AND wallet.currency = 'IDR'
          AND user_account.status = 'ACTIVE'
        ORDER BY wallet.id
        FOR UPDATE OF wallet
      `,
      [walletIds]
    );

    if (lockedWallets.rows.length !== 2) {
      throw new InternalWithdrawalError(
        409,
        'Withdrawal wallets are no longer available'
      );
    }

    const lockedById = new Map(
      lockedWallets.rows.map((wallet) => [wallet.id, wallet])
    );
    const lockedTreasury = lockedById.get(treasury.id);
    const lockedTarget = lockedById.get(target.id);

    if (!lockedTreasury || !lockedTarget) {
      throw new Error('Locked XoPay withdrawal wallets are inconsistent');
    }

    const amount = BigInt(input.amount);
    const treasuryBalance = BigInt(lockedTreasury.balance);
    const targetBalance = BigInt(lockedTarget.balance);
    const fundedTreasuryBalance = treasuryBalance + amount;
    const targetBalanceAfter = targetBalance + amount;

    if (
      fundedTreasuryBalance > maxPostgresBigint ||
      targetBalanceAfter > maxPostgresBigint
    ) {
      throw new InternalWithdrawalError(
        409,
        'Withdrawal exceeds the supported wallet balance'
      );
    }

    const fundingReference =
      `${transferType.toLowerCase().replace('_', '-')}:` +
      `${input.withdrawalId}:funding`;
    const funding = await client.query(
      `
        INSERT INTO wallet_credits (
          wallet_id,
          credit_type,
          reference_key,
          amount,
          balance_after
        )
        VALUES ($1, $2, $3, $4, $5)
      `,
      [
        lockedTreasury.id,
        transferType,
        fundingReference,
        input.amount,
        fundedTreasuryBalance.toString()
      ]
    );

    if (funding.rowCount !== 1) {
      throw new Error('XoPay treasury funding entry was not recorded');
    }

    await client.query(
      `
        UPDATE wallets
        SET balance = $2, version = version + 1, updated_at = NOW()
        WHERE id = $1
      `,
      [lockedTreasury.id, fundedTreasuryBalance.toString()]
    );

    const transferResult = await client.query<{
      id: string;
      created_at: Date;
    }>(
      `
        INSERT INTO internal_transfers (
          reference_key,
          transfer_type,
          customer_email,
          funding_reference_key,
          source_wallet_id,
          destination_wallet_id,
          amount
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, created_at
      `,
      [
        input.withdrawalId,
        transferType,
        email,
        fundingReference,
        lockedTreasury.id,
        lockedTarget.id,
        input.amount
      ]
    );
    const transfer = transferResult.rows[0];

    if (!transfer) {
      throw new Error('XoPay internal transfer record was not created');
    }

    await client.query(
      `
        INSERT INTO ledger_entries (
          internal_transfer_id,
          wallet_id,
          direction,
          amount,
          balance_after
        )
        VALUES ($1, $2, 'DEBIT', $3, $4)
      `,
      [
        transfer.id,
        lockedTreasury.id,
        input.amount,
        treasuryBalance.toString()
      ]
    );

    await client.query(
      `
        UPDATE wallets
        SET balance = $2, version = version + 1, updated_at = NOW()
        WHERE id = $1
      `,
      [lockedTreasury.id, treasuryBalance.toString()]
    );

    await client.query(
      `
        UPDATE wallets
        SET balance = $2, version = version + 1, updated_at = NOW()
        WHERE id = $1
      `,
      [lockedTarget.id, targetBalanceAfter.toString()]
    );

    await client.query(
      `
        INSERT INTO ledger_entries (
          internal_transfer_id,
          wallet_id,
          direction,
          amount,
          balance_after
        )
        VALUES ($1, $2, 'CREDIT', $3, $4)
      `,
      [
        transfer.id,
        lockedTarget.id,
        input.amount,
        targetBalanceAfter.toString()
      ]
    );

    return mapTransfer(
      {
        id: transfer.id,
        reference_key: input.withdrawalId,
        transfer_type: transferType,
        customer_email: email,
        amount: input.amount,
        created_at: transfer.created_at,
        source_wallet_id: lockedTreasury.id,
        destination_wallet_id: lockedTarget.id,
        destination_username: lockedTarget.username,
        destination_display_name: lockedTarget.display_name
      },
      false
    );
  });
}

export async function executeInternalDeposit(
  input: {
    depositId: string;
    email: string;
    amount: string;
  },
  treasuryUsername: string,
  transferType: DepositTransferType = 'INDORAX_DEPOSIT'
) {
  const email = normalizeWithdrawalEmail(input.email);

  return transaction(async (client) => {
    await client.query(
      'SELECT pg_advisory_xact_lock(hashtext($1))',
      [input.depositId]
    );

    const existing = await findTransfer(client, input.depositId);

    if (existing) {
      if (
        existing.transfer_type !== transferType ||
        existing.customer_email !== email ||
        existing.amount !== input.amount
      ) {
        throw new InternalDepositError(
          409,
          'Deposit reference was already used with different details'
        );
      }

      return mapTransfer(existing, true);
    }

    const customer = await findVerifiedCustomer(client, email);
    const treasury = await findTreasury(client, treasuryUsername);

    if (!treasury) {
      throw new InternalDepositError(
        503,
        'XoPay Indorax treasury wallet is unavailable'
      );
    }

    if (customer.length === 0) {
      throw new InternalDepositError(
        404,
        'No active XoPay account has this verified email'
      );
    }

    if (customer.length > 1) {
      throw new InternalDepositError(
        409,
        'The verified email is linked to multiple XoPay accounts'
      );
    }

    const source = customer[0];

    if (!source || source.user_id === treasury.user_id) {
      throw new InternalDepositError(
        409,
        'Deposit source cannot be the Indorax treasury'
      );
    }

    const walletIds = [source.id, treasury.id].sort();
    const lockedWallets = await client.query<WalletRow>(
      `
        SELECT
          wallet.id,
          user_account.id AS user_id,
          user_account.username,
          user_account.display_name,
          wallet.balance::TEXT
        FROM wallets wallet
        JOIN users user_account ON user_account.id = wallet.user_id
        WHERE wallet.id = ANY($1::UUID[])
          AND wallet.currency = 'IDR'
          AND user_account.status = 'ACTIVE'
        ORDER BY wallet.id
        FOR UPDATE OF wallet
      `,
      [walletIds]
    );

    if (lockedWallets.rows.length !== 2) {
      throw new InternalDepositError(
        409,
        'Deposit wallets are no longer available'
      );
    }

    const lockedById = new Map(
      lockedWallets.rows.map((wallet) => [wallet.id, wallet])
    );
    const lockedTreasury = lockedById.get(treasury.id);
    const lockedSource = lockedById.get(source.id);

    if (!lockedTreasury || !lockedSource) {
      throw new Error('Locked XoPay deposit wallets are inconsistent');
    }

    const amount = BigInt(input.amount);
    const sourceBalance = BigInt(lockedSource.balance);
    const treasuryBalance = BigInt(lockedTreasury.balance);
    const treasuryBalanceAfter = treasuryBalance + amount;

    if (sourceBalance < amount) {
      throw new InternalDepositError(
        409,
        'Insufficient XoPay IDR balance for deposit'
      );
    }

    if (treasuryBalanceAfter > maxPostgresBigint) {
      throw new InternalDepositError(
        409,
        'Deposit exceeds the supported treasury balance'
      );
    }

    const sourceBalanceAfter = sourceBalance - amount;
    const fundingReference =
      `${transferType.toLowerCase().replace('_', '-')}:` +
      `${input.depositId}:funding`;
    const funding = await client.query(
      `
        INSERT INTO wallet_credits (
          wallet_id,
          credit_type,
          reference_key,
          amount,
          balance_after
        )
        VALUES ($1, $2, $3, $4, $5)
      `,
      [
        lockedTreasury.id,
        transferType,
        fundingReference,
        input.amount,
        treasuryBalanceAfter.toString()
      ]
    );

    if (funding.rowCount !== 1) {
      throw new Error('XoPay deposit funding entry was not recorded');
    }

    const transferResult = await client.query<{
      id: string;
      created_at: Date;
    }>(
      `
        INSERT INTO internal_transfers (
          reference_key,
          transfer_type,
          customer_email,
          funding_reference_key,
          source_wallet_id,
          destination_wallet_id,
          amount
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, created_at
      `,
      [
        input.depositId,
        transferType,
        email,
        fundingReference,
        lockedSource.id,
        lockedTreasury.id,
        input.amount
      ]
    );
    const transfer = transferResult.rows[0];

    if (!transfer) {
      throw new Error('XoPay internal deposit record was not created');
    }

    await client.query(
      `
        UPDATE wallets
        SET balance = $2, version = version + 1, updated_at = NOW()
        WHERE id = $1
      `,
      [lockedSource.id, sourceBalanceAfter.toString()]
    );
    await client.query(
      `
        UPDATE wallets
        SET balance = $2, version = version + 1, updated_at = NOW()
        WHERE id = $1
      `,
      [lockedTreasury.id, treasuryBalanceAfter.toString()]
    );

    await client.query(
      `
        INSERT INTO ledger_entries (
          internal_transfer_id,
          wallet_id,
          direction,
          amount,
          balance_after
        )
        VALUES
          ($1, $2, 'DEBIT', $3, $4),
          ($1, $5, 'CREDIT', $3, $6)
      `,
      [
        transfer.id,
        lockedSource.id,
        input.amount,
        sourceBalanceAfter.toString(),
        lockedTreasury.id,
        treasuryBalanceAfter.toString()
      ]
    );

    return mapTransfer(
      {
        id: transfer.id,
        reference_key: input.depositId,
        transfer_type: transferType,
        customer_email: email,
        amount: input.amount,
        created_at: transfer.created_at,
        source_wallet_id: lockedSource.id,
        destination_wallet_id: lockedTreasury.id,
        destination_username: lockedTreasury.username,
        destination_display_name: lockedTreasury.display_name
      },
      false
    );
  });
}
