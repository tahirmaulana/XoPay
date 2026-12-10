import React, {
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  RefreshControl,
  Alert,
} from 'react-native';
import { api, type Wallet } from '../api';
import PaymentNotificationModal, {
  type PaymentNotificationData,
} from '../components/PaymentNotificationModal';

const fmt = (value: number) =>
  `Rp ${value.toLocaleString('id-ID')}`;

interface Transaction {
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
}

export default function HomeScreen({
  wallet,
  onMyQr,
  onScan,
  onRequestPayment,
  onTapCard,
  onLogout,
}: {
  wallet: Wallet;
  onMyQr: () => void;
  onScan: () => void;
  onRequestPayment: () => void;
  onTapCard: () => void;
  onLogout: () => void;
}) {
  const [currentWallet, setCurrentWallet] = useState(wallet);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [incomingNotification, setIncomingNotification] =
    useState<PaymentNotificationData | null>(null);

  const transactionBaselineReadyRef = useRef(false);
  const knownTransactionIdsRef = useRef<Set<string>>(new Set());

  const load = useCallback(async (showError = false) => {
    try {
      const [meResult, transactionResult] = await Promise.all([
        api.me(),
        api.transactions(),
      ]);

      const nextTransactions = transactionResult.transactions;

      setCurrentWallet(meResult.wallet);
      setTransactions(nextTransactions);

      if (!transactionBaselineReadyRef.current) {
        knownTransactionIdsRef.current = new Set(
          nextTransactions.map((transaction) => transaction.id)
        );
        transactionBaselineReadyRef.current = true;
        return;
      }

      const incomingTransaction = nextTransactions.find(
        (transaction) =>
          transaction.direction === 'INCOMING' &&
          !knownTransactionIdsRef.current.has(transaction.id)
      );

      nextTransactions.forEach((transaction) => {
        knownTransactionIdsRef.current.add(transaction.id);
      });

      if (incomingTransaction) {
        setIncomingNotification((current) =>
          current ?? {
            variant: 'incoming',
            title: 'Pembayaran Masuk',
            message: 'Saldo XoPay telah diperbarui.',
            amount: fmt(incomingTransaction.amount),
            counterparty:
              incomingTransaction.counterparty.displayName,
            counterpartyUsername:
              incomingTransaction.counterparty.username,
          }
        );
      }
    } catch (error: any) {
      if (showError) {
        Alert.alert(
          'Gagal memperbarui',
          error?.message ?? 'Data XoPay tidak dapat dimuat.'
        );
      }
    }
  }, []);

  useEffect(() => {
    void load();

    const intervalId = setInterval(() => {
      void load();
    }, 3000);

    return () => clearInterval(intervalId);
  }, [load]);

  const refresh = async () => {
    setRefreshing(true);
    await load(true);
    setRefreshing(false);
  };

  return (
    <>
      <PaymentNotificationModal
        visible={incomingNotification !== null}
        notification={incomingNotification}
        buttonLabel="Kembali ke Dashboard"
        onClose={() => setIncomingNotification(null)}
      />

      <ScrollView
      style={s.container}
      contentContainerStyle={s.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          tintColor="#00B1D4"
        />
      }
    >
      <View style={s.header}>
        <View>
          <Text style={s.hello}>Halo,</Text>
          <Text style={s.userName}>
            {currentWallet.displayName}
          </Text>
          <Text style={s.username}>
            @{currentWallet.username}
          </Text>
        </View>

        <TouchableOpacity style={s.logoutBtn} onPress={onLogout}>
          <Text style={s.logout}>Keluar</Text>
        </TouchableOpacity>
      </View>

      <View style={s.balanceCard}>
        <Text style={s.balanceLabel}>Saldo XoPay</Text>
        <Text style={s.balance}>
          {fmt(currentWallet.balance)}
        </Text>
      </View>

      <View style={s.row}>
        <TouchableOpacity
          style={[s.actionBtn, s.primaryAction]}
          onPress={onScan}
        >
          <Text style={s.actionText}>Scan & Bayar</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[s.actionBtn, s.secondaryAction]}
          onPress={onMyQr}
        >
          <Text style={s.secondaryActionText}>QR Saya</Text>
        </TouchableOpacity>
      </View>

      <TouchableOpacity
        style={s.tapCardAction}
        onPress={onTapCard}
      >
        <View>
          <Text style={s.tapCardActionTitle}>
            Tap Card Saya
          </Text>
          <Text style={s.tapCardActionDescription}>
            Kelola kartu NFC untuk pembayaran XoPay
          </Text>
        </View>

        <Text style={s.tapCardActionArrow}>→</Text>
      </TouchableOpacity>

      <TouchableOpacity
        style={s.requestAction}
        onPress={onRequestPayment}
      >
        <View>
          <Text style={s.requestActionTitle}>Tagih Pembayaran</Text>
          <Text style={s.requestActionDescription}>
            Buat tagihan QR dinamis untuk pembayaran XoPay
          </Text>
        </View>

        <Text style={s.requestActionArrow}>→</Text>
      </TouchableOpacity>

      <Text style={s.section}>Aktivitas terbaru</Text>

      {transactions.length === 0 ? (
        <Text style={s.empty}>Belum ada transaksi.</Text>
      ) : (
        transactions.map((transaction) => {
          const outgoing = transaction.direction === 'OUTGOING';

          return (
            <View key={transaction.id} style={s.transactionRow}>
              <View style={s.transactionInfo}>
                <Text style={s.transactionTitle}>
                  {transaction.description ??
                    `${
                      outgoing ? 'Pembayaran ke' : 'Pembayaran dari'
                    } ${transaction.counterparty.displayName}`}
                </Text>

                <Text style={s.transactionMeta}>
                  @{transaction.counterparty.username}
                </Text>

                <Text style={s.transactionDate}>
                  {new Date(transaction.createdAt).toLocaleString('id-ID')}
                </Text>
              </View>

              <Text
                style={[
                  s.transactionAmount,
                  outgoing ? s.outgoing : s.incoming,
                ]}
              >
                {outgoing ? '-' : '+'}
                {fmt(transaction.amount)}
              </Text>
            </View>
          );
        })
      )}
      </ScrollView>
    </>
  );
}

