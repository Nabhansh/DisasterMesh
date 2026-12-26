# Phase 3A — Build-Readiness & Dependency Audit

**Project:** DisasterMesh — `apps/mobile/` (React Native bare app)
**Date:** 2026-12-26
**Status:** AUDIT COMPLETE — Android project is NOT buildable in this environment. Do NOT start Phase 3B.

---

## 1. @types/react-native removal — DONE

`@types/react-native` has been removed from `apps/mobile/package.json` devDependencies (already reflected in the working-tree diff, commit pending). React Native 0.76 ships its own TypeScript declarations via its `package.json` `types` field, so a separate `@types/react-native` package is neither needed nor desired (it conflicts).

**Verification needed after `npm install`:** `tsc --noEmit` must resolve `react`/`react-native` types from `node_modules/react-native` (and `node_modules/react`), not from `@types/*`. Note both `tsconfig.json` and `tsconfig.pure.json` set `"types": []`, which is fine because RN's types resolve through module resolution (`package.json` `types` field), not through the `types` compiler option.

---

## 2. Dependency compatibility report

### Declared versions (`apps/mobile/package.json`)

| Dependency | Declared | Notes |
|---|---|---|
| react | 18.3.1 | Matches RN 0.76 requirement (React 18). ✓ |
| react-native | 0.76.0 | New Architecture enabled. ✓ |
| expo | ~52.0.0 | Required by expo-sqlite; Expo SDK 52. ✓ |
| expo-sqlite | ~15.1.0 | Expo SDK 52-compatible. ✓ |
| @react-navigation/native | ^7.0.14 | RN 0.76 compatible. ✓ |
| @react-navigation/native-stack | ^7.1.4 | ✓ |
| react-native-screens | ^4.4.0 | ✓ |
| react-native-safe-area-context | ^5.1.0 | ✓ |
| react-native-gesture-handler | ^2.21.2 | ✓ |
| react-native-reanimated | ^3.16.1 | New Architecture compatible. ✓ |
| typescript | ~5.7.0 | RN 0.76 supports TS 5.x. ✓ |
| @types/react | ^18.3.12 | Needed (react ships no types). ✓ |
| @types/uuid | ^10.0.0 | ✓ |
| uuid | ^11.0.0 | ✓ |

### Native-toolchain versions (`apps/mobile/android/`)

| Component | Version | Compatibility note |
|---|---|---|
| Android Gradle Plugin | 8.2.0 | Requires Gradle 8.0–8.4; JDK 17 to run. |
| Gradle (wrapper) | 8.4 (declared) | `gradlew` script is MISSING; only `gradle-wrapper.properties` exists. |
| Kotlin / Kotlin Gradle Plugin | 1.9.22 | Compatible with AGP 8.2; predates JDK 25 support. |
| compileSdk / targetSdk | 34 | Consistent with buildTools 34.0.0. ✓ |
| minSdk | 24 | ✓ |
| react-android | 0.76.0 (pinned) | Matches JS RN 0.76. ✓ |
| play-services-nearby | 19.1.0 | Nearby Connections API. ✓ |
| expo-modules-core / expo-sqlite | Gradle projects | Autolinked via `expo-autolinking` plugin. |
| Java (runtime) | openjdk 25.0.5 | **INCOMPATIBLE** with AGP 8.2 + Kotlin 1.9.22 (JDK 25 unsupported). |

### Cross-stack compatibility verdict

- React 18.3.1 + React Native 0.76.0: **compatible.**
- expo ~52 + expo-sqlite ~15.1: **compatible** (both Expo SDK 52 line).
- expo-sqlite in a **bare** React Native app: supported, but requires `expo` installed/configured + `expo-modules-autolinking` + the `expo-autolinking` Gradle plugin. All three are wired in `settings.gradle`/`build.gradle` and `app.json` (`"plugins": ["expo-sqlite"]`). ✓ configuration present, but `expo`/`expo-sqlite` are NOT installed in `node_modules` (see §7).
- AGP 8.2 + Kotlin 1.9.22 + Gradle 8.4: **internally compatible**, but **JDK 25 is not supported** → cannot run the Android build here.
- TypeScript 5.7 + RN 0.76: **compatible.**

---

## 3. Expo modules configuration for bare React Native

The bare-app wiring is present and matches Expo's documented pattern:

- `settings.gradle`: includes `com.facebook.react.settings` + `expo-autolinking-settings`, calls `expoAutolinking.useExpoModules()`, and resolves the RN Gradle plugin + `expo-modules-autolinking` via `includeBuild`.
- `build.gradle` (project): resolves the RN Gradle plugin from `node_modules/@react-native/gradle-plugin`.
- `build.gradle` (app): applies `com.facebook.react` + `expo-autolinking` plugins; pins `react-android:0.76.0`; depends on `:expo-modules-core` and `:expo-sqlite` as Gradle projects.
- `app.json`: `"plugins": ["expo-sqlite"]` + Android permission list matching `AndroidManifest.xml`.

