package com.disastermesh.meshtransport

import android.content.pm.ApplicationInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.net.Uri
import android.util.Log
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.util.Collections
import java.util.UUID
import java.util.concurrent.atomic.AtomicLong

/**
 * Debug-only native helpers for the local receiver pipeline test on one phone.
 *
 * Compiled only from android/app/src/debug. It does NOT implement receiving
 * logic itself: it generates a real PNG on the device, serves valid/corrupt/
 * truncated/missing payloads through the debug ContentProvider as real
 * content:// URIs, and passes them to the production
 * MeshTransportModule.handleIncomingFilePayloadSuccess path. That path calls
 * the production ContentResolver-based copyIncomingPayloadToAppStorage method,
 * native SHA-256, event emission and JS receiver verification.
 *
 * Outbound acknowledgements to the local test endpoint are captured here
 * instead of being sent through Nearby, because there is no second device.
 */
class DebugReceiverTestModule(
  reactContext: ReactApplicationContext
) : ReactContextBaseJavaModule(reactContext) {

  companion object {
    private const val TAG = "DMReceiverTest"
    private const val TEST_ENDPOINT_PREFIX = "DM-LOCAL-TEST-"
    private val payloadSequence = AtomicLong(900000000L)
  }

  private val captured = Collections.synchronizedList(mutableListOf<Map<String, String>>())

  override fun getName(): String = "DebugReceiverTest"

  private fun ensureDebuggable() {
    val debuggable =
      (reactApplicationContext.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
    if (!debuggable) {
      throw IllegalStateException("DebugReceiverTest is available only in debug builds")
    }
  }

  private fun meshModule(): MeshTransportModule? {
    val native = reactApplicationContext.getNativeModule("MeshTransport") ?: return null
    val mesh = native as? MeshTransportModule ?: return null
    mesh.debugOutgoingInterceptor = { endpointId, message ->
      if (endpointId.startsWith(TEST_ENDPOINT_PREFIX)) {
        captured.add(mapOf("endpoint_id" to endpointId, "message" to message))
        Log.i(TAG, "[DM_RECEIVER_TEST] captured outbound control endpoint_id=$endpointId")
        true
      } else {
        false
      }
    }
    return mesh
  }

  private fun debugDir(): File {
    val dir = File(reactApplicationContext.filesDir, "dm_receiver_test")
    if (!dir.exists()) dir.mkdirs()
    return dir
  }

  @ReactMethod
  fun isRequested(promise: Promise) {
    try {
      ensureDebuggable()
      meshModule()
      val flag = reactApplicationContext.currentActivity?.intent?.getStringExtra("dm_receiver_test")
      promise.resolve(flag)
    } catch (e: Exception) {
      promise.reject("DEBUG_TEST_ERROR", e.message ?: "unknown", e)
    }
  }

  /** Generate a real PNG image on the device in app storage. */
  @ReactMethod
  fun createTestImage(width: Double, height: Double, name: String, promise: Promise) {
    try {
      ensureDebuggable()
      val w = width.toInt().coerceIn(8, 512)
      val h = height.toInt().coerceIn(8, 512)
      val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
      val pixels = IntArray(w * h)
      for (y in 0 until h) {
        for (x in 0 until w) {
          val r = (x * 255 / (w - 1))
          val g = (y * 255 / (h - 1))
          val b = ((x + y) * 255 / (w + h - 2))
          pixels[y * w + x] = Color.rgb(r, g, b)
        }
      }
      bitmap.setPixels(pixels, 0, w, 0, 0, w, h)
      val file = File(File(debugDir(), "images").apply { mkdirs() }, name)
      file.outputStream().use { out ->
        val ok = bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        if (!ok) throw IllegalStateException("PNG compression failed")
      }
      bitmap.recycle()
      Log.i(TAG, "[DM_RECEIVER_TEST] generated test image path=${file.absolutePath} size=${file.length()}")
      val map = Arguments.createMap()
      map.putString("path", file.absolutePath)
      map.putDouble("size", file.length().toDouble())
      map.putInt("width", w)
      map.putInt("height", h)
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("TEST_IMAGE_ERROR", e.message ?: "unknown", e)
    }
  }

  /**
   * Serve the simulated payload through the debug ContentProvider as a real
   * content:// URI and feed it into the production native incoming-file
   * pipeline. Variants: valid, corrupt, truncated, missing_content, invalid_uri.
   */
  @ReactMethod
  fun deliverIncomingFile(endpointId: String, sourcePath: String, variant: String, promise: Promise) {
    try {
      ensureDebuggable()
      val mesh = meshModule() ?: throw IllegalStateException("MeshTransport module is not registered")
      val source = File(sourcePath)
      if (!source.exists() || !source.canRead()) {
        throw IllegalStateException("Test image does not exist: $sourcePath")
      }
      val providerDir = DebugReceiverContentProvider.payloadDir(reactApplicationContext)
      val providerName = "payload_${variant}_${UUID.randomUUID()}.png"
      var payloadFile: File? = null
      val uri: Uri = when (variant) {
        "valid" -> {
          val dest = File(providerDir, providerName)
          source.copyTo(dest, overwrite = true)
          payloadFile = dest
          DebugReceiverContentProvider.contentUriFor(providerName)
        }
        "corrupt" -> {
          val bytes = source.readBytes()
          if (bytes.size < 2) throw IllegalStateException("Test image too small to corrupt")
          bytes[bytes.size / 2] = (bytes[bytes.size / 2].toInt() xor 0xFF).toByte()
          val dest = File(providerDir, providerName)
          dest.writeBytes(bytes)
          payloadFile = dest
          DebugReceiverContentProvider.contentUriFor(providerName)
        }
        "truncated" -> {
          val bytes = source.readBytes()
          val cut = maxOf(1, bytes.size / 2)
          val dest = File(providerDir, providerName)
          dest.writeBytes(bytes.copyOfRange(0, cut))
          payloadFile = dest
          DebugReceiverContentProvider.contentUriFor(providerName)
        }
        "missing_content" -> {
          // Provider is real, but no file exists for this URI -> FileNotFoundException.
          DebugReceiverContentProvider.contentUriFor(providerName)
        }
        "invalid_uri" -> {
          // Unregistered provider authority -> ContentResolver failure.
          Uri.parse("content://invalid.debug.provider.invalid/nope")
        }
        else -> throw IllegalArgumentException("Unknown test variant: $variant")
      }
      val sourceSize = payloadFile?.length() ?: 0L
      Log.i(
        TAG,
        "[DM_RECEIVER_TEST] deliver variant=$variant endpoint_id=$endpointId uri=$uri payload=${payloadFile?.absolutePath ?: "none"} size=$sourceSize"
      )
      // Populate the same incoming payload maps as Nearby onPayloadReceived,
      // then run the production copy + native SHA-256 + event path.
      val payloadId = payloadSequence.incrementAndGet()
      mesh.incomingPayloads[payloadId] = endpointId
      val associatedTransferId = mesh.pendingIncomingTransfers.remove(endpointId)
      if (associatedTransferId != null) {
        mesh.incomingTransferIds[payloadId] = associatedTransferId
      }
      mesh.incomingPayloadUris[payloadId] = uri.toString()
      Log.i(TAG, "[DM_RECEIVER_TEST] injecting incoming FILE payload payloadId=$payloadId endpointId=$endpointId scheme=${uri.scheme}")
      mesh.handleIncomingFilePayloadSuccess(payloadId, endpointId, sourceSize, sourceSize)
      val map = Arguments.createMap()
      map.putString("payload_id", payloadId.toString())
      map.putString("payload_file", payloadFile?.absolutePath ?: "")
      map.putString("content_uri", uri.toString())
      map.putString("variant", variant)
      promise.resolve(map)
    } catch (e: Exception) {
      Log.e(TAG, "[DM_RECEIVER_TEST] deliver failed", e)
      promise.reject("DELIVER_FILE_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun resetCapturedMessages(promise: Promise) {
    try {
      ensureDebuggable()
      captured.clear()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("DEBUG_TEST_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun getCapturedMessages(promise: Promise) {
    try {
      ensureDebuggable()
      val array = Arguments.createArray()
      synchronized(captured) {
        for (entry in captured) {
          val map = Arguments.createMap()
          map.putString("endpoint_id", entry["endpoint_id"])
          map.putString("message", entry["message"])
          array.pushMap(map)
        }
      }
      promise.resolve(array)
    } catch (e: Exception) {
      promise.reject("DEBUG_TEST_ERROR", e.message ?: "unknown", e)
    }
  }

  /** Verify Android can decode the received file as an image (displayable). */
  @ReactMethod
  fun decodeImage(path: String, promise: Promise) {
    try {
      ensureDebuggable()
      val file = File(path)
      if (!file.exists()) throw IllegalStateException("File not found: $path")
      val bounds = BitmapFactory.Options()
      bounds.inJustDecodeBounds = true
      BitmapFactory.decodeFile(path, bounds)
      val decoded = BitmapFactory.decodeFile(path)
        ?: throw IllegalStateException("BitmapFactory could not decode image")
      val map = Arguments.createMap()
      map.putBoolean("ok", true)
      map.putInt("width", decoded.width)
      map.putInt("height", decoded.height)
      map.putInt("bounds_width", bounds.outWidth)
      map.putInt("bounds_height", bounds.outHeight)
      decoded.recycle()
      promise.resolve(map)
    } catch (e: Exception) {
      promise.reject("DECODE_IMAGE_ERROR", e.message ?: "unknown", e)
    }
  }
}
