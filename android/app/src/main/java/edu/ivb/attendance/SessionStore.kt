package edu.ivb.attendance

import android.content.Context
import android.content.SharedPreferences
import android.os.SystemClock
import java.util.UUID
import kotlin.math.abs

/**
 * The only thing this app stores on the device.
 *
 * Two values, neither of them a secret:
 *
 *   device_id   a random UUID, generated once, used for the existing device-binding check
 *   lecture_id  which lecture the service is currently beating for, so the OS can restart it
 *
 * WHY NOT EncryptedSharedPreferences: the device id is not a secret and is never treated as
 * one. The server peppers and hashes it (`deviceFingerprint` -> `ivb_check_student_device`),
 * so possessing it grants nothing — an unrecognised id is refused exactly like an absent one,
 * and a *recognised* one still has to arrive with a correct PIN and pass the whole chain.
 * App-private storage already excludes every other app on a non-rooted device. The only actor
 * who can read this file is the owner of the phone, who is the person it identifies. Encrypting
 * it would add a dependency and change nothing about who can read what.
 *
 * NOTHING ELSE IS STORED. No session cookie (that stays in the WebView's own jar, read fresh
 * on every beat), no server credential, no attendance number, and above all no duration —
 * see the note in HeartbeatClient about why a local clock is never persisted.
 */
class SessionStore private constructor(private val prefs: SharedPreferences) {

    companion object {
        private const val FILE = "ivb_attendance"
        private const val KEY_DEVICE_ID = "device_id"
        private const val KEY_LECTURE_ID = "lecture_id"
        private const val KEY_BOOT_MARKER = "boot_marker"

        /**
         * How far the boot marker may drift before we call it a different boot.
         *
         * `currentTimeMillis` and `elapsedRealtime` advance independently — NTP corrections,
         * suspend accounting and clock adjustments all nudge the difference by seconds over a
         * long day. A minute of tolerance absorbs that comfortably while still being far
         * smaller than any real reboot, which resets elapsedRealtime to zero and moves the
         * marker by however long the device had been running.
         */
        private const val BOOT_TOLERANCE_MS = 60_000L

        fun of(context: Context): SessionStore =
            SessionStore(context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE))

        /**
         * Approximate wall-clock time at which this device booted.
         *
         * Reboot resets `elapsedRealtime` to zero, so this value jumps. That jump is how we
         * detect a reboot without a BOOT_COMPLETED receiver — which we deliberately do not
         * have, because attendance must never resume by itself after a restart.
         */
        fun bootMarker(): Long = System.currentTimeMillis() - SystemClock.elapsedRealtime()
    }

    /**
     * This device's identity for the existing binding check.
     *
     * Generated once and kept. It plays exactly the role `browserDeviceId()` plays on the web —
     * a stable random string the server turns into a fingerprint — and it is more durable than
     * localStorage, which a student can clear from browser settings without meaning to.
     *
     * Uninstalling the app clears it, so a reinstall produces a new id and one more staff
     * approval. That is the same closed failure direction the web has, and it is intended.
     */
    @Synchronized
    fun deviceId(): String {
        prefs.getString(KEY_DEVICE_ID, null)?.let { return it }
        val fresh = UUID.randomUUID().toString()
        prefs.edit().putString(KEY_DEVICE_ID, fresh).apply()
        return fresh
    }

    /** Remember what the service is beating for, so the OS can restart it after a kill. */
    fun remember(lectureId: String) {
        prefs.edit()
            .putString(KEY_LECTURE_ID, lectureId)
            .putLong(KEY_BOOT_MARKER, bootMarker())
            .apply()
    }

    /** Forget it. Called whenever the service stops for any reason. */
    fun forget() {
        prefs.edit().remove(KEY_LECTURE_ID).remove(KEY_BOOT_MARKER).apply()
    }

    /**
     * The lecture an OS-restarted service may resume — or null.
     *
     * Returns null when the device has rebooted since the id was stored. This is the second
     * of the two guards against attendance resuming after a restart: the first is that no
     * BOOT_COMPLETED receiver exists, so nothing runs at boot at all.
     *
     * A non-null answer is still NOT permission to accrue time. The service must ask the
     * server whether the session is live before it beats again — see
     * AttendanceHeartbeatService.resumeAfterRestart.
     */
    fun resumableLecture(): String? {
        val lectureId = prefs.getString(KEY_LECTURE_ID, null) ?: return null
        val stored = prefs.getLong(KEY_BOOT_MARKER, 0L)

        if (stored == 0L || abs(bootMarker() - stored) > BOOT_TOLERANCE_MS) {
            forget()
            return null
        }
        return lectureId
    }
}