**One gap:** `expo-modules-autolinking` is not declared as a devDependency in `package.json`. It is transitively provided by `expo` in most cases, but because `settings.gradle` resolves it via `require.resolve('expo-modules-autolinking/package.json', { paths: [require.resolve('expo/package.json')] })`, it must be resolvable. Add it to devDependencies to be explicit (see §4).

---

## 4. Required package.json corrections

Apply these to `apps/mobile/package.json`:

1. **Already done:** `@types/react-native` removed from devDependencies.
2. **Add** `"expo-modules-autolinking": "^52.0.0"` (or `~52.0.0`) to devDependencies — needed for bare-app Gradle resolution of `:expo-modules-core`/`:expo-sqlite`.
3. Consider adding `@react-native-community/cli` to devDependencies (the `codegen` script runs `npx @react-native-community/cli codegen`). Not blocking.

No other dependency changes are required. No new application features were added.

---

## 5. Turbo Native Module specification (New Architecture)

`MeshTransportModule.kt` + `MeshTransportPackage.kt` currently implement a **legacy-compatible `ReactContextBaseJavaModule`** (`ReactPackage`), marked `isTurboModule = false`. This works in both Classic and New Architectures but is **not** a true Turbo Native Module.

To convert to a full Turbo Native Module per RN New Architecture conventions:

1. Add a Codegen JS spec (e.g. `apps/mobile/src/transport/MeshTransportModule.spec.js` or a `.js` spec consumed by `react-native codegen`) defining the typed API (`startAdvertising`, `sendMessage`, etc.).
2. Run `npx react-native codegen` (or the Gradle codegen task) to generate the TurboModule interface + JNI/C++ spec.
3. Have `MeshTransportModule` implement the generated interface and set `isTurboModule = true` in `getReactModuleInfoProvider()`.
4. Register via `TurboModuleRegistry`/New Architecture entry rather than (or alongside) the legacy `ReactPackage`.

**Current state is acceptable for 3A** — the module functions, is New-Architecture-safe (`buildFeatures.newArchEnabled true`), and the bridge (`bridge.ts`) throws a clear error if the native module isn't compiled, never falling back to simulated transport. Full Turbo conversion is deferred to 3C (requires Android Studio + SDK).

---

## 6. Android file review

### `AndroidManifest.xml`
- Declares all Nearby Connections permissions (BLUETOOTH, BLUETOOTH_ADVERTISE, BLUETOOTH_CONNECT, BLUETOOTH_SCAN, ACCESS_WIFI_STATE, CHANGE_WIFI_STATE, ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION, INTERNET, FOREGROUND_SERVICE, FOREGROUND_SERVICE_DATA_SYNC, POST_NOTIFICATIONS). ✓ matches `app.json`.
- Declares `<uses-feature>` for bluetooth/wifi/location as required. Note: this makes the app installable **only** on devices with those hardware features.
- `MainActivity` is `android:exported="true"` with MAIN/LAUNCHER intent filter. ✓
- **Minor:** `FOREGROUND_SERVICE` / `FOREGROUND_SERVICE_DATA_SYNC` permissions are declared but no foreground service is declared in the manifest, and targetSdk 34 (Android 14) requires `android:foregroundServiceType` on any service that uses them. Harmless as-is (no service), but clean up if a foreground service is added later.

### `MainApplication.kt`
- Extends `Application()`, implements `ReactApplication`. ✓
- `getPackages()` returns `PackageList(this).packages + MeshTransportPackage()`. ✓
- `getJSMainModuleName()` = `"index"`. ✓ matches `index.js` → `AppRegistry.registerComponent("DisasterMesh", ...)`.
- `SoLoader.init(this, false)`. ✓
- `getUseDeveloperSupport()` = `BuildConfig.DEBUG`. ✓

### `MainActivity.kt`
- Extends `ReactActivity`, `getMainComponentName()` = `"DisasterMesh"`. ✓ Matches AppRegistry name.

### Gradle configuration
- `build.gradle` (project): AGP 8.2.0, Kotlin 1.9.22, RN Gradle Plugin resolved from node_modules, `react-android:+` classpath. **Issue:** `classpath("com.facebook.react:react-android:+")` uses a dynamic version; combined with the pinned `implementation("com.facebook.react:react-android:0.76.0")` in the app module. Consider pinning the classpath too for reproducibility.
- `build.gradle` (app): `newArchEnabled true`, `compileSdk 34`, Java 1.8 / Kotlin JVM 1.8. **Issue:** AGP 8.2 + Kotlin 1.9.22 with `sourceCompatibility/targetCompatibility = JavaVersion.VERSION_1_8` is fine, but the **JDK 25 runtime** cannot run AGP 8.2.

---

## 7. Phase 1 / Phase 2 preservation

