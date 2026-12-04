export interface NfcCardReadResult {
  cardIdentifier: string;
  displayIdentifier: string;
}

export async function readNfcCardIdentifier():
  Promise<NfcCardReadResult> {
  throw new Error(
    'NFC hanya tersedia melalui aplikasi XoPay Android.'
  );
}
