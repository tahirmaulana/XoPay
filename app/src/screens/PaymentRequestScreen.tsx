import React, { useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Alert,
  ScrollView,
  Platform,
} from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { api, type Wallet } from '../api';
import { readNfcCardIdentifier } from '../nfc';

interface TapCardSession {
  paymentIntentId: string;
  cardIdentifier: string;
  payer: {
    username: string;
    displayName: string;
  };
  amount: number;
  availableBalance: number;
  expiresAt: string;
}

const fmt = (value: number) =>
  `Rp ${value.toLocaleString('id-ID')}`;

export default function PaymentRequestScreen({
  wallet,
  onBack,
}: {
  wallet: Wallet;
  onBack: () => void;
}) {
  const [amountInput, setAmountInput] = useState('');
  const [amount, setAmount] = useState<number | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tapSession, setTapSession] =
    useState<TapCardSession | null>(null);
  const [tapPin, setTapPin] = useState('');

  const parseAmount = (): number | null => {
    const parsedAmount = Number.parseInt(
      amountInput.replace(/\D/g, ''),
      10
    );

    if (
      !Number.isSafeInteger(parsedAmount) ||
      parsedAmount <= 0
    ) {
      Alert.alert(
        'Nominal tidak valid',
        'Masukkan nominal tagihan dalam Rupiah.'
      );
      return null;
    }

    return parsedAmount;
  };

  const createRequest = async () => {
    const parsedAmount = parseAmount();

    if (parsedAmount === null) {
      return;
    }

    setBusy(true);

    try {
      const result = await api.myQr(parsedAmount);

      if (result.paymentIntent.amount !== parsedAmount) {
        throw new Error(
          'Nominal payment intent tidak sesuai dengan tagihan.'
        );
      }

      setAmount(parsedAmount);
      setQr(result.qr);
      setExpiresAt(result.paymentIntent.expiresAt);
    } catch (error: any) {
      Alert.alert(
        'Gagal membuat tagihan',
        error?.message ?? 'QR tagihan tidak dapat dibuat.'
      );
    } finally {
      setBusy(false);
    }
  };

  const createTapCardRequest = async () => {
    const parsedAmount = parseAmount();

    if (parsedAmount === null) {
      return;
    }

    if (Platform.OS === 'web') {
      Alert.alert(
        'Memerlukan aplikasi Android',
        'Tagihan Tap Card memerlukan aplikasi XoPay Android pada perangkat berfitur NFC.'
      );
      return;
    }

    setBusy(true);
    setTapPin('');

    try {
      const intentResult =
        await api.createTapCardIntent(parsedAmount);

      if (
        intentResult.paymentIntent.amount !==
          parsedAmount ||
        intentResult.paymentIntent.channel !==
          'TAP_CARD'
      ) {
        throw new Error(
          'Payment intent Tap Card tidak valid.'
        );
      }

      const nfcCard =
        await readNfcCardIdentifier();

      const preflight = await api.tapCardPreflight({
        paymentIntentId:
          intentResult.paymentIntent.id,
        cardIdentifier:
          nfcCard.cardIdentifier,
      });

      if (
        preflight.ready !== true ||
        preflight.amount !== parsedAmount
      ) {
        throw new Error(
          'Preflight Tap Card tidak sesuai dengan tagihan.'
        );
      }

      setTapSession({
        paymentIntentId:
          intentResult.paymentIntent.id,
        cardIdentifier:
          nfcCard.cardIdentifier,
        payer: preflight.payer,
        amount: preflight.amount,
        availableBalance:
          preflight.availableBalance,
        expiresAt:
          intentResult.paymentIntent.expiresAt,
      });
    } catch (error: any) {
      Alert.alert(
        'Tagihan Tap Card gagal',
        error?.message ??
          'Kartu pembayar tidak dapat diproses.'
      );
    } finally {
      setBusy(false);
    }
  };

  const submitTapCardPayment = async () => {
    if (!tapSession || busy) {
      return;
    }

    if (!/^\d{8}$/.test(tapPin)) {
      Alert.alert(
        'PIN tidak valid',
        'Masukkan PIN XoPay 8 digit milik pembayar.'
      );
      return;
    }

    setBusy(true);

    try {
      const result = await api.payByTapCard({
        paymentIntentId:
          tapSession.paymentIntentId,
        cardIdentifier:
          tapSession.cardIdentifier,
        pin: tapPin,
      });

      if (
        result.ok !== true ||
        result.transaction.status !== 'COMPLETED' ||
        result.transaction.amount !== tapSession.amount
      ) {
        throw new Error(
          'Hasil transaksi Tap Card tidak valid.'
        );
      }

      const transactionId =
        result.transaction.id;

      setTapPin('');
      setTapSession(null);
      setAmountInput('');

      Alert.alert(
        'Pembayaran berhasil',
        `${fmt(
          result.transaction.amount
        )} diterima dari ${
          result.payer.displayName
        }.\n\nTransaksi: ${transactionId}`
      );
    } catch (error: any) {
      setTapPin('');

      Alert.alert(
        'Pembayaran Tap Card gagal',
        error?.message ??
          'Pembayaran tidak dapat diproses.'
      );
    } finally {
      setBusy(false);
    }
  };

  const cancelTapCardSession = () => {
    if (busy) {
      return;
    }

    setTapPin('');
    setTapSession(null);
  };

  const resetRequest = () => {
    setAmountInput('');
    setAmount(null);
    setQr(null);
    setExpiresAt(null);
  };

  if (tapSession) {
    return (
      <ScrollView
        style={s.container}
        contentContainerStyle={s.content}
        keyboardShouldPersistTaps="handled"
      >
        <View style={s.header}>
          <TouchableOpacity
            style={s.headerSide}
            onPress={cancelTapCardSession}
            disabled={busy}
          >
            <Text style={s.back}>← Batal</Text>
          </TouchableOpacity>

          <Text style={s.title}>Tap Card</Text>
          <View style={s.headerSide} />
        </View>

        <Text style={s.status}>
          Kartu pembayar berhasil dibaca
        </Text>

        <View style={s.tapSummaryCard}>
          <Text style={s.tapSummaryLabel}>
            Pembayar
          </Text>
          <Text style={s.displayName}>
            {tapSession.payer.displayName}
          </Text>
          <Text style={s.username}>
            @{tapSession.payer.username}
          </Text>

          <View style={s.tapDivider} />

          <Text style={s.tapSummaryLabel}>
            Nominal pembayaran
          </Text>
          <Text style={s.amount}>
            {fmt(tapSession.amount)}
          </Text>

          <Text style={s.tapBalance}>
            Saldo tersedia:{' '}
            {fmt(tapSession.availableBalance)}
          </Text>
        </View>

        <Text style={s.label}>
          PIN XoPay pembayar
        </Text>

        <TextInput
          style={s.pinInput}
          value={tapPin}
          onChangeText={(value) =>
            setTapPin(
              value.replace(/\D/g, '').slice(0, 8)
            )
          }
          placeholder="8 digit PIN"
          placeholderTextColor="#999"
          keyboardType="number-pad"
          secureTextEntry
          maxLength={8}
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={submitTapCardPayment}
        />

        <Text style={s.pinHelp}>
          PIN dimasukkan oleh pemilik kartu untuk
          mengotorisasi pembayaran ini.
        </Text>

        <TouchableOpacity
          style={[
            s.primaryBtn,
            busy && s.disabled,
          ]}
          onPress={submitTapCardPayment}
          disabled={busy}
        >
          {busy ? (
            <ActivityIndicator color="#fff" />
          ) : (
            <Text style={s.primaryBtnText}>
              Bayar {fmt(tapSession.amount)}
            </Text>
          )}
        </TouchableOpacity>

        <TouchableOpacity
          style={[
            s.secondaryBtn,
            busy && s.disabled,
          ]}
          onPress={cancelTapCardSession}
          disabled={busy}
        >
          <Text style={s.secondaryBtnText}>
            Batalkan Pembayaran
          </Text>
        </TouchableOpacity>

        <Text style={s.expiry}>
          Berlaku sampai{' '}
          {new Date(
            tapSession.expiresAt
          ).toLocaleString('id-ID')}
        </Text>
      </ScrollView>
    );
  }

  if (qr && amount !== null) {
    return (
      <ScrollView
        style={s.container}
        contentContainerStyle={s.content}
      >
        <View style={s.header}>
          <TouchableOpacity style={s.headerSide} onPress={onBack}>
            <Text style={s.back}>← Kembali</Text>
          </TouchableOpacity>

          <Text style={s.title}>Tagih Pembayaran</Text>
          <View style={s.headerSide} />
        </View>

        <Text style={s.status}>QR tagihan siap dipindai</Text>

        <Text style={s.displayName}>{wallet.displayName}</Text>
        <Text style={s.username}>@{wallet.username}</Text>

        <View style={s.amountCard}>
          <Text style={s.amountLabel}>Nominal tagihan</Text>
          <Text style={s.amount}>{fmt(amount)}</Text>
        </View>

        <View style={s.qrBox}>
          <QRCode value={qr} size={240} />
        </View>

        {expiresAt ? (
          <Text style={s.expiry}>
            Berlaku sampai{' '}
            {new Date(expiresAt).toLocaleTimeString('id-ID')}
          </Text>
        ) : null}

        <Text style={s.hint}>
          Pembayar akan melihat nominal ini secara otomatis.
          Nominal tidak dapat diubah saat pembayaran dikonfirmasi.
          QR hanya dapat digunakan satu kali.
        </Text>

        <TouchableOpacity
          style={s.primaryBtn}
          onPress={resetRequest}
        >
          <Text style={s.primaryBtnText}>Buat Tagihan Baru</Text>
        </TouchableOpacity>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={s.container}
      contentContainerStyle={s.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={s.header}>
        <TouchableOpacity style={s.headerSide} onPress={onBack}>
          <Text style={s.back}>← Kembali</Text>
        </TouchableOpacity>

        <Text style={s.title}>Tagih Pembayaran</Text>
        <View style={s.headerSide} />
      </View>

      <Text style={s.heading}>Buat QR bernominal</Text>
      <Text style={s.description}>
        Masukkan nominal yang harus dibayar oleh pengguna XoPay
        lainnya.
      </Text>

      <View style={s.formCard}>
        <Text style={s.label}>Nominal tagihan</Text>

        <View style={s.inputRow}>
          <Text style={s.currencyPrefix}>Rp</Text>

          <TextInput
            style={s.input}
            value={amountInput}
            onChangeText={(value) =>
              setAmountInput(value.replace(/\D/g, ''))
            }
            placeholder="50000"
            placeholderTextColor="#999"
            keyboardType="number-pad"
            editable={!busy}
            returnKeyType="done"
            onSubmitEditing={createRequest}
          />
        </View>

        {amountInput ? (
          <Text style={s.previewAmount}>
            {fmt(Number.parseInt(amountInput, 10) || 0)}
          </Text>
        ) : (
          <Text style={s.helper}>
            Gunakan nominal Rupiah bulat, misalnya 50000.
          </Text>
        )}
      </View>

      <TouchableOpacity
        style={[s.primaryBtn, busy && s.disabled]}
        onPress={createRequest}
        disabled={busy}
      >
        {busy ? (
          <ActivityIndicator color="#fff" />
        ) : (
          <Text style={s.primaryBtnText}>Buat Tagihan QR</Text>
        )}
      </TouchableOpacity>

      <TouchableOpacity
        style={[
          s.secondaryBtn,
          busy && s.disabled,
        ]}
        onPress={createTapCardRequest}
        disabled={busy}
      >
        <Text style={s.secondaryBtnText}>
          Buat Tagihan Tap Card
        </Text>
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
    padding: 24,
    paddingTop: 60,
    paddingBottom: 40,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 36,
  },
  headerSide: {
    width: 88,
    paddingVertical: 6,
  },
  back: {
    color: '#00B1D4',
    fontWeight: '700',
  },
  title: {
    color: '#111',
    fontSize: 18,
    fontWeight: '800',
  },
  heading: {
    color: '#111',
    fontSize: 28,
    fontWeight: '800',
  },
  description: {
    color: '#666',
    lineHeight: 21,
    marginTop: 8,
    marginBottom: 24,
  },
  formCard: {
    padding: 20,
    backgroundColor: '#fff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e5e5e5',
  },
  label: {
    color: '#555',
    fontWeight: '700',
    marginBottom: 10,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 10,
    backgroundColor: '#fff',
  },
  currencyPrefix: {
    color: '#555',
    fontSize: 20,
    fontWeight: '700',
    paddingLeft: 14,
  },
  input: {
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 14,
    color: '#111',
    fontSize: 22,
    fontWeight: '700',
  },
  helper: {
    color: '#888',
    fontSize: 12,
    marginTop: 10,
  },
  previewAmount: {
    color: '#00B1D4',
    fontSize: 14,
    fontWeight: '700',
    marginTop: 10,
  },
  tapSummaryCard: {
    padding: 20,
    backgroundColor: '#fff',
    borderRadius: 16,
    borderWidth: 1,
    borderColor: '#e5e5e5',
    marginBottom: 24,
  },
  tapSummaryLabel: {
    color: '#777',
    textAlign: 'center',
    fontSize: 13,
    marginBottom: 6,
  },
  tapDivider: {
    height: 1,
    backgroundColor: '#e5e5e5',
    marginVertical: 20,
  },
  tapBalance: {
    color: '#666',
    textAlign: 'center',
    fontSize: 13,
    marginTop: 10,
  },
  pinInput: {
    minHeight: 56,
    paddingHorizontal: 16,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#d8d8d8',
    borderRadius: 10,
    color: '#111',
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 8,
    textAlign: 'center',
  },
  pinHelp: {
    color: '#777',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 10,
  },
  primaryBtn: {
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#00B1D4',
    borderRadius: 10,
    padding: 16,
    marginTop: 20,
  },
  primaryBtnText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  secondaryBtn: {
    minHeight: 54,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    marginTop: 12,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#00B1D4',
    borderRadius: 10,
  },
  secondaryBtnText: {
    color: '#00B1D4',
    fontSize: 16,
    fontWeight: '700',
  },
  disabled: {
    opacity: 0.6,
  },
  status: {
    color: '#00B1D4',
    textAlign: 'center',
    fontWeight: '700',
    marginBottom: 16,
  },
  displayName: {
    color: '#222',
    textAlign: 'center',
    fontSize: 18,
    fontWeight: '800',
  },
  username: {
    color: '#777',
    textAlign: 'center',
    marginTop: 3,
  },
  amountCard: {
    alignItems: 'center',
    marginTop: 20,
    marginBottom: 20,
  },
  amountLabel: {
    color: '#777',
    fontSize: 13,
  },
  amount: {
    color: '#00B1D4',
    fontSize: 30,
    fontWeight: '800',
    marginTop: 4,
  },
  qrBox: {
    width: 272,
    height: 272,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'center',
    padding: 16,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e5e5e5',
    borderRadius: 16,
  },
  expiry: {
    color: '#777',
    textAlign: 'center',
    fontSize: 13,
    marginTop: 16,
  },
  hint: {
    color: '#777',
    textAlign: 'center',
    fontSize: 12,
    lineHeight: 18,
    marginTop: 18,
  },
});
