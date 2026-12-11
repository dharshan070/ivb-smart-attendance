package edu.ivb.attendance

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * What the student sees while the service runs.
 *
 * The persistent notification is not decoration and not a legal formality — it is the only
 * honest way a background process can exist on someone's phone. It says whether time is
 * being earned right now, and it says so using the SERVER's number, never a locally
 * accumulated one.
 *
 * Two channels, because two very different things need saying:
 *
 *   ongoing  low importance, silent, unswipeable. "This is running, and here is the state."
 *   alert    high importance. "Counting has STOPPED and only you can restart it."
 *
 * Collapsing them into one would mean either buzzing a student's pocket every thirty seconds
 * or letting a stopped session sit unnoticed until the lecture ended.
 */
object Notifications {

    const val ONGOING_ID = 1001
    private const val ALERT_ID = 1002

    private const val ONGOING_CHANNEL = "ivb_attendance_ongoing"
    private const val ALERT_CHANNEL = "ivb_attendance_alert"

    fun ensureChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return

        val manager = context.getSystemService(NotificationManager::class.java) ?: return

        manager.createNotificationChannel(
            NotificationChannel(
                ONGOING_CHANNEL,
                "Attendance in progress",
                NotificationManager.IMPORTANCE_LOW,
            ).apply {
                description = "Shows whether your attendance is being counted right now."
                setShowBadge(false)
            },
        )

        manager.createNotificationChannel(
            NotificationChannel(
                ALERT_CHANNEL,
                "Attendance stopped",
                NotificationManager.IMPORTANCE_HIGH,
            ).apply {
                description = "Tells you when counting has stopped and needs you to act."
            },
        )
    }

    /** Tapping any of our notifications opens the app, never a deep link with state in it. */
    private fun openApp(context: Context): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(
            context,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    /**
     * The ongoing notification.
     *
     * `text` is composed by the caller from a server payload. There is deliberately no
     * formatting helper here that could turn a local elapsed time into a displayed duration —
     * every number on this notification came from the server or it does not appear.
     */
    fun ongoing(context: Context, title: String, text: String): Notification =
        NotificationCompat.Builder(context, ONGOING_CHANNEL)
            .setContentTitle(title)
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_menu_recent_history)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(openApp(context))
            .build()

    fun updateOngoing(context: Context, title: String, text: String) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return
        try {
            NotificationManagerCompat.from(context).notify(ONGOING_ID, ongoing(context, title, text))
        } catch (_: SecurityException) {
            // POST_NOTIFICATIONS was refused. The service keeps running and keeps earning
            // time; the student simply cannot see it from the shade. Never a reason to stop.
        }
    }

    /**
     * The "counting has stopped" alert.
     *
     * Raised whenever the service ends for a reason the student can do something about, and
     * NOT raised when it ends because the lecture is genuinely over.
     */
    fun alert(context: Context, title: String, text: String) {
        if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) return

        val notification = NotificationCompat.Builder(context, ALERT_CHANNEL)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setSmallIcon(android.R.drawable.stat_sys_warning)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_STATUS)
            .setContentIntent(openApp(context))
            .build()

        try {
            NotificationManagerCompat.from(context).notify(ALERT_ID, notification)
        } catch (_: SecurityException) {
            // As above: not being able to tell the student is bad, but it is not a reason to
            // pretend anything different happened to their attendance.
        }
    }

    fun clearAlert(context: Context) {
        NotificationManagerCompat.from(context).cancel(ALERT_ID)
    }
}
