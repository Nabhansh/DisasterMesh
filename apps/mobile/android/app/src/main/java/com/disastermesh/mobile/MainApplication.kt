package com.disastermesh.mobile

import android.app.Application
import com.facebook.react.PackageList
import com.facebook.react.ReactApplication
import com.facebook.react.ReactNativeHost
import com.facebook.react.ReactPackage
import com.disastermesh.meshtransport.MeshTransportPackage
import com.facebook.soloader.SoLoader

class MainApplication : Application(), ReactApplication {

  private val reactNativeHost: ReactNativeHost = object : ReactNativeHost(this) {
    override fun getUseDeveloperSupport(): Boolean = BuildConfig.DEBUG
    override fun getPackages(): List<ReactPackage> {
      return PackageList(this).packages + MeshTransportPackage()
    }
    override fun getJSMainModuleName(): String = "index"
  }

  override fun getReactNativeHost(): ReactNativeHost = reactNativeHost

  override fun onCreate() {
    super.onCreate()
    SoLoader.init(this, /* native exopackage */ false)
  }
}
