/**
 * DisasterMesh — Home screen (Phase 3, milestone 3A).
 *
 * Central hub: quick actions to compose a message, send an emergency SOS,
 * browse nearby devices, check network status, and view settings.
 */

import React from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  StyleSheet,
  StatusBar,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { RootNavigationProp } from '../navigation/RootNavigator';

export const HomeScreen: React.FC<RootNavigationProp<'Home'>> = ({ navigation }) => {
  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#0b3d4e" />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={styles.appTitle}>DisasterMesh</Text>
          <Text style={styles.subtitle}>Offline emergency messaging</Text>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Quick actions</Text>
          <View style={styles.grid}>
            <TouchableOpacity style={styles.card} onPress={() => navigation.navigate('NearbyDevices')}>
              <View style={styles.icon} />
              <Text style={styles.cardTitle}>Nearby Devices</Text>
              <Text style={styles.cardCaption}>Discover &amp; connect</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.card} onPress={() => navigation.navigate('Messaging', { destinationId: '', destinationName: 'Broadcast' })}>
              <View style={styles.icon} />
              <Text style={styles.cardTitle}>Send Message</Text>
              <Text style={styles.cardCaption}>Compose &amp; deliver</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.cardSOS} onPress={() => navigation.navigate('EmergencySOS')}>
              <View style={styles.iconSOS} />
              <Text style={styles.cardTitleSOS}>Emergency SOS</Text>
              <Text style={styles.cardCaptionSOS}>Immediate alert</Text>
            </TouchableOpacity>

            <TouchableOpacity style={styles.card} onPress={() => navigation.navigate('NetworkStatus')}>
              <View style={styles.icon} />
              <Text style={styles.cardTitle}>Network Status</Text>
              <Text style={styles.cardCaption}>Mesh connectivity</Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Status</Text>
          <View style={styles.statusRow}>
            <View style={styles.statusPill} />
            <Text style={styles.statusText}>Offline-capable · Local storage ready</Text>
          </View>
        </View>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f4f7f8' },
  content: { padding: 16 },
  header: { alignItems: 'center', marginVertical: 12 },
  appTitle: { fontSize: 32, fontWeight: '900', color: '#0b3d4e', letterSpacing: -0.5 },
  subtitle: { fontSize: 16, color: '#44545a', marginTop: 4 },
  section: { marginTop: 20 },
  sectionTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: '#0b3d4e',
    marginBottom: 12,
    paddingLeft: 4,
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  card: {
    width: '48%',
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 18,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 6,
    elevation: 2,
  },
  cardSOS: {
    width: '100%',
    backgroundColor: '#c0392b',
    borderRadius: 16,
    padding: 20,
    alignItems: 'center',
    shadowColor: '#c0392b',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 5,
    marginTop: 12,
  },
  icon: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: '#e9ecef',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  iconSOS: {
    width: 60,
    height: 60,
    borderRadius: 16,
    backgroundColor: '#e74c3c',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#0b3d4e',
    marginBottom: 4,
    textAlign: 'center',
  },
  cardTitleSOS: {
    fontSize: 17,
    fontWeight: '900',
    color: '#fff',
    marginBottom: 4,
    textAlign: 'center',
  },
  cardCaption: {
    fontSize: 12,
    color: '#6b7b81',
    textAlign: 'center',
  },
  cardCaptionSOS: {
    fontSize: 13,
    color: '#f5b7b1',
    textAlign: 'center',
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fff',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  statusPill: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#2ecc71',
    marginRight: 10,
  },
  statusText: { fontSize: 14, color: '#2ecc71', fontWeight: '600' },
});
