package com.disastermesh.meshtransport

import android.content.Context
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.util.Log
import androidx.annotation.VisibleForTesting
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.WritableMap
import com.google.android.gms.nearby.Nearby
import com.google.android.gms.nearby.connection.AdvertisingOptions
import com.google.android.gms.nearby.connection.ConnectionInfo
import com.google.android.gms.nearby.connection.ConnectionLifecycleCallback
import com.google.android.gms.nearby.connection.ConnectionResolution
import com.google.android.gms.nearby.connection.ConnectionsClient
import com.google.android.gms.nearby.connection.DiscoveryOptions
import com.google.android.gms.nearby.connection.DiscoveredEndpointInfo
import com.google.android.gms.nearby.connection.EndpointDiscoveryCallback
import com.google.android.gms.nearby.connection.Payload
import com.google.android.gms.nearby.connection.PayloadCallback
import com.google.android.gms.nearby.connection.PayloadTransferUpdate
import com.google.android.gms.nearby.connection.Strategy
import com.google.android.gms.tasks.OnFailureListener
import com.google.android.gms.tasks.OnSuccessListener
import java.io.File
import java.security.MessageDigest
import java.security.NoSuchAlgorithmException
import java.util.concurrent.ConcurrentHashMap
import android.content.ContentResolver

/**
 * DisasterMesh Kotlin native module (Phase 3, milestone 3C + Phase 2 FILE transfer).
 *
 * Wraps Google's Nearby Connections API (P2P_CLUSTER strategy) as a React
 * Native module. All operations map to real physical communication via
 * Bluetooth/Wi-Fi — there is no simulated transport here.
 *
 * Events are emitted to JS through the React Native DeviceEventManager under
 * the event name "MeshTransportEvent".
 *
 * Registered via MeshTransportPackage (ReactPackage). Compatible with both
 * Classic and New Architectures (extends ReactContextBaseJavaModule).
 *
 * Nearby Connections 19.1.0 API signatures used:
 *   startAdvertising(String localEndpointId, String serviceId, ConnectionLifecycleCallback, AdvertisingOptions)
 *   startDiscovery(String localEndpointId, EndpointDiscoveryCallback, DiscoveryOptions)
 *   requestConnection(String localEndpointId, String remoteEndpointId, ConnectionLifecycleCallback)
 *   acceptConnection(String endpointId, PayloadCallback)
 *   rejectConnection(String endpointId)
 *   disconnectFromEndpoint(String endpointId)
 *   sendPayload(String endpointId, Payload)
 *
 * Phase 2 FILE transfer:
 *   - sendFile(endpointId, localFilePath, transferId) sends a FILE payload
 *   - cancelFileTransfer(endpointId, transferId) cancels an in-progress transfer
 *   - Incoming FILE payloads are stored by payload ID and associated with endpoint
 *   - Progress events are throttled to avoid flooding the RN bridge
 *   - onPayloadTransferUpdate handles SUCCESS/ERROR/CANCELED for FILE transfers
 */

