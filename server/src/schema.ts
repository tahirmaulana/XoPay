import { hash } from 'bcryptjs';
import { config } from './config';
import { pool, transaction } from './database';

const schemaSql = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  username VARCHAR(32) NOT NULL,
  display_name VARCHAR(64) NOT NULL,
  password_hash TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT users_username_format
    CHECK (username = LOWER(username) AND username ~ '^[a-z0-9_]+$'),
  CONSTRAINT users_username_unique UNIQUE (username),
  CONSTRAINT users_status_valid CHECK (status IN ('ACTIVE', 'SUSPENDED'))
);

ALTER TABLE users
ADD COLUMN IF NOT EXISTS password_hash TEXT;

CREATE TABLE IF NOT EXISTS user_identities (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider VARCHAR(32) NOT NULL,
  provider_subject TEXT NOT NULL,
  email TEXT NOT NULL,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT user_identities_provider_valid
    CHECK (provider IN ('GOOGLE')),
  CONSTRAINT user_identities_provider_subject_unique
    UNIQUE (provider, provider_subject),
  CONSTRAINT user_identities_user_provider_unique
    UNIQUE (user_id, provider)
);

CREATE INDEX IF NOT EXISTS user_identities_user_idx
ON user_identities(user_id);

CREATE INDEX IF NOT EXISTS user_identities_verified_email_idx
ON user_identities(LOWER(BTRIM(email)))
WHERE email_verified = TRUE;

CREATE TABLE IF NOT EXISTS wallets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  currency CHAR(3) NOT NULL DEFAULT 'IDR',
  balance BIGINT NOT NULL DEFAULT 0,
  version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT wallets_user_currency_unique UNIQUE (user_id, currency),
  CONSTRAINT wallets_currency_idr CHECK (currency = 'IDR'),
  CONSTRAINT wallets_balance_non_negative CHECK (balance >= 0)
);

CREATE TABLE IF NOT EXISTS wallet_credits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  credit_type VARCHAR(32) NOT NULL,
  reference_key TEXT NOT NULL UNIQUE,
  amount BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT wallet_credits_type_valid
    CHECK (credit_type IN ('GOOGLE_ONBOARDING')),
  CONSTRAINT wallet_credits_amount_positive
    CHECK (amount > 0),
  CONSTRAINT wallet_credits_balance_nonnegative
    CHECK (balance_after >= 0)
);

CREATE INDEX IF NOT EXISTS wallet_credits_wallet_idx
ON wallet_credits(wallet_id, created_at DESC);

CREATE TABLE IF NOT EXISTS tap_cards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  card_fingerprint TEXT NOT NULL UNIQUE,
  card_last4 VARCHAR(4) NOT NULL,
  service_name VARCHAR(32) NOT NULL DEFAULT 'native',
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  deactivated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT tap_cards_status_valid
    CHECK (status IN ('ACTIVE', 'INACTIVE')),
  CONSTRAINT tap_cards_service_name_valid
    CHECK (service_name IN ('native', 'gpn-debit'))
);

ALTER TABLE tap_cards
  ADD COLUMN IF NOT EXISTS service_name VARCHAR(32) NOT NULL DEFAULT 'native';
UPDATE tap_cards
  SET service_name = 'native'
  WHERE service_name = 'NATIVE';
ALTER TABLE tap_cards
  DROP CONSTRAINT IF EXISTS tap_cards_service_name_valid;
ALTER TABLE tap_cards
  ADD CONSTRAINT tap_cards_service_name_valid
  CHECK (service_name IN ('native', 'gpn-debit'));

DROP INDEX IF EXISTS tap_cards_one_active_per_user_idx;
CREATE UNIQUE INDEX IF NOT EXISTS
tap_cards_one_active_per_user_idx
ON tap_cards(user_id, service_name)
WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS tap_cards_user_idx
ON tap_cards(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payment_intents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payee_wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  nonce UUID NOT NULL DEFAULT gen_random_uuid(),
  fixed_amount BIGINT,
  channel VARCHAR(16) NOT NULL DEFAULT 'QR',
  status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  expires_at TIMESTAMPTZ NOT NULL,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT payment_intents_nonce_unique UNIQUE (nonce),
  CONSTRAINT payment_intents_amount_positive
    CHECK (fixed_amount IS NULL OR fixed_amount > 0),
  CONSTRAINT payment_intents_status_valid
    CHECK (status IN ('ACTIVE', 'CRYPTO_CHECKOUT', 'CRYPTO_PENDING', 'PAID', 'EXPIRED', 'CANCELLED')),
  CONSTRAINT payment_intents_channel_valid
  CHECK (channel IN ('QR', 'TAP_CARD'))
);

