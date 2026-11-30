import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  ActivityIndicator,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { api, type Wallet } from '../api';

export default function MyQrScreen({
  wallet,
  onBack,
}: {
  wallet: Wallet;
  onBack: () => void;
}) {
  const [qr, setQr] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    setBusy(true);

    try {
      const result = await api.myQr();
      setQr(result.qr);
      setExpiresAt(result.paymentIntent.expiresAt);
    } catch (error: any) {
      Alert.alert(
        'Gagal membuat QR',
        error?.message ?? 'QR XoPay tidak dapat dibuat.'
      );
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return (
    <View style={s.container}>
      <View style={s.header}>
        <TouchableOpacity style={s.backBtn} onPress={onBack}>
          <Text style={s.back}>← Kembali</Text>
        </TouchableOpacity>

        <Text style={s.title}>QR Saya</Text>
        <View style={s.headerSpacer} />
      </View>

      <Text style={s.displayName}>{wallet.displayName}</Text>
      <Text style={s.username}>@{wallet.username}</Text>

      <View style={s.qrBox}>
        {busy || !qr ? (
          <ActivityIndicator size="large" color="#00B1D4" />
        ) : (
          <QRCode value={qr} size={240} />
        )}
      </View>

      {expiresAt ? (
        <Text style={s.expiry}>
          Berlaku sampai{' '}
          {new Date(expiresAt).toLocaleTimeString('id-ID')}
        </Text>
      ) : null}

      <TouchableOpacity
        style={[s.btn, busy && s.btnDisabled]}
        onPress={refresh}
        disabled={busy}
      >
        <Text style={s.btnText}>Buat QR Baru</Text>
      </TouchableOpacity>

      <Text style={s.hint}>
        QR bersifat sekali pakai. Pembayar akan memindai QR ini dan
        mengonfirmasi penerima melalui backend XoPay.
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
    padding: 24,
    paddingTop: 60,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 24,
  },
  backBtn: {
    width: 80,
    paddingVertical: 6,
  },
  back: {
    color: '#00B1D4',
    fontWeight: '700',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
  },
  headerSpacer: {
    width: 80,
  },
  displayName: {
    textAlign: 'center',
    color: '#222',
    fontSize: 18,
    fontWeight: '800',
  },
  username: {
    textAlign: 'center',
    color: '#777',
    marginTop: 3,
    marginBottom: 24,
  },
  qrBox: {
    alignSelf: 'center',
    padding: 16,
    backgroundColor: '#fff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#eee',
    width: 272,
    height: 272,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expiry: {
    textAlign: 'center',
    color: '#888',
    marginTop: 16,
    fontSize: 13,
  },
  btn: {
    marginTop: 24,
    backgroundColor: '#00B1D4',
    padding: 16,
    borderRadius: 10,
    alignItems: 'center',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  btnText: {
    color: '#fff',
    fontWeight: '700',
  },
  hint: {
    textAlign: 'center',
    color: '#999',
    fontSize: 12,
    marginTop: 24,
    lineHeight: 18,
  },
});
