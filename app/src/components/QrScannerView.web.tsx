import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import {
  BrowserQRCodeReader,
  type IScannerControls,
} from '@zxing/browser';

interface QrScannerViewProps {
  enabled: boolean;
  onDetected: (data: string) => void;
}

export default function QrScannerView({
  enabled,
  onDetected,
}: QrScannerViewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const controlsRef = useRef<IScannerControls | null>(null);
  const detectedRef = useRef(false);
  const onDetectedRef = useRef(onDetected);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    onDetectedRef.current = onDetected;
  }, [onDetected]);

  useEffect(() => {
    detectedRef.current = false;

    if (!enabled) {
      controlsRef.current?.stop();
      controlsRef.current = null;
      return;
    }

    let disposed = false;
    const reader = new BrowserQRCodeReader();

    const start = async () => {
      const video = videoRef.current;

      if (!video) {
        return;
      }

      try {
        const controls = await reader.decodeFromConstraints(
          {
            audio: false,
            video: {
              facingMode: {
                ideal: 'environment',
              },
              width: {
                ideal: 1280,
              },
              height: {
                ideal: 720,
              },
            },
          },
          video,
          (result) => {
            if (
              disposed ||
              detectedRef.current ||
              !result
            ) {
              return;
            }

            const value = result.getText().trim();

            if (!value) {
              return;
            }

            detectedRef.current = true;
            controlsRef.current?.stop();
            controlsRef.current = null;
            onDetectedRef.current(value);
          }
        );

        if (disposed) {
          controls.stop();
          return;
        }

        controlsRef.current = controls;
        setError(null);
      } catch (cameraError) {
        if (disposed) {
          return;
        }

        console.error(
          'ZXing camera initialization failed:',
          cameraError
        );

        setError(
          'Kamera tidak dapat digunakan. Periksa izin kamera browser.'
        );
      }
    };

    void start();

    return () => {
      disposed = true;
      controlsRef.current?.stop();
      controlsRef.current = null;

      const stream = videoRef.current?.srcObject;

      if (stream instanceof MediaStream) {
        stream.getTracks().forEach((track) => track.stop());
      }

      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
    };
  }, [enabled]);

  return (
    <View style={s.container}>
      {React.createElement('video', {
        ref: videoRef,
        autoPlay: true,
        muted: true,
        playsInline: true,
        style: {
          width: '100%',
          height: '100%',
          objectFit: 'cover',
        },
      })}

      {error ? (
        <View style={s.errorOverlay}>
          <Text style={s.errorText}>{error}</Text>
        </View>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000',
    overflow: 'hidden',
  },
  errorOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: '#fff',
  },
  errorText: {
    color: '#333',
    textAlign: 'center',
    lineHeight: 20,
  },
});
