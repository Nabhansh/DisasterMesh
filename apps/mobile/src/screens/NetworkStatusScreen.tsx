/**
 * DisasterMesh — Network Status screen (Phase 3, milestone 3C).
 *
 * Shows Bluetooth/Wi-Fi availability and connected-device count from the
 * native Nearby Connections module. Helps the operator confirm radios are on.
 */

import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  StatusBar,
  Alert,
} from 'react-native';
import {
  isBluetoothAvailable,
  isWifiAvailable,
  getConnectedDevices,
} from '../transport/bridge';

export const NetworkStatusScreen: React.FC = () => {
  const [bt, setBt] = useState<boolean | null>(null);
  const [wifi, setWifi] = useState<boolean | null>(null);
  const [connectedCount, setCount] = useState(0);

  useEffect(() => {
    let mounted = true;
    const check = async () => {
      try {
        setBt(await isBluetoothAvailable());
      } catch {
        setBt(null);
      }
      try {
        setWifi(await isWifiAvailable());
      } catch {
        setWifi(null);
      }
      try {
        const list = await getConnectedDevices();
        if (mounted) setCount(list.length);
      } catch {
        if (mounted) setCount(0);
      }
    };
    check();
    return () => {
      mounted = false;
    };
  }, []);

  const refresh = async () => {
    try { setBt(await isBluetoothAvailable()); } catch {}
    try { setWifi(await isWifiAvailable()); } catch {}
    try { const list = await getConnectedDevices(); setCount(list.length); } catch {}
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#0b3d4e" />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>Network Status</Text>
          <Text style={styles.subtitle}>
            Radio and connection state for offline mesh networking.
          </Text>
        </View>

        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.label}>Bluetooth</Text>
            <View style={styles.pillRow}>
              <StatusPill value={bt} />
            </View>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Wi-Fi</Text>
            <View style={styles.pillRow}>
              <StatusPill value={wifi} />
            </View>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>Connected devices</Text>
            <Text style={styles.value}>{connectedCount}</Text>
          </View>
        </View>

        <TouchableOpacity style={styles.refresh} onPress={refresh}>
          <Text style={styles.refreshText}>Refresh</Text>
        </TouchableOpacity>

        <View style={styles.hint}>
          <Text style={styles.hintText}>
            Note: Bluetooth and Wi-Fi radios may need to be enabled manually in
            Android settings before advertising/discovery works.
          </Text>
        </View>
      </ScrollView>
    </View>
  );
};

const StatusPill: React.FC<{ value: boolean | null }> = ({ value }) => {
  const color = value === true ? '#2ecc71' : value === false ? '#c0392b' : '#bdc3c7';
  const label = value === true ? 'Enabled' : value === false ? 'Disabled' : 'Unknown';
  return (
    <View style={[styles.pill, { backgroundColor: color }]}>
      <Text style={styles.pillText}>{label}</Text>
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
    padding: 18,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 6,
    elevation: 2,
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
  pillRow: { flexDirection: 'row' },
  pill: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 12,
    minWidth: 70,
    alignItems: 'center',
  },
  pillText: { color: '#fff', fontSize: 12, fontWeight: '800', textAlign: 'center' },
  refresh: {
    marginTop: 16,
    backgroundColor: '#0b3d4e',
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  refreshText: { color: '#fff', fontWeight: '800' },
  hint: { marginTop: 20, padding: 14, backgroundColor: '#fff8e6', borderRadius: 10, borderLeftWidth: 4, borderLeftColor: '#f1c40f' },
  hintText: { fontSize: 13, color: '#856404', lineHeight: 20 },
});
