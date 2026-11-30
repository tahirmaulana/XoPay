import crypto from 'node:crypto';
import { config } from './config';

export interface QrPayload {
  v: 1;
  paymentIntentId: string;
  nonce: string;
}

function encode(value: object): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function signature(body: string): string {
  return crypto
    .createHmac('sha256', config.QR_SIGNING_SECRET)
    .update(body)
    .digest('base64url');
}

export function createQr(payload: QrPayload): string {
  const body = encode(payload);
  return `${body}.${signature(body)}`;
}

export function verifyQr(value: string): QrPayload | null {
  const parts = value.split('.');

  if (parts.length !== 2) {
    return null;
  }

  const [body, suppliedSignature] = parts;

  if (!body || !suppliedSignature) {
    return null;
  }

  const expectedSignature = signature(body);
  const supplied = Buffer.from(suppliedSignature, 'utf8');
  const expected = Buffer.from(expectedSignature, 'utf8');

  if (
    supplied.length !== expected.length ||
    !crypto.timingSafeEqual(supplied, expected)
  ) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as Partial<QrPayload>;

    if (
      payload.v !== 1 ||
      typeof payload.paymentIntentId !== 'string' ||
      typeof payload.nonce !== 'string'
    ) {
      return null;
    }

    return payload as QrPayload;
  } catch {
    return null;
  }
}
