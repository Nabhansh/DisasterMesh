package com.disastermesh.mobile

import androidx.appcompat.app.AppCompatActivity
import android.os.Bundle
import com.facebook.react.ReactActivity

class MainActivity : ReactActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
  }

  override fun getMainComponentName(): String = "DisasterMesh"
}
