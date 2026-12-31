/**
 * DisasterMesh — Emergency SOS screen (Phase 3, milestone 3A).
 *
 * Sends a high-priority emergency_report to broadcast (all nearby devices).
 * Persisted locally with retry; acknowledged by recipients through the mesh.
 */

import React, { useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  StatusBar,
  Alert,
} from 'react-native';
import type { MessageEnvelope } from '../types';
import { transportBridge } from '../transport/bridge';
import { upsertMessage, recordSeen, enqueueOutgoing } from '../persistence';
import { generateMessageId } from '../utils/ids';

export const EmergencySOSScreen: React.FC = () => {
  const [sending, setSending] = useState(false);

  const sendSOS = async () => {
    setSending(true);
    try {
      const envelope: MessageEnvelope = {
        message_id: generateMessageId(),
        sender_id: 'local-device',
        destination_id: 'broadcast',
        message_type: 'emergency_report',
        timestamp: new Date().toISOString(),
        ttl: 8,
        hop_count: 0,
        payload: { type: 'sos', severity: 'high', people_affected: 1 },
        protocol_version: '1.0.0',
      };

      await upsertMessage({
        ...envelope,
        status: 'queued',
        direction: 'outgoing',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      await recordSeen(envelope.message_id, 'local-device');
      await enqueueOutgoing({
        message_id: envelope.message_id,
        next_attempt: new Date().toISOString(),
        attempts: 0,
        max_attempts: 5,
        backoff_sec: 5,
        status: 'pending',
      });

      // Broadcast over physical transport to all connected devices.
      await transportBridge.sendMessage({
        endpoint_id: 'broadcast',
        message: JSON.stringify(envelope),
      });

      Alert.alert('SOS sent', 'Your emergency report has been broadcast to nearby devices.');
    } catch (e) {
      Alert.alert('SOS failed', (e as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#c0392b" />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.cardSOS}>
          <Text style={styles.title}>Emergency SOS</Text>
          <Text style={styles.subtitle}>
            Broadcast a high-priority emergency report to all nearby devices. The
            message is stored locally and retried until acknowledged.
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.sosButton, sending && styles.sosButtonSending]}
          onPress={sendSOS}
          disabled={sending}
        >
          <Text style={styles.sosButtonText}>{sending ? 'Sending…' : 'SEND EMERGENCY SOS'}</Text>
        </TouchableOpacity>
        <View style={styles.note}>
          <Text style={styles.noteText}>
            Works without internet. Messages survive app restarts. Each recipient
            acknowledges receipt; you will be notified when delivery is confirmed.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#fdecea' },
  content: { padding: 24, justifyContent: 'center', flex: 1 },
  cardSOS: {
    alignItems: 'center',
    marginBottom: 28,
    padding: 24,
    backgroundColor: '#fff',
    borderRadius: 20,
    shadowColor: '#c0392b',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 6,
  },
  title: { fontSize: 26, fontWeight: '900', color: '#c0392b', marginBottom: 10, textAlign: 'center' },
  subtitle: { fontSize: 15, color: '#5d6d7e', textAlign: 'center', lineHeight: 22 },
  sosButton: {
    backgroundColor: '#c0392b',
    paddingVertical: 20,
    borderRadius: 16,
    alignItems: 'center',
    shadowColor: '#c0392b',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 5,
  },
  sosButtonSending: { opacity: 0.7 },
  sosButtonText: { color: '#fff', fontSize: 17, fontWeight: '900' },
  note: { marginTop: 20, padding: 16, backgroundColor: '#fff', borderRadius: 12 },
  noteText: { fontSize: 13, color: '#6b7b81', lineHeight: 20 },
});
