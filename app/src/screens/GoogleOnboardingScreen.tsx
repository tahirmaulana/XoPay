import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  api,
  setToken,
  type Wallet,
} from '../api';

export default function GoogleOnboardingScreen({
  onboardingToken,
  suggestedDisplayName,
  onComplete,
  onCancel,
}: {
  onboardingToken: string;
  suggestedDisplayName: string;
  onComplete: (wallet: Wallet) => void;
  onCancel: () => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const normalizedUsername = username
      .trim()
      .toLowerCase();

    if (!/^[a-z0-9_]{3,32}$/.test(normalizedUsername)) {
      Alert.alert(
        'Username tidak valid',
        'Gunakan 3-32 karakter: huruf kecil, angka, atau underscore.'
      );
      return;
    }

    if (!/^\d{8}$/.test(password)) {
      Alert.alert(
        'Password tidak valid',
        'Password harus terdiri dari 8 digit.'
      );
      return;
    }

    if (!/^\d{8}$/.test(pin)) {
      Alert.alert(
        'PIN tidak valid',
        'PIN transaksi harus terdiri dari 8 digit.'
      );
      return;
    }

    if (pin !== confirmPin) {
      Alert.alert(
        'Konfirmasi PIN tidak sama',
        'Masukkan ulang PIN transaksi yang sama.'
      );
      return;
    }

    if (password === pin) {
      Alert.alert(
        'Credential tidak aman',
        'Password login dan PIN transaksi harus berbeda.'
      );
      return;
    }

    setBusy(true);

    try {
      const result = await api.completeGoogleOnboarding({
        onboardingToken,
        username: normalizedUsername,
        password,
        pin,
        confirmPin,
      });

      await setToken(result.token);
      onComplete(result.wallet);
    } catch (error: any) {
      Alert.alert(
        'Onboarding gagal',
        error?.message ?? 'Akun XoPay tidak dapat dibuat.'
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScrollView
      style={s.container}
      contentContainerStyle={s.content}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={s.eyebrow}>GOOGLE ONBOARDING</Text>
      <Text style={s.title}>Buat akun XoPay</Text>

      <Text style={s.description}>
        Selamat datang, {suggestedDisplayName}. Selesaikan
        credential XoPay untuk menerima saldo awal IDR 200.000.
      </Text>

      <View style={s.card}>
        <Text style={s.label}>Username</Text>
        <TextInput
          style={s.input}
          value={username}
          onChangeText={(value) =>
            setUsername(
              value
                .toLowerCase()
                .replace(/[^a-z0-9_]/g, '')
                .slice(0, 32)
            )
          }
          placeholder="username"
          placeholderTextColor="#999"
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
        />

        <Text style={s.label}>Password login</Text>
        <TextInput
          style={s.input}
          value={password}
          onChangeText={(value) =>
            setPassword(
              value.replace(/\D/g, '').slice(0, 8)
            )
          }
          placeholder="8 digit (0-9 only)"
          placeholderTextColor="#999"
          keyboardType="number-pad"
          secureTextEntry
          maxLength={8}
          editable={!busy}
        />

        <Text style={s.label}>PIN transaksi</Text>
        <TextInput
          style={s.input}
          value={pin}
          onChangeText={(value) =>
            setPin(value.replace(/\D/g, '').slice(0, 8))
          }
          placeholder="8 digit (0-9 only)"
          placeholderTextColor="#999"
          keyboardType="number-pad"
          secureTextEntry
          maxLength={8}
          editable={!busy}
        />

        <Text style={s.label}>Konfirmasi PIN</Text>
        <TextInput
          style={s.input}
          value={confirmPin}
          onChangeText={(value) =>
            setConfirmPin(
              value.replace(/\D/g, '').slice(0, 8)
            )
          }
          placeholder="8 digit (0-9 only)"
          placeholderTextColor="#999"
          keyboardType="number-pad"
          secureTextEntry
          maxLength={8}
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={submit}
        />

        <Text style={s.helper}>
          Password digunakan untuk login. PIN digunakan hanya
          untuk mengonfirmasi pembayaran.
        </Text>
      </View>

      <TouchableOpacity
        style={[s.primaryButton, busy && s.disabled]}
        onPress={submit}
        disabled={busy}
      >
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={s.primaryButtonText}>
            Buat Akun & Terima IDR 200.000
          </Text>
        )}
      </TouchableOpacity>

      <TouchableOpacity
        style={s.cancelButton}
        onPress={onCancel}
        disabled={busy}
      >
        <Text style={s.cancelText}>Batalkan</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f7f9',
  },
  content: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 520,
    alignSelf: 'center',
    padding: 24,
    paddingTop: 64,
    paddingBottom: 40,
  },
  eyebrow: {
    color: '#00B1D4',
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  title: {
    color: '#111',
    fontSize: 30,
    fontWeight: '800',
    marginTop: 8,
  },
  description: {
    color: '#666',
    lineHeight: 21,
    marginTop: 10,
    marginBottom: 24,
  },
  card: {
    padding: 20,
    backgroundColor: '#fff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e5e5e5',
  },
  label: {
    color: '#555',
    fontWeight: '700',
    marginTop: 14,
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 10,
    padding: 14,
    color: '#111',
    fontSize: 17,
    backgroundColor: '#fff',
  },
  helper: {
    color: '#777',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 16,
  },
  primaryButton: {
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    marginTop: 20,
    backgroundColor: '#00B1D4',
    borderRadius: 10,
  },
  primaryButtonText: {
    color: '#fff',
    textAlign: 'center',
    fontWeight: '700',
  },
  disabled: {
    opacity: 0.6,
  },
  cancelButton: {
    alignItems: 'center',
    padding: 14,
    marginTop: 6,
  },
  cancelText: {
    color: '#777',
    fontWeight: '600',
  },
});
