/**
 * DisasterMesh — Onboarding screen (Phase 3, milestone 3A).
 *
 * First-run experience: explains offline emergency messaging and requests
 * device identity / permissions. Professional emergency-response design.
 */

import React, { useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  StatusBar,
  Platform,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { RootNavigationProp } from '../navigation/RootNavigator';
import type { RootStackParamList } from '../navigation/RootNavigator';

type NavProp = RootNavigationProp<'Onboarding'>;

export const OnboardingScreen: React.FC<NavProp> = ({ navigation }) => {
  const [step, setStep] = useState(0);

  const steps = [
    {
      title: 'Offline emergency messaging',
      body: 'DisasterMesh works when internet infrastructure fails. Messages travel '
        + 'device-to-device over Bluetooth and Wi-Fi Direct — no cell service or Wi-Fi '
        + 'network required.',
    },
    {
      title: 'Store-and-forward mesh',
      body: 'Messages are stored locally and forwarded through nearby devices until '
        + 'they reach their destination. Multi-hop routing keeps communication alive '
        + 'across the mesh.',
    },
    {
      title: 'Delivery acknowledgements',
      body: 'Every message is acknowledged. A message is never considered delivered '
        + 'without a valid, persisted acknowledgement — even across restarts.',
    },
  ];

  const next = () => {
    if (step < steps.length - 1) {
      setStep(step + 1);
    } else {
      navigation.replace('Home');
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#0b3d4e" />
      <ScrollView style={styles.scrollView} contentContainerStyle={styles.content}>
        <View style={styles.card}>
          <Text style={styles.badge}>{step + 1} of {steps.length}</Text>
          <Text style={styles.title}>{steps[step].title}</Text>
          <Text style={styles.body}>{steps[step].body}</Text>
        </View>
        <View style={styles.footer}>
          {step < steps.length - 1 ? (
            <TouchableOpacity
              style={styles.button}
              onPress={next}
              disabled={step === steps.length - 1}
            >
              <Text style={styles.buttonText}>Next</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity style={styles.button} onPress={next}>
              <Text style={styles.buttonText}>Get Started</Text>
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f4f7f8' },
  scrollView: { flex: 1 },
  content: { flexGrow: 1, padding: 24, justifyContent: 'center' },
  card: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  badge: {
    fontSize: 13,
    fontWeight: '700',
    color: '#2a9d8f',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 12,
  },
  title: {
    fontSize: 26,
    fontWeight: '800',
    color: '#0b3d4e',
    textAlign: 'center',
    marginBottom: 16,
    lineHeight: 34,
  },
  body: {
    fontSize: 16,
    color: '#44545a',
    textAlign: 'center',
    lineHeight: 24,
  },
  footer: { flexDirection: 'row', justifyContent: 'center', marginTop: 20 },
  button: {
    backgroundColor: '#0b3d4e',
    paddingVertical: 16,
    paddingHorizontal: 40,
    borderRadius: 12,
    alignItems: 'center',
    minWidth: 160,
  },
  buttonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
});