CREATE TABLE IF NOT EXISTS crypto_payment_checkouts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  indorax_payment_id UUID NOT NULL UNIQUE,
  payment_intent_id UUID NOT NULL REFERENCES payment_intents(id) ON DELETE RESTRICT,
  payment_intent_nonce UUID NOT NULL,
  customer_email TEXT NOT NULL,
  amount BIGINT NOT NULL CHECK (amount > 0),
  asset_reference TEXT NOT NULL,
  asset_amount NUMERIC(78, 0) NOT NULL CHECK (asset_amount > 0),
  asset_quote_commitment TEXT NOT NULL,
  rate_numerator NUMERIC(78, 0) NOT NULL CHECK (rate_numerator > 0),
  rate_denominator NUMERIC(78, 0) NOT NULL CHECK (rate_denominator > 0),
  rate_expires_at BIGINT NOT NULL,
  funding_wallet TEXT NOT NULL,
  destination_commitment TEXT NOT NULL,
  instruction_expires_at BIGINT NOT NULL,
  checkout_expires_at TIMESTAMPTZ NOT NULL,
  failed_pin_attempts SMALLINT NOT NULL DEFAULT 0,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING_PIN',
  registration_payload JSONB,
  dooit_payment_id TEXT UNIQUE,
  resolution_payload JSONB,
  withdrawal_id UUID,
  payout_transaction_id UUID,
  payout_reservation_status VARCHAR(16) NOT NULL DEFAULT 'UNRESERVED',
  payout_payer_wallet_id UUID REFERENCES wallets(id) ON DELETE RESTRICT,
  payout_payee_wallet_id UUID REFERENCES wallets(id) ON DELETE RESTRICT,
  payout_payer_balance_after BIGINT,
  failure_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT crypto_payment_checkouts_status_valid CHECK (
    status IN ('PENDING_PIN', 'REGISTERING', 'AUTHORIZED', 'PAYOUT_PENDING', 'RESOLUTION_PENDING', 'COMPLETED', 'FAILED')
  ),
  CONSTRAINT crypto_payment_checkouts_failed_pin_attempts_valid
    CHECK (failed_pin_attempts BETWEEN 0 AND 10),
  CONSTRAINT crypto_payment_checkouts_reservation_status_valid CHECK (
    payout_reservation_status IN ('UNRESERVED', 'RESERVED', 'SETTLED')
  ),
  CONSTRAINT crypto_payment_checkouts_reservation_data_valid CHECK (
    (
      payout_reservation_status = 'UNRESERVED'
      AND payout_payer_wallet_id IS NULL
      AND payout_payee_wallet_id IS NULL
      AND payout_payer_balance_after IS NULL
    )
    OR
    (
      payout_reservation_status IN ('RESERVED', 'SETTLED')
      AND withdrawal_id IS NOT NULL
      AND payout_payer_wallet_id IS NOT NULL
      AND payout_payee_wallet_id IS NOT NULL
      AND payout_payer_balance_after IS NOT NULL
      AND payout_payer_wallet_id <> payout_payee_wallet_id
    )
  ),
  CONSTRAINT crypto_payment_checkouts_settled_transaction_valid CHECK (
    (payout_reservation_status = 'SETTLED' AND payout_transaction_id IS NOT NULL)
    OR (payout_reservation_status <> 'SETTLED' AND payout_transaction_id IS NULL)
  )
);

ALTER TABLE crypto_payment_checkouts
  ADD COLUMN IF NOT EXISTS resolution_payload JSONB;
ALTER TABLE crypto_payment_checkouts
  DROP CONSTRAINT IF EXISTS crypto_payment_checkouts_status_valid;
ALTER TABLE crypto_payment_checkouts
  ADD CONSTRAINT crypto_payment_checkouts_status_valid
  CHECK (status IN ('PENDING_PIN', 'REGISTERING', 'AUTHORIZED', 'PAYOUT_PENDING', 'RESOLUTION_PENDING', 'COMPLETED', 'FAILED'));

