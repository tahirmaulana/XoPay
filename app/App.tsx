import React, { useEffect, useState } from 'react';
import { View, ActivityIndicator, StyleSheet } from 'react-native';
import { api, getToken, clearToken } from './src/api';
import LoginScreen from './src/screens/LoginScreen';
import HomeScreen from './src/screens/HomeScreen';
import MyQrScreen from './src/screens/MyQrScreen';
import ScanScreen from './src/screens/ScanScreen';
import PaymentRequestScreen from './src/screens/PaymentRequestScreen';
import GoogleOnboardingScreen from './src/screens/GoogleOnboardingScreen';
import TapCardScreen from './src/screens/TapCardScreen';

type Screen =
  | 'home'
  | 'myqr'
  | 'scan'
  | 'request'
  | 'tap-card';
type Wallet = {
  id: string;
  username: string;
  name: string;
  displayName: string;
  balance: number;
  currency: 'IDR';
};

export default function App() {
  const [loading, setLoading] = useState(true);
  const [wallet, setWallet] = useState<Wallet | null>(null);
  const [screen, setScreen] = useState<Screen>('home');
  const [googleOnboarding, setGoogleOnboarding] = useState<{
    onboardingToken: string;
    suggestedDisplayName: string;
  } | null>(null);

  useEffect(() => {
    (async () => {
      const t = await getToken();
      if (t) {
        try {
          const r = await api.me();
          setWallet(r.wallet);
        } catch {
          await clearToken();
        }
      }
      setLoading(false);
    })();
  }, []);

  const handleLogin = (w: Wallet) => {
    setWallet(w);
    setScreen('home');
  };

  const handleLogout = async () => {
    await clearToken();
    setWallet(null);
    setScreen('home');
  };

  if (loading) {
    return (
      <View style={s.center}>
        <ActivityIndicator size="large" color="#00B1D4" />
      </View>
    );
  }

  if (!wallet && googleOnboarding) {
    return (
      <GoogleOnboardingScreen
        onboardingToken={
          googleOnboarding.onboardingToken
        }
        suggestedDisplayName={
          googleOnboarding.suggestedDisplayName
        }
        onComplete={(createdWallet) => {
          setGoogleOnboarding(null);
          handleLogin(createdWallet);
        }}
        onCancel={() => setGoogleOnboarding(null)}
      />
    );
  }

  if (!wallet) {
    return (
      <LoginScreen
        onLogin={handleLogin}
        onGoogleOnboarding={setGoogleOnboarding}
      />
    );
  }

  if (screen === 'myqr') {
    return <MyQrScreen wallet={wallet} onBack={() => setScreen('home')} />;
  }
  if (screen === 'scan') {
    return (
      <ScanScreen
        wallet={wallet}
        onBack={() => setScreen('home')}
        onDone={() => setScreen('home')}
      />
    );
  }
  if (screen === 'request') {
    return (
      <PaymentRequestScreen
        wallet={wallet}
        onBack={() => setScreen('home')}
      />
    );
  }
  if (screen === 'tap-card') {
    return (
      <TapCardScreen
        onBack={() => setScreen('home')}
      />
    );
  }
  return (
    <HomeScreen
      wallet={wallet}
      onMyQr={() => setScreen('myqr')}
      onScan={() => setScreen('scan')}
      onRequestPayment={() => setScreen('request')}
      onTapCard={() => setScreen('tap-card')}
      onLogout={handleLogout}
    />
  );
}

const s = StyleSheet.create({
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: '#fff' },
});
