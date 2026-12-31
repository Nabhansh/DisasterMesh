package com.disastermesh.meshtransport

import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.ReactPackage
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import kotlin.collections.emptyList
import kotlin.collections.listOf

/**
 * DisasterMesh React Native package for the MeshTransport native module.
 *
 * Registers MeshTransportModule so it is available to JS as NativeModules.MeshTransport.
 *
 * Follows the ReactNative 0.76 ReactPackage interface:
 *   - createViewManagers(ReactApplicationContext) returns the view managers (none here).
 *   - createNativeModules(ReactApplicationContext) returns the native modules (Classic path).
 *   - getModule(name, reactContext) resolves a module by name (New Architecture path).
 *
 * MeshTransportModule extends ReactContextBaseJavaModule (legacy-compatible base class) with
 * isTurboModule = false; it works in both the Classic and New Architectures. To convert to a full
 * Turbo Native Module, add a Codegen JS spec (MeshTransportModule.js), run `npx react-native
 * codegen`, and have MeshTransportModule implement the generated TurboModule interface with
 * isTurboModule = true.
 */
class MeshTransportPackage : ReactPackage {

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }

  /**
   * Returns the NativeModule instance for the given module name.
   * Used by the New Architecture to resolve native modules by name.
   */
  @OptIn(UnstableReactNativeAPI::class)
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
    return if (name == "MeshTransport") MeshTransportModule(reactContext) else null
  }

  /**
   * Returns the native modules to register.
   * Used by the Classic architecture to register native modules.
   */
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(MeshTransportModule(reactContext))
  }
}