CREATE TABLE IF NOT EXISTS crypto_pay_webhook_endpoints (
  endpoint_id UUID PRIMARY KEY,
  endpoint_url TEXT NOT NULL,
  event_types TEXT[] NOT NULL,
  signing_secret_ciphertext TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS crypto_pay_webhook_events (
  event_id UUID PRIMARY KEY,
  event_type VARCHAR(64) NOT NULL,
  payment_id VARCHAR(66) NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  event_payload JSONB NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS crypto_pay_webhook_events_payment_idx
  ON crypto_pay_webhook_events(payment_id, occurred_at DESC);

ALTER TABLE crypto_payment_checkouts
  ADD COLUMN IF NOT EXISTS payout_reservation_status VARCHAR(16) NOT NULL DEFAULT 'UNRESERVED';
ALTER TABLE crypto_payment_checkouts
  ADD COLUMN IF NOT EXISTS payout_payer_wallet_id UUID REFERENCES wallets(id) ON DELETE RESTRICT;
ALTER TABLE crypto_payment_checkouts
  ADD COLUMN IF NOT EXISTS payout_payee_wallet_id UUID REFERENCES wallets(id) ON DELETE RESTRICT;
ALTER TABLE crypto_payment_checkouts
  ADD COLUMN IF NOT EXISTS payout_payer_balance_after BIGINT;

ALTER TABLE payment_intents
  DROP CONSTRAINT IF EXISTS payment_intents_status_valid;
ALTER TABLE payment_intents
  ADD CONSTRAINT payment_intents_status_valid
  CHECK (status IN ('ACTIVE', 'CRYPTO_CHECKOUT', 'CRYPTO_PENDING', 'PAID', 'EXPIRED', 'CANCELLED'));

ALTER TABLE payment_intents
  ADD COLUMN IF NOT EXISTS crypto_checkout_id UUID
  REFERENCES crypto_payment_checkouts(id) ON DELETE RESTRICT;

ALTER TABLE crypto_payment_checkouts
  ADD COLUMN IF NOT EXISTS asset_quote_commitment TEXT;
ALTER TABLE crypto_payment_checkouts
  ADD COLUMN IF NOT EXISTS checkout_expires_at TIMESTAMPTZ;
UPDATE crypto_payment_checkouts
  SET checkout_expires_at = created_at + INTERVAL '15 minutes'
  WHERE checkout_expires_at IS NULL;
ALTER TABLE crypto_payment_checkouts
  ALTER COLUMN checkout_expires_at SET NOT NULL;
ALTER TABLE crypto_payment_checkouts
  ADD COLUMN IF NOT EXISTS failed_pin_attempts SMALLINT NOT NULL DEFAULT 0;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'crypto_payment_checkouts_failed_pin_attempts_valid'
      AND conrelid = 'crypto_payment_checkouts'::regclass
  ) THEN
    ALTER TABLE crypto_payment_checkouts
      ADD CONSTRAINT crypto_payment_checkouts_failed_pin_attempts_valid
      CHECK (failed_pin_attempts BETWEEN 0 AND 10);
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS crypto_payment_checkouts_status_idx
  ON crypto_payment_checkouts(status, created_at);

ALTER TABLE payment_intents
ADD COLUMN IF NOT EXISTS channel VARCHAR(16);

UPDATE payment_intents
SET channel = 'QR'
WHERE channel IS NULL;

ALTER TABLE payment_intents
ALTER COLUMN channel SET DEFAULT 'QR';

ALTER TABLE payment_intents
ALTER COLUMN channel SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'payment_intents_channel_valid'
      AND conrelid = 'payment_intents'::regclass
  ) THEN
    ALTER TABLE payment_intents
    ADD CONSTRAINT payment_intents_channel_valid
    CHECK (channel IN ('QR', 'TAP_CARD'));
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id UUID NOT NULL REFERENCES payment_intents(id) ON DELETE RESTRICT,
  payer_wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  payee_wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  amount BIGINT NOT NULL,
  payment_reference UUID,
  transaction_type VARCHAR(32),
  status VARCHAR(16) NOT NULL DEFAULT 'COMPLETED',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT transactions_payment_intent_unique UNIQUE (payment_intent_id),
  CONSTRAINT transactions_amount_positive CHECK (amount > 0),
  CONSTRAINT transactions_distinct_wallets CHECK (payer_wallet_id <> payee_wallet_id),
  CONSTRAINT transactions_status_valid CHECK (status = 'COMPLETED')
);

ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS payment_reference UUID;
ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS transaction_type VARCHAR(32);

CREATE UNIQUE INDEX IF NOT EXISTS transactions_payment_reference_unique
  ON transactions(payment_reference)
  WHERE payment_reference IS NOT NULL;

