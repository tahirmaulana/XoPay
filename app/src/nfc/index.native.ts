import NfcManager, {
  NfcTech,
} from 'react-native-nfc-manager';

export interface NfcCardReadResult {
  cardIdentifier: string;
  displayIdentifier: string;
}

let started = false;
let reading = false;

function normalizeTagId(tagId: unknown): string {
  if (
    typeof tagId !== 'string' ||
    tagId.trim().length === 0
  ) {
    throw new Error(
      'Identifier kartu NFC tidak dapat dibaca.'
    );
  }

  const normalized = tagId
    .replace(/[^a-fA-F0-9]/g, '')
    .toUpperCase();

  if (normalized.length < 4) {
    throw new Error(
      'Identifier kartu NFC tidak valid.'
    );
  }

  return normalized;
}

async function ensureNfcReady(): Promise<void> {
  const supported = await NfcManager.isSupported();

  if (!supported) {
    throw new Error(
      'Perangkat ini tidak mendukung NFC.'
    );
  }

  if (!started) {
    await NfcManager.start();
    started = true;
  }

  const enabled = await NfcManager.isEnabled();

  if (!enabled) {
    throw new Error(
      'NFC belum aktif. Aktifkan NFC lalu coba kembali.'
    );
  }
}

export async function readNfcCardIdentifier():
  Promise<NfcCardReadResult> {
  if (reading) {
    throw new Error(
      'Pembacaan kartu NFC masih berlangsung.'
    );
  }

  reading = true;

  try {
    await ensureNfcReady();

    await NfcManager.requestTechnology(
      NfcTech.NfcA,
      {
        alertMessage:
          'Tempelkan kartu NFC ke bagian belakang perangkat.',
      }
    );

    const tag = await NfcManager.getTag();
    const normalized = normalizeTagId(tag?.id);

    return {
      cardIdentifier: `NFC:${normalized}`,
      displayIdentifier: normalized,
    };
  } catch (error: any) {
    const message =
      typeof error?.message === 'string'
        ? error.message
        : '';

    if (
      message.toLowerCase().includes('cancel') ||
      message.toLowerCase().includes('user')
    ) {
      throw new Error(
        'Pembacaan kartu NFC dibatalkan.'
      );
    }

    throw error;
  } finally {
    try {
      await NfcManager.cancelTechnologyRequest();
    } catch {
      // Tidak ada technology request aktif.
    }

    reading = false;
  }
}
