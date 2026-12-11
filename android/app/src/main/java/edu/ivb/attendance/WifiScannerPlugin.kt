package edu.ivb.attendance

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.location.LocationManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.SupplicantState
import android.net.wifi.ScanResult
import android.net.wifi.WifiInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONArray

/** Foreground-only, explicit-scan bridge for the isolated fingerprinting trial. */
@CapacitorPlugin(
    name = "WifiScanner",
    permissions = [
        Permission(strings = [Manifest.permission.ACCESS_FINE_LOCATION], alias = "fineLocation"),
        Permission(strings = [Manifest.permission.NEARBY_WIFI_DEVICES], alias = "nearbyWifi"),
    ],
)
class WifiScannerPlugin : Plugin() {
    @PluginMethod
    fun scan(call: PluginCall) {
        val aliases = if (Build.VERSION.SDK_INT >= 33) arrayOf("fineLocation", "nearbyWifi") else arrayOf("fineLocation")
        if (aliases.any { getPermissionState(it) != com.getcapacitor.PermissionState.GRANTED }) {
            bridge.saveCall(call)
            requestPermissionForAliases(aliases, call, "afterScanPermissions")
            return
        }
        scanWithPermission(call)
    }

    @PermissionCallback
    private fun afterScanPermissions(call: PluginCall) {
        val aliases = if (Build.VERSION.SDK_INT >= 33) arrayOf("fineLocation", "nearbyWifi") else arrayOf("fineLocation")
        if (aliases.any { getPermissionState(it) != com.getcapacitor.PermissionState.GRANTED }) {
            call.resolve(result("permission_denied", false, emptyList()))
            return
        }
        scanWithPermission(call)
    }

    private fun scanWithPermission(call: PluginCall) {
        val manager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        if (manager == null) {
            call.resolve(result("wifi_unavailable", false, emptyList()))
            return
        }
        if (!manager.isWifiEnabled) {
            call.resolve(result("wifi_disabled", false, emptyList()))
            return
        }
        if (!locationServicesEnabled()) {
            call.resolve(result("location_services_disabled", false, emptyList()))
            return
        }

        var finished = false
        var receiver: BroadcastReceiver? = null
        val handler = Handler(Looper.getMainLooper())
        fun finish(updated: Boolean, status: String) {
            if (finished) return
            finished = true
            handler.removeCallbacksAndMessages(call)
            receiver?.let { runCatching { context.unregisterReceiver(it) } }
            runCatching { call.resolve(result(status, updated, manager.scanResults ?: emptyList())) }
        }

        val scanReceiver = object : BroadcastReceiver() {
            override fun onReceive(receiveContext: Context?, intent: Intent?) {
                val updated = intent?.getBooleanExtra(WifiManager.EXTRA_RESULTS_UPDATED, false) == true
                finish(updated, if (updated) "fresh" else "throttled_or_stale")
            }
        }
        receiver = scanReceiver
        val filter = IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION)
        try {
            if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(scanReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            else {
                @Suppress("DEPRECATION")
                context.registerReceiver(scanReceiver, filter)
            }
            val started = manager.startScan()
            if (!started) finish(false, "throttled_or_unavailable")
            else handler.postAtTime({ finish(false, "timeout_cached") }, call, SystemClock.uptimeMillis() + SCAN_TIMEOUT_MS)
        } catch (_: SecurityException) {
            finish(false, "permission_denied")
        } catch (_: RuntimeException) {
            finish(false, "scan_unavailable")
        }
    }

    private fun result(status: String, updated: Boolean, scans: List<ScanResult>): JSObject {
        val manager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val nowElapsedUs = SystemClock.elapsedRealtimeNanos() / 1000L
        val rows = scans.asSequence()
            .filter { !it.BSSID.isNullOrBlank() }
            .distinctBy { it.BSSID.lowercase() }
            .sortedByDescending { it.level }
            .take(MAX_RESULTS)
            .map { scan ->
                val ageMs = ((nowElapsedUs - scan.timestamp).coerceAtLeast(0L) / 1000L).coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
                JSObject().apply {
                    put("bssid", scan.BSSID.lowercase())
                    put("signal_dbm", scan.level)
                    put("frequency_mhz", scan.frequency)
                    put("frequency_band", when (scan.frequency) {
                        in 2400..2500 -> "2.4GHz"
                        in 4900..5895 -> "5GHz"
                        in 5925..7125 -> "6GHz"
                        else -> "unknown"
                    })
                    put("age_ms", ageMs)
                }
            }.toList()
        val connection = connectedWifiInfo(manager)
        val ssid = connection?.ssid?.removeSurrounding("\"", "\"")?.takeIf { it.isNotBlank() && it != "<unknown ssid>" }
        val bssid = connection?.bssid?.lowercase()?.takeIf { it.isNotBlank() && it != "02:00:00:00:00:00" }
        val wifiTransportConnected = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val network = connectivity?.activeNetwork
            network != null && connectivity.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
        } else {
            @Suppress("DEPRECATION")
            connection?.supplicantState == SupplicantState.COMPLETED
        }
        val connectionStatus = when {
            !manager.isWifiEnabled || !wifiTransportConnected -> "disconnected"
            ssid != null && bssid != null -> "connected"
            else -> "unknown"
        }
        val freshAges = scans.map { ((nowElapsedUs - it.timestamp).coerceAtLeast(0L) / 1000L).toInt() }
        // A cohort is only as fresh as its oldest included radio reading.
        val freshness = if (freshAges.isEmpty()) null else freshAges.maxOrNull()
        return JSObject().apply {
            put("status", status)
            put("results_updated", updated)
            put("captured_at", System.currentTimeMillis() - (freshness ?: 0).toLong())
            put("wifi_connection_status", connectionStatus)
            if (freshness == null) put("scan_freshness_ms", org.json.JSONObject.NULL) else put("scan_freshness_ms", freshness)
            if (ssid == null) put("connected_ssid", org.json.JSONObject.NULL) else put("connected_ssid", ssid)
            if (bssid == null) put("connected_bssid", org.json.JSONObject.NULL) else put("connected_bssid", bssid)
            put("measurements", JSONArray(rows))
        }
    }

    private fun connectedWifiInfo(manager: WifiManager?): WifiInfo? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val connectivity = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
            val network = connectivity?.activeNetwork ?: return null
            return connectivity.getNetworkCapabilities(network)?.transportInfo as? WifiInfo
        }
        @Suppress("DEPRECATION")
        return manager?.connectionInfo
    }

    private fun locationServicesEnabled(): Boolean {
        val manager = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) manager.isLocationEnabled else {
            @Suppress("DEPRECATION")
            manager.isProviderEnabled(LocationManager.GPS_PROVIDER) || manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
        }
    }

    companion object {
        private const val MAX_RESULTS = 64
        private const val SCAN_TIMEOUT_MS = 8_000L
    }
}