CREATE TABLE IF NOT EXISTS gpn_debit_payment_requests (
  payment_reference UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_intent_id UUID NOT NULL UNIQUE
    REFERENCES payment_intents(id) ON DELETE RESTRICT,
  payer_card_id UUID NOT NULL REFERENCES tap_cards(id) ON DELETE RESTRICT,
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  transaction_id UUID UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT gpn_debit_payment_requests_status_valid
    CHECK (status IN ('PENDING', 'COMPLETED', 'EXPIRED')),
  CONSTRAINT gpn_debit_payment_requests_transaction_valid
    CHECK (
      (status = 'COMPLETED' AND transaction_id IS NOT NULL)
      OR (status <> 'COMPLETED' AND transaction_id IS NULL)
    )
);

CREATE INDEX IF NOT EXISTS gpn_debit_payment_requests_card_status_idx
  ON gpn_debit_payment_requests(payer_card_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id UUID NOT NULL REFERENCES transactions(id) ON DELETE RESTRICT,
  wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  direction VARCHAR(8) NOT NULL,
  amount BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT ledger_entries_unique_direction
    UNIQUE (transaction_id, wallet_id, direction),
  CONSTRAINT ledger_entries_direction_valid
    CHECK (direction IN ('DEBIT', 'CREDIT')),
  CONSTRAINT ledger_entries_amount_positive CHECK (amount > 0),
  CONSTRAINT ledger_entries_balance_non_negative CHECK (balance_after >= 0)
);

UPDATE crypto_payment_checkouts checkout
SET payout_reservation_status = 'SETTLED',
  payout_payer_wallet_id = payout.payer_wallet_id,
  payout_payee_wallet_id = payout.payee_wallet_id,
  payout_payer_balance_after = debit.balance_after
FROM transactions payout
JOIN ledger_entries debit
  ON debit.transaction_id = payout.id
  AND debit.wallet_id = payout.payer_wallet_id
  AND debit.direction = 'DEBIT'
WHERE checkout.payout_transaction_id = payout.id
  AND checkout.payout_reservation_status = 'UNRESERVED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'crypto_payment_checkouts_reservation_status_valid'
      AND conrelid = 'crypto_payment_checkouts'::regclass
  ) THEN
    ALTER TABLE crypto_payment_checkouts
      ADD CONSTRAINT crypto_payment_checkouts_reservation_status_valid
      CHECK (payout_reservation_status IN ('UNRESERVED', 'RESERVED', 'SETTLED'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'crypto_payment_checkouts_reservation_data_valid'
      AND conrelid = 'crypto_payment_checkouts'::regclass
  ) THEN
    ALTER TABLE crypto_payment_checkouts
      ADD CONSTRAINT crypto_payment_checkouts_reservation_data_valid CHECK (
        (
          payout_reservation_status = 'UNRESERVED'
          AND payout_payer_wallet_id IS NULL
          AND payout_payee_wallet_id IS NULL
          AND payout_payer_balance_after IS NULL
        )
        OR
        (
          payout_reservation_status IN ('RESERVED', 'SETTLED')
          AND withdrawal_id IS NOT NULL
          AND payout_payer_wallet_id IS NOT NULL
          AND payout_payee_wallet_id IS NOT NULL
          AND payout_payer_balance_after IS NOT NULL
          AND payout_payer_wallet_id <> payout_payee_wallet_id
        )
      );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'crypto_payment_checkouts_settled_transaction_valid'
      AND conrelid = 'crypto_payment_checkouts'::regclass
  ) THEN
    ALTER TABLE crypto_payment_checkouts
      ADD CONSTRAINT crypto_payment_checkouts_settled_transaction_valid CHECK (
        (payout_reservation_status = 'SETTLED' AND payout_transaction_id IS NOT NULL)
        OR (payout_reservation_status <> 'SETTLED' AND payout_transaction_id IS NULL)
      );
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS internal_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference_key TEXT NOT NULL UNIQUE,
  transfer_type VARCHAR(32) NOT NULL,
  customer_email TEXT NOT NULL,
  funding_reference_key TEXT NOT NULL UNIQUE
    REFERENCES wallet_credits(reference_key) ON DELETE RESTRICT,
  source_wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  destination_wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
  amount BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT internal_transfers_type_valid
    CHECK (transfer_type IN ('INDORAX_WITHDRAWAL')),
  CONSTRAINT internal_transfers_amount_positive CHECK (amount > 0),
  CONSTRAINT internal_transfers_distinct_wallets
    CHECK (source_wallet_id <> destination_wallet_id)
);

ALTER TABLE ledger_entries
  ADD COLUMN IF NOT EXISTS internal_transfer_id UUID
    REFERENCES internal_transfers(id) ON DELETE RESTRICT;

