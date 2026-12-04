import React from 'react';
import {
  ActivityIndicator,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';

export type TapCardModalPhase =
  | 'loading'
  | 'success'
  | 'error';

export interface TapCardModalData {
  phase: TapCardModalPhase;
  title: string;
  message?: string;
  details?: Array<{
    label: string;
    value: string;
  }>;
}

export default function TapCardFlowModal({
  visible,
  data,
  primaryLabel,
  secondaryLabel,
  onPrimary,
  onSecondary,
}: {
  visible: boolean;
  data: TapCardModalData | null;
  primaryLabel?: string;
  secondaryLabel?: string;
  onPrimary?: () => void;
  onSecondary?: () => void;
}) {
  if (!data) {
    return null;
  }

  const isLoading = data.phase === 'loading';
  const isSuccess = data.phase === 'success';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (!isLoading) {
          onSecondary?.();
        }
      }}
    >
      <View style={s.backdrop}>
        <View style={s.card}>
          {isLoading ? (
            <View style={s.loadingSymbol}>
              <ActivityIndicator
                size="large"
                color="#00B1D4"
              />
            </View>
          ) : (
            <View
              style={[
                s.symbol,
                isSuccess
                  ? s.successSymbol
                  : s.errorSymbol,
              ]}
            >
              <Text style={s.symbolText}>
                {isSuccess ? '✓' : '!'}
              </Text>
            </View>
          )}

          <Text style={s.title}>{data.title}</Text>

          {data.message ? (
            <Text style={s.message}>
              {data.message}
            </Text>
          ) : null}

          {data.details?.length ? (
            <View style={s.details}>
              {data.details.map((detail) => (
                <View
                  key={detail.label}
                  style={s.detailRow}
                >
                  <Text style={s.detailLabel}>
                    {detail.label}
                  </Text>
                  <Text style={s.detailValue}>
                    {detail.value}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}

          {!isLoading && primaryLabel && onPrimary ? (
            <TouchableOpacity
              style={[
                s.primaryButton,
                isSuccess
                  ? s.successButton
                  : s.errorButton,
              ]}
              onPress={onPrimary}
              activeOpacity={0.85}
            >
              <Text style={s.primaryText}>
                {primaryLabel}
              </Text>
            </TouchableOpacity>
          ) : null}

          {!isLoading &&
          secondaryLabel &&
          onSecondary ? (
            <TouchableOpacity
              style={s.secondaryButton}
              onPress={onSecondary}
              activeOpacity={0.85}
            >
              <Text style={s.secondaryText}>
                {secondaryLabel}
              </Text>
            </TouchableOpacity>
          ) : null}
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
    backgroundColor: 'rgba(0, 0, 0, 0.58)',
  },
  card: {
    width: '100%',
    maxWidth: 420,
    alignItems: 'center',
    padding: 24,
    backgroundColor: '#fff',
    borderRadius: 18,
  },
  loadingSymbol: {
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 18,
  },
  symbol: {
    width: 64,
    height: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 32,
    marginBottom: 18,
  },
  successSymbol: {
    backgroundColor: '#22A447',
  },
  errorSymbol: {
    backgroundColor: '#D64545',
  },
  symbolText: {
    color: '#fff',
    fontSize: 30,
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
    lineHeight: 21,
    textAlign: 'center',
    marginTop: 10,
  },
  details: {
    width: '100%',
    padding: 14,
    marginTop: 18,
    backgroundColor: '#F5F7F9',
    borderRadius: 10,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 5,
  },
  detailLabel: {
    color: '#777',
    fontSize: 13,
  },
  detailValue: {
    flexShrink: 1,
    color: '#222',
    fontSize: 13,
    fontWeight: '700',
    textAlign: 'right',
  },
  primaryButton: {
    width: '100%',
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    marginTop: 22,
    borderRadius: 10,
  },
  successButton: {
    backgroundColor: '#22A447',
  },
  errorButton: {
    backgroundColor: '#D64545',
  },
  primaryText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
  secondaryButton: {
    minHeight: 46,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 18,
    marginTop: 8,
  },
  secondaryText: {
    color: '#666',
    fontSize: 14,
    fontWeight: '700',
  },
});
