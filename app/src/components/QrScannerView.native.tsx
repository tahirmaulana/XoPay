import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  CameraView,
  useCameraPermissions,
} from 'expo-camera';

interface QrScannerViewProps {
  enabled: boolean;
  onDetected: (data: string) => void;
}

export default function QrScannerView({
  enabled,
  onDetected,
}: QrScannerViewProps) {
  const [permission, requestPermission] =
    useCameraPermissions();

  if (!permission) {
    return (
      <View style={s.center}>
        <ActivityIndicator
          size="large"
          color="#00B1D4"
        />
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={s.center}>
        <Text style={s.permissionText}>
          Izin kamera diperlukan untuk memindai QR.
        </Text>

        <TouchableOpacity
          style={s.permissionButton}
          onPress={requestPermission}
        >
          <Text style={s.permissionButtonText}>
            Izinkan Kamera
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <CameraView
      style={StyleSheet.absoluteFill}
      facing="back"
      barcodeScannerSettings={{
        barcodeTypes: ['qr'],
      }}
      onBarcodeScanned={
        enabled
          ? ({ data }) => onDetected(data)
          : undefined
      }
    />
  );
}

const s = StyleSheet.create({
  center: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#fff',
  },
  permissionText: {
    color: '#333',
    textAlign: 'center',
    marginBottom: 16,
  },
  permissionButton: {
    minHeight: 50,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
    backgroundColor: '#00B1D4',
    borderRadius: 10,
  },
  permissionButtonText: {
    color: '#fff',
    fontWeight: '700',
  },
});
