import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { api } from '../api';
import { readNfcCardIdentifier } from '../nfc';
import TapCardFlowModal, {
  type TapCardModalData,
} from '../components/TapCardFlowModal';

interface TapCard {
  id: string;
  last4: string;
  status: 'ACTIVE' | 'INACTIVE';
  registeredAt: string;
  lastUsedAt: string | null;
  deactivatedAt: string | null;
}

type TapCardService = 'native' | 'gpn-debit';

export default function TapCardScreen({
  onBack,
}: {
  onBack: () => void;
}) {
  const [cards, setCards] = useState<{
    native: TapCard | null;
    gpnDebit: TapCard | null;
  }>({ native: null, gpnDebit: null });
  const [busy, setBusy] = useState(true);
  const [registrationModal, setRegistrationModal] =
    useState<TapCardModalData | null>(null);
  const [registrationService, setRegistrationService] =
    useState<TapCardService>('native');

  const load = async () => {
    setBusy(true);

    try {
      const [nativeResult, gpnDebitResult] = await Promise.all([
        api.myTapCard(),
        api.myGpnDebitTapCard(),
      ]);
      setCards({
        native: nativeResult.card,
        gpnDebit: gpnDebitResult.card,
      });
    } catch (error: any) {
      Alert.alert(
        'Gagal memuat Tap Card',
        error?.message ??
          'Status Tap Card tidak dapat dimuat.'
      );
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const deactivate = async (service: TapCardService) => {
    setBusy(true);

    try {
      const result =
        service === 'native'
          ? await api.deactivateTapCard()
          : await api.deactivateGpnDebitTapCard();
      setCards((current) => ({
        ...current,
        [service === 'native' ? 'native' : 'gpnDebit']:
          result.card,
      }));
      Alert.alert(
        'Kartu dinonaktifkan',
        'Kartu tidak dapat digunakan untuk layanan ini.'
      );
    } catch (error: any) {
      Alert.alert(
        'Gagal menonaktifkan kartu',
        error?.message ??
          'Tap Card tidak dapat dinonaktifkan.'
      );
    } finally {
      setBusy(false);
    }
  };

  const registerCard = async (service: TapCardService) => {
    if (busy) {
      return;
    }

    setRegistrationService(service);
    setBusy(true);
    setRegistrationModal({
      phase: 'loading',
      title: 'Tempelkan Kartu Anda',
      message:
        'Tempelkan kartu NFC ke bagian belakang ponsel dan tahan sampai proses selesai.',
    });

    try {
      const nfcCard =
        await readNfcCardIdentifier();

      setRegistrationModal({
        phase: 'loading',
        title: 'Memproses Tap Card',
        message:
          'Kartu ditemukan. XoPay sedang menghubungkan kartu ke akun Anda.',
      });

      const result =
        service === 'native'
          ? await api.registerTapCard(nfcCard.cardIdentifier)
          : await api.registerGpnDebitTapCard(
              nfcCard.cardIdentifier
            );

      setCards((current) => ({
        ...current,
        [service === 'native' ? 'native' : 'gpnDebit']:
          result.card,
      }));
      setRegistrationModal({
        phase: 'success',
        title:
          service === 'native'
            ? 'Registrasi Tap Card Native Berhasil'
            : 'Registrasi CryptoPay Debit Card Berhasil',
        message:
          `Kartu •••• ${result.card.last4} telah aktif untuk layanan ini.`,
      });
    } catch (error: any) {
      setRegistrationModal({
        phase: 'error',
        title: 'Registrasi Tap Card Gagal',
        message:
          error?.message ??
          'Kartu NFC tidak dapat didaftarkan.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <TapCardFlowModal
        visible={registrationModal !== null}
        data={registrationModal}
        primaryLabel={
          registrationModal?.phase === 'success'
            ? 'Kembali ke Dashboard'
            : registrationModal?.phase === 'error'
              ? 'Tutup'
              : undefined
        }
        secondaryLabel={
          registrationModal?.phase === 'error'
            ? 'Coba Lagi'
            : undefined
        }
        onPrimary={() => {
          const success =
            registrationModal?.phase === 'success';

          setRegistrationModal(null);

          if (success) {
            onBack();
          }
        }}
        onSecondary={() => {
          setRegistrationModal(null);
          void registerCard(registrationService);
        }}
      />

      <ScrollView
      style={s.container}
      contentContainerStyle={s.content}
    >
      <View style={s.header}>
        <TouchableOpacity onPress={onBack}>
          <Text style={s.back}>← Kembali</Text>
        </TouchableOpacity>

        <Text style={s.title}>Tap Card Saya</Text>
        <View style={s.headerSpacer} />
      </View>

      <Text style={s.heading}>Kartu pembayaran</Text>
      <Text style={s.description}>
        Hubungkan satu NFC tag ke akun XoPay untuk
        digunakan saat membayar.
      </Text>

      {busy ? (
        <ActivityIndicator
          size="large"
          color="#00B1D4"
        />
      ) : (
        ([
          {
            service: 'native' as const,
            title: 'Tap Card Native',
            description:
              'Pembayaran langsung menggunakan saldo XoPay.',
            card: cards.native,
          },
          {
            service: 'gpn-debit' as const,
            title: 'CryptoPay Debit Card',
            description:
              'Kartu yang terhubung dengan Crypto Pay Indorax.',
            card: cards.gpnDebit,
          },
        ]).map(({ service, title, description, card }) => (
          <View key={service} style={s.serviceSection}>
            <Text style={s.serviceTitle}>{title}</Text>
            <Text style={s.serviceDescription}>{description}</Text>
            {card ? (
              <View style={s.card}>
                <Text style={s.cardLabel}>Identifier kartu</Text>
                <Text style={s.cardNumber}>•••• {card.last4}</Text>
                <View style={s.statusRow}>
                  <Text style={s.cardLabel}>Status</Text>
                  <Text
                    style={[
                      s.status,
                      card.status === 'ACTIVE'
                        ? s.active
                        : s.inactive,
                    ]}
                  >
                    {card.status}
                  </Text>
                </View>
                <Text style={s.meta}>
                  Terdaftar:{' '}
                  {new Date(card.registeredAt).toLocaleString('id-ID')}
                </Text>
                <Text style={s.meta}>
                  Terakhir digunakan:{' '}
                  {card.lastUsedAt
                    ? new Date(card.lastUsedAt).toLocaleString('id-ID')
                    : 'Belum pernah'}
                </Text>
                {card.status === 'ACTIVE' ? (
                  <TouchableOpacity
                    style={s.dangerButton}
                    onPress={() => void deactivate(service)}
                    disabled={busy}
                  >
                    <Text style={s.dangerText}>
                      Nonaktifkan Kartu
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity
                    style={s.primaryButton}
                    onPress={() => void registerCard(service)}
                    disabled={busy}
                  >
                    <Text style={s.primaryText}>
                      Daftarkan Kartu Baru
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            ) : (
              <View style={s.emptyCard}>
                <Text style={s.emptyTitle}>
                  Belum ada kartu terdaftar
                </Text>
                <Text style={s.emptyText}>
                  Registrasi kartu dilakukan melalui aplikasi
                  XoPay Android dengan NFC aktif.
                </Text>
                <TouchableOpacity
                  style={s.primaryButton}
                  onPress={() => void registerCard(service)}
                  disabled={busy}
                >
                  <Text style={s.primaryText}>
                    Daftarkan Kartu
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        ))
      )}

      {Platform.OS === 'web' ? (
        <View style={s.notice}>
          <Text style={s.noticeTitle}>
            NFC tidak tersedia di XoPay Web
          </Text>
          <Text style={s.noticeText}>
            Gunakan aplikasi XoPay Android dan perangkat
            fisik yang mendukung NFC.
          </Text>
        </View>
      ) : null}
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
  back: {
    color: '#00B1D4',
    fontWeight: '700',
  },
  title: {
    color: '#111',
    fontSize: 18,
    fontWeight: '800',
  },
  headerSpacer: {
    width: 80,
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
  serviceSection: {
    marginBottom: 22,
  },
  serviceTitle: {
    color: '#111',
    fontSize: 18,
    fontWeight: '800',
  },
  serviceDescription: {
    color: '#666',
    lineHeight: 20,
    marginTop: 5,
    marginBottom: 12,
  },
  card: {
    padding: 20,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e5e5e5',
    borderRadius: 16,
  },
  emptyCard: {
    alignItems: 'center',
    padding: 28,
    backgroundColor: '#fff',
    borderWidth: 1,
    borderColor: '#e5e5e5',
    borderRadius: 16,
  },
  cardLabel: {
    color: '#777',
    fontSize: 13,
  },
  cardNumber: {
    color: '#111',
    fontSize: 28,
    fontWeight: '800',
    marginTop: 6,
    marginBottom: 20,
  },
  statusRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  status: {
    fontWeight: '800',
  },
  active: {
    color: '#00B1D4',
  },
  inactive: {
    color: '#999',
  },
  meta: {
    color: '#666',
    fontSize: 13,
    marginTop: 8,
  },
  emptyTitle: {
    color: '#111',
    fontSize: 20,
    fontWeight: '800',
  },
  emptyText: {
    color: '#666',
    lineHeight: 20,
    textAlign: 'center',
    marginTop: 8,
  },
  primaryButton: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    marginTop: 20,
    backgroundColor: '#00B1D4',
    borderRadius: 10,
  },
  primaryText: {
    color: '#fff',
    fontWeight: '700',
  },
  dangerButton: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    marginTop: 22,
    backgroundColor: '#d64545',
    borderRadius: 10,
  },
  dangerText: {
    color: '#fff',
    fontWeight: '700',
  },
  notice: {
    padding: 16,
    marginTop: 18,
    backgroundColor: '#fff7e6',
    borderWidth: 1,
    borderColor: '#e7aa3b',
    borderRadius: 10,
  },
  noticeTitle: {
    color: '#7a4b00',
    fontWeight: '800',
  },
  noticeText: {
    color: '#7a4b00',
    lineHeight: 19,
    marginTop: 5,
  },
});
