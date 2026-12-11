package edu.ivb.attendance

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.annotation.RequiresApi
import androidx.core.app.ServiceCompat
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

/**
 * The reason this project has a native layer at all.
 *
 * A real Android foreground service, holding a partial wake lock, posting the same heartbeat
 * the browser posts — while the screen is locked and the WebView is not running any timers.
 * This is not a JavaScript interval, not a WorkManager job, and not a wrapper plugin.
 *
 * WHAT IT IS NOT ALLOWED TO DO, and does not do:
 *
 *   - decide how much time a student earned (the server does, from its own clock)
 *   - hold, cache or persist any credential (the cookie is read fresh, per beat)
 *   - queue missed beats and flush them later (that would be fabricating duration)
 *   - start itself (only a successful punch-in starts it)
 *   - survive a reboot (there is no BOOT_COMPLETED receiver, deliberately)
 *
 * WHY A WAKE LOCK IS NECESSARY. A foreground service keeps the PROCESS alive; it does not
 * keep the CPU awake. `ScheduledExecutorService` timing does not survive deep sleep, so
 * without a partial wake lock the beats would drift far past the 90-second grace window on a
 * locked phone and the interval would close — the exact failure this whole feature exists to
 * prevent. The lock is bounded (see MAX_WAKE_MILLIS) so a bug cannot drain a battery forever,
 * and it is released in onDestroy on every path.
 */
class AttendanceHeartbeatService : Service() {

    private lateinit var store: SessionStore
    private lateinit var client: HeartbeatClient

    private var executor: ScheduledExecutorService? = null
    private var beating: ScheduledFuture<*>? = null
    private var wakeLock: PowerManager.WakeLock? = null

    @Volatile private var lectureId: String? = null

