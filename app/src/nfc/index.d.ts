export interface NfcCardReadResult {
  cardIdentifier: string;
  displayIdentifier: string;
}

export function readNfcCardIdentifier():
  Promise<NfcCardReadResult>;
