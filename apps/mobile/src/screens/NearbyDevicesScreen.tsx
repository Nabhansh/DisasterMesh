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
import type { RootNavigationProp } from '../navigation/RootNavigator';
import {
  setActiveDestination,
  clearActiveDestination,
  getActiveDestination,
  selectConnectedDevice,
  buildMessagingParams,
} from '../transport/destination';
import {
  startAdvertising,
  stopAdvertising,
  startDiscovery,
  stopDiscovery,
  requestConnection,
  getConnectedDevices,
  onTransportEvent,
} from '../transport/bridge';
import { requestNearbyPermissions, SERVICE_ID } from '../transport/permissions';

interface DiscoveredDevice {
  endpointId: string;
  deviceId: string;
  status: 'discovered' | 'connecting' | 'connected' | 'failed';
}

export const NearbyDevicesScreen: React.FC<RootNavigationProp<'NearbyDevices'>> = ({ navigation }) => {
  const [devices, setDevices] = useState<DiscoveredDevice[]>([]);
  const [connected, setConnected] = useState<ConnectedDeviceNative[]>([]);
  const [advertising, setAdvertising] = useState(false);
  const [discovering, setDiscovering] = useState(false);

  useEffect(() => {
    console.log('[NearbyDevices] registering MeshTransportEvent listener');
    const sub = onTransportEvent((event) => {
      console.log('[NearbyDevices] event:', event.type, JSON.stringify(event.payload));
      if (event.type === 'onEndpointFound') {
        const id = (event.payload as any)?.endpoint_id;
        const name = (event.payload as any)?.device_id || id;
        if (typeof id !== 'string' || id.length === 0) {
          console.warn('[NearbyDevices] onEndpointFound with invalid endpoint_id:', JSON.stringify(event));
          return;
        }
        setDevices((prev) => {
          if (prev.find((d) => d.endpointId === id)) return prev;
          console.log('[NearbyDevices] adding discovered device:', id, name);
          return [...prev, { endpointId: id, deviceId: name, status: 'discovered' }];
        });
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
        if (getActiveDestination()?.endpointId === id) {
          clearActiveDestination();
        }
      }
    });
    refreshConnected();
    return () => {
      sub.remove();
      stopAdvertising().catch(() => {});
      stopDiscovery().catch(() => {});
    };
  }, []);

  const refreshConnected = async () => {
    try {
      const list = await getConnectedDevices();
      setConnected(list);
    } catch (e) {
      console.warn('getConnectedDevices failed', e);
    }
  };

  const handleSelectForMessaging = (device: ConnectedDeviceNative) => {
    const destination = selectConnectedDevice(device);
    if (!destination) {
      Alert.alert('Cannot select device', 'This device has no endpoint ID.');
      return;
    }
    setActiveDestination(destination);
    navigation.navigate('Messaging', buildMessagingParams(destination));
  };

  const handleConnect = (endpointId: string) => {
    setDevices((prev) =>
      prev.map((d) => (d.endpointId === endpointId ? { ...d, status: 'connecting' } : d))
    );
    requestConnection(endpointId).catch((e) => {
      Alert.alert('Connection failed', (e as Error).message);
    });
  };

  const handleStartAdvertising = async () => {
    const granted = await requestNearbyPermissions();
    if (!granted) {
      Alert.alert('Permissions required', 'Nearby permissions were not granted.');
      return;
    }
    try {
      await startAdvertising({ strategy: 'P2P_CLUSTER', service_id: SERVICE_ID });
      setAdvertising(true);
    } catch (e) {
      Alert.alert('Advertising failed', (e as Error).message);
    }
  };

  const handleStopAdvertising = async () => {
    try {
      await stopAdvertising();
    } catch (e) {
      Alert.alert('Stop advertising failed', (e as Error).message);
    }
    setAdvertising(false);
  };

  const handleStartDiscovery = async () => {
    const granted = await requestNearbyPermissions();
    if (!granted) {
      Alert.alert('Permissions required', 'Nearby permissions were not granted.');
      return;
    }
    try {
      await startDiscovery({ strategy: 'P2P_CLUSTER', service_id: SERVICE_ID });
      setDiscovering(true);
    } catch (e) {
      Alert.alert('Discovery failed', (e as Error).message);
    }
  };

  const handleStopDiscovery = async () => {
    try {
      await stopDiscovery();
    } catch (e) {
      Alert.alert('Stop discovery failed', (e as Error).message);
    }
    setDiscovering(false);
  };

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
          <Text style={styles.sectionTitle}>Transport Controls</Text>
          <View style={styles.controlsRow}>
            <TouchableOpacity
              style={[styles.controlButton, advertising && styles.controlActive]}
              onPress={advertising ? handleStopAdvertising : handleStartAdvertising}
            >
              <Text style={styles.controlText}>
                {advertising ? 'Stop Advertising' : 'Start Advertising'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.controlButton, discovering && styles.controlActive]}
              onPress={discovering ? handleStopDiscovery : handleStartDiscovery}
            >
              <Text style={styles.controlText}>
                {discovering ? 'Stop Discovery' : 'Start Discovery'}
              </Text>
            </TouchableOpacity>
          </View>
          <Text style={styles.controlStatus}>
            Advertising: {advertising ? 'on' : 'off'} · Discovering: {discovering ? 'on' : 'off'}
          </Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Connected ({connected.length})</Text>
          {connected.length === 0 ? (
            <Text style={styles.empty}>No connected devices.</Text>
          ) : (
            connected.map((d) => (
              <View key={d.endpoint_id} style={styles.connectedItem}>
                <View style={styles.connectedInfo}>
                  <Text style={styles.connectedName}>{d.device_id}</Text>
                  <Text style={styles.connectedId}>{d.endpoint_id}</Text>
                </View>
                <TouchableOpacity
                  style={styles.selectButton}
                  onPress={() => handleSelectForMessaging(d)}
                >
                  <Text style={styles.selectButtonText}>Select for Messaging</Text>
                </TouchableOpacity>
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
  controlsRow: { flexDirection: 'row', gap: 8, marginBottom: 8 },
  controlButton: {
    flex: 1,
    backgroundColor: '#2a9d8f',
    borderRadius: 10,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
  },
  controlActive: { backgroundColor: '#c0392b' },
  controlText: { color: '#fff', fontWeight: '700', fontSize: 13 },
  controlStatus: { fontSize: 12, color: '#44545a', marginTop: 4 },
  connectedItem: {
    backgroundColor: '#e8f5f5',
    borderRadius: 10,
    padding: 12,
    marginBottom: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  connectedInfo: { flex: 1 },
  connectedName: { fontSize: 15, fontWeight: '700', color: '#0b3d4e' },
  connectedId: { fontSize: 12, color: '#2a9d8f', marginTop: 2 },
  selectButton: {
    backgroundColor: '#0b3d4e',
    borderRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  selectButtonText: { color: '#fff', fontWeight: '700', fontSize: 12 },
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
