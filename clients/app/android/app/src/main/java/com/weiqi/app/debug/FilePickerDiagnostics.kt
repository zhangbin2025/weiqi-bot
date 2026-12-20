package com.weiqi.app.debug

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock

/**
 * Low-overhead, in-memory diagnostics for Android's external file picker lifecycle.
 * Entries are exported only when DebugBridge.getLogs() is called.
 */
object FilePickerDiagnostics {
    private const val MAX_ENTRIES = 48
    private val entries = mutableListOf<String>()
    private var operationId = 0
    private var activeOperation = false
    private var sawResume = false
    private var sawResult = false

    @Synchronized
    fun begin(activity: Activity, source: String, sessionOpen: Boolean) {
        operationId += 1
        activeOperation = true
        sawResume = false
        sawResult = false

        val packageInfo = try {
            activity.packageManager.getPackageInfo(activity.packageName, 0)
        } catch (_: Exception) {
            null
        }
        val powerManager = activity.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val installInfo = buildString {
            append("version=").append(packageInfo?.versionName ?: "unknown")
            append(",versionCode=").append(packageInfo?.versionCode ?: -1)
            append(",firstInstallEpochMs=").append(packageInfo?.firstInstallTime ?: -1L)
            append(",lastUpdateEpochMs=").append(packageInfo?.lastUpdateTime ?: -1L)
            append(",sdk=").append(Build.VERSION.SDK_INT)
            append(",manufacturer=").append(Build.MANUFACTURER)
            append(",model=").append(Build.MODEL)
            append(",powerSave=").append(powerManager?.isPowerSaveMode ?: false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val ignoringOptimizations = try {
                    powerManager?.isIgnoringBatteryOptimizations(activity.packageName) ?: false
                } catch (_: SecurityException) {
                    false
                }
                append(",ignoringBatteryOptimizations=").append(ignoringOptimizations)
            }
        }
        add("picker.begin", "source=$source sessionOpen=$sessionOpen changingConfig=${activity.isChangingConfigurations} finishing=${activity.isFinishing} $installInfo")
    }

    @Synchronized
    fun record(event: String, details: String) {
        if (!activeOperation) return
        add(event, details)
        when (event) {
            "activity.resume" -> sawResume = true
            "activity.result" -> sawResult = true
        }
        if (sawResume && sawResult) activeOperation = false
    }

    @Synchronized
    fun snapshot(): List<String> = entries.toList()

    @Synchronized
    fun clear() {
        entries.clear()
    }

    @Synchronized
    private fun add(event: String, details: String) {
        // Keep the normal log envelope parseable; elapsedMs is monotonic and must
        // never be mistaken for a Unix timestamp.
        val item = "${System.currentTimeMillis()}|INFO|P2P-DIAG|elapsedMs=${SystemClock.elapsedRealtime()}|operation=$operationId|event=$event|$details"
        if (entries.size >= MAX_ENTRIES) entries.removeAt(0)
        entries.add(item)
    }
}
