/**
 * DisasterMesh — Network Status screen (Phase 3, milestone 3C).
 *
 * Shows connected-device count from the native Nearby Connections module.
 * Helps the operator confirm mesh connectivity.
 */

import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  StatusBar,
  TouchableOpacity,
} from 'react-native';
import { getConnectedDevices } from '../transport/bridge';

export const NetworkStatusScreen: React.FC = () => {
  const [connectedCount, setCount] = useState(0);

  useEffect(() => {
    let mounted = true;
    const check = async () => {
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
    try {
      const list = await getConnectedDevices();
      setCount(list.length);
    } catch {}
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
