package com.weiqi.app.debug

import android.os.SystemClock

/**
 * 文件选择器生命周期诊断。
 *
 * 只在文件选择器打开到返回这一小段时间内采集最多 20 条内存记录。
 * 不写 Logcat/文件，不调用 Logger，不访问 GeckoView 或 JS。
 */
object FilePickerDiagnostics {
    private const val MAX_ENTRIES = 20
    private val lock = Any()
    private val entries = mutableListOf<String>()

    @Volatile
    private var capturing = false
    private var sawResume = false
    private var sawResult = false

    fun begin(source: String, state: String) {
        synchronized(lock) {
            capturing = true
            sawResume = false
            sawResult = false
            entries.clear()
            appendLocked("picker.launch", "source=$source;$state")
        }
    }

    fun lifecycle(event: String, state: String) {
        if (!capturing) return
        synchronized(lock) {
            if (!capturing) return
            appendLocked(event, state)
            if (event == "activity.resume") sawResume = true
            finishIfCompleteLocked()
        }
    }

    fun activityResult(requestCode: Int, resultCode: Int, dataPresent: Boolean, state: String) {
        if (!capturing) return
        synchronized(lock) {
            if (!capturing) return
            appendLocked(
                "activity.result",
                "request=$requestCode;result=$resultCode;data=$dataPresent;$state"
            )
            if (requestCode == 1001 || requestCode == 1002) sawResult = true
            finishIfCompleteLocked()
        }
    }

    fun snapshot(): List<String> = synchronized(lock) { entries.toList() }

    private fun finishIfCompleteLocked() {
        if (sawResume && sawResult) capturing = false
    }

    private fun appendLocked(event: String, state: String) {
        if (entries.size >= MAX_ENTRIES) entries.removeAt(0)
        entries.add("${SystemClock.elapsedRealtime()}|P2P-DIAG|$event|$state")
    }
}