ALTER TABLE ledger_entries
  ALTER COLUMN transaction_id DROP NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'ledger_entries_parent_reference_check'
      AND conrelid = 'ledger_entries'::regclass
  ) THEN
    ALTER TABLE ledger_entries
      ADD CONSTRAINT ledger_entries_parent_reference_check
      CHECK ((transaction_id IS NULL) <> (internal_transfer_id IS NULL));
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS
  ledger_entries_internal_transfer_unique_direction
  ON ledger_entries(internal_transfer_id, wallet_id, direction)
  WHERE internal_transfer_id IS NOT NULL;

ALTER TABLE wallet_credits
  DROP CONSTRAINT IF EXISTS wallet_credits_type_valid;

ALTER TABLE wallet_credits
  ADD CONSTRAINT wallet_credits_type_valid
CHECK (credit_type IN (
  'GOOGLE_ONBOARDING',
  'INDORAX_WITHDRAWAL',
  'INDORAX_DEPOSIT',
  'DASP_WITHDRAWAL',
  'DASP_DEPOSIT'
));

ALTER TABLE internal_transfers
  DROP CONSTRAINT IF EXISTS internal_transfers_type_valid;

ALTER TABLE internal_transfers
  ADD CONSTRAINT internal_transfers_type_valid
CHECK (transfer_type IN (
  'INDORAX_WITHDRAWAL',
  'INDORAX_DEPOSIT',
  'DASP_WITHDRAWAL',
  'DASP_DEPOSIT'
));

CREATE INDEX IF NOT EXISTS payment_intents_payee_created_idx
  ON payment_intents(payee_wallet_id, created_at DESC);

CREATE INDEX IF NOT EXISTS transactions_payer_created_idx
  ON transactions(payer_wallet_id, created_at DESC);

CREATE INDEX IF NOT EXISTS transactions_payee_created_idx
  ON transactions(payee_wallet_id, created_at DESC);

CREATE INDEX IF NOT EXISTS ledger_entries_wallet_created_idx
  ON ledger_entries(wallet_id, created_at DESC);

CREATE INDEX IF NOT EXISTS internal_transfers_source_created_idx
  ON internal_transfers(source_wallet_id, created_at DESC);

CREATE INDEX IF NOT EXISTS internal_transfers_destination_created_idx
  ON internal_transfers(destination_wallet_id, created_at DESC);
`;

const fixtures = [
  {
    username: 'indomaret',
    displayName: 'INDOMARET',
    pin: '12345678',
    balance: 100_000
  },
  {
    username: 'akhdan',
    displayName: 'AKHDAN',
    pin: '11111111',
    balance: 200_000
  },
  {
    username: 'farros',
    displayName: 'FARROS',
    pin: '22222222',
    balance: 200_000
  },
  {
    username: 'tahir',
    displayName: 'TAHIR',
    pin: '33333333',
    balance: 200_000
  }
] as const;

export async function initializeSchema(): Promise<void> {
  await pool.query(schemaSql);
}

export async function seedFixtures(): Promise<void> {
  if (!config.SEED_FIXTURES) {
    return;
  }

  await transaction(async (client) => {
    for (const fixture of fixtures) {
      const passwordHash = await hash('00000000', 12);
      const pinHash = await hash(fixture.pin, 12);

      const userResult = await client.query<{ id: string }>(
        `
          INSERT INTO users (
            username,
            display_name,
            password_hash,
            pin_hash,
            status
          )
          VALUES ($1, $2, $3, $4, 'ACTIVE')
          ON CONFLICT (username)
          DO UPDATE SET
            display_name = EXCLUDED.display_name,
            password_hash = EXCLUDED.password_hash,
            pin_hash = EXCLUDED.pin_hash,
            status = 'ACTIVE',
            updated_at = NOW()
          RETURNING id
        `,
        [
          fixture.username,
          fixture.displayName,
          passwordHash,
          pinHash
        ]
      );

      const user = userResult.rows[0];

      if (!user) {
        throw new Error(`Fixture user gagal dibuat: ${fixture.username}`);
      }

      await client.query(
        `
          INSERT INTO wallets (user_id, currency, balance)
          VALUES ($1, 'IDR', $2)
          ON CONFLICT (user_id, currency)
          DO NOTHING
        `,
        [user.id, fixture.balance]
      );
    }
    await client.query(
      `
        ALTER TABLE users
        ALTER COLUMN password_hash SET NOT NULL
      `
    );
  });

  console.log('Fixture XoPay berhasil disinkronkan.');
  console.log('Ubah SEED_FIXTURES=false setelah fixture terverifikasi.');
}
