import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
  Image,
} from 'react-native';
import { api, setToken, type Wallet } from '../api';
import GoogleSignInButton from '../components/GoogleSignInButton';

export default function LoginScreen({
  onLogin,
  onGoogleOnboarding,
}: {
  onLogin: (wallet: Wallet) => void;
  onGoogleOnboarding: (input: {
    onboardingToken: string;
    suggestedDisplayName: string;
  }) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [googleClientId, setGoogleClientId] =
    useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;

    api.publicConfig()
      .then((result) => {
        if (active) {
          setGoogleClientId(result.googleClientId);
        }
      })
      .catch((error) => {
        console.error(
          'Public config gagal dimuat:',
          error
        );
      });

    return () => {
      active = false;
    };
  }, []);

  const submitGoogleCredential = async (
    credential: string
  ) => {
    setBusy(true);

    try {
      const result = await api.googleAuth(credential);

      if (result.status === 'AUTHENTICATED') {
        await setToken(result.token);
        onLogin(result.wallet);
        return;
      }

      onGoogleOnboarding({
        onboardingToken: result.onboardingToken,
        suggestedDisplayName:
          result.suggestedDisplayName,
      });
    } catch (error: any) {
      Alert.alert(
        'Google Sign-In gagal',
        error?.message ??
          'Akun Google tidak dapat diverifikasi.'
      );
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    const normalizedUsername = username.trim().toLowerCase();

    if (!normalizedUsername) {
      Alert.alert('Username diperlukan', 'Masukkan username XoPay.');
      return;
    }

    if (!/^\d{8}$/.test(password)) {
      Alert.alert(
        'Password tidak valid',
        'Password harus terdiri dari 8 digit.'
      );
      return;
    }

    setBusy(true);

    try {
      const result = await api.login(
        normalizedUsername,
        password
      );
      await setToken(result.token);
      onLogin(result.wallet);
    } catch (error: any) {
      Alert.alert(
        'Login gagal',
        error?.message ?? 'Username atau password tidak valid.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={s.container}>
      <View style={s.logoFrame}>
        <Image
          source={require('../assets/xopay-logo.png')}
          style={s.logo}
          resizeMode="cover"
          accessibilityLabel="XoPay"
        />
      </View>

      <Text style={s.subtitle}>XoPay Dummy Payment</Text>

      {googleClientId ? (
        <>
          <GoogleSignInButton
            clientId={googleClientId}
            disabled={busy}
            onCredential={(credential) => {
              void submitGoogleCredential(credential);
            }}
            onError={(message) => {
              Alert.alert('Google Sign-In gagal', message);
            }}
          />

          <View style={s.dividerRow}>
            <View style={s.dividerLine} />
            <Text style={s.dividerText}>atau</Text>
            <View style={s.dividerLine} />
          </View>
        </>
      ) : null}

      <Text style={s.label}>Username</Text>
      <TextInput
        style={s.input}
        value={username}
        onChangeText={setUsername}
        placeholder="Masukkan username"
        placeholderTextColor="#999"
        autoCapitalize="none"
        autoCorrect={false}
        editable={!busy}
        returnKeyType="next"
      />

      <Text style={s.label}>Password</Text>
      <TextInput
        style={s.input}
        value={password}
        onChangeText={(value) =>
          setPassword(value.replace(/\D/g, '').slice(0, 8))
        }
        placeholder="Masukkan 8 digit password"
        placeholderTextColor="#999"
        keyboardType="number-pad"
        secureTextEntry
        maxLength={8}
        editable={!busy}
        returnKeyType="done"
        onSubmitEditing={submit}
      />

      <TouchableOpacity
        style={[s.btn, busy && s.btnDisabled]}
        onPress={submit}
        disabled={busy}
        activeOpacity={0.85}
      >
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={s.btnText}>Masuk</Text>
        )}
      </TouchableOpacity>
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    flex: 1,
    padding: 24,
    justifyContent: 'center',
    backgroundColor: '#fff',
  },
  logoFrame: {
    width: 112,
    height: 112,
    alignSelf: 'center',
    borderRadius: 24,
    overflow: 'hidden',
    backgroundColor: '#fff',
  },
  logo: {
    width: '100%',
    height: '100%',
  },
  subtitle: {
    textAlign: 'center',
    color: '#666',
    marginTop: 4,
    marginBottom: 40,
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 24,
    marginBottom: 4,
  },
  dividerLine: {
    flex: 1,
    height: 1,
    backgroundColor: '#ddd',
  },
  dividerText: {
    color: '#888',
    fontSize: 12,
    marginHorizontal: 12,
  },
  label: {
    color: '#555',
    fontWeight: '600',
    marginBottom: 8,
    marginTop: 16,
  },
  input: {
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 10,
    padding: 14,
    fontSize: 18,
    color: '#111',
    backgroundColor: '#fff',
  },
  btn: {
    minHeight: 54,
    backgroundColor: '#00B1D4',
    padding: 16,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 24,
  },
  btnDisabled: {
    opacity: 0.6,
  },
  btnText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
});
