export function getSmartDooitTransactionDescription(
  transferType: string | null,
  direction: 'OUTGOING' | 'INCOMING',
  counterpartyDisplayName: string
): string | null {
  if (transferType !== 'DASP_WITHDRAWAL') {
    return null;
  }

  const relation = direction === 'OUTGOING' ? 'ke' : 'dari';
  return `CryptoPay: withdrawal ${relation} ${counterpartyDisplayName}`;
}
