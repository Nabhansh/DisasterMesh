# OPPO CPH2531 — Incoming `content://` URI Receiver Test

**These are LOCAL RECEIVER-PIPELINE TESTS on one phone.**
**They are NOT real Nearby phone-to-phone transfer tests, and no Google Nearby Payload was created or claimed.**

- Device: OPPO CPH2531, Android 15
- Build under test: debug APK (`android/app/build/outputs/apk/debug/app-debug.apk`), installed with ADB
- Trigger: `adb shell am start -n com.disastermesh.mobile/.MainActivity --es dm_receiver_test all`
- Result: **PASS** for valid, corrupt, truncated, missing content, and invalid URI scenarios

## Production methods exercised

1. Incoming Nearby callback: `MeshTransportModule.kt` → `payloadCallback.onPayloadTransferUpdate(endpointId, update)`.
   Its `PayloadTransferUpdate.Status.SUCCESS` branch calls:
2. `handleIncomingFilePayloadSuccess(payloadId, endpointId, bytesTransferred, totalBytes)`.
   This removes the payload URI from the incoming maps and calls:
3. `copyIncomingPayloadToAppStorage(payloadId, uriString, fallbackSize)`.
   This is the production copy method. It parses the URI, calls
   `reactApplicationContext.contentResolver.openInputStream(uri)`, streams the bytes with a 64 KB buffer into
   `filesDir/attachments/received_<payloadId>`, computes the real file size, and computes the streaming SHA-256
   with `computeFileSha256Native`.
4. The same function emits `onFileTransferCompleted`, and the production JS receiver flow
   (`src/messaging/receiverFlow.ts`) re-reads the stored file with `expo-file-system` and native
   `computeFileSha256`, verifies size and SHA against the manifest, persists in real Android SQLite, and sends
   `FILE_RECEIVED_VERIFIED` only after verification and persistence.

The debug test does not copy or hash the file itself. It only supplies a `content://` URI and calls the
production native path above. Outbound `FILE_READY` / `FILE_RECEIVED_VERIFIED` messages are captured locally
because there is no second phone.

## Debug-only content:// source

- `android/app/src/debug/java/com/disastermesh/meshtransport/DebugReceiverContentProvider.kt`
  exposes test payload files from `filesDir/dm_content_provider_payloads` through a real
  `content://` authority: `com.disastermesh.mobile.debug.receiver-test`.
- Declared only in `android/app/src/debug/AndroidManifest.xml` with `android:exported="false"`.
- All test components live in `android/app/src/debug` and are absent from the release APK.

## On-device results

| Scenario | URI / content | Result |
|---|---|---|
| valid | `content://com.disastermesh.mobile.debug.receiver-test/payload_valid_...png` (621 bytes PNG) | PASS: copied to `files/attachments/received_900000001`, size 621, SHA-256 matched manifest, persisted completed in SQLite, decoded by Android `BitmapFactory` as 96×64, `FILE_RECEIVED_VERIFIED` sent once after persistence |
| corrupt | same provider, one byte flipped (621 bytes) | PASS: copied then rejected with `sha256_mismatch`, status `failed`, no `FILE_RECEIVED_VERIFIED` |
| truncated | same provider, first half bytes (310 bytes) | PASS: copied then rejected with `size_mismatch`, status `failed`, no `FILE_RECEIVED_VERIFIED` |
| missing_content | provider URI for a file that does not exist | PASS: `ContentResolver` copy failed, no stored file, receiver rejected with `missing_local_file`, no `FILE_RECEIVED_VERIFIED` |
| invalid_uri | `content://invalid.debug.provider.invalid/nope` | PASS: `ContentResolver` copy failed, no stored file, receiver rejected with `missing_local_file`, no `FILE_RECEIVED_VERIFIED` |

Expected valid SHA-256 from the device run:
`c7092d31a526b926623164b6fc7899833d3c9811f866a77d2d05b06d446648b3` (621 bytes, 96×64 PNG).

## Release APK debug exclusion

Measured in `release-apk-debug-exclusion.txt`:

- `DebugReceiverTestPackage` / `DebugReceiverTestModule` / `DebugReceiverContentProvider` strings in release dex: **0**
- Debug authority / test payload / `DM_RECEIVER_TEST` / `dm_receiver_test` strings in release dex: **0**
- Debug provider / test entries in merged release manifest: **0**

## Android operations that passed on the OPPO

- ContentProvider serving files through a real `content://` URI.
- `ContentResolver.openInputStream` on `content://` and streaming copy into app `filesDir/attachments`.
- Native streaming SHA-256 and real file-size check of the copied file.
- Android SQLite persistence and retrieval.
- Android `BitmapFactory` decode of the stored image.
- Rejection of corrupt, truncated, missing-content and invalid-URI cases with no verified acknowledgement.

## Still requires a second physical phone

- Google Nearby discovery, connection, and Google Nearby `FILE` payload transfer.
- A real Nearby-supplied `content://` URI from Google Play Services (the test uses a debug ContentProvider
  `content://` URI with the same URI scheme and ContentResolver path, not a Nearby Payload).
- Over-the-air `FILE_READY` / `FILE_RECEIVED_VERIFIED` handshake between two phones.
- Google Nearby callback invocation on real payload progress/completion.

## Artifacts

- `device-result.json` — structured results from the device
- `device-logcat-raw.txt` — filtered logcat (ReactNativeJS, DMReceiverTest, MeshTransport)
- `device-info.txt` — device model, Android version, package flags, stored files
- `debug-apk.sha256` — installed debug APK SHA-256
- `release-apk-debug-exclusion.txt` — release APK and manifest exclusion checks