class MeshTransportModule(
  context: ReactApplicationContext
) : ReactContextBaseJavaModule(context) {

  private val connectionsClient: ConnectionsClient by lazy {
    Nearby.getConnectionsClient(reactApplicationContext)
  }

  companion object {
    private const val TAG = "MeshTransport"
    private const val PROGRESS_THROTTLE_MS = 250L
  }

  /** Service ID used for advertising/discovery. Must match on both devices. */
  @VisibleForTesting
  internal val serviceId = "disastermesh-mesh-v1"

  /** Locally generated device id. Persisted elsewhere; here derived once. */
  @VisibleForTesting
  internal val nodeId: String = java.util.UUID.randomUUID().toString()

  /** endpointId -> deviceId for connected endpoints. */
  private val connectedDevices = ConcurrentHashMap<String, String>()

  /** endpointId -> advertised endpoint name while a connection is being established. */
  private val pendingEndpointNames = ConcurrentHashMap<String, String>()

  /** endpointId -> payload listener callbacks forwarded to JS. */
  private val messageListeners = ConcurrentHashMap<String, (String) -> Unit>()

  /** transferId -> endpointId mapping for active transfers. */
  private val activeTransfers = ConcurrentHashMap<String, String>()

  /** transferId -> payloadId mapping for outgoing transfers (for cancellation). */
  private val outgoingTransferPayloads = ConcurrentHashMap<String, Long>()

  /** payloadId -> transferId mapping for outgoing transfers (progress attribution). */
  private val outgoingPayloadTransfers = ConcurrentHashMap<Long, String>()

  /** payloadId -> transferId mapping for incoming transfers (from manifest association). */
  internal val incomingTransferIds = ConcurrentHashMap<Long, String>()

  /** payloadId -> endpointId mapping for incoming FILE payloads. */
  internal val incomingPayloads = ConcurrentHashMap<Long, String>()

  /** payloadId -> received file URI string for incoming FILE payloads. */
  internal val incomingPayloadUris = ConcurrentHashMap<Long, String>()

  /** payloadId -> endpointId + transferId pending association (one active per endpoint). */
  internal val pendingIncomingTransfers = ConcurrentHashMap<String, String>() // endpointId -> transferId

  /** transferId -> payloadId mapping for incoming transfers (for verification). */
  private val incomingTransferPayloads = ConcurrentHashMap<String, Long>() // transferId -> payloadId

  /** transferId -> last progress emit timestamp (throttling). */
  private val lastProgressEmit = ConcurrentHashMap<String, Long>()

  /**
   * Debug-only outbound message hook. Set only by the debug-source-set
   * DebugReceiverTestModule; remains null in release builds.
   */
  internal var debugOutgoingInterceptor: ((endpointId: String, message: String) -> Boolean)? = null

  override fun getName(): String = "MeshTransport"

  // Listener count maintained for React Native's NativeEventEmitter contract.
  private var listenerCount = 0

  @ReactMethod
  fun addListener(eventName: String) {
    listenerCount++
  }

  @ReactMethod
  fun removeListeners(count: Int) {
    listenerCount = (listenerCount - count).coerceAtLeast(0)
  }

  // ------------------------------------------------------------------ //
  // Advertising
  // ------------------------------------------------------------------ //

  @ReactMethod
  fun startAdvertising(strategy: String, serviceId: String, promise: Promise) {
    try {
      if (connectedDevices.isNotEmpty()) {
        promise.resolve(true)
        return
      }
      val strat = parseStrategy(strategy)
      val sid = if (serviceId.isNotEmpty()) serviceId else this.serviceId
      connectionsClient.startAdvertising(
        nodeId,
        sid,
        connectionLifecycleCallback,
        AdvertisingOptions(strat)
      )
        .addOnSuccessListener { promise.resolve(true) }
        .addOnFailureListener { e ->
          promise.reject("START_ADVERTISING_ERROR", e.message ?: "unknown", e)
        }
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
  fun startDiscovery(strategy: String, serviceId: String, promise: Promise) {
    try {
      val strat = parseStrategy(strategy)
      val sid = if (serviceId.isNotEmpty()) serviceId else this.serviceId
      connectionsClient.startDiscovery(
        sid,
        endpointDiscoveryCallback,
        DiscoveryOptions(strat)
      )
        .addOnSuccessListener { promise.resolve(true) }
        .addOnFailureListener { e ->
          promise.reject("START_DISCOVERY_ERROR", e.message ?: "unknown", e)
        }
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
      if (connectedDevices.containsKey(endpointId)) {
        promise.resolve(true)
        return
      }
      connectionsClient.requestConnection(
        nodeId,
        endpointId,
        connectionLifecycleCallback
      )
        .addOnSuccessListener { promise.resolve(true) }
        .addOnFailureListener { e ->
          promise.reject("REQUEST_CONNECTION_ERROR", e.message ?: "unknown", e)
        }
    } catch (e: Exception) {
      promise.reject("REQUEST_CONNECTION_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun acceptConnection(endpointId: String, promise: Promise) {
    try {
      if (connectedDevices.containsKey(endpointId)) {
        promise.resolve(true)
        return
      }
      connectionsClient.acceptConnection(endpointId, payloadCallback)
        .addOnSuccessListener { promise.resolve(true) }
        .addOnFailureListener { e ->
          promise.reject("ACCEPT_CONNECTION_ERROR", e.message ?: "unknown", e)
        }
    } catch (e: Exception) {
      promise.reject("ACCEPT_CONNECTION_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun rejectConnection(endpointId: String, promise: Promise) {
    try {
      connectionsClient.rejectConnection(endpointId)
        .addOnSuccessListener {
          connectedDevices.remove(endpointId)
          messageListeners.remove(endpointId)
          promise.resolve(true)
        }
        .addOnFailureListener { e ->
          promise.reject("REJECT_CONNECTION_ERROR", e.message ?: "unknown", e)
        }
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
      val interceptor = debugOutgoingInterceptor
      if (interceptor != null && interceptor(endpointId, message)) {
        promise.resolve(true)
        return
      }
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
  // File transfer (Phase 2)
  // ------------------------------------------------------------------ //

  @ReactMethod
  fun sendFile(endpointId: String, localFilePath: String, transferId: String, promise: Promise) {
    try {
      // Accept both file:// URIs and plain filesystem paths.
      val file = resolveLocalFile(localFilePath)
      if (!file.exists() || !file.canRead()) {
        promise.reject("SEND_FILE_ERROR", "File does not exist or cannot be read: ${file.absolutePath}")
        return
      }
      if (!connectedDevices.containsKey(endpointId)) {
        promise.reject("SEND_FILE_ERROR", "Endpoint is not connected: $endpointId")
        return
      }

      // Track active transfer.
      activeTransfers[transferId] = endpointId

      // Emit started event.
      emitFileEvent("fileTransferStarted", mapOf(
        "transfer_id" to transferId,
        "endpoint_id" to endpointId,
        "bytes_transferred" to 0L,
        "total_bytes" to file.length(),
        "percentage" to 0.0,
        "direction" to "outgoing",
        "status" to "in_progress"
      ))

      // Send the FILE payload.
      val payload: Payload = Payload.fromFile(file)
      // Track payload ID for cancellation and progress attribution.
      outgoingTransferPayloads[transferId] = payload.id
      outgoingPayloadTransfers[payload.id] = transferId
      connectionsClient.sendPayload(endpointId, payload)
        .addOnSuccessListener {
          // Transport accepted the payload. Completion arrives via onPayloadTransferUpdate.
          Log.d(TAG, "sendFile accepted by transport: transferId=$transferId payloadId=${payload.id}")
          promise.resolve(true)
        }
        .addOnFailureListener { e ->
          activeTransfers.remove(transferId)
          outgoingTransferPayloads.remove(transferId)
          outgoingPayloadTransfers.remove(payload.id)
          emitFileEvent("fileTransferFailed", mapOf(
            "transfer_id" to transferId,
            "endpoint_id" to endpointId,
            "bytes_transferred" to 0L,
            "total_bytes" to file.length(),
            "percentage" to 0.0,
            "direction" to "outgoing",
            "status" to "failed",
            "error" to (e.message ?: "unknown")
          ))
          promise.reject("SEND_FILE_ERROR", e.message ?: "unknown", e)
        }
    } catch (e: Exception) {
      activeTransfers.remove(transferId)
      promise.reject("SEND_FILE_ERROR", e.message ?: "unknown", e)
    }
  }

  /**
   * Associate the next incoming FILE payload from an endpoint with a transfer id.
   * Called by JS after the manifest is persisted and before FILE_READY is sent.
   */
  @ReactMethod
  fun prepareIncomingTransfer(endpointId: String, transferId: String, promise: Promise) {
    try {
      pendingIncomingTransfers[endpointId] = transferId
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("PREPARE_TRANSFER_ERROR", e.message ?: "unknown", e)
    }
  }

  @ReactMethod
  fun cancelFileTransfer(endpointId: String, transferId: String, promise: Promise) {
    try {
      activeTransfers.remove(transferId)
      // Cancel the actual in-flight Nearby payload using ConnectionsClient.cancelPayload.
      val outgoingPayloadId = outgoingTransferPayloads.remove(transferId)
      if (outgoingPayloadId != null) {
        outgoingPayloadTransfers.remove(outgoingPayloadId)
        connectionsClient.cancelPayload(outgoingPayloadId)
          .addOnSuccessListener {
            Log.d(TAG, "Payload cancelled successfully: transferId=$transferId payloadId=$outgoingPayloadId")
          }
          .addOnFailureListener { e ->
            Log.w(TAG, "Failed to cancel payload: ${e.message}")
          }
      }
      // Clean up a partial incoming file only if this transfer owned one.
      val incomingPayloadId = incomingTransferPayloads.remove(transferId)
      if (incomingPayloadId != null) {
        incomingPayloads.remove(incomingPayloadId)
        incomingTransferIds.remove(incomingPayloadId)
        incomingPayloadUris.remove(incomingPayloadId)
        lastProgressEmit.remove(incomingPayloadId.toString())
        deleteReceivedPayloadFile(incomingPayloadId)
      }
      emitFileEvent("fileTransferCancelled", mapOf(
        "transfer_id" to transferId,
        "endpoint_id" to endpointId,
        "bytes_transferred" to 0L,
        "total_bytes" to 0L,
        "percentage" to 0.0,
        "direction" to "outgoing",
        "status" to "cancelled"
      ))
      promise.resolve(true)
    } catch (e: Exception) {
      promise.reject("CANCEL_FILE_TRANSFER_ERROR", e.message ?: "unknown", e)
    }
  }

  // ------------------------------------------------------------------ //
  // Nearby Connections callbacks
  // ------------------------------------------------------------------ //

  private val connectionLifecycleCallback = object : ConnectionLifecycleCallback() {
    override fun onConnectionInitiated(endpointId: String, connectionInfo: ConnectionInfo) {
      try {
        val deviceId = connectionInfo.endpointName ?: endpointId
        pendingEndpointNames[endpointId] = deviceId
        if (!connectedDevices.containsKey(endpointId)) {
          connectionsClient.acceptConnection(endpointId, payloadCallback)
        }
        emitEvent("onConnectionInitiated", mapOf<String, Any?>(
          "endpoint_id" to endpointId,
          "device_id" to deviceId,
        ))
      } catch (e: Exception) {
        val message = e.message ?: "accept failed"
        emitEvent("onError", mapOf<String, Any?>("message" to message))
      }
    }

    override fun onConnectionResult(endpointId: String, resolution: ConnectionResolution) {
      if (resolution.status.isSuccess) {
        val pendingName = pendingEndpointNames.remove(endpointId) as String?
        val connectedName = connectedDevices[endpointId] as String?
        val deviceId = pendingName ?: connectedName ?: endpointId
        connectedDevices[endpointId] = deviceId
        emitEvent("onConnectionResult", mapOf<String, Any?>(
          "endpoint_id" to endpointId,
          "status" to "connected",
        ))
      } else {
        pendingEndpointNames.remove(endpointId)
        connectedDevices.remove(endpointId)
        messageListeners.remove(endpointId)
        emitEvent("onConnectionResult", mapOf<String, Any?>(
          "endpoint_id" to endpointId,
          "status" to "rejected",
          "message" to resolution.status.statusMessage,
        ))
      }
    }

    override fun onDisconnected(endpointId: String) {
      pendingEndpointNames.remove(endpointId)
      connectedDevices.remove(endpointId)
      messageListeners.remove(endpointId)
      failTransfersForEndpoint(endpointId, "Disconnected")
      emitEvent("onDisconnected", mapOf<String, Any?>("endpoint_id" to endpointId))
    }
  }

  private val endpointDiscoveryCallback = object : EndpointDiscoveryCallback() {
    override fun onEndpointFound(endpointId: String, info: DiscoveredEndpointInfo) {
      Log.d(TAG, "onEndpointFound callback invoked: endpointId=$endpointId endpointName=${info.endpointName} serviceId=${info.serviceId}")
      emitEvent("onEndpointFound", mapOf<String, Any?>(
        "endpoint_id" to endpointId,
        "device_id" to info.endpointName,
        "service_id" to info.serviceId,
      ))
    }

    override fun onEndpointLost(endpointId: String) {
      // An endpoint that is no longer discoverable may still be connected.
      // Do not clear connection state here; only notify JS.
      emitEvent("onEndpointLost", mapOf<String, Any?>("endpoint_id" to endpointId))
    }
  }

  private val payloadCallback = object : PayloadCallback() {
    override fun onPayloadReceived(endpointId: String, payload: Payload) {
      // Handle BYTES payloads (text messages and manifests).
      payload.asBytes()?.let { bytes ->
        // Nearby Connections limits a single BYTES payload to 256 KB on the wire.
        if (bytes.size > 262144) {
          Log.w(TAG, "Oversized BYTES payload from $endpointId (${bytes.size} bytes) ignored")
          return
        }
        val message = String(bytes, Charsets.UTF_8)
        messageListeners[endpointId]?.invoke(message)
        emitEvent("onMessageReceived", mapOf<String, Any?>(
          "endpoint_id" to endpointId,
          "message" to message,
        ))
      }

      // Handle FILE payloads (incoming media).
      payload.asFile()?.let { filePayload ->
        val payloadId = payload.id
        incomingPayloads[payloadId] = endpointId
        // Link this incoming payload to the transfer id from the persisted manifest.
        val associatedTransferId = pendingIncomingTransfers.remove(endpointId)
        if (associatedTransferId != null) {
          incomingTransferIds[payloadId] = associatedTransferId
          incomingTransferPayloads[associatedTransferId] = payloadId
        }
        // Store the URI supplied by Nearby for ContentResolver access.
        val uri = filePayload.asUri()
        if (uri != null) {
          incomingPayloadUris[payloadId] = uri.toString()
        }
        Log.d(TAG, "Incoming FILE payload received: payloadId=$payloadId endpointId=$endpointId uri=${uri?.toString()}")
      }
    }

    override fun onPayloadTransferUpdate(
      endpointId: String,
      update: PayloadTransferUpdate
    ) {
      val payloadId = update.payloadId

      // Handle incoming FILE payload completion.
      if (incomingPayloads.containsKey(payloadId)) {
        when (update.status) {
          PayloadTransferUpdate.Status.SUCCESS -> {
            if (!incomingPayloads.containsKey(payloadId)) {
              incomingPayloads[payloadId] = endpointId
            }
            handleIncomingFilePayloadSuccess(
              payloadId,
              endpointId,
              update.bytesTransferred,
              update.totalBytes
            )
          }
          PayloadTransferUpdate.Status.FAILURE -> {
            val srcEndpoint = incomingPayloads.remove(payloadId) ?: endpointId
            val incomingTransferId = incomingTransferIds.remove(payloadId) ?: payloadId.toString()
            incomingTransferPayloads.remove(incomingTransferId)
            incomingPayloadUris.remove(payloadId)
            lastProgressEmit.remove(payloadId.toString())
            emitFileEvent("fileTransferFailed", mapOf(
              "transfer_id" to incomingTransferId,
              "endpoint_id" to srcEndpoint,
              "bytes_transferred" to update.bytesTransferred,
              "total_bytes" to update.totalBytes,
              "percentage" to if (update.totalBytes > 0) (update.bytesTransferred.toDouble() / update.totalBytes.toDouble()) * 100.0 else 0.0,
              "direction" to "incoming",
              "status" to "failed",
              "error" to "Transfer error"
            ))
          }
          PayloadTransferUpdate.Status.CANCELED -> {
            val srcEndpoint = incomingPayloads.remove(payloadId) ?: endpointId
            val incomingTransferId = incomingTransferIds.remove(payloadId) ?: payloadId.toString()
            incomingTransferPayloads.remove(incomingTransferId)
            incomingPayloadUris.remove(payloadId)
            lastProgressEmit.remove(payloadId.toString())
            deleteReceivedPayloadFile(payloadId)
            emitFileEvent("fileTransferCancelled", mapOf(
              "transfer_id" to incomingTransferId,
              "endpoint_id" to srcEndpoint,
              "bytes_transferred" to update.bytesTransferred,
              "total_bytes" to update.totalBytes,
              "percentage" to if (update.totalBytes > 0) (update.bytesTransferred.toDouble() / update.totalBytes.toDouble()) * 100.0 else 0.0,
              "direction" to "incoming",
              "status" to "cancelled"
            ))
          }
          else -> {
            // PROGRESS
            val now = System.currentTimeMillis()
            val lastEmit = lastProgressEmit[payloadId.toString()] ?: 0L
            if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
              lastProgressEmit[payloadId.toString()] = now
              val srcEndpoint = incomingPayloads[payloadId] ?: endpointId
              val incomingTransferId = incomingTransferIds[payloadId] ?: payloadId.toString()
              emitFileEvent("fileTransferProgress", mapOf(
                "transfer_id" to incomingTransferId,
                "endpoint_id" to srcEndpoint,
                "bytes_transferred" to update.bytesTransferred,
                "total_bytes" to update.totalBytes,
                "percentage" to if (update.totalBytes > 0) (update.bytesTransferred.toDouble() / update.totalBytes.toDouble()) * 100.0 else 0.0,
                "direction" to "incoming",
                "status" to "in_progress"
              ))
            }
          }
        }
        return
      }

      // Handle outgoing FILE payload progress, attributed by payload id.
      val outgoingTransferId = outgoingPayloadTransfers[payloadId]
      if (outgoingTransferId != null) {
        val epId = activeTransfers[outgoingTransferId] ?: endpointId
        when (update.status) {
          PayloadTransferUpdate.Status.SUCCESS -> {
            activeTransfers.remove(outgoingTransferId)
            outgoingTransferPayloads.remove(outgoingTransferId)
            outgoingPayloadTransfers.remove(payloadId)
            lastProgressEmit.remove(outgoingTransferId)
            emitFileEvent("fileTransferCompleted", mapOf(
              "transfer_id" to outgoingTransferId,
              "endpoint_id" to epId,
              "bytes_transferred" to update.bytesTransferred,
              "total_bytes" to update.totalBytes,
              "percentage" to 100.0,
              "direction" to "outgoing",
              "status" to "completed"
            ))
          }
          PayloadTransferUpdate.Status.FAILURE -> {
            activeTransfers.remove(outgoingTransferId)
            outgoingTransferPayloads.remove(outgoingTransferId)
            outgoingPayloadTransfers.remove(payloadId)
            lastProgressEmit.remove(outgoingTransferId)
            emitFileEvent("fileTransferFailed", mapOf(
              "transfer_id" to outgoingTransferId,
              "endpoint_id" to epId,
              "bytes_transferred" to update.bytesTransferred,
              "total_bytes" to update.totalBytes,
              "percentage" to if (update.totalBytes > 0) (update.bytesTransferred.toDouble() / update.totalBytes.toDouble()) * 100.0 else 0.0,
              "direction" to "outgoing",
              "status" to "failed",
              "error" to "Transfer error"
            ))
          }
          PayloadTransferUpdate.Status.CANCELED -> {
            activeTransfers.remove(outgoingTransferId)
            outgoingTransferPayloads.remove(outgoingTransferId)
            outgoingPayloadTransfers.remove(payloadId)
            lastProgressEmit.remove(outgoingTransferId)
            emitFileEvent("fileTransferCancelled", mapOf(
              "transfer_id" to outgoingTransferId,
              "endpoint_id" to epId,
              "bytes_transferred" to update.bytesTransferred,
              "total_bytes" to update.totalBytes,
              "percentage" to if (update.totalBytes > 0) (update.bytesTransferred.toDouble() / update.totalBytes.toDouble()) * 100.0 else 0.0,
              "direction" to "outgoing",
              "status" to "cancelled"
            ))
          }
          else -> {
            val now = System.currentTimeMillis()
            val lastEmit = lastProgressEmit[outgoingTransferId] ?: 0L
            if (now - lastEmit >= PROGRESS_THROTTLE_MS) {
              lastProgressEmit[outgoingTransferId] = now
              emitFileEvent("fileTransferProgress", mapOf(
                "transfer_id" to outgoingTransferId,
                "endpoint_id" to epId,
                "bytes_transferred" to update.bytesTransferred,
                "total_bytes" to update.totalBytes,
                "percentage" to if (update.totalBytes > 0) (update.bytesTransferred.toDouble() / update.totalBytes.toDouble()) * 100.0 else 0.0,
                "direction" to "outgoing",
                "status" to "in_progress"
              ))
            }
          }
        }
      }
    }
  }

  // ------------------------------------------------------------------ //
  // Helpers
  // ------------------------------------------------------------------ //

  private fun setMapValue(map: WritableMap, key: String, value: Any?) {
    when (value) {
      null -> map.putNull(key)
      is String -> map.putString(key, value)
      is Boolean -> map.putBoolean(key, value)
      is Int -> map.putInt(key, value)
      is Long -> map.putDouble(key, value.toDouble())
      is Double -> map.putDouble(key, value)
      is Float -> map.putDouble(key, value.toDouble())
      else -> map.putString(key, value.toString())
    }
  }

  private fun emitEvent(eventName: String, body: Map<String, Any?>) {
    val reactContext = reactApplicationContext
    val payloadMap = Arguments.createMap()
    payloadMap.putString("type", eventName)
    val inner = Arguments.createMap()
    body.forEach { (k, v) -> setMapValue(inner, k, v) }
    payloadMap.putMap("payload", inner)
    try {
      if (!(reactContext.hasActiveReactInstance() || reactContext.isBridgeless())) {
        Log.w(TAG, "Event emission skipped: no active React instance (event=$eventName)")
        return
      }
      Log.d(TAG, "Event emission attempt: eventName=MeshTransportEvent type=$eventName")
      reactContext.emitDeviceEvent("MeshTransportEvent", payloadMap)
      Log.d(TAG, "Event emission success: type=$eventName")
    } catch (e: Exception) {
      Log.e(TAG, "Event emission failed: eventName=MeshTransportEvent type=$eventName", e)
    }
  }

  private fun emitFileEvent(eventName: String, body: Map<String, Any?>) {
    // Bridge listeners expect onFileTransfer... (capital F), matching the
    // NativeTransportEvent / FileTransferEvent types in src/transport/types.ts.
    val capitalized = if (eventName.isEmpty()) eventName else eventName.substring(0, 1).uppercase() + eventName.substring(1)
    emitEvent("on$capitalized", body)
  }

  private fun parseStrategy(strategy: String): Strategy {
    return when (strategy) {
      "P2P_STAR" -> Strategy.P2P_STAR
      "P2P_POINT_TO_POINT" -> Strategy.P2P_POINT_TO_POINT
      else -> Strategy.P2P_CLUSTER
    }
  }

  /**
   * Compute SHA-256 of a file using streaming MessageDigest.
   * Reads in 64 KB chunks to avoid loading entire file into memory.
   */
  @ReactMethod
  fun computeFileSha256(filePath: String, promise: Promise) {
    try {
      val hash = computeFileSha256Native(filePath)
      promise.resolve(hash)
    } catch (e: Exception) {
      promise.reject("COMPUTE_SHA256_ERROR", e.message ?: "unknown", e)
    }
  }

  /**
   * Production incoming FILE completion: copy the payload file into app-managed
   * storage through ContentResolver, compute real size and SHA-256, then emit
   * fileTransferCompleted to JS. Used by Nearby onPayloadTransferUpdate SUCCESS
   * and by the debug-only receiver test module.
   */
  internal fun handleIncomingFilePayloadSuccess(
    payloadId: Long,
    endpointId: String,
    bytesTransferred: Long,
    totalBytes: Long
  ) {
    val srcEndpoint = incomingPayloads.remove(payloadId) ?: endpointId
    val incomingTransferId = incomingTransferIds.remove(payloadId) ?: payloadId.toString()
    incomingTransferPayloads.remove(incomingTransferId)
    val uriString = incomingPayloadUris.remove(payloadId)
    lastProgressEmit.remove(payloadId.toString())
    val copied = copyIncomingPayloadToAppStorage(payloadId, uriString, totalBytes)
    emitFileEvent("fileTransferCompleted", mapOf(
      "transfer_id" to incomingTransferId,
      "endpoint_id" to srcEndpoint,
      "bytes_transferred" to bytesTransferred,
      "total_bytes" to copied.fileSize,
      "percentage" to 100.0,
      "direction" to "incoming",
      "status" to "completed",
      "payload_id" to payloadId,
      "local_path" to (copied.localPath ?: ""),
      "sha256" to (copied.sha256 ?: ""),
      "file_size" to copied.fileSize
    ))
  }

  private data class IncomingCopyResult(
    val localPath: String?,
    val sha256: String?,
    val fileSize: Long
  )

  /**
   * Production URI-reading and file-copy method for incoming FILE payloads.
   * Opens the content:// (or other ContentResolver-supported) URI supplied by
   * Nearby, streams it into app-managed filesDir/attachments/received_<id>,
   * and computes the real size and streaming SHA-256 of the copied file.
   */
  private fun copyIncomingPayloadToAppStorage(
    payloadId: Long,
    uriString: String?,
    fallbackSize: Long
  ): IncomingCopyResult {
    var localPath: String? = null
    var sha256: String? = null
    var fileSize: Long = fallbackSize
    val attachmentsDir = File(reactApplicationContext.filesDir, "attachments")
    val destFile = File(attachmentsDir, "received_${payloadId}")
    try {
      if (!attachmentsDir.exists()) {
        attachmentsDir.mkdirs()
      }
      val uri = if (uriString != null) Uri.parse(uriString) else null
      if (uri != null) {
        val contentResolver: ContentResolver = reactApplicationContext.contentResolver
        val inputStream = contentResolver.openInputStream(uri)
        if (inputStream != null) {
          // Stream copy to avoid loading entire file into memory.
          destFile.outputStream().use { out ->
            inputStream.use { inp ->
              val buffer = ByteArray(64 * 1024)
              var bytesRead: Int
              while (inp.read(buffer).also { bytesRead = it } != -1) {
                out.write(buffer, 0, bytesRead)
              }
            }
          }
          // Compute SHA-256 using streaming MessageDigest.
          sha256 = computeFileSha256Native(destFile.absolutePath)
          fileSize = destFile.length()
          localPath = destFile.absolutePath
        }
      }
    } catch (e: Exception) {
      Log.e(TAG, "Failed to copy received file: ${e.message}", e)
      // Clean up partial file on error.
      try {
        if (destFile.exists()) destFile.delete()
      } catch (cleanup: Exception) {
        Log.w(TAG, "Failed to delete partial file: ${cleanup.message}")
      }
      localPath = null
      sha256 = null
      fileSize = fallbackSize
    }
    return IncomingCopyResult(localPath, sha256, fileSize)
  }

  /**
   * Internal helper: compute SHA-256 of a file using streaming MessageDigest.
   */
  /** Resolve a file:// URI or plain filesystem path to a readable File. */
  private fun resolveLocalFile(pathOrUri: String): File {
    if (pathOrUri.startsWith("file://")) {
      val path = Uri.parse(pathOrUri).path
      return File(path ?: pathOrUri.removePrefix("file://"))
    }
    return File(pathOrUri)
  }

  private fun computeFileSha256Native(filePath: String): String {
    val file = resolveLocalFile(filePath)
    if (!file.exists() || !file.canRead()) {
      throw Exception("File does not exist or cannot be read: ${file.absolutePath}")
    }
    val digest = MessageDigest.getInstance("SHA-256")
    val buffer = ByteArray(64 * 1024)
    var bytesRead: Int
    file.inputStream().use { input ->
      while (input.read(buffer).also { bytesRead = it } != -1) {
        digest.update(buffer, 0, bytesRead)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }

  /** Register a per-endpoint message listener (called from the TS bridge). */
  fun setMessageListener(endpointId: String, listener: (String) -> Unit) {
    messageListeners[endpointId] = listener
  }

  /** Check whether Bluetooth is available/enabled (best-effort). */
  /** Delete a partial incoming FILE payload from app-managed storage. */
  private fun deleteReceivedPayloadFile(payloadId: Long) {
    try {
      val f = File(File(reactApplicationContext.filesDir, "attachments"), "received_$payloadId")
      if (f.exists()) f.delete()
    } catch (e: Exception) {
      Log.w(TAG, "Failed to delete received payload file: ${e.message}")
    }
  }

  /** Fail and clean up every active transfer tied to an endpoint. */
  private fun failTransfersForEndpoint(endpointId: String, reason: String) {
    pendingEndpointNames.remove(endpointId)
    pendingIncomingTransfers.remove(endpointId)
    val incomingIds = incomingPayloads.entries.filter { it.value == endpointId }.map { it.key }
    for (payloadId in incomingIds) {
      incomingPayloads.remove(payloadId)
      val transferId = incomingTransferIds.remove(payloadId) ?: payloadId.toString()
      incomingTransferPayloads.remove(transferId)
      incomingPayloadUris.remove(payloadId)
      lastProgressEmit.remove(payloadId.toString())
      deleteReceivedPayloadFile(payloadId)
      emitFileEvent("fileTransferFailed", mapOf(
        "transfer_id" to transferId,
        "endpoint_id" to endpointId,
        "bytes_transferred" to 0L,
        "total_bytes" to 0L,
        "percentage" to 0.0,
        "direction" to "incoming",
        "status" to "failed",
        "error" to reason
      ))
    }
    val outgoingIds = activeTransfers.entries.filter { it.value == endpointId }.map { it.key }
    for (transferId in outgoingIds) {
      activeTransfers.remove(transferId)
      val payloadId = outgoingTransferPayloads.remove(transferId)
      if (payloadId != null) {
        outgoingPayloadTransfers.remove(payloadId)
        lastProgressEmit.remove(transferId)
      }
      emitFileEvent("fileTransferFailed", mapOf(
        "transfer_id" to transferId,
        "endpoint_id" to endpointId,
        "bytes_transferred" to 0L,
        "total_bytes" to 0L,
        "percentage" to 0.0,
        "direction" to "outgoing",
        "status" to "failed",
        "error" to reason
      ))
    }
  }

  @ReactMethod
  fun isBluetoothAvailable(promise: Promise) {
    val adapter = android.bluetooth.BluetoothAdapter.getDefaultAdapter()
    promise.resolve(adapter != null && adapter.isEnabled)
  }

  /** Check whether Wi-Fi is available/enabled (best-effort). */
  @ReactMethod
  fun isWifiAvailable(promise: Promise) {
    val wifi = reactApplicationContext.getSystemService(Context.WIFI_SERVICE) as android.net.wifi.WifiManager
    promise.resolve(wifi.isWifiEnabled)
  }
}
