/**
 * DisasterMesh mobile app root (Phase 3, milestone 3A).
 *
 * Initializes device-local persistence and the mesh routing engine, then
 * renders the root navigator. The backend is optional for local offline
 * communication.
 */

import { useEffect, useState } from 'react';
import { StatusBar } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { initDb } from './src/persistence';
import { MeshEngine } from './src/routing/meshEngine';
import type { MessageEnvelope } from './src/types';
import { transportBridge } from './src/transport/bridge';
import { parseIncomingEnvelope, isFileTransferEnvelope } from './src/messaging/helpers';
import {
  upsertMessage,
  recordSeen,
  isSeen,
  enqueueIncoming,
  getLocalDeviceId,
} from './src/persistence';
import { RootNavigator } from './src/navigation/RootNavigator';

export default function App() {
  const [initialized, setInitialized] = useState(false);
  const [engine, setEngine] = useState<MeshEngine | null>(null);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        await initDb();
        const deviceId = await getLocalDeviceId();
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

  // Debug-only local receiver pipeline test. Never runs in release builds.
  useEffect(() => {
    if (!initialized) return;
    if (!__DEV__) return;
    const runner = require('./src/debug/receiverDeviceTest');
    runner.maybeRunReceiverDeviceTest().catch((e: unknown) => {
      console.warn('[DM_RECEIVER_TEST] runner failed', e);
    });
  }, [initialized]);

  // Persist incoming messages even when the Messaging screen is not open.
  useEffect(() => {
    if (!initialized) return;
    const sub = transportBridge.onTransportEvent(async (event) => {
      if (event.type !== 'onMessageReceived') return;
      const payload = event.payload as any;
      const endpointId = payload?.endpoint_id;
      if (typeof endpointId !== 'string' || endpointId.length === 0) return;
      const raw = payload?.message;
      const envelope = parseIncomingEnvelope(typeof raw === 'string' ? raw : '');
      if (!envelope) return;
      // File protocol envelopes (manifest, FILE_READY, FILE_RECEIVED_VERIFIED)
      // are handled by MessagingScreen and must not be persisted as chat
      // messages here.
      if (isFileTransferEnvelope(envelope)) return;
      try {
        await initDb();
        const seen = await isSeen(envelope.message_id);
        if (seen) return;
        const now = new Date().toISOString();
        await upsertMessage({
          ...envelope,
          destination_id: endpointId,
          status: 'delivered',
          direction: 'incoming',
          created_at: now,
          updated_at: now,
        });
        await recordSeen(envelope.message_id, endpointId);
        await enqueueIncoming({
          message_id: envelope.message_id,
          status: 'processed',
          processed_at: now,
          created_at: now,
          updated_at: now,
        });
      } catch (e) {
        console.warn('[disastermesh] failed to persist incoming message', e);
      }
    });
    return () => sub.remove();
  }, [initialized]);

  if (!initialized) {
    return null;
  }

  return (
    <>
      <StatusBar barStyle="light-content" backgroundColor="#0b3d4e" translucent={false} />
      <SafeAreaView style={{ flex: 1 }}>
        <NavigationContainer>
          <RootNavigator engine={engine!} />
        </NavigationContainer>
      </SafeAreaView>
    </>
  );
}
