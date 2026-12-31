package com.disastermesh.meshtransport

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import java.io.File
import java.io.FileNotFoundException

/**
 * Debug-source-set only test ContentProvider. It exposes files under
 * filesDir/dm_content_provider_payloads through real content:// URIs so the
 * production ContentResolver-based incoming file-copy method can be tested
 * with the same URI scheme that Google Nearby FILE payloads supply.
 *
 * Not included in release builds (declared only in src/debug manifest).
 */
class DebugReceiverContentProvider : ContentProvider() {

  companion object {
    const val AUTHORITY = "com.disastermesh.mobile.debug.receiver-test"

    fun payloadDir(context: Context): File {
      val dir = File(context.filesDir, "dm_content_provider_payloads")
      if (!dir.exists()) dir.mkdirs()
      return dir
    }

    fun contentUriFor(name: String): Uri {
      return Uri.Builder()
        .scheme("content")
        .authority(AUTHORITY)
        .appendPath(name)
        .build()
    }
  }

  override fun onCreate(): Boolean = true

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    val ctx = context ?: throw FileNotFoundException("ContentProvider context is null")
    val name = uri.lastPathSegment ?: throw FileNotFoundException("Missing file name")
    if (name.isEmpty() || name.contains("/") || name.contains("..")) {
      throw FileNotFoundException("Invalid test content name: $name")
    }
    val file = File(payloadDir(ctx), name)
    if (!file.exists() || !file.isFile) {
      throw FileNotFoundException("No such test content: $name")
    }
    return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
  }

  override fun getType(uri: Uri): String = "image/png"

  override fun query(
    uri: Uri,
    projection: Array<out String>?,
    selection: String?,
    selectionArgs: Array<out String>?,
    sortOrder: String?
  ): Cursor? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = null

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

  override fun update(
    uri: Uri,
    values: ContentValues?,
    selection: String?,
    selectionArgs: Array<out String>?
  ): Int = 0
}