const s = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#f5f7f9',
  },
  content: {
    paddingBottom: 32,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingTop: 60,
    paddingBottom: 12,
  },
  hello: {
    color: '#888',
    fontSize: 14,
  },
  userName: {
    fontSize: 20,
    fontWeight: '800',
    color: '#111',
    marginTop: 2,
  },
  username: {
    color: '#777',
    fontSize: 13,
    marginTop: 2,
  },
  logoutBtn: {
    padding: 8,
  },
  logout: {
    color: '#c33',
    fontWeight: '700',
  },
  balanceCard: {
    marginHorizontal: 20,
    marginTop: 8,
    padding: 24,
    backgroundColor: '#00B1D4',
    borderRadius: 16,
  },
  balanceLabel: {
    color: '#dff',
    fontSize: 14,
  },
  balance: {
    color: '#fff',
    fontSize: 32,
    fontWeight: '800',
    marginTop: 6,
  },
  row: {
    flexDirection: 'row',
    marginHorizontal: 20,
    marginTop: 16,
    gap: 12,
  },
  actionBtn: {
    flex: 1,
    padding: 16,
    borderRadius: 12,
    alignItems: 'center',
  },
  primaryAction: {
    backgroundColor: '#00B1D4',
  },
  secondaryAction: {
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#00B1D4',
  },
  actionText: {
    color: '#fff',
    fontWeight: '700',
  },
  secondaryActionText: {
    color: '#00B1D4',
    fontWeight: '700',
  },
  tapCardAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: 20,
    marginTop: 12,
    padding: 16,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#00B1D4',
    borderRadius: 12,
  },
  tapCardActionTitle: {
    color: '#00B1D4',
    fontSize: 15,
    fontWeight: '800',
  },
  tapCardActionDescription: {
    color: '#777',
    fontSize: 12,
    marginTop: 3,
  },
  tapCardActionArrow: {
    color: '#00B1D4',
    fontSize: 24,
    fontWeight: '700',
  },
  requestAction: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: 20,
    marginTop: 12,
    padding: 16,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#00B1D4',
    borderRadius: 12,
  },
  requestActionTitle: {
    color: '#00B1D4',
    fontSize: 15,
    fontWeight: '800',
  },
  requestActionDescription: {
    color: '#777',
    fontSize: 12,
    marginTop: 3,
  },
  requestActionArrow: {
    color: '#00B1D4',
    fontSize: 24,
    fontWeight: '700',
  },
  section: {
    fontSize: 14,
    fontWeight: '700',
    color: '#555',
    marginTop: 24,
    marginBottom: 8,
    marginHorizontal: 20,
  },
  empty: {
    color: '#999',
    marginHorizontal: 20,
    fontStyle: 'italic',
  },
  transactionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 20,
    padding: 14,
    backgroundColor: '#fff',
    borderRadius: 10,
    marginBottom: 8,
  },
  transactionInfo: {
    flex: 1,
    paddingRight: 12,
  },
  transactionTitle: {
    fontWeight: '600',
    color: '#333',
  },
  transactionMeta: {
    color: '#777',
    fontSize: 12,
    marginTop: 2,
  },
  transactionDate: {
    fontSize: 12,
    color: '#999',
    marginTop: 3,
  },
  transactionAmount: {
    fontWeight: '700',
  },
  outgoing: {
    color: '#c33',
  },
  incoming: {
    color: '#00B1D4',
  },
});
