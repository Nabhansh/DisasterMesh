import { Platform, PermissionsAndroid } from 'react-native';
import type { Permission } from 'react-native/Libraries/PermissionsAndroid/PermissionsAndroid';

/** Shared service ID used by both advertising and discovery. */
export const SERVICE_ID = 'disastermesh-mesh-v1';

/**
 * Request the runtime permissions required for Nearby Connections.
 * Returns true only when every required permission has been granted.
 */
export async function requestNearbyPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;

  const sdk = (Platform.Version as number) || 0;
  const permissions: Permission[] = [];

  if (sdk <= 30) {
    permissions.push(
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
    );
  } else if (sdk <= 32) {
    permissions.push(
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_ADVERTISE,
      PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      PermissionsAndroid.PERMISSIONS.ACCESS_COARSE_LOCATION,
    );
  } else {
    permissions.push(
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_ADVERTISE,
      PermissionsAndroid.PERMISSIONS.NEARBY_WIFI_DEVICES,
    );
  }

  const result = await PermissionsAndroid.requestMultiple(permissions);
  return permissions.every(
    (p) => result[p] === PermissionsAndroid.RESULTS.GRANTED,
  );
}
