export function getSmartDooitTransactionDescription(
  transferType: string | null,
  direction: 'OUTGOING' | 'INCOMING',
  counterpartyDisplayName: string,
  counterpartyUsername = counterpartyDisplayName
): string | null {
  if (
    transferType === 'QRIS_PAYMENT' ||
    transferType === 'GPN_DEBIT_PAYMENT'
  ) {
    const relation = direction === 'OUTGOING' ? 'ke' : 'dari';
    return `CryptoPay: pembayaran ${relation} ${counterpartyUsername}`;
  }

  if (transferType === 'DASP_WITHDRAWAL') {
    const relation = direction === 'OUTGOING' ? 'ke' : 'dari';
    return `CryptoPay: withdrawal ${relation} ${counterpartyDisplayName}`;
  }

  if (transferType === 'DASP_DEPOSIT') {
    const relation = direction === 'OUTGOING' ? 'ke' : 'dari';
    return `CryptoPay: deposit ${relation} ${counterpartyDisplayName}`;
  }

  return null;
}
