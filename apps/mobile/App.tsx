/**
 * DisasterMesh mobile app root (Phase 3, milestone 3A).
 *
 * Initializes device-local persistence and the mesh routing engine, then
 * renders the root navigator. The backend is optional for local offline
 * communication.
 */

import React, { useEffect, useState } from 'react';
import { StatusBar } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaView } from 'react-native-safe-area-context';

import { initDb } from './src/persistence';
import { MeshEngine } from './src/routing/meshEngine';
import type { MessageEnvelope } from './src/types';
import { transportBridge } from './src/transport/bridge';
import { RootNavigator } from './src/navigation/RootNavigator';

const Stack = createNativeStackNavigator();

export default function App() {
  const [initialized, setInitialized] = useState(false);
  const [engine, setEngine] = useState<MeshEngine | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await initDb();
        const deviceId = await resolveDeviceId();
        const eng = new MeshEngine({
          device_id: deviceId,
          ttl_default: 8,
          send: (envelope: MessageEnvelope) => {
            // Hand off to the native transport (Nearby Connections).
            transportBridge
              .sendMessage({
                endpoint_id: '', // resolved per-destination in the transport layer
                message: JSON.stringify(envelope),
              })
              .catch((e) => console.warn('[mesh] send failed', e));
          },
        });
        if (mounted) {
          setEngine(eng);
          setInitialized(true);
        }
      } catch (e) {
        console.error('[disastermesh] init failed', e);
        if (mounted) setInitialized(true); // still render so UI shows state
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  if (!initialized) {
    return null;
  }

  return (
    <>
      <StatusBar barStyle="light-content" backgroundColor="#0b3d4e" translucent={false} />
      <SafeAreaView style={{ flex: 1 }}>
        <NavigationContainer>
          <Stack.Navigator
            screenOptions={{
              headerStyle: { backgroundColor: '#0b3d4e' },
              headerTintColor: '#fff',
              headerTitleStyle: { color: '#fff' },
            }}
          >
            <RootNavigator engine={engine!} />
          </Stack.Navigator>
        </NavigationContainer>
      </SafeAreaView>
    </>
  );
}

async function resolveDeviceId(): Promise<string> {
  // In a real build this would read persisted device identity from SQLite.
  return `dm-${globalThis.crypto?.randomUUID?.() ?? Date.now()}`;
}
