import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

export interface GoogleSignInButtonProps {
  clientId: string;
  disabled: boolean;
  onCredential: (credential: string) => void;
  onError: (message: string) => void;
}

export default function GoogleSignInButton(
  _props: GoogleSignInButtonProps
) {
  return (
    <View style={s.notice}>
      <Text style={s.text}>
        Google onboarding saat ini tersedia melalui XoPay Web.
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  notice: {
    padding: 14,
    borderWidth: 1,
    borderColor: '#ddd',
    borderRadius: 10,
    backgroundColor: '#f7f7f7',
  },
  text: {
    color: '#666',
    textAlign: 'center',
    fontSize: 13,
  },
});
