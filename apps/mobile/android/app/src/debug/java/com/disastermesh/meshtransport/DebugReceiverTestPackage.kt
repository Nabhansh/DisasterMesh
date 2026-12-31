package com.disastermesh.meshtransport

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.annotations.UnstableReactNativeAPI
import com.facebook.react.uimanager.ViewManager

/**
 * Debug-source-set only React package. It is compiled into debug APKs and is
 * not present in release builds (MainApplication loads it by reflection only
 * when BuildConfig.DEBUG is true).
 */
class DebugReceiverTestPackage : ReactPackage {

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }

  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(DebugReceiverTestModule(reactContext))
  }

  @OptIn(UnstableReactNativeAPI::class)
  override fun getModule(name: String, reactContext: ReactApplicationContext): NativeModule? {
    return if (name == "DebugReceiverTest") DebugReceiverTestModule(reactContext) else null
  }
}
