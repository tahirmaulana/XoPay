import React, {
  useEffect,
  useState,
} from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
} from 'react-native';
import {
  GoogleSignin,
  isCancelledResponse,
  isSuccessResponse,
} from '@react-native-google-signin/google-signin';

export interface GoogleSignInButtonProps {
  clientId: string;
  disabled: boolean;
  onCredential: (credential: string) => void;
  onError: (message: string) => void;
}

export default function GoogleSignInButton({
  clientId,
  disabled,
  onCredential,
  onError,
}: GoogleSignInButtonProps) {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    GoogleSignin.configure({
      webClientId: clientId,
      offlineAccess: false,
    });
  }, [clientId]);

  const signIn = async () => {
    if (busy || disabled) {
      return;
    }

    setBusy(true);

    try {
      await GoogleSignin.hasPlayServices({
        showPlayServicesUpdateDialog: true,
      });

      const response =
        await GoogleSignin.signIn();

      if (isCancelledResponse(response)) {
        return;
      }

      if (!isSuccessResponse(response)) {
        onError(
          'Google Sign-In tidak menghasilkan credential.'
        );
        return;
      }

      const idToken = response.data.idToken;

      if (!idToken) {
        onError(
          'Google tidak mengembalikan ID token. '
          + 'Periksa konfigurasi Web Client ID.'
        );
        return;
      }

      onCredential(idToken);
    } catch (error: any) {
      const message =
        typeof error?.message === 'string'
          ? error.message
          : 'Google Sign-In tidak dapat diproses.';

      onError(message);
    } finally {
      setBusy(false);
    }
  };

  const unavailable = disabled || busy;

  return (
    <TouchableOpacity
      style={[
        s.button,
        unavailable && s.disabled,
      ]}
      onPress={signIn}
      disabled={unavailable}
      activeOpacity={0.85}
    >
      {busy ? (
        <ActivityIndicator
          size="small"
          color="#222"
        />
      ) : (
        <>
          <Text style={s.googleMark}>G</Text>
          <Text style={s.buttonText}>
            Continue with Google
          </Text>
        </>
      )}
    </TouchableOpacity>
  );
}

const s = StyleSheet.create({
  button: {
    width: '100%',
    minHeight: 50,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#d8d8d8',
    borderRadius: 10,
  },
  disabled: {
    opacity: 0.55,
  },
  googleMark: {
    color: '#4285F4',
    fontSize: 20,
    fontWeight: '800',
    marginRight: 12,
  },
  buttonText: {
    color: '#222',
    fontSize: 15,
    fontWeight: '700',
  },
});
