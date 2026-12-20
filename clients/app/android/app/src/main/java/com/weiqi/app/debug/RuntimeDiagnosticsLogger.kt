package com.weiqi.app.debug

import android.app.ActivityManager
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import com.weiqi.app.util.Logger

/**
 * Collects Android power, process and network state for file-picker diagnostics.
 * All output goes through Logger -> DebugBridge and is available from /debug.
 */
class RuntimeDiagnosticsLogger(private val context: Context) {
    companion object {
        private const val TAG = "RuntimeDiagnostics"
    }

    fun log(event: String, sessionOpen: Boolean?, pickerPending: Boolean) {
        try {
            val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
            val plugged = battery?.getIntExtra(BatteryManager.EXTRA_PLUGGED, -1) ?: -1
            val powerSource = when (plugged) {
                0 -> "battery"
                BatteryManager.BATTERY_PLUGGED_USB -> "usb"
                BatteryManager.BATTERY_PLUGGED_AC -> "ac"
                BatteryManager.BATTERY_PLUGGED_WIRELESS -> "wireless"
                else -> "unknown($plugged)"
            }
            val batteryLevel = battery?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
            val batteryScale = battery?.getIntExtra(BatteryManager.EXTRA_SCALE, -1) ?: -1
            val powerManager = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
            val deviceIdle = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                powerManager?.isDeviceIdleMode
            } else {
                null
            }
            val processInfo = ActivityManager.RunningAppProcessInfo()
            ActivityManager.getMyMemoryState(processInfo)

            val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val capabilities = connectivity?.activeNetwork?.let { connectivity.getNetworkCapabilities(it) }
            val transports = mutableListOf<String>()
            if (capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true) transports.add("wifi")
            if (capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) == true) transports.add("cellular")
            if (capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) == true) transports.add("ethernet")
            if (capabilities?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true) transports.add("vpn")

            Logger.i(
                TAG,
                "Runtime diagnostics: event=$event powerSource=$powerSource plugged=$plugged " +
                    "battery=$batteryLevel/$batteryScale powerSave=${powerManager?.isPowerSaveMode} " +
                    "interactive=${powerManager?.isInteractive} deviceIdle=$deviceIdle " +
                    "processImportance=${processInfo.importance} network=${transports.joinToString(",")} " +
                    "networkValidated=${capabilities?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)} " +
                    "sessionOpen=$sessionOpen pickerPending=$pickerPending"
            )
        } catch (e: Exception) {
            Logger.w(TAG, "Failed to collect runtime diagnostics for event=$event", e)
        }
    }
}
