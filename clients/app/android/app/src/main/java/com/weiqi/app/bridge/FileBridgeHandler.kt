package com.weiqi.app.bridge

import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.DocumentsContract
import android.content.ActivityNotFoundException
import android.content.pm.PackageManager
import android.webkit.MimeTypeMap
import androidx.core.content.FileProvider
import com.weiqi.app.util.Logger
import android.widget.Toast
import androidx.lifecycle.LifecycleCoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession

/**
 * FileBridgeHandler - 文件桥接处理器
 *
 * 处理 file:* 前缀的桥接消息，提供原生文件保存能力。
 * 目前支持：
 * - file:save - 通过 SAF (Storage Access Framework) 保存文件
 * - file:save-download - 自动保存到 Download/weiqi，不弹出文件选择器
 * - file:open-download - 打开 Download/weiqi 中的指定文件
 *
 * 代码来源：从 backup-master-20260625 的 PromptHandler.handleFilePrompt() 搬移。
 */
class FileBridgeHandler(
    private val activity: Activity,
    private val lifecycleScope: LifecycleCoroutineScope
) : BridgeHandler {

    companion object {
        private const val TAG = "FileBridgeHandler"
        const val SAVE_FILE_REQUEST_CODE = 1002
    }

    override val prefix: String = "file:"

    /** 文件保存请求回调 */
    private var saveFileCallback: ((ExportResult) -> Unit)? = null

    /** 待保存的文件数据 */
    private var pendingSaveData: PendingSaveData? = null

    /** 待保存数据结构 */
    private data class PendingSaveData(
        val filename: String,
        val content: String,  // Base64
        val mimeType: String
    )

    /** 文件保存结果 */
    data class ExportResult(
        val success: Boolean,
        val path: String? = null,
        val error: String? = null
    )

    override fun handle(
        prompt: GeckoSession.PromptDelegate.TextPrompt,
        message: String
    ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse>? {
        try {
            // 解析消息：file:action:json
            val parts = message.split(":", limit = 3)
            if (parts.size < 3) {
                Logger.w(TAG, "Invalid file prompt format: $message")
                return GeckoResult.fromValue(prompt.confirm("{\"error\":\"Invalid format\"}"))
            }

            val action = parts[1]
            val jsonStr = parts[2]

            return when (action) {
                "save" -> handleSave(prompt, jsonStr)
                "save-download" -> handleSaveToDownloads(prompt, jsonStr)
                "open-download" -> handleOpenDownloadedFile(prompt, jsonStr)
                else -> {
                    Logger.w(TAG, "Unknown file action: $action")
                    GeckoResult.fromValue(prompt.confirm("{\"error\":\"Unknown action: $action\"}"))
                }
            }
        } catch (e: Exception) {
            Logger.e(TAG, "Failed to handle file prompt", e)
            return GeckoResult.fromValue(prompt.confirm("{\"error\":\"${e.message}\"}"))
        }
    }

    /**
     * 无交互地保存到公共 Download/weiqi，不启动 SAF 文件选择器。
     * Android 10+ 使用 MediaStore；旧版退回应用专属 Download/weiqi 目录。
     */
    private fun handleSaveToDownloads(
        prompt: GeckoSession.PromptDelegate.TextPrompt,
        jsonStr: String
    ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse> {
        val json = JSONObject(jsonStr)
        val filename = json.getString("filename")
        val content = json.getString("content")
        val mimeType = json.optString("mimeType", "application/octet-stream")
        val result = GeckoResult<GeckoSession.PromptDelegate.PromptResponse>()

        lifecycleScope.launch {
            val exportResult = try {
                withContext(Dispatchers.IO) { writeToDownloads(filename, content, mimeType) }
            } catch (error: Exception) {
                ExportResult(false, error = error.message ?: "文件保存失败")
            }
            if (exportResult.success) {
                Toast.makeText(activity, "已保存到 ${exportResult.path}", Toast.LENGTH_SHORT).show()
            }
            val response = JSONObject().apply {
                put("success", exportResult.success)
                if (exportResult.path != null) put("path", exportResult.path)
                if (exportResult.error != null) put("error", exportResult.error)
            }
            result.complete(prompt.confirm(response.toString()))
        }
        return result
    }

    /** 打开 Download/weiqi 中的具体文件，并向目标应用授予临时读取权限。 */
    private fun handleOpenDownloadedFile(
        prompt: GeckoSession.PromptDelegate.TextPrompt,
        jsonStr: String
    ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse> {
        return try {
            val json = JSONObject(jsonStr)
            val filename = json.getString("filename").trim()
                .replace(Regex("[\\\\/:*?\\\"<>|\\u0000-\\u001F]"), "_")
                .take(120)
                .ifBlank { throw IllegalArgumentException("文件名无效") }
            val requestedMime = json.optString("mimeType", "application/octet-stream")
            val extension = filename.substringAfterLast('.', "")
            val mimeType = if (requestedMime.isBlank() || requestedMime == "application/octet-stream") {
                MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension.lowercase()) ?: "application/octet-stream"
            } else requestedMime

            val uri = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val projection = arrayOf(MediaStore.Downloads._ID)
                val relativePath = Environment.DIRECTORY_DOWNLOADS + "/weiqi/"
                val cursor = activity.contentResolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    projection,
                    "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?",
                    arrayOf(filename, relativePath),
                    null
                )
                val fileUri = cursor?.use {
                    if (it.moveToFirst()) Uri.withAppendedPath(
                        MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                        it.getLong(it.getColumnIndexOrThrow(MediaStore.Downloads._ID)).toString()
                    ) else null
                }
                fileUri ?: throw IllegalStateException("下载目录中找不到文件：$filename")
            } else {
                val directory = File(
                    activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir,
                    "weiqi"
                )
                val file = File(directory, filename).canonicalFile
                if (file.parentFile != directory.canonicalFile || !file.isFile) {
                    throw IllegalStateException("下载目录中找不到文件：$filename")
                }
                FileProvider.getUriForFile(activity, "${activity.packageName}.fileprovider", file)
            }

            val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, mimeType)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                clipData = ClipData.newUri(activity.contentResolver, filename, uri)
            }
            if (activity.packageManager.queryIntentActivities(viewIntent, PackageManager.MATCH_DEFAULT_ONLY).isEmpty()) {
                throw ActivityNotFoundException("没有可打开此文件类型的应用（$mimeType）")
            }
            activity.startActivity(Intent.createChooser(viewIntent, "打开文件"))
            GeckoResult.fromValue(prompt.confirm(
                JSONObject().put("success", true).put("path", filename).toString()
            ))
        } catch (error: Exception) {
            Logger.e(TAG, "Failed to open received file", error)
            GeckoResult.fromValue(prompt.confirm(
                JSONObject().put("success", false)
                    .put("error", error.message ?: "无法打开文件").toString()
            ))
        }
    }

    private fun writeToDownloads(filename: String, base64Content: String, mimeType: String): ExportResult {
        val safeName = filename.trim()
            .replace(Regex("[\\\\/:*?\\\"<>|\\u0000-\\u001F]"), "_")
            .take(120)
            .ifBlank { "download" }
        val bytes = android.util.Base64.decode(base64Content, android.util.Base64.DEFAULT)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val uniqueName = uniqueMediaStoreName(safeName)
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, uniqueName)
                put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/weiqi")
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = activity.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("无法创建下载文件")
            try {
                activity.contentResolver.openOutputStream(uri)?.use { it.write(bytes) }
                    ?: throw IllegalStateException("无法写入下载文件")
                val completed = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
                activity.contentResolver.update(uri, completed, null, null)
                return ExportResult(true, path = "Download/weiqi/$uniqueName")
            } catch (error: Exception) {
                activity.contentResolver.delete(uri, null, null)
                throw error
            }
        }

        val directory = File(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir, "weiqi")
        if (!directory.exists() && !directory.mkdirs()) throw IllegalStateException("无法创建下载目录")
        val destination = File(uniqueFileName(directory, safeName))
        destination.writeBytes(bytes)
        return ExportResult(true, path = destination.absolutePath)
    }
    private fun uniqueMediaStoreName(filename: String): String {
        val extension = filename.substringAfterLast('.', "").let { if (it.isEmpty()) "" else ".$it" }
        val stem = if (extension.isEmpty()) filename else filename.dropLast(extension.length)
        var candidate = filename
        var suffix = 1
        val relativePath = Environment.DIRECTORY_DOWNLOADS + "/weiqi/"
        while (true) {
            val cursor = activity.contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.Downloads._ID),
                "${MediaStore.MediaColumns.DISPLAY_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?",
                arrayOf(candidate, relativePath),
                null
            )
            val exists = cursor?.use { it.moveToFirst() } ?: false
            if (!exists) return candidate
            candidate = "$stem ($suffix)$extension"
            suffix++
        }
    }

    private fun uniqueFileName(directory: File, filename: String): String {
        val extension = filename.substringAfterLast('.', "").let { if (it.isEmpty()) "" else ".$it" }
        val stem = if (extension.isEmpty()) filename else filename.dropLast(extension.length)
        var candidate = File(directory, filename)
        var suffix = 1
        while (candidate.exists()) {
            candidate = File(directory, "$stem ($suffix)$extension")
            suffix++
        }
        return candidate.absolutePath
    }

    /**
     * 处理 file:save — 通过 SAF 保存文件
     *
     * 参数：
     * - filename: 文件名
     * - content: Base64 编码的文件内容
     * - mimeType: MIME 类型（可选，默认 application/octet-stream）
     */
    private fun handleSave(
        prompt: GeckoSession.PromptDelegate.TextPrompt,
        jsonStr: String
    ): GeckoResult<GeckoSession.PromptDelegate.PromptResponse>? {
        // 解析 JSON 参数
        val json = JSONObject(jsonStr)
        val filename = json.getString("filename")
        val content = json.getString("content")  // Base64
        val mimeType = json.optString("mimeType", "application/octet-stream")

        Logger.i(TAG, "file:save - filename=$filename, mimeType=$mimeType")

        // 保存待保存数据
        pendingSaveData = PendingSaveData(filename, content, mimeType)

        // 创建 SAF Intent
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, filename)
        }

        // 创建 GeckoResult 用于异步返回
        val result = GeckoResult<GeckoSession.PromptDelegate.PromptResponse>()

        // 设置回调
        saveFileCallback = { exportResult ->
            try {
                if (exportResult.success) {
                    val response = JSONObject().apply {
                        put("success", true)
                        put("path", exportResult.path)
                    }.toString()
                    result.complete(prompt.confirm(response))
                } else {
                    val response = JSONObject().apply {
                        put("success", false)
                        put("error", exportResult.error ?: "保存失败")
                    }.toString()
                    result.complete(prompt.confirm(response))
                }
            } catch (e: Exception) {
                Logger.e(TAG, "Failed to complete save callback", e)
                result.complete(prompt.confirm("{\"error\":\"${e.message}\"}"))
            }
            saveFileCallback = null
            pendingSaveData = null
        }

        // 启动 SAF。返回时由 MainActivity 跳过一次 GeckoView session 重挂载，
        // 避免文件保存对话框打断页面中的 WebRTC DataChannel。
        try {
            (activity as? com.weiqi.app.MainActivity)?.markExternalFilePickerLaunch()
            activity.startActivityForResult(intent, SAVE_FILE_REQUEST_CODE)
        } catch (e: Exception) {
            (activity as? com.weiqi.app.MainActivity)?.clearExternalFilePickerLaunch()
            Logger.e(TAG, "Failed to start SAF", e)
            saveFileCallback = null
            pendingSaveData = null
            return GeckoResult.fromValue(prompt.confirm("{\"error\":\"无法打开文件保存对话框\"}"))
        }

        return result
    }

    /**
     * 处理 SAF 返回结果
     *
     * 在 PromptHandler.onActivityResult() 中调用
     */
    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode != SAVE_FILE_REQUEST_CODE) return

        if (resultCode == Activity.RESULT_OK && data != null && data.data != null) {
            val uri = data.data!!
            val saveData = pendingSaveData

            if (saveData != null) {
                // 写入文件
                val exportResult = writeToFile(uri, saveData.content, saveData.mimeType)
                saveFileCallback?.invoke(exportResult)
            } else {
                Logger.e(TAG, "No pending save data")
                saveFileCallback?.invoke(ExportResult(false, error = "无待保存数据"))
            }
        } else {
            // 用户取消
            Logger.i(TAG, "SAF cancelled by user")
            saveFileCallback?.invoke(ExportResult(false, error = "用户取消"))
        }
    }

    /**
     * 将 Base64 内容写入 SAF Uri
     */
    private fun writeToFile(uri: Uri, base64Content: String, mimeType: String): ExportResult {
        try {
            // 解码 Base64
            val bytes = android.util.Base64.decode(base64Content, android.util.Base64.DEFAULT)

            // 写入文件
            activity.contentResolver.openOutputStream(uri)?.use { output ->
                output.write(bytes)
            }

            // 获取文件名
            val fileName = uri.lastPathSegment ?: "unknown"
            Logger.i(TAG, "File saved successfully: $fileName")

            // 显示成功提示
            lifecycleScope.launch {
                Toast.makeText(activity, "已保存到: $fileName", Toast.LENGTH_SHORT).show()
            }

            return ExportResult(true, path = uri.toString())
        } catch (e: Exception) {
            Logger.e(TAG, "Failed to write file", e)
            lifecycleScope.launch {
                Toast.makeText(activity, "保存失败: ${e.message}", Toast.LENGTH_SHORT).show()
            }
            return ExportResult(false, error = e.message ?: "写入失败")
        }
    }
}
