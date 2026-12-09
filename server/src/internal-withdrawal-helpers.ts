import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const maxSafeAmount = BigInt(Number.MAX_SAFE_INTEGER);

export const internalWithdrawalSchema = z.object({
  withdrawalId: z.string().uuid(),
  email: z.string().trim().email().max(254),
  amount: z
    .string()
    .regex(/^[1-9]\d*$/)
    .max(16)
    .refine(
      (value) => /^\d+$/.test(value) && BigInt(value) <= maxSafeAmount
    )
});

export const internalDepositSchema = z.object({
  depositId: z.string().uuid(),
  email: z.string().trim().email().max(254),
  amount: z
    .string()
    .regex(/^[1-9]\d*$/)
    .max(16)
    .refine(
      (value) => /^\d+$/.test(value) && BigInt(value) <= maxSafeAmount
    )
});

export type InternalWithdrawalInput = z.infer<
  typeof internalWithdrawalSchema
>;

export type InternalDepositInput = z.infer<typeof internalDepositSchema>;

export function normalizeWithdrawalEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function authorizeInternalRequest(
  authorizationHeader: string | undefined,
  expectedKey: string
): boolean {
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader ?? '');
  const suppliedKey = match?.[1]?.trim();

  if (!suppliedKey) {
    return false;
  }

  const supplied = Buffer.from(suppliedKey);
  const expected = Buffer.from(expectedKey);

  return (
    supplied.length === expected.length &&
    timingSafeEqual(supplied, expected)
  );
}
