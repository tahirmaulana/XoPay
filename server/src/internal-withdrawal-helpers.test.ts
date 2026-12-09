import assert from 'node:assert/strict';
import test from 'node:test';
import {
  authorizeInternalRequest,
  internalDepositSchema,
  internalWithdrawalSchema,
  normalizeWithdrawalEmail
} from './internal-withdrawal-helpers';

const withdrawalId = 'c0a80123-4567-489a-8abc-1234567890ab';

test('normalizes withdrawal email for case-insensitive account matching', () => {
  assert.equal(
    normalizeWithdrawalEmail('  Customer@Example.com '),
    'customer@example.com'
  );
});

test('validates positive safe-integer withdrawal amounts', () => {
  assert.equal(
    internalWithdrawalSchema.safeParse({
      withdrawalId,
      email: 'customer@example.com',
      amount: '9007199254740991'
    }).success,
    true
  );
  assert.equal(
    internalWithdrawalSchema.safeParse({
      withdrawalId,
      email: 'customer@example.com',
      amount: '9007199254740992'
    }).success,
    false
  );
  assert.equal(
    internalWithdrawalSchema.safeParse({
      withdrawalId,
      email: 'customer@example.com',
      amount: '0'
    }).success,
    false
  );
});

test('validates positive safe-integer deposit amounts', () => {
  const depositId = 'c0a80123-4567-489a-8abc-1234567890ac';

  assert.equal(
    internalDepositSchema.safeParse({
      depositId,
      email: 'customer@example.com',
      amount: '9007199254740991'
    }).success,
    true
  );
  assert.equal(
    internalDepositSchema.safeParse({
      depositId,
      email: 'customer@example.com',
      amount: '9007199254740992'
    }).success,
    false
  );
  assert.equal(
    internalDepositSchema.safeParse({
      depositId,
      email: 'customer@example.com',
      amount: '0'
    }).success,
    false
  );
});

test('authorizes only the configured bearer key', () => {
  const key = 'a'.repeat(48);

  assert.equal(authorizeInternalRequest(`Bearer ${key}`, key), true);
  assert.equal(authorizeInternalRequest(`Bearer ${'b'.repeat(48)}`, key), false);
  assert.equal(authorizeInternalRequest(undefined, key), false);
});
