# OPPO CPH2531 — Local Receiver Pipeline Test

**These results are LOCAL RECEIVER-PIPELINE TESTS on one phone.**
**They are NOT real Nearby phone-to-phone transfer tests.**

- Device: OPPO CPH2531, Android 15 (see `device-info.txt`)
- Build under test: debug APK (`android/app/build/outputs/apk/debug/app-debug.apk`), installed with ADB
- Package flags: `DEBUGGABLE`
- Trigger: `adb shell am start -n com.disastermesh.mobile/.MainActivity --es dm_receiver_test all`
- Result: **PASS** (valid, corrupt, truncated scenarios)

## What was actually run on the device

- A real PNG test image was generated on the OPPO with Android `Bitmap`/PNG compression.
- The manifest went through the production receiver flow (`receiverFlow.ts`) with the real Android SQLite database.
- The file payload went through the production Kotlin path: `ContentResolver.openInputStream` copy into
  `/data/user/0/com.disastermesh.mobile/files/attachments/received_<payloadId>`, native streaming SHA-256,
  and the production `fileTransferCompleted` event.
- The JS receiver re-checked the real file on disk with `expo-file-system` and native `computeFileSha256`.
- Only the outbound `FILE_READY` / `FILE_RECEIVED_VERIFIED` messages to the local test endpoint were captured
  in the debug module instead of being sent over Nearby (there is no second phone).
- New file `received_900000001` = 621 bytes, `received_900000002` = corrupted 621 bytes,
  `received_900000003` = truncated 310 bytes in app-managed storage.

## Device checks (all passed)

1. Injected attachment reaches receiver processing pipeline: PASS
2. File copied into app-managed storage: PASS
3. File size verified: PASS (621 bytes)
4. SHA-256 computed natively and compared with manifest: PASS
   (`c7092d31a526b926623164b6fc7899833d3c9811f866a77d2d05b06d446648b3`)
5. Attachment persisted in SQLite as completed with matching IDs/path/size/SHA: PASS
6. Received attachment retrieved from SQLite and decoded by Android `BitmapFactory` (96x64): PASS
7. Corrupted and truncated files rejected: PASS (`sha256_mismatch`, `size_mismatch`)
8. `FILE_RECEIVED_VERIFIED` generated once only after verification + persistence; none for rejected files: PASS

## Defects found by the device run and fixed

1. `expo-file-system.getInfoAsync` returned `exists: false` for the plain native file path from the event.
   Production now converts it to a `file://` URI first (`localUriFromPath`).
2. Native file events were emitted as `onfileTransferCompleted` (lowercase `f`), so the JS bridge dropped them.
   `emitFileEvent` now emits `onFileTransferCompleted` and the other `onFileTransfer*` names correctly.

## Debug-only guard

- `DebugReceiverTestPackage` and `DebugReceiverTestModule` exist only in `android/app/src/debug`.
- `MainApplication` registers them by reflection only when `BuildConfig.DEBUG` is true.
- JS runner returns unless `__DEV__` is true.
- The release APK contains 0 references to `DebugReceiverTest*` and 0 references to `DM_RECEIVER_TEST` /
  `dm_receiver_test` (see `release-apk-debug-exclusion.txt`).

## Still requires a second physical phone (not tested here)

- Nearby discovery, connection, and Google Nearby payload transport.
- Real phone-to-phone sender/receiver handshake over Bluetooth/Wi-Fi.
- The Nearby-supplied `content://` payload URI path (this test uses a local `file://` payload URI).
- Sending real `FILE_READY` / `FILE_RECEIVED_VERIFIED` messages across two devices.

## Artifacts

- `device-result.json` — JSON summary from the device
- `device-logcat-raw.txt` — filtered logcat (ReactNativeJS, DMReceiverTest, MeshTransport)
- `device-info.txt` — device model, Android version, package flags, attachment files
- `debug-apk.sha256` — installed debug APK SHA-256
- `release-apk-debug-exclusion.txt` — release APK debug-code exclusion check
