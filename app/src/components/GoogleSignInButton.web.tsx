import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  View,
} from 'react-native';

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (options: {
            client_id: string;
            callback: (response: {
              credential?: string;
            }) => void;
          }) => void;
          renderButton: (
            parent: HTMLElement,
            options: {
              type: 'standard';
              theme: 'outline';
              size: 'large';
              shape: 'rectangular';
              width: number;
              text: 'continue_with';
            }
          ) => void;
        };
      };
    };
  }
}

const SCRIPT_ID = 'google-identity-services';

function loadGoogleScript(): Promise<void> {
  if (window.google?.accounts?.id) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    const existing = document.getElementById(
      SCRIPT_ID
    ) as HTMLScriptElement | null;

    if (existing) {
      existing.addEventListener('load', () => resolve(), {
        once: true,
      });
      existing.addEventListener(
        'error',
        () => reject(new Error('Google script gagal dimuat')),
        { once: true }
      );
      return;
    }

    const script = document.createElement('script');
    script.id = SCRIPT_ID;
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () =>
      reject(new Error('Google script gagal dimuat'));

    document.head.appendChild(script);
  });
}

export default function GoogleSignInButton({
  clientId,
  disabled,
  onCredential,
  onError,
}: {
  clientId: string;
  disabled: boolean;
  onCredential: (credential: string) => void;
  onError: (message: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCredentialRef = useRef(onCredential);
  const onErrorRef = useRef(onError);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    onCredentialRef.current = onCredential;
    onErrorRef.current = onError;
  }, [onCredential, onError]);

  useEffect(() => {
    let disposed = false;

    const initialize = async () => {
      try {
        await loadGoogleScript();

        if (
          disposed ||
          !containerRef.current ||
          !window.google?.accounts?.id
        ) {
          return;
        }

        containerRef.current.innerHTML = '';

        window.google.accounts.id.initialize({
          client_id: clientId,
          callback: (response) => {
            if (!response.credential) {
              onErrorRef.current(
                'Google tidak mengembalikan credential.'
              );
              return;
            }

            onCredentialRef.current(response.credential);
          },
        });

        window.google.accounts.id.renderButton(
          containerRef.current,
          {
            type: 'standard',
            theme: 'outline',
            size: 'large',
            shape: 'rectangular',
            width: 320,
            text: 'continue_with',
          }
        );

        setLoading(false);
      } catch (error: any) {
        setLoading(false);
        onErrorRef.current(
          error?.message ?? 'Google Sign-In gagal dimuat.'
        );
      }
    };

    void initialize();

    return () => {
      disposed = true;
    };
  }, [clientId]);

  return (
    <View
      style={[
        s.wrapper,
        disabled && s.disabled,
      ]}
      pointerEvents={disabled ? 'none' : 'auto'}
    >
      {loading ? (
        <ActivityIndicator color="#00B1D4" />
      ) : null}

      {React.createElement('div', {
        ref: containerRef,
        style: {
          minHeight: 44,
          display: loading ? 'none' : 'flex',
          justifyContent: 'center',
        },
      })}
    </View>
  );
}

const s = StyleSheet.create({
  wrapper: {
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  disabled: {
    opacity: 0.55,
  },
});
