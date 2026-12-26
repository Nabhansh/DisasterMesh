/**
 * DisasterMesh root navigation (Phase 3, milestone 3A).
 *
 * Screens:
 *  - Onboarding
 *  - Home
 *  - Messaging
 *  - EmergencySOS
 *  - NearbyDevices
 *  - NetworkStatus
 *  - Settings
 */

import React from 'react';
import { StackScreenProps } from '@react-navigation/native-stack';
import { MeshEngine } from '../routing/meshEngine';
import type { MessageEnvelope } from '../types';

import { OnboardingScreen } from '../screens/OnboardingScreen';
import { HomeScreen } from '../screens/HomeScreen';
import { MessagingScreen } from '../screens/MessagingScreen';
import { EmergencySOSScreen } from '../screens/EmergencySOSScreen';
import { NearbyDevicesScreen } from '../screens/NearbyDevicesScreen';
import { NetworkStatusScreen } from '../screens/NetworkStatusScreen';
import { SettingsScreen } from '../screens/SettingsScreen';

export type RootStackParamList = {
  Onboarding: undefined;
  Home: undefined;
  Messaging: { destinationId: string; destinationName?: string };
  EmergencySOS: undefined;
  NearbyDevices: undefined;
  NetworkStatus: undefined;
  Settings: undefined;
};

export type RootNavigationProp<T extends keyof RootStackParamList> =
  StackScreenProps<RootStackParamList, T>;

export interface RootNavigatorProps {
  engine: MeshEngine;
}

export const RootNavigator = ({ engine }: RootNavigatorProps) => {
  return (
    <>
      <Stack.Screen name="Onboarding" component={OnboardingScreen} options={{ title: 'Welcome' }} />
      <Stack.Screen name="Home" component={HomeScreen} options={{ title: 'Home' }} />
      <Stack.Screen
        name="Messaging"
        component={MessagingScreen}
        options={({ route }) => ({ title: route.params?.destinationName || 'Message' })}
      />
      <Stack.Screen name="EmergencySOS" component={EmergencySOSScreen} options={{ title: 'Emergency SOS' }} />
      <Stack.Screen name="NearbyDevices" component={NearbyDevicesScreen} options={{ title: 'Nearby Devices' }} />
      <Stack.Screen name="NetworkStatus" component={NetworkStatusScreen} options={{ title: 'Network Status' }} />
      <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: 'Settings' }} />
    </>
  );
};
