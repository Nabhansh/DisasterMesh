package com.disastermesh.meshtransport

import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.ReactPackage
import kotlin.collections.setOf

/**
 * DisasterMesh React Native package for the MeshTransport native module.
 *
 * Registers MeshTransportModule so it is available to JS as NativeModules.MeshTransport.
 *
 * Follows the ReactPackage pattern used in React Native 0.76 (New Architecture compatible):
 *   - getModule(name, reactContext) returns the NativeModule instance for the given name.
 *   - getReactModuleInfoProvider() provides ReactModuleInfo entries describing each module.
 *
 * MeshTransportModule extends ReactContextBaseJavaModule. It is registered here with
 * isTurboModule = false because ReactContextBaseJavaModule is the legacy-compatible base
 * class; it works in both the Classic and New Architectures. To convert to a full Turbo
 * Native Module, add a Codegen JS spec (MeshTransportModule.js), run `npx react-native
 * codegen`, and have MeshTransportModule implement the generated TurboModule interface
 * with isTurboModule = true.
 */
class MeshTransportPackage : ReactPackage {

  override fun createViewManagers(reactContext: ReactContext): List<ViewManager<*, *>> {
    return emptyList()
  }

  /**
   * Returns the NativeModule instance for the given module name.
   * Used by both Classic and New Architecture to resolve native modules.
   */
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
    return when (name) {
      "MeshTransport" -> MeshTransportModule(reactContext)
      else -> null
    }
  }

  /**
   * Provides module metadata for the React Native module registry.
   * isCxxModule = false because this is a Kotlin/Java module, not a C++ TurboModule.
   * isTurboModule = false because MeshTransportModule extends ReactContextBaseJavaModule
   * (legacy-compatible). Set to true only after converting to a Codegen-generated TurboModule.
   */
  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
    return ReactModuleInfoProvider { moduleName ->
      if (moduleName == "MeshTransport") {
        ReactModuleInfo(
          moduleName = moduleName,
          className = "MeshTransportModule",
          canOverrideExistingModule = false,
          needsEagerInit = false,
          isCxxModule = false,
          isTurboModule = false,
        )
      } else {
        null
      }
    }
  }

  override fun createNativeModules(reactContext: ReactContext): List<NativeModule> {
    // Kept for backwards compatibility with the Classic architecture.
    return listOf(MeshTransportModule(reactContext))
  }
}
