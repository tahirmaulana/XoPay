import React, { useEffect, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  TextInput,
  ActivityIndicator,
} from 'react-native';
import QrScannerView from '../components/QrScannerView';
import {
  api,
  type PaymentIntentResolution,
  type Wallet,
} from '../api';
import PaymentNotificationModal, {
  type PaymentNotificationData,
} from '../components/PaymentNotificationModal';

const fmt = (value: number) =>
  `Rp ${value.toLocaleString('id-ID')}`;

export default function ScanScreen({
  wallet,
  onBack,
  onDone,
}: {
  wallet: Wallet;
  onBack: () => void;
  onDone: () => void;
}) {
  const [scanned, setScanned] = useState(false);
  const [resolution, setResolution] =
    useState<PaymentIntentResolution | null>(null);
  const [rawQr, setRawQr] = useState<string | null>(null);
  const [amountInput, setAmountInput] = useState('');
  const [pin, setPin] = useState('');
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [paymentNotification, setPaymentNotification] =
    useState<PaymentNotificationData | null>(null);
  const [busy, setBusy] = useState(false);

  const resetScan = () => {
    setScanned(false);
    setResolution(null);
    setRawQr(null);
    setAmountInput('');
    setPin('');
    setPaymentError(null);
  };

  const onBarcodeScanned = async ({ data }: { data: string }) => {
    if (scanned) {
      return;
    }

    setScanned(true);
    setBusy(true);

    try {
      const result = await api.resolveQr(data);

      if (result.paymentIntent.payee.username === wallet.username) {
        Alert.alert(
          'Pembayaran tidak valid',
          'QR milik akun sendiri tidak dapat dibayar.'
        );
        resetScan();
        return;
      }

      setResolution(result);
      setRawQr(data);

      if (result.paymentIntent.amount !== null) {
        setAmountInput(String(result.paymentIntent.amount));
      }
    } catch (error: any) {
      Alert.alert(
        'QR tidak valid',
        error?.message ?? 'QR tidak dapat diverifikasi oleh XoPay.'
      );
      resetScan();
    } finally {
      setBusy(false);
    }
  };

  const doPay = async () => {
    if (!rawQr || !resolution) {
      return;
    }

    const fixedAmount = resolution.paymentIntent.amount;
    const enteredAmount = Number.parseInt(
      amountInput.replace(/\D/g, ''),
      10
    );

    if (
      fixedAmount === null &&
      (!Number.isInteger(enteredAmount) || enteredAmount <= 0)
    ) {
      Alert.alert(
        'Nominal tidak valid',
        'Masukkan nominal pembayaran yang valid.'
      );
      return;
    }

    if (!/^\d{8}$/.test(pin)) {
      Alert.alert(
        'PIN tidak valid',
        'Masukkan 8 digit PIN transaksi.'
      );
      return;
    }

    setPaymentError(null);
    setBusy(true);

    try {
      const result = await api.pay(
        rawQr,
        pin,
        fixedAmount === null ? enteredAmount : undefined
      );

      setPaymentNotification({
        variant: 'success',
        title: 'Pembayaran Berhasil',
        message: 'Pembayaran telah diproses.',
        amount: fmt(result.transaction.amount),
        counterparty: result.payee.displayName,
        counterpartyUsername: result.payee.username,
      });
    } catch (error: any) {
      const message =
        error?.message ?? 'Pembayaran tidak dapat diproses.';

      setPaymentError(message);
      setPin('');
      setPaymentNotification({
        variant: 'error',
        title: 'Pembayaran Gagal',
        message,
      });
    } finally {
      setBusy(false);
    }
  };

  if (busy && !resolution) {
    return (
      <View style={s.center}>
        <ActivityIndicator size="large" color="#00B1D4" />
        <Text style={s.resolvingText}>Memverifikasi QR...</Text>
      </View>
    );
  }

  if (resolution) {
    const paymentIntent = resolution.paymentIntent;
    const fixedAmount = paymentIntent.amount;
    const paymentSucceeded =
      paymentNotification?.variant === 'success';

    return (
      <View style={s.confirm}>
        <PaymentNotificationModal
          visible={paymentNotification !== null}
          notification={paymentNotification}
          buttonLabel={
            paymentSucceeded
              ? 'Kembali ke Dashboard'
              : 'Coba Lagi'
          }
          onClose={() => {
            if (paymentSucceeded) {
              setPaymentNotification(null);
              onDone();
              return;
            }

            setPaymentNotification(null);
          }}
        />
        <Text style={s.confirmTitle}>Konfirmasi Pembayaran</Text>

        <View style={s.confirmCard}>
          <Text style={s.confirmLabel}>Dari</Text>
          <Text style={s.confirmValue}>{wallet.displayName}</Text>
          <Text style={s.confirmUsername}>@{wallet.username}</Text>

          <View style={s.divider} />

          <Text style={s.confirmLabel}>Kepada</Text>
          <Text style={s.confirmValue}>
            {paymentIntent.payee.displayName}
          </Text>
          <Text style={s.confirmUsername}>
            @{paymentIntent.payee.username}
          </Text>

          <View style={s.divider} />

          {fixedAmount === null ? (
            <>
              <Text style={s.confirmLabel}>Nominal (Rp)</Text>
              <TextInput
                style={s.amountInput}
                placeholder="Contoh: 50000"
                placeholderTextColor="#999"
                keyboardType="number-pad"
                value={amountInput}
                onChangeText={(value) =>
                  setAmountInput(value.replace(/\D/g, ''))
                }
                editable={!busy}
              />
            </>
          ) : (
            <>
              <Text style={s.confirmLabel}>Nominal</Text>
              <Text style={s.amount}>{fmt(fixedAmount)}</Text>
            </>
          )}

          <View style={s.divider} />

          <Text style={s.confirmLabel}>PIN transaksi</Text>
          <TextInput
            style={s.pinInput}
            placeholder="Masukkan 8 digit PIN"
            placeholderTextColor="#999"
            keyboardType="number-pad"
            secureTextEntry
            maxLength={8}
            value={pin}
            onChangeText={(value) =>
              setPin(value.replace(/\D/g, '').slice(0, 8))
            }
            editable={!busy}
            returnKeyType="done"
            onSubmitEditing={doPay}
          />
          <Text style={s.pinHelper}>
            PIN diverifikasi oleh backend sebelum saldo dipindahkan.
          </Text>

          {paymentError ? (
            <View style={s.paymentErrorBox}>
              <Text style={s.paymentErrorText}>
                {paymentError}
              </Text>
            </View>
          ) : null}
        </View>

        <TouchableOpacity
          style={[s.btn, busy && s.btnDisabled]}
          onPress={doPay}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={s.btnText}>Bayar Sekarang</Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={s.cancelBtn}
          onPress={resetScan}
          disabled={busy}
        >
          <Text style={s.cancelText}>Batalkan</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View style={s.cameraContainer}>
      <QrScannerView
        enabled={!scanned && !busy}
        onDetected={(data) => {
          void onBarcodeScanned({ data });
        }}
      />

      <View style={s.overlay}>
        <View style={s.scanFrame} />
        <Text style={s.hint}>Arahkan kamera ke QR XoPay</Text>
      </View>

      <TouchableOpacity style={s.backBtn} onPress={onBack}>
        <Text style={s.backBtnText}>← Batal</Text>
      </TouchableOpacity>
    </View>
  );
}

const s = StyleSheet.create({
  cameraContainer: {
    flex: 1,
    backgroundColor: '#000',
  },
  center: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
    backgroundColor: '#fff',
  },
  permissionText: {
    textAlign: 'center',
    marginBottom: 16,
    color: '#333',
  },
  resolvingText: {
    color: '#666',
    marginTop: 12,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    justifyContent: 'center',
    alignItems: 'center',
  },
  scanFrame: {
    width: 240,
    height: 240,
    borderWidth: 3,
    borderColor: '#fff',
    borderRadius: 16,
  },
  hint: {
    color: '#fff',
    marginTop: 20,
    fontWeight: '600',
  },
  backBtn: {
    position: 'absolute',
    top: 60,
    left: 20,
    backgroundColor: 'rgba(0,0,0,0.5)',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 8,
  },
  backBtnText: {
    color: '#fff',
    fontWeight: '700',
  },
  confirm: {
    flex: 1,
    backgroundColor: '#fff',
    padding: 24,
    paddingTop: 80,
  },
  confirmTitle: {
    fontSize: 22,
    fontWeight: '800',
    marginBottom: 16,
  },
  confirmCard: {
    backgroundColor: '#f5f7f9',
    padding: 20,
    borderRadius: 12,
    marginBottom: 20,
  },
  confirmLabel: {
    color: '#777',
    marginBottom: 4,
    fontSize: 13,
  },
  confirmValue: {
    color: '#222',
    fontSize: 17,
    fontWeight: '700',
  },
  confirmUsername: {
    color: '#777',
    fontSize: 13,
    marginTop: 2,
  },
  divider: {
    height: 1,
    backgroundColor: '#ddd',
    marginVertical: 16,
  },
  amountInput: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 8,
    padding: 12,
    fontSize: 18,
    color: '#111',
    backgroundColor: '#fff',
  },
  amount: {
    fontSize: 28,
    fontWeight: '800',
    color: '#00B1D4',
  },
  pinInput: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 8,
    padding: 12,
    fontSize: 18,
    color: '#111',
    backgroundColor: '#fff',
    letterSpacing: 4,
  },
  pinHelper: {
    color: '#888',
    fontSize: 12,
    lineHeight: 17,
    marginTop: 8,
  },
  paymentErrorBox: {
    marginTop: 14,
    padding: 12,
    backgroundColor: '#fff1f1',
    borderWidth: 1,
    borderColor: '#d64545',
    borderRadius: 8,
  },
  paymentErrorText: {
    color: '#a11',
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18,
  },
  btn: {
    minHeight: 54,
    backgroundColor: '#00B1D4',
    padding: 16,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnDisabled: {
    opacity: 0.6,
  },
  btnText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  cancelBtn: {
    padding: 14,
    alignItems: 'center',
    marginTop: 8,
  },
  cancelText: {
    color: '#888',
    fontWeight: '600',
  },
});
