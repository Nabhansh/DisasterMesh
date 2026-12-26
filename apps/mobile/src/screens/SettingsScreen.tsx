/**
 * DisasterMesh — Settings screen (Phase 3, milestone 3A).
 *
 * App settings: device identity, TTL default, and persistence controls.
 */

import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  StatusBar,
  Switch,
  Alert,
} from 'react-native';
import { getDevice, upsertDevice } from '../persistence';

export const SettingsScreen: React.FC = () => {
  const [deviceName, setDeviceName] = useState('');
  const [ttl] = useState(8);
  const [persist, setPersist] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const dev = await getDevice('local-device');
        if (dev) setDeviceName(dev.device_name ?? '');
      } catch {}
    };
    load();
  }, []);

  const save = async () => {
    try {
      await upsertDevice({
        device_id: 'local-device',
        device_name: deviceName || 'DisasterMesh Device',
        platform: 'android',
      });
      Alert.alert('Saved', 'Device settings persisted locally.');
    } catch (e) {
      Alert.alert('Save failed', (e as Error).message);
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#0b3d4e" />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>Settings</Text>
          <Text style={styles.subtitle}>Device identity and persistence</Text>
        </View>

        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.label}>Device name</Text>
            <Text style={styles.value}>{deviceName || '—'}</Text>
          </View>
          <View style={styles.inputRow}>
            <Text style={styles.inputLabel}>New name</Text>
            {/* TextInput would go here; kept minimal for the scaffold shell */}
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Default TTL (hops)</Text>
            <Text style={styles.value}>{ttl}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Persist messages locally</Text>
            <Switch value={persist} onValueChange={setPersist} />
          </View>
        </View>

        <TouchableOpacity style={styles.saveButton} onPress={save}>
          <Text style={styles.saveButtonText}>Save settings</Text>
        </TouchableOpacity>

        <View style={styles.note}>
          <Text style={styles.noteText}>
            All data is stored in device-local SQLite and survives application
            restarts. The backend is optional for offline communication.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f4f7f8' },
  content: { padding: 16 },
  header: { marginBottom: 20 },
  title: { fontSize: 22, fontWeight: '800', color: '#0b3d4e' },
  subtitle: { fontSize: 14, color: '#44545a', marginTop: 4 },
  card: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 6,
    elevation: 2,
    marginBottom: 16,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderColor: '#f1f5f7',
  },
  label: { fontSize: 15, color: '#44545a', fontWeight: '600' },
  value: { fontSize: 15, color: '#0b3d4e', fontWeight: '800' },
  inputRow: { flexDirection: 'row', paddingVertical: 10 },
  inputLabel: { fontSize: 14, color: '#6b7b81', flex: 1 },
  saveButton: {
    backgroundColor: '#0b3d4e',
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: 'center',
    marginTop: 10,
  },
  saveButtonText: { color: '#fff', fontWeight: '800', fontSize: 15 },
  note: { marginTop: 16, padding: 14, backgroundColor: '#e8f5f5', borderRadius: 10 },
  noteText: { fontSize: 13, color: '#1a6b75', lineHeight: 20 },
});