    override fun onCreate() {
        super.onCreate()
        store = SessionStore.of(this)
        client = HeartbeatClient(this)
        Notifications.ensureChannels(this)
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> {
                val id = intent.getStringExtra(EXTRA_LECTURE_ID)
                if (id.isNullOrBlank()) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                lectureId = id
                store.remember(id)
                Notifications.clearAlert(this)
                goForeground(TITLE_COUNTING, "Starting…")
                beginBeating(confirmFirst = false)
                return START_STICKY
            }

            ACTION_STOP -> {
                finish(alertTitle = null, alertText = null)
                return START_NOT_STICKY
            }

            // A null intent means the OS restarted us after killing the process (START_STICKY).
            //
            // We do NOT assume the session is still live. The stored lecture id is discarded
            // outright if the device has rebooted since, and even when it survives we ask the
            // server before beating again.
            null -> {
                val resumable = store.resumableLecture()
                if (resumable == null) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                lectureId = resumable
                goForeground(TITLE_COUNTING, "Checking with the server…")
                beginBeating(confirmFirst = true)
                return START_STICKY
            }

            else -> {
                stopSelf()
                return START_NOT_STICKY
            }
        }
    }

    // -----------------------------------------------------------------
    // The loop
    // -----------------------------------------------------------------

    private fun beginBeating(confirmFirst: Boolean) {
        if (beating != null) return // already running; a second start() is a no-op

        acquireWakeLock()

        val pool = executor ?: Executors.newSingleThreadScheduledExecutor { runnable ->
            Thread(runnable, "ivb-heartbeat").apply { isDaemon = true }
        }.also { executor = it }

        if (confirmFirst && !confirmStillLive()) return

        beating = pool.scheduleWithFixedDelay(
            ::beat,
            0L,
            PERIOD_SECONDS,
            TimeUnit.SECONDS,
        )
    }

    /**
     * After an OS restart: is this session still live?
     *
     * Read-only — /api/attendance/status opens, closes and extends nothing. A restarted
     * service that cannot get a clean answer stops rather than beating hopefully.
     */
    private fun confirmStillLive(): Boolean {
        val id = lectureId ?: return false

        return when (val outcome = client.status(id)) {
            is HeartbeatClient.Outcome.Counting -> true

            is HeartbeatClient.Outcome.NeedsPerson -> {
                finish(TITLE_STOPPED, "Open IVB and verify to start counting again.")
                false
            }

            HeartbeatClient.Outcome.Finished -> {
                finish(alertTitle = null, alertText = null)
                false
            }

            is HeartbeatClient.Outcome.SignedOut -> {
                finish(TITLE_STOPPED, "You are signed out. Open IVB and sign in again.")
                false
            }

            is HeartbeatClient.Outcome.Refused -> {
                finish(alertTitle = null, alertText = null)
                false
            }

            // Cannot reach the server right now. Beat anyway on the normal cadence — the
            // heartbeat is itself the check, and a dead network is not a reason to abandon a
            // session that may still be live.
            HeartbeatClient.Outcome.Unreachable -> {
                Log.i(TAG, "restart: server unreachable, beating on the normal cadence")
                true
            }
        }
    }

    /** One beat. Runs on the heartbeat thread, never the main thread. */
    private fun beat() {
        val id = lectureId ?: return finish(alertTitle = null, alertText = null)

        when (val outcome = client.heartbeat(id)) {
            is HeartbeatClient.Outcome.Counting -> {
                Notifications.updateOngoing(
                    this,
                    if (outcome.paused) TITLE_PAUSED else TITLE_COUNTING,
                    describe(outcome),
                )
            }

            HeartbeatClient.Outcome.Finished ->
                // The lecture is over. This is the one stop that needs no alert: nothing is
                // wrong, and the student's result is already final on the server.
                finish(alertTitle = null, alertText = null)

            is HeartbeatClient.Outcome.NeedsPerson ->
                finish(
                    TITLE_STOPPED,
                    "Your attendance is paused and needs a face check. " +
                        "Open IVB to verify — time you already earned is safe.",
                )

            is HeartbeatClient.Outcome.SignedOut ->
                finish(
                    TITLE_STOPPED,
                    "You are signed out, so attendance stopped counting. Open IVB and sign in again.",
                )

            is HeartbeatClient.Outcome.Refused ->
                // NOT_STARTED or NO_SUCH_LECTURE. Nothing was accruing, so nothing is lost and
                // there is nothing useful to tell the student.
                finish(alertTitle = null, alertText = null)

            HeartbeatClient.Outcome.Unreachable ->
                // Keep the loop running at the same cadence. Nothing is queued: a beat that
                // did not reach the server is simply gone, and the time it would have covered
                // is not earned. The notification says so rather than looking healthy.
                Notifications.updateOngoing(
                    this,
                    TITLE_NOT_COUNTING,
                    "No connection, so time is not being counted. Time you already earned is safe.",
                )
        }
    }

    /** Notification text built only from what the server just said. */
    private fun describe(outcome: HeartbeatClient.Outcome.Counting): String = when {
        outcome.paused -> "Paused, so time is not being counted right now."
        else -> "Counting — ${outcome.percentage}% verified so far."
    }

    // -----------------------------------------------------------------
    // Stopping
    // -----------------------------------------------------------------

    /**
     * Every exit runs through here.
     *
     * Passing an alert title raises the high-importance "counting has stopped" notification;
     * passing null means the stop was expected and needs no interruption.
     */
    private fun finish(alertTitle: String?, alertText: String?) {
        beating?.cancel(false)
        beating = null
        store.forget()

        if (alertTitle != null && alertText != null) {
            Notifications.alert(this, alertTitle, alertText)
        }

        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /**
     * The student swiped the app away.
     *
     * That is a deliberate act and it is honoured: the service stops rather than clinging on.
     * Credit ends at the last confirmed beat, which is what rule 3 already guarantees.
     */
    override fun onTaskRemoved(rootIntent: Intent?) {
        finish(alertTitle = null, alertText = null)
        super.onTaskRemoved(rootIntent)
    }

    /**
     * Android 15+ time limit.
     *
     * Only reachable if we are running as `dataSync` — the `specialUse` type this app declares
     * on Android 14+ has no cap. It is implemented anyway, because the cost is nothing and the
     * alternative when it does fire is `RemoteServiceException` and a crash.
     */
    @RequiresApi(35)
    override fun onTimeout(startId: Int, fgsType: Int) {
        Log.w(TAG, "foreground service timed out (type=$fgsType)")
        finish(
            TITLE_STOPPED,
            "Android stopped background attendance after its time limit. " +
                "Open IVB to carry on counting.",
        )
    }

    @Deprecated("Superseded by onTimeout(startId, fgsType) on API 35+")
    @RequiresApi(34)
    override fun onTimeout(startId: Int) {
        Log.w(TAG, "foreground service timed out")
        finish(
            TITLE_STOPPED,
            "Android stopped background attendance after its time limit. " +
                "Open IVB to carry on counting.",
        )
    }

    override fun onDestroy() {
        beating?.cancel(false)
        beating = null
        executor?.shutdownNow()
        executor = null
        releaseWakeLock()
        super.onDestroy()
    }

    // -----------------------------------------------------------------
    // Plumbing
    // -----------------------------------------------------------------

    private fun goForeground(title: String, text: String) {
        ServiceCompat.startForeground(
            this,
            Notifications.ONGOING_ID,
            Notifications.ongoing(this, title, text),
            foregroundType(),
        )
    }

    /**
     * `specialUse` where the platform has it, `dataSync` before that.
     *
     * The 6-hour cap that makes `dataSync` unsuitable only exists on Android 15+, which is
     * comfortably above the 34 where `specialUse` becomes available — so the older branch is
     * never the capped one.
     */
    private fun foregroundType(): Int = when {
        Build.VERSION.SDK_INT >= 34 -> ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q -> ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
        else -> 0
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val power = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return

        wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_TAG).apply {
            setReferenceCounted(false)
            acquire(MAX_WAKE_MILLIS)
        }
    }

    private fun releaseWakeLock() {
        runCatching { if (wakeLock?.isHeld == true) wakeLock?.release() }
        wakeLock = null
    }

    companion object {
        private const val TAG = "IVBAttendance"
        private const val WAKE_TAG = "ivb:attendance-heartbeat"

        /** Must match HEARTBEAT_PERIOD_SECONDS in src/lib/attendance/service.ts. */
        private const val PERIOD_SECONDS = 30L

        /**
         * An upper bound on the wake lock, not an expected lifetime.
         *
         * The longest lecture the product describes is 10:00-17:00. Nine hours leaves room
         * around that while still guaranteeing that a service somehow left running cannot hold
         * the CPU awake indefinitely.
         */
        private const val MAX_WAKE_MILLIS = 9L * 60 * 60 * 1000

        private const val ACTION_START = "edu.ivb.attendance.START"
        private const val ACTION_STOP = "edu.ivb.attendance.STOP"
        private const val EXTRA_LECTURE_ID = "lecture_id"

        private const val TITLE_COUNTING = "Attendance is counting"
        private const val TITLE_PAUSED = "Attendance is paused"
        private const val TITLE_NOT_COUNTING = "Not counting"
        private const val TITLE_STOPPED = "Attendance stopped counting"

        fun start(context: Context, lectureId: String) {
            val intent = Intent(context, AttendanceHeartbeatService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_LECTURE_ID, lectureId)
            }
            context.startForegroundService(intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, AttendanceHeartbeatService::class.java).apply {
                action = ACTION_STOP
            }
            // startService (not startForegroundService): we are asking it to stop, and a
            // stopping service must not be required to post a notification first.
            runCatching { context.startService(intent) }
        }
    }
}