- Phase 1 backend (`services/backend/`, `RouterEngine`) untouched. ✓
- Phase 2 offline messaging infrastructure (commit 00be071) untouched. ✓
- Mobile persistence (`src/persistence/`) mirrors the shared `protocol/schema.json` envelope and never acknowledges before durable persistence. ✓ No simulated transport in `bridge.ts` — it throws if the native module is absent. ✓

---

## 8. Test results

| Suite | Command | Result |
|---|---|---|
| Mobile Jest (meshEngine) | `npx jest` (apps/mobile) | **10/10 passed** |
| Python mesh simulator | `pytest tests/mesh_simulator/` | **4/4 passed** |
| Backend (Python) | backend venv `pytest tests/` | **41/41 passed** |

**TypeScript typecheck:** `tsc --noEmit` currently reports module-resolution errors (`Cannot find module 'react'`, `'react-native'`, etc.) because `npm install` has not been run — `node_modules` contains only jest/typescript/babel transitive deps; `react`, `react-native`, `expo`, `expo-sqlite` are absent. This is an **environment/installation gap, not a code defect**. Re-run `tsc --noEmit` after `npm install`.

---

## 9. Checks that CANNOT run (Android SDK / physical devices unavailable)

The following are **documented as blocked, not skipped or assumed passing**:

- `npm install` (full dependency tree incl. `react-native`, `expo`, `expo-sqlite`) — not attempted; `node_modules` is incomplete. May fail without network.
- `tsc --noEmit` full pass — blocked until `npm install` provides `react`/`react-native` types.
- `npx react-native run-android` / `./gradlew assembleDebug` — **no `gradlew` script**, **no Gradle installation**, **no Android SDK** (`ANDROID_HOME` unset), **no `sdkmanager`/`avdmanager`**.
- Java toolchain: JDK 25 is installed but is **incompatible** with AGP 8.2 / Kotlin 1.9.22; even with an SDK, the build would need JDK 17.
- Android emulator / AVD — unavailable.
- Physical Android devices — unavailable; Nearby Connections over Bluetooth/Wi-Fi Direct cannot be exercised.
- `npx react-native codegen` — blocked until `npm install` provides the RN CLI.
- Debug APK (`app/build/outputs/apk/debug/app-debug.apk`) — cannot be produced here.

---

## 10. Android build prerequisites (to be met off-machine)

Before `./gradlew assembleDebug` can run, the build machine must have:

1. **JDK 17** (AGP 8.2 requirement) — NOT JDK 25. Set `JAVA_HOME` to a JDK 17 installation.
2. **Gradle 8.4** — either the wrapper script (`gradlew`, currently missing; regenerate with `gradle wrapper --gradle-version 8.4`) or a Gradle installation on `PATH`.
3. **Android SDK** with `ANDROID_HOME`/`ANDROID_SDK_ROOT` set, including:
   - `build-tools;34.0.0`
   - `platforms;android-34` (compileSdk 34)
   - Android SDK Platform-Tools
   - Emulator system image or a physical device with USB debugging
4. **`npm install`** run in `apps/mobile/` so `react-native`, `expo`, `expo-sqlite`, `expo-modules-autolinking`, `@react-native/gradle-plugin` are present.
5. Android device with Bluetooth + Wi-Fi, Nearby Connections supported, location permissions granted (for P2P_CLUSTER).

---

## 11. Commands for building the debug APK (run on a machine meeting §10)

From `apps/mobile/android/`:

```bash
# 0. Install JS dependencies (from apps/mobile/)
npm install

# 1. Regenerate the Gradle wrapper if gradlew is missing
gradle wrapper --gradle-version 8.4

# 2. Build the debug APK
./gradlew assembleDebug

# Output: apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

Expected `local.properties` (SDK location) must exist or `ANDROID_HOME` must be exported.

---

## 12. Remaining blockers (must clear before Phase 3B)

1. **No Android SDK / Gradle / JDK 17 in this environment.** Android build and APK production are impossible here. Blocking — must move to a machine with the Android toolchain (§10).
2. **JDK 25 is the only Java available** and is incompatible with AGP 8.2 / Kotlin 1.9.22. Even with an SDK, the build will not run under JDK 25.
3. **`node_modules` is incomplete** — `react`, `react-native`, `expo`, `expo-sqlite` are not installed. `npm install` has not run; typecheck and codegen are blocked until it does.
4. **`gradlew` script missing** — only `gradle-wrapper.properties` exists; wrapper must be regenerated.
5. **No physical Android devices / emulator** — Nearby Connections (Bluetooth/Wi-Fi Direct P2P_CLUSTER) cannot be tested; milestone 3D/3E require real hardware.

**Recommendation:** Merge the package.json/package-lock and Gradle changes once `npm install` resolves cleanly and `tsc --noEmit` passes on a machine with node_modules populated. Defer all Android compilation/APK work (and Phase 3B) to a machine meeting §10.

---

**Decision:** Phase 3A audit complete. Phase 3B is **blocked** until the Android toolchain (§10) is available and `npm install` + `tsc --noEmit` pass. No application features were added; Phase 1 & 2 backend functionality is preserved.
