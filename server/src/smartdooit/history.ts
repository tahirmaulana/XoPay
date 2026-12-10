export function getSmartDooitTransactionDescription(
  transferType: string | null
): string | null {
  return transferType === 'DASP_WITHDRAWAL'
    ? 'CryptoPay: withdrawal dari Indorax'
    : null;
}
