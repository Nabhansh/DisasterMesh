# DisasterMesh — Production Nearby Connections Transport Readiness Audit

Date: December 31, 2026. Scope: source-level audit of the production Google Nearby Connections implementation on Android. No real end-to-end Nearby phone-to-phone transfer was tested; only one physical device (OPPO CPH2531) is available. The previously validated receiver pipeline (content:// copy, SHA-256, SQLite, rejection, ack, debug exclusion) is unchanged except for concrete defects listed below.

## Verified behavior (source-level and unit tests)

- `npm run typecheck` passes.
- `npm test` passes: 10 suites, 231 tests.
- Android release build (`assembleRelease`) succeeds: app-release.apk 80 MB.
- Release APK dex contains 0 references to `DebugReceiverTest*` / debug provider.
- Advertising and discovery use P2P_CLUSTER with shared service ID `disastermesh-mesh-v1`; service ID defaults match on both sides.
- Connection lifecycle: `onConnectionInitiated` auto-accepts via `connectionsClient.acceptConnection`; `onConnectionResult` reports connected/rejected; `onDisconnected` emits event.
- BYTES payloads are emitted as `onMessageReceived` with endpoint_id and message.
- FILE payloads: `sendFile()` sends `Payload.fromFile`, tracks payload id by transfer id, emits started/progress/completed/failed/cancelled.
- Incoming FILE: `onPayloadReceived` stores payloadId→endpointId, associates transfer id from `pendingIncomingTransfers`, stores content URI; `onPayloadTransferUpdate` SUCCESS calls `handleIncomingFilePayloadSuccess`, which copies via ContentResolver, computes size and SHA-256, emits completed.
- Transfer ID and payload ID correlation is maintained in both directions (`incomingTransferIds`, `incomingTransferPayloads`, `outgoingPayloadTransfers`).
- FILE_READY and FILE_RECEIVED_VERIFIED are routed as enveloped control messages; receiver only sends FILE_RECEIVED_VERIFIED after verification and persistence.
- Progress is throttled to 250 ms.
- Offline: no internet permission dependency in transport code; INTERNET permission is present but unused by Nearby.
- Permissions declared for Android 12–15 (BLUETOOTH_SCAN/CONNECT/ADVERTISE, NEARBY_WIFI_DEVICES, location by SDK range).

## Verified defects fixed

1. Premature connected state: `onConnectionInitiated` inserted the endpoint into `connectedDevices` before `onConnectionResult`. Fixed: store name in `pendingEndpointNames`; mark connected only on success, using the advertised name.
2. Device name overwrite: `onConnectionResult` success set `connectedDevices[endpointId] = endpointId`, discarding the name. Fixed: use pending/connected name.
3. Discovery loss treated as disconnect: `onEndpointLost` removed `connectedDevices` and `messageListeners`. Fixed: keep connection state; only emit event.
4. Cancel destroyed completed attachments: `cancelFileTransfer` deleted every `received_*` file. Fixed: delete only the owned incoming payload file via `incomingTransferPayloads`.
5. Partial copy not cleaned: `copyIncomingPayloadToAppStorage` catch left partial files. Fixed: delete destFile on error.
6. Stale maps: incoming URI/transfer maps not cleaned on failure/cancel/completion/disconnect. Fixed: clean all maps and throttle keys; fail active transfers on disconnect.
7. Incoming transfer association: `incomingTransferPayloads` was never populated. Fixed: populate on receive and use for cancel/cleanup.
8. Oversized BYTES: no size guard. Fixed: ignore BYTES payloads above 256 KB.
9. Android 7–9 (API 24–28): `ACCESS_FINE_LOCATION` had `minSdkVersion="29"`, so it was not declared where permissions.ts requests it. Fixed: removed minSdkVersion.
10. Protocol envelopes persisted as chat messages: App.tsx saved file_manifest/FILE_READY/FILE_RECEIVED_VERIFIED as blank bubbles. Fixed: skip with `isFileTransferEnvelope`.
11. Incoming payload with no URI: logged and handled as failure downstream.

## Source-level findings (not changed)

- Connection acceptance is automatic: every inbound request is accepted in `onConnectionInitiated`; `rejectConnection` cannot reject an already-accepted connection. There is no user-facing accept/reject UI. This is a design choice; changing it would require UI work and a second device to validate.
- `messageListeners` is never populated from JS (no ReactMethod calls `setMessageListener`); BYTES routing relies on the `onMessageReceived` event instead. No functional impact.
- `startAdvertising` returns success early when `connectedDevices` is non-empty; after the fix this only happens for truly connected endpoints.
- BYTES payload limit is 256 KB per Nearby Connections; text messages above this are ignored now, but there is no chunking/reassembly. Long messages or large manifests can fail.
- Outgoing transfer state is held in React component state and lost on navigation/restart; only incoming pending transfers are recovered on restart.
- Background delivery: FILE_READY/manifest handling requires MessagingScreen to be mounted; App-level listener persists messages but does not drive the file protocol. Transfers started while the chat screen is closed will not complete.
- `getConnectedDevices` reports `connected_at` as the current time, not the real connect time.
- Permissions: `BLUETOOTH_SCAN` uses `neverForLocation`; Nearby Connections on some Android 12 devices may still require fine location. Needs two-device validation on Android 12/13/14/15.

## Features requiring two physical devices to verify

- Real Nearby advertising/discovery between two phones.
- Endpoint connection establishment and `onConnectionResult` success on both sides.
- BYTES message delivery latency and ordering.
- FILE payload sending/receiving over Bluetooth/Wi-Fi, including `PayloadTransferUpdate` progress/completion/cancellation/failure callbacks and their ordering relative to `onPayloadReceived`.
- Incoming `content://` URI delivered by real Google Nearby (not the debug provider).
- FILE_READY and FILE_RECEIVED_VERIFIED round-trip acknowledgement routing.
- Reconnection after interruption and interrupted-transfer recovery on the sender side.
- Android 12–15 runtime permission prompts and Nearby Connections behavior with `neverForLocation`.
- Offline operation without internet on two real devices.
- Debug test code absence in release (already verified via dex grep).

## Checks run

- `npm run typecheck`: pass.
- `npm test`: 10 suites, 231 tests pass.
- Android release build: success (app-release.apk, 80 MB).
- Release dex grep for `DebugReceiverTest`: 0 matches.
