/**
 * DisasterMesh — Nearby Devices screen (Phase 3, milestone 3C).
 *
 * Discovers and connects to nearby devices using Google Nearby Connections
 * via the Kotlin native module. Lists connected devices and allows requesting
 * a connection. Real physical communication — no simulation.
 */

import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  StatusBar,
  Alert,
} from 'react-native';
import type { ConnectedDeviceNative } from '../transport/types';
import {
  startDiscovery,
  stopDiscovery,
  requestConnection,
  getConnectedDevices,
  onTransportEvent,
} from '../transport/bridge';

interface DiscoveredDevice {
  endpointId: string;
  deviceId: string;
  status: 'discovered' | 'connecting' | 'connected' | 'failed';
}

export const NearbyDevicesScreen: React.FC = () => {
  const [devices, setDevices] = useState<DiscoveredDevice[]>([]);
  const [connected, setConnected] = useState<ConnectedDeviceNative[]>([]);

  useEffect(() => {
    const sub = onTransportEvent((event) => {
      if (event.type === 'onEndpointFound') {
        const id = (event.payload as any)?.endpoint_id;
        const name = (event.payload as any)?.device_id || id;
        setDevices((prev) =>
          prev.find((d) => d.endpointId === id)
            ? prev
            : [...prev, { endpointId: id, deviceId: name, status: 'discovered' }]
        );
      } else if (event.type === 'onConnectionResult') {
        const id = (event.payload as any)?.endpoint_id;
        const status = (event.payload as any)?.status;
        setDevices((prev) =>
          prev.map((d) => (d.endpointId === id ? { ...d, status: status as any } : d))
        );
        if (status === 'connected') {
          refreshConnected();
        }
      } else if (event.type === 'onDisconnected') {
        const id = (event.payload as any)?.endpoint_id;
        setDevices((prev) =>
          prev.map((d) => (d.endpointId === id ? { ...d, status: 'discovered' as const } : d))
        );
        setConnected((prev) => prev.filter((c) => c.endpoint_id !== id));
      }
    });
    refreshConnected();
    return () => sub.remove();
  }, []);

  const refreshConnected = async () => {
    try {
      const list = await getConnectedDevices();
      setConnected(list);
    } catch (e) {
      console.warn('getConnectedDevices failed', e);
    }
  };

  const handleConnect = (endpointId: string) => {
    setDevices((prev) =>
      prev.map((d) => (d.endpointId === endpointId ? { ...d, status: 'connecting' } : d))
    );
    requestConnection(endpointId).catch((e) => {
      Alert.alert('Connection failed', (e as Error).message);
    });
  };

  useEffect(() => {
    startDiscovery({ strategy: 'P2P_CLUSTER', service_id: 'disastermesh-mesh-v1' }).catch(
      (e) => {
        Alert.alert('Discovery unavailable', (e as Error).message);
      }
    );
    return () => {
      stopDiscovery().catch(() => {});
    };
  }, []);

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#0b3d4e" />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.title}>Nearby Devices</Text>
          <Text style={styles.subtitle}>
            Discover and connect to nearby devices over Bluetooth/Wi-Fi. No internet required.
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Connected ({connected.length})</Text>
          {connected.length === 0 ? (
            <Text style={styles.empty}>No connected devices.</Text>
          ) : (
            connected.map((d) => (
              <View key={d.endpoint_id} style={styles.connectedItem}>
                <Text style={styles.connectedName}>{d.device_id}</Text>
                <Text style={styles.connectedId}>{d.endpoint_id}</Text>
              </View>
            ))
          )}
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Discovered</Text>
          {devices.length === 0 ? (
            <Text style={styles.empty}>No devices discovered yet. Make sure Bluetooth and Wi-Fi are enabled.</Text>
          ) : (
            devices.map((d) => (
              <TouchableOpacity
                key={d.endpointId}
                style={[styles.deviceRow, d.status === 'connected' && styles.deviceRowConnected]}
                onPress={() => handleConnect(d.endpointId)}
              >
                <View style={styles.deviceInfo}>
                  <Text style={styles.deviceName}>{d.deviceId}</Text>
                  <Text style={styles.deviceId}>{d.endpointId}</Text>
                </View>
                <View style={styles.deviceStatus}>
                  <View style={[styles.statusDot, d.status === 'connected' && styles.statusConnected]} />
                  <Text style={styles.statusText}>{d.status}</Text>
                </View>
              </TouchableOpacity>
            ))
          )}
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
  section: { marginBottom: 18 },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0b3d4e',
    marginBottom: 10,
    paddingLeft: 2,
  },
  empty: { fontSize: 14, color: '#8a979d', fontStyle: 'italic' },
  connectedItem: {
    backgroundColor: '#e8f5f5',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  connectedName: { fontSize: 15, fontWeight: '700', color: '#0b3d4e' },
  connectedId: { fontSize: 12, color: '#2a9d8f', marginTop: 2 },
  deviceRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  deviceRowConnected: { borderLeftWidth: 4, borderColor: '#2ecc71' },
  deviceInfo: { flex: 1 },
  deviceName: { fontSize: 15, fontWeight: '700', color: '#0b3d4e' },
  deviceId: { fontSize: 12, color: '#6b7b81', marginTop: 2 },
  deviceStatus: { alignItems: 'flex-end', minWidth: 90 },
  statusDot: { width: 8, height: 8, borderRadius: 4, marginBottom: 4 },
  statusConnected: { backgroundColor: '#2ecc71' },
  statusText: { fontSize: 12, fontWeight: '700', color: '#2ecc71' },
});
