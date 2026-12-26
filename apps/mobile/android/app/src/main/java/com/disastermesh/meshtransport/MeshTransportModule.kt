package com.disastermesh.meshtransport

import android.bluetooth.BluetoothAdapter
import android.content.Context
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import androidx.annotation.NonNull
import androidx.annotation.VisibleForTesting
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.android.gms.nearby.Nearby
import com.google.android.gms.nearby.connection.AdvertisingOptions
import com.google.android.gms.nearby.connection.ConnectionInfo
import com.google.android.gms.nearby.connection.ConnectionLifecycleCallback
import com.google.android.gms.nearby.connection.ConnectionResolution
import com.google.android.gms.nearby.connection.ConnectionsClient
import com.google.android.gms.nearby.connection.DiscoveryOptions
import com.google.android.gms.nearby.connection.EndpointDiscoveryCallback
import com.google.android.gms.nearby.connection.Payload
import com.google.android.gms.nearby.connection.PayloadCallback
import com.google.android.gms.nearby.connection.PayloadTransferUpdate
import com.google.android.gms.nearby.connection.Strategy
import com.google.android.gms.tasks.OnFailureListener
import com.google.android.gms.tasks.OnSuccessListener
import com.google.android.gms.tasks.Task
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

/**
 * DisasterMesh Kotlin native module (Phase 3, milestone 3C).
 *
 * Wraps Google's Nearby Connections API (P2P_CLUSTER strategy) as a React
 * Native module. All operations map to real physical communication via
 * Bluetooth/Wi-Fi — there is no simulated transport here.
 *
 * Events are emitted to JS through the React Native DeviceEventManager under
 * the event name "MeshTransportEvent".
 *
 * TODO (when Android SDK is available):
 *   - Migrate to Turbo Native Module (Codegen) per RN New Architecture.
 *   - Add connection authentication token verification (Nearby auth tokens).
 *   - Add Bluetooth/Wi-Fi enable prompts (may require manual user action).
 */

