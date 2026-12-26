# Phase 3 Plan: Real Android Application & Physical Offline Mesh Networking

**Status:** Planning / environment audit complete.  
**Blocker:** Android SDK, Kotlin, Gradle, React Native CLI, and physical Android devices are NOT available in this environment. Code that does not require the Android toolchain (RN scaffold, TypeScript routing engine, SQLite schema, Kotlin module source) can be written here; compilation, APK build, and physical testing require the missing tooling.

## Milestones

### 3A. Android application foundation
- Create `apps/mobile/` React Native + TypeScript app.
- Modular structure: navigation, screens, routing, persistence, transport, services.
- Basic navigation (stack) between screens.
- Home screen + messaging interface shells.
- Metro + TypeScript config.

### 3B. Device-local SQLite
- SQLite schema (messages, outgoing_queue, incoming_queue, delivery_acks, seen_message_ids, devices).
- Persistence layer (expo-sqlite or react-native-sqlite-storage).
- Survive app restarts; work without backend; persist-before-ack.

### 3C. Kotlin networking module (Nearby Connections)
- Google Nearby Connections API, strategy P2P_CLUSTER.
- Turbo Native Module: startAdvertising, startDiscovery, stopAdvertising, stopDiscovery, requestConnection, acceptConnection, rejectConnection, sendMessage, disconnect, getConnectedDevices.
- Connection events exposed to RN via RCTEventEmitter.
- Permissions: BLUETOOTH, BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT, BLUETOOTH_SCAN, ACCESS_WIFI_STATE, CHANGE_WIFI_STATE, ACCESS_FINE_LOCATION, INTERNET (for Play services).
- Note: Bluetooth/Wi-Fi may need to be enabled manually by the user.

### 3D. Two-device offline communication
- RN app discovers and connects to a second physical device (internet disabled).
- Send a message A->B; B persists and acknowledges.

### 3E. Three-device multi-hop forwarding
- A<->B<->C chain; A cannot reach C directly.
- A sends emergency message; B forwards; C receives; ACK returns A<-B<-C.

### 3F. Acknowledgements and reliability
- Retry scheduling, disconnected/reconnect recovery, restart persistence, duplicate suppression, TTL expiry.

### 3G. Security and integration testing
- Device identity, connection authentication (Nearby auth tokens), message integrity, safe payload parsing, secure local storage.

## Constraints
- Preserve Phase 1 & 2 functionality; do not break backend tests.
- Shared JSON Schema unchanged.
- No simulated transport in place of physical communication.
- Do not implement raw BLE and Wi-Fi Direct simultaneously without documented reason.
- Never acknowledge before durable persistence.
- Never report simulated tests as physical tests.
- No dashboard or AI integration yet.

## Acceptance criteria (Phase 3 complete)
1. Android app installs and runs.
2. Two physical devices communicate without internet.
3. Messages persisted locally.
4. Three devices demonstrate multi-hop forwarding.
5. Intermediate device forwards correctly.
6. ACKs return through the network.
7. Duplicates suppressed.
8. Messages survive restarts.
9. Existing backend/simulator tests remain green.

## Deliverables at completion
Engineering report, test logs, screenshots, Git commit hash, known limitations.
