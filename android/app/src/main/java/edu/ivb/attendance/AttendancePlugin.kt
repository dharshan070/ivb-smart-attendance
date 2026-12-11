package edu.ivb.attendance

import android.Manifest
import android.os.Build
import android.webkit.CookieManager
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

/**
 * The whole bridge between the web app and the native layer. Three methods, and none of them
 * carries a secret in either direction.
 *
 * WHAT CROSSES, EXACTLY:
 *
 *   web -> native   a lecture id (a UUID the student's own screen already displays)
 *   native -> web   a device id (a random UUID that proves nothing on its own)
 *
 * The session cookie does NOT cross. JavaScript cannot read it — it is httpOnly — and the
 * native side deliberately never hands it back. The service fetches it from the WebView's own
 * cookie jar at the moment of each beat.
 *
 * There is no method here that could make a student present, extend an interval, or report a
 * duration. `start` asks a service to begin doing what the browser was already doing, and the
 * server remains the only thing that decides what any of it is worth.
 */
@CapacitorPlugin(
    name = "Attendance",
    permissions = [
        Permission(strings = [Manifest.permission.POST_NOTIFICATIONS], alias = "notifications"),
    ],
)
class AttendancePlugin : Plugin() {

    /**
     * Begin native background heartbeats for a lecture the server has ALREADY accepted.
     *
     * The web layer calls this only after `/api/attendance/punch-in` returned 200 — which
     * means the verification chain passed and, for a face-required lecture, a real face check
     * was recorded. Calling it at any other time achieves nothing: the first beat would be
     * refused by the same server that refuses the browser.
     */
    @PluginMethod
    fun start(call: PluginCall) {
        val lectureId = call.getString("lectureId")
        if (lectureId.isNullOrBlank()) {
            call.reject("lectureId is required")
            return
        }

        // Make sure the cookie the service is about to read is actually on disk, not sitting
        // in the WebView's in-memory buffer.
        runCatching { CookieManager.getInstance().flush() }

        if (needsNotificationPermission()) {
            // Ask once. Whatever the answer, the service still starts — see the callback.
            bridge.saveCall(call)
            requestPermissionForAlias("notifications", call, "afterNotificationPermission")
            return
        }

        launch(call, lectureId)
    }

    /**
     * The student refusing notifications must not cost them attendance.
     *
     * A foreground service still runs without POST_NOTIFICATIONS; its notification simply is
     * not displayed. Refusing to start would punish a privacy choice by silently reducing
     * someone's attendance, so we start either way and record what happened.
     */
    @PermissionCallback
    private fun afterNotificationPermission(call: PluginCall) {
        val lectureId = call.getString("lectureId")
        if (lectureId.isNullOrBlank()) {
            call.reject("lectureId is required")
            return
        }
        launch(call, lectureId)
    }

    private fun launch(call: PluginCall, lectureId: String) {
        AttendanceHeartbeatService.start(context, lectureId)
        call.resolve(JSObject().put("started", true))
    }

    /** Stop beating. Called on punch-out, and whenever the server says the session is over. */
    @PluginMethod
    fun stop(call: PluginCall) {
        AttendanceHeartbeatService.stop(context)
        call.resolve(JSObject().put("stopped", true))
    }

    /**
     * This device's id for the EXISTING device-binding check.
     *
     * It plays exactly the role `browserDeviceId()` plays on the web: a stable random string
     * that the server peppers into a fingerprint and compares against the one device the
     * student is bound to. It is not a secret, it is not a credential, and sending a made-up
     * one produces a fingerprint that matches nothing — which is a refusal.
     *
     * Nothing about the server-side check changes. The native app is simply a client that
     * remembers its id more reliably than localStorage does.
     */
    @PluginMethod
    fun getDeviceId(call: PluginCall) {
        val id = SessionStore.of(context).deviceId()
        call.resolve(JSObject().put("deviceId", id))
    }

    private fun needsNotificationPermission(): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            getPermissionState("notifications") != com.getcapacitor.PermissionState.GRANTED
}
