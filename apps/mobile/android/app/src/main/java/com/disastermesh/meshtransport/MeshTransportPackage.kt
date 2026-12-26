package com.disastermesh.meshtransport

import androidx.annotation.NonNull
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContext
import com.facebook.react.module.model.ReactModuleInfo
import com.facebook.react.module.model.ReactModuleInfoProvider
import com.facebook.react.uimanager.ViewManager
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.JavaScriptModule
import kotlin.collections.setOf

/**
 * React Native package for MeshTransport.
 *
 * Registers MeshTransportModule so it is available as NativeModules.MeshTransport.
 * Supports both the Classic architecture (createNativeModules) and the New
 * Architecture (createReactModuleInfoProvider) via TurboReactPackage.
 */
class MeshTransportPackage : ReactPackage {

  override fun createNativeModules(reactContext: ReactContext): List<NativeModule> {
    return listOf(MeshTransportModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactContext): List<ViewManager<*, *>> {
    return emptyList()
  }

  override fun createJavaScriptModulesConfig(): List<Class<out JavaScriptModule>> {
    return emptyList()
  }

  override fun createReactModuleInfoProvider(): ReactModuleInfoProvider? {
    return ReactModuleInfoProvider { moduleName ->
      if (moduleName == "MeshTransport") {
        ReactModuleInfo(
          moduleName,
          MeshTransportModule::class.java,
          false, // canOverrideExistingModule
          false, // needsEagerInit
          true,  // isCxxModule (set false for Kotlin/Java module; kept for ABI compat)
          setOf()
        )
      } else {
        null
      }
    }
  }
}
