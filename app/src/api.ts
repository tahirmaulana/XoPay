import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

export const BASE_URL =
  process.env.EXPO_PUBLIC_API_URL ||
  (Platform.OS === 'web'
    ? '/api'
    : 'http://127.0.0.1:3000/api');

const TOKEN_KEY = 'xopay_token';

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly data: Record<string, unknown> | null
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function getToken(): Promise<string | null> {
  try {
    if (Platform.OS === 'web') {
      return globalThis.localStorage?.getItem(TOKEN_KEY) ?? null;
    }

    return await SecureStore.getItemAsync(TOKEN_KEY);
  } catch {
    return null;
  }
}

export async function setToken(token: string): Promise<void> {
  if (Platform.OS === 'web') {
    globalThis.localStorage?.setItem(TOKEN_KEY, token);
    return;
  }

  await SecureStore.setItemAsync(TOKEN_KEY, token);
}

export async function clearToken(): Promise<void> {
  if (Platform.OS === 'web') {
    globalThis.localStorage?.removeItem(TOKEN_KEY);
    return;
  }

  await SecureStore.deleteItemAsync(TOKEN_KEY);
}

async function request<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = await getToken();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {})
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${BASE_URL}${path}`, {
    ...options,
    headers
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const message =
      data && typeof data.error === 'string'
        ? data.error
        : `HTTP ${response.status}`;

    throw new ApiError(
      message,
      response.status,
      data && typeof data === 'object'
        ? data as Record<string, unknown>
        : null
    );
  }

  return data as T;
}

export interface Wallet {
  id: string;
  username: string;
  name: string;
  displayName: string;
  balance: number;
  currency: 'IDR';
}

export interface PaymentIntentResolution {
  paymentIntent: {
    id: string;
    payee: {
      username: string;
      displayName: string;
    };
    amount: number | null;
    expiresAt: string;
  };
}

export interface PublicConfig {
  googleClientId: string;
}

export type GoogleAuthResult =
  | {
      status: 'AUTHENTICATED';
      token: string;
      wallet: Wallet;
    }
  | {
      status: 'ONBOARDING_REQUIRED';
      onboardingToken: string;
      suggestedDisplayName: string;
    };

export const api = {
  publicConfig: () =>
    request<PublicConfig>('/config/public'),

  googleAuth: (credential: string) =>
    request<GoogleAuthResult>('/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential })
    }),

  completeGoogleOnboarding: (input: {
    onboardingToken: string;
    username: string;
    password: string;
    pin: string;
    confirmPin: string;
  }) =>
    request<{
      status: 'AUTHENTICATED';
      token: string;
      wallet: Wallet;
    }>('/auth/google/complete', {
      method: 'POST',
      body: JSON.stringify(input)
    }),

  login: (username: string, password: string) =>
    request<{ token: string; wallet: Wallet }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password })
    }),

  me: () =>
    request<{ wallet: Wallet }>('/me'),

  myQr: (amount?: number) =>
    request<{
      qr: string;
      paymentIntent: {
        id: string;
        amount: number | null;
        expiresAt: string;
      };
      payload: {
        exp: number;
      };
    }>('/me/qr', {
      method: 'POST',
      body: JSON.stringify(
        amount === undefined ? {} : { amount }
      )
    }),

  resolveQr: (qr: string) =>
    request<PaymentIntentResolution>('/qr/resolve', {
      method: 'POST',
      body: JSON.stringify({ qr })
    }),

  pay: (qr: string, pin: string, amount?: number) =>
    request<{
      ok: true;
      transaction: {
        id: string;
        amount: number;
        status: 'COMPLETED';
        createdAt: string;
      };
      payer: Wallet;
      payee: Wallet;
    }>('/payments', {
      method: 'POST',
      body: JSON.stringify(
        amount === undefined
          ? { qr, pin }
          : { qr, amount, pin }
      )
    }),

  myTapCard: () =>
    request<{
      card: {
        id: string;
        last4: string;
        status: 'ACTIVE' | 'INACTIVE';
        registeredAt: string;
        lastUsedAt: string | null;
        deactivatedAt: string | null;
      } | null;
    }>('/me/tap-card'),

  myGpnDebitTapCard: () =>
    request<{
      card: {
        id: string;
        last4: string;
        serviceName: 'gpn-debit';
        status: 'ACTIVE' | 'INACTIVE';
        registeredAt: string;
        lastUsedAt: string | null;
        deactivatedAt: string | null;
      } | null;
    }>('/me/tap-card/gpn-debit'),

  registerTapCard: (cardIdentifier: string) =>
    request<{
      card: {
        id: string;
        last4: string;
        status: 'ACTIVE' | 'INACTIVE';
        registeredAt: string;
        lastUsedAt: string | null;
        deactivatedAt: string | null;
      };
    }>('/me/tap-card/register', {
      method: 'POST',
      body: JSON.stringify({ cardIdentifier }),
    }),

  registerGpnDebitTapCard: (cardIdentifier: string) =>
    request<{
      card: {
        id: string;
        last4: string;
        serviceName: 'gpn-debit';
        status: 'ACTIVE' | 'INACTIVE';
        registeredAt: string;
        lastUsedAt: string | null;
        deactivatedAt: string | null;
      };
    }>('/me/tap-card/gpn-debit/register', {
      method: 'POST',
      body: JSON.stringify({ cardIdentifier }),
    }),

  deactivateTapCard: () =>
    request<{
      card: {
        id: string;
        last4: string;
        status: 'ACTIVE' | 'INACTIVE';
        registeredAt: string;
        lastUsedAt: string | null;
        deactivatedAt: string | null;
      } | null;
    }>('/me/tap-card/deactivate', {
      method: 'POST',
    }),

  deactivateGpnDebitTapCard: () =>
    request<{
      card: {
        id: string;
        last4: string;
        serviceName: 'gpn-debit';
        status: 'ACTIVE' | 'INACTIVE';
        registeredAt: string;
        lastUsedAt: string | null;
        deactivatedAt: string | null;
      } | null;
    }>('/me/tap-card/gpn-debit/deactivate', {
      method: 'POST',
    }),

  createTapCardIntent: (amount: number) =>
    request<{
      paymentIntent: {
        id: string;
        amount: number;
        status: string;
        channel: 'TAP_CARD';
        expiresAt: string;
      };
    }>('/tap-card/intents', {
      method: 'POST',
      body: JSON.stringify({ amount }),
    }),

  tapCardPreflight: (input: {
    paymentIntentId: string;
    cardIdentifier: string;
  }) =>
    request<{
      ready: true;
      payer: {
        username: string;
        displayName: string;
      };
      amount: number;
      availableBalance: number;
    }>('/tap-card/preflight', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  createGpnDebitTapCardRequest: (input: {
    paymentIntentId: string;
    cardIdentifier: string;
  }) =>
    request<{
      request: {
        paymentReference: string;
        paymentIntent: {
          id: string;
          payee: {
            username: string;
            displayName: string;
          };
          amount: number;
          expiresAt: string;
        };
        payer: {
          username: string;
          displayName: string;
        };
        card: {
          last4: string;
          serviceName: 'gpn-debit';
        };
        status: 'PENDING' | 'COMPLETED' | 'EXPIRED';
      } | null;
    }>('/psp/cryptopay/gpn-debit/resolve', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getGpnDebitTapCardPaymentStatus: (paymentReference: string) =>
    request<{
      paymentReference: string;
      status: 'PENDING' | 'COMPLETED' | 'EXPIRED' | 'NOT_FOUND';
      transaction?: {
        id: string;
        amount: number;
        status: 'COMPLETED';
        createdAt: string;
      };
      payer?: Wallet;
      payee?: Wallet;
    }>(
      `/psp/cryptopay/gpn-debit/payments/${encodeURIComponent(paymentReference)}`,
    ),

  payByTapCard: (input: {
    paymentIntentId: string;
    cardIdentifier: string;
    pin: string;
  }) =>
    request<{
      ok: true;
      transaction: {
        id: string;
        amount: number;
        status: 'COMPLETED';
        createdAt: string;
      };
      payer: Wallet;
      payee: Wallet;
    }>('/tap-card/payments', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  transactions: () =>
    request<{
      transactions: Array<{
        id: string;
        at: number;
        createdAt: string;
        amount: number;
        status: 'COMPLETED';
        from: string;
        to: string;
        direction: 'OUTGOING' | 'INCOMING';
        description: string | null;
        counterparty: {
          username: string;
          displayName: string;
        };
      }>;
    }>('/transactions')
};
