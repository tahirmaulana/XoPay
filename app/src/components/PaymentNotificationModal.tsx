import React from 'react';
import {
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

export type PaymentNotificationVariant =
  | 'success'
  | 'error'
  | 'incoming';

export interface PaymentNotificationData {
  variant: PaymentNotificationVariant;
  title: string;
  message: string;
  amount?: string;
  counterparty?: string;
  counterpartyUsername?: string;
}

export default function PaymentNotificationModal({
  visible,
  notification,
  buttonLabel,
  onClose,
}: {
  visible: boolean;
  notification: PaymentNotificationData | null;
  buttonLabel: string;
  onClose: () => void;
}) {
  if (!notification) {
    return null;
  }

  const isError = notification.variant === 'error';
  const symbol = isError
    ? '!'
    : notification.variant === 'incoming'
      ? '↓'
      : '✓';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={s.backdrop}>
        <View style={s.card}>
          <View
            style={[
              s.symbol,
              isError ? s.errorSymbol : s.successSymbol,
            ]}
          >
            <Text style={s.symbolText}>{symbol}</Text>
          </View>

          <Text style={s.title}>{notification.title}</Text>
          <Text style={s.message}>{notification.message}</Text>

          {notification.amount ? (
            <Text
              style={[
                s.amount,
                isError ? s.errorAmount : s.successAmount,
              ]}
            >
              {notification.amount}
            </Text>
          ) : null}

          {notification.counterparty ? (
            <View style={s.counterpartyBox}>
              <Text style={s.counterpartyLabel}>
                {notification.variant === 'incoming'
                  ? 'Dari'
                  : 'Kepada'}
              </Text>

              <Text style={s.counterpartyName}>
                {notification.counterparty}
              </Text>

              {notification.counterpartyUsername ? (
                <Text style={s.counterpartyUsername}>
                  @{notification.counterpartyUsername}
                </Text>
              ) : null}
            </View>
          ) : null}

          <TouchableOpacity
            style={[
              s.button,
              isError ? s.errorButton : s.successButton,
            ]}
            onPress={onClose}
            activeOpacity={0.85}
          >
            <Text style={s.buttonText}>{buttonLabel}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const s = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
  },
  card: {
    width: '100%',
    maxWidth: 420,
    padding: 24,
    backgroundColor: '#fff',
    borderRadius: 18,
    alignItems: 'center',
  },
  symbol: {
    width: 58,
    height: 58,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 29,
    marginBottom: 18,
  },
  successSymbol: {
    backgroundColor: '#00B1D4',
  },
  errorSymbol: {
    backgroundColor: '#d64545',
  },
  symbolText: {
    color: '#fff',
    fontSize: 28,
    fontWeight: '800',
  },
  title: {
    color: '#111',
    fontSize: 22,
    fontWeight: '800',
    textAlign: 'center',
  },
  message: {
    color: '#666',
    fontSize: 14,
    lineHeight: 20,
    textAlign: 'center',
    marginTop: 8,
  },
  amount: {
    fontSize: 30,
    fontWeight: '800',
    marginTop: 20,
  },
  successAmount: {
    color: '#00B1D4',
  },
  errorAmount: {
    color: '#d64545',
  },
  counterpartyBox: {
    width: '100%',
    alignItems: 'center',
    padding: 14,
    marginTop: 18,
    backgroundColor: '#f5f7f9',
    borderRadius: 10,
  },
  counterpartyLabel: {
    color: '#777',
    fontSize: 12,
  },
  counterpartyName: {
    color: '#222',
    fontSize: 16,
    fontWeight: '700',
    marginTop: 3,
  },
  counterpartyUsername: {
    color: '#777',
    fontSize: 13,
    marginTop: 2,
  },
  button: {
    width: '100%',
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    marginTop: 22,
    borderRadius: 10,
  },
  successButton: {
    backgroundColor: '#00B1D4',
  },
  errorButton: {
    backgroundColor: '#d64545',
  },
  buttonText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
});