class MeshTransportModule(
  context: ReactApplicationContext
) : ReactContextBaseJavaModule(context) {

  private val connectionsClient: ConnectionsClient by lazy {
    Nearby.getConnectionsClient(reactApplicationContext)
  }

  /** Service ID used for advertising/discovery. Must match on both devices. */
  @VisibleForTesting
  internal val serviceId = "disastermesh-mesh-v1"

  /** Locally generated device id. Persisted elsewhere; here derived once. */
  @VisibleForTesting
  internal val nodeId: String = java.util.UUID.randomUUID().toString()

  /** endpointId -> deviceId for connected endpoints. */
  private val connectedDevices = ConcurrentHashMap<String, String>()

  /** endpointId -> payload listener callbacks forwarded to JS. */
  private val messageListeners = ConcurrentHashMap<String, (String) -> Unit>()

  override fun getName(): String = "MeshTransport"

  // ------------------------------------------------------------------ //
  // Advertising
  // ------------------------------------------------------------------ //

  @ReactMethod
  fun startAdvertising(strategy: String, promise: Promise) {
    try {
      val strat = parseStrategy(strategy)
      connectionsClient.startAdvertising(
        nodeId,
        serviceId,
        connectionLifecycleCallback,
        AdvertisingOptions(strat)
      )
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("START_ADVERTISING_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun stopAdvertising(promise: Promise) {
    try {
      connectionsClient.stopAdvertising()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("STOP_ADVERTISING_ERROR", e.message ?: "unknown", e)
    }
  }

  // ------------------------------------------------------------------ //
  // Discovery
  // ------------------------------------------------------------------ //

  @ReactMethod
  fun startDiscovery(strategy: String, promise: Promise) {
    try {
      val strat = parseStrategy(strategy)
      connectionsClient.startDiscovery(
        nodeId,
        serviceId,
        endpointDiscoveryCallback,
        DiscoveryOptions(strat)
      )
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("START_DISCOVERY_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun stopDiscovery(promise: Promise) {
    try {
      connectionsClient.stopDiscovery()
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("STOP_DISCOVERY_ERROR", e.message ?: "unknown", e)
    }
  }

  // ------------------------------------------------------------------ //
  // Connection management
  // ------------------------------------------------------------------ //

  @ReactMethod
  fun requestConnection(endpointId: String, promise: Promise) {
    try {
      connectionsClient.requestConnection(endpointId, connectionLifecycleCallback)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("REQUEST_CONNECTION_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun acceptConnection(endpointId: String, promise: Promise) {
    try {
      connectionsClient.acceptConnection(endpointId, payloadCallback)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("ACCEPT_CONNECTION_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun rejectConnection(endpointId: String, promise: Promise) {
    try {
      connectionsClient.rejectConnection(endpointId)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("REJECT_CONNECTION_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun disconnect(endpointId: String, promise: Promise) {
    try {
      connectionsClient.disconnectFromEndpoint(endpointId)
      connectedDevices.remove(endpointId)
      messageListeners.remove(endpointId)
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("DISCONNECT_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun getConnectedDevices(promise: Promise) {
    val array = Arguments.createArray()
    connectedDevices.forEach { endpointId, deviceId ->
      val map = Arguments.createMap()
      map.putString("endpoint_id", endpointId)
      map.putString("device_id", deviceId)
      map.putString("connected_at", java.lang.System.currentTimeMillis().toString())
      array.pushMap(map)
    }
    promise.resolve(array)
  }

  // ------------------------------------------------------------------ //
  // Messaging
  // ------------------------------------------------------------------ //

  @ReactMethod
  fun sendMessage(endpointId: String, message: String, promise: Promise) {
    try {
      val bytes = message.toByteArray(Charsets.UTF_8)
      val payload: Payload = Payload.fromBytes(bytes)
      connectionsClient.sendPayload(endpointId, payload)
        .addOnSuccessListener { promise.resolve(true) }
        .addOnFailureListener { e ->
          promise.reject("SEND_MESSAGE_ERROR", e.message ?: "unknown", e)
        }
    } catch (e: Exception) {
      promise.reject("SEND_MESSAGE_ERROR", e.message ?: "unknown", e)
    }
  }

  // ------------------------------------------------------------------ //
  // Nearby Connections callbacks
  // ------------------------------------------------------------------ //

  private val connectionLifecycleCallback = object : ConnectionLifecycleCallback {
    override fun onConnectionInitiated(endpointId: String, connectionInfo: ConnectionInfo) {
      // Accept incoming connections automatically; JS can reject via rejectConnection.
      try {
        connectionsClient.acceptConnection(endpointId, payloadCallback)
        connectedDevices[endpointId] = connectionInfo.endpointName ?: endpointId
        emitEvent("onConnectionInitiated", mapOf(
          "endpoint_id" to endpointId,
          "device_id" to connectionInfo.endpointName ?: endpointId,
        ))
      } catch (e: Exception) {
        emitEvent("onError", mapOf("message" to e.message ?: "accept failed"))
      }
    }

    override fun onConnectionResult(endpointId: String, resolution: ConnectionResolution) {
      if (resolution.status.isSuccess) {
        emitEvent("onConnectionResult", mapOf(
          "endpoint_id" to endpointId,
          "status" to "connected",
        ))
      } else {
        connectedDevices.remove(endpointId)
        emitEvent("onConnectionResult", mapOf(
          "endpoint_id" to endpointId,
          "status" to "rejected",
          "message" to resolution.status.statusMessage,
        ))
      }
    }

    override fun onDisconnected(endpointId: String) {
      connectedDevices.remove(endpointId)
      messageListeners.remove(endpointId)
      emitEvent("onDisconnected", mapOf("endpoint_id" to endpointId))
    }
  }

  private val endpointDiscoveryCallback = object : EndpointDiscoveryCallback {
    override fun onEndpointFound(endpointId: String, info: com.google.android.gms.nearby.connection.DiscoveredEndpointInfo) {
      emitEvent("onEndpointFound", mapOf(
        "endpoint_id" to endpointId,
        "device_id" to info.endpointName,
        "service_id" to info.serviceId,
      ))
    }

    override fun onEndpointLost(endpointId: String) {
      connectedDevices.remove(endpointId)
      emitEvent("onEndpointLost", mapOf("endpoint_id" to endpointId))
    }
  }

  private val payloadCallback = object : PayloadCallback {
    override fun onPayloadReceived(endpointId: String, payload: Payload) {
      payload.asBytes()?.let { bytes ->
        val message = String(bytes, Charsets.UTF_8)
        messageListeners[endpointId]?.invoke(message)
        emitEvent("onMessageReceived", mapOf(
          "endpoint_id" to endpointId,
          "message" to message,
        ))
      }
    }

    override fun onPayloadTransferUpdate(
      endpointId: String,
      update: PayloadTransferUpdate
    ) {
      // No-op: we only transfer small JSON envelopes.
    }
  }

  // ------------------------------------------------------------------ //
  // Helpers
  // ------------------------------------------------------------------ //

  private fun emitEvent(eventName: String, body: Map<String, Any?>) {
    val reactContext = reactApplicationContext
    if (reactContext.hasActiveCatalystInstance()) {
      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit("MeshTransportEvent", mapOf("type" to eventName, "payload" to body))
    }
  }

  private fun parseStrategy(strategy: String): Strategy {
    return when (strategy) {
      "P2P_STAR" -> Strategy.P2P_STAR
      "P2P_POINT_TO_POINT" -> Strategy.P2P_POINT_TO_POINT
      else -> Strategy.P2P_CLUSTER
    }
  }

  /** Register a per-endpoint message listener (called from the TS bridge). */
  @JvmOverride
  fun setMessageListener(endpointId: String, listener: (String) -> Unit) {
    messageListeners[endpointId] = listener
  }

  /** Check whether Bluetooth is available/enabled (best-effort). */
  @ReactMethod
  fun isBluetoothAvailable(promise: Promise) {
    val adapter = BluetoothAdapter.getDefaultAdapter()
    promise.resolve(adapter != null && adapter.isEnabled)
  }

  /** Check whether Wi-Fi is available/enabled (best-effort). */
  @ReactMethod
  fun isWifiAvailable(promise: Promise) {
    val wifi = reactApplicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    promise.resolve(wifi.isWifiEnabled)
  }
}
