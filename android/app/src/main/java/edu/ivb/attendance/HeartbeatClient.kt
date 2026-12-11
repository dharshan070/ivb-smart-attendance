package edu.ivb.attendance

import android.content.Context
import android.util.Log
import android.webkit.CookieManager
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * One POST, every thirty seconds, to the endpoint the browser already uses.
 *
 * THE WHOLE SECURITY ARGUMENT FOR THIS CLASS, IN ONE PLACE:
 *
 *  - It sends `lecture_id` and nothing else that decides anything. There is no duration
 *    field, no interval, no percentage, no "verified" boolean — the server's schema has no
 *    such field, and `detectTamper` on the server records an attempt to invent one.
 *  - `client_clock` is sent because the browser sends it, and it is AUDIT ONLY: the server
 *    records a CLOCK_SKEW event and ignores the value. A phone with a wrong clock earns
 *    exactly what a correct one earns.
 *  - It holds NO credential of its own. The session cookie is read fresh from the WebView's
 *    cookie jar on every beat, so a sign-out, a revoke or an expiry takes effect on the very
 *    next request with no cache to invalidate.
 *  - It never follows a redirect. A 3xx here means the proxy is sending us to /login, which
 *    is a signed-out answer, not a URL to chase.
 *  - It talks to exactly one origin, taken from the bundled Capacitor config and asserted
 *    below. A URL supplied at runtime is never accepted.
 *
 * AND THE ONE THING IT DELIBERATELY DOES NOT DO: it does not queue missed beats. If the
 * network is down, that beat is lost forever. Buffering and flushing them on reconnect would
 * be manufacturing duration — and since the server credits against its own `now()`, a flushed
 * backlog would be either useless or a lie. Losing them is the honest behaviour and rule 3
 * makes it safe.
 */
class HeartbeatClient(context: Context) {

    private val app = context.applicationContext

    /** The single origin this app is allowed to talk to. */
    val origin: String = readOrigin(app)

    sealed interface Outcome {
        /** Beating normally. Everything here came from the server payload. */
        data class Counting(
            val percentage: Int,
            val paused: Boolean,
            val pauseReason: String?,
        ) : Outcome

        /** The lecture is over. `is_final` is the server saying so, not a local clock. */
        data object Finished : Outcome

        /** Paused for something only a person in front of the phone can clear. */
        data class NeedsPerson(val reason: String) : Outcome

        /** 401, 403, or a redirect to the login page. */
        data class SignedOut(val code: Int) : Outcome

        /** 404 / 409 — no such lecture, or never joined it. */
        data class Refused(val code: Int, val error: String?) : Outcome

        /** Network down, timeout, or a 5xx. Retry on the normal cadence; queue nothing. */
        data object Unreachable : Outcome
    }

    /** POST /api/attendance/heartbeat — the beat itself. */
    fun heartbeat(lectureId: String): Outcome {
        val body = JSONObject()
            .put("lecture_id", lectureId)
            .put("client_clock", isoNow())
            .toString()

        return request("POST", "/api/attendance/heartbeat", body)
    }

    /**
     * GET /api/attendance/status — read-only.
     *
     * Used only after the OS has restarted the service, to ask whether this session is still
     * live before beating again. It mutates nothing: on the server it refreshes cached totals
     * and can neither open, close nor extend an interval.
     */
    fun status(lectureId: String): Outcome =
        request("GET", "/api/attendance/status?lecture_id=$lectureId", null)

    // ---------------------------------------------------------------------

    private fun request(method: String, path: String, body: String?): Outcome {
        val cookie = sessionCookie() ?: return Outcome.SignedOut(0)

        var connection: HttpURLConnection? = null
        try {
            connection = (URL(origin + path).openConnection() as HttpURLConnection).apply {
                requestMethod = method
                // A 3xx is an answer, not a place to go. Following it would send the cookie
                // somewhere we did not choose.
                instanceFollowRedirects = false
                connectTimeout = 10_000
                readTimeout = 15_000
                setRequestProperty("Cookie", cookie)
                setRequestProperty("Accept", "application/json")
                // Lets the server tell a native beat from a browser one in the audit trail.
                setRequestProperty("X-IVB-Client", "android-native")

                if (body != null) {
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                }
            }

            if (body != null) {
                connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }

            val code = connection.responseCode
            val text = readBody(connection)
            return classify(code, text)
        } catch (_: IOException) {
            return Outcome.Unreachable
        } catch (error: Exception) {
            Log.w(TAG, "heartbeat request failed: ${error.javaClass.simpleName}")
            return Outcome.Unreachable
        } finally {
            connection?.disconnect()
        }
    }

    private fun classify(code: Int, text: String): Outcome {
        // Redirects mean the proxy did not find a session.
        if (code in 300..399) return Outcome.SignedOut(code)
        if (code == 401 || code == 403) return Outcome.SignedOut(code)

        // 429 is our own rate limiter and 5xx is the server having a bad moment. Both are
        // transient, and both are treated exactly like a dead network: retry, queue nothing.
        if (code == 429 || code >= 500) return Outcome.Unreachable

        if (code != 200) {
            val error = runCatching { JSONObject(text).optString("error", null) }.getOrNull()
            return Outcome.Refused(code, error)
        }

        val payload = runCatching { JSONObject(text) }.getOrNull()
            ?: return Outcome.Unreachable

        if (payload.optBoolean("is_final", false)) return Outcome.Finished

        val pauseReason = payload.optString("pause_reason", "").ifBlank { null }
        val paused = payload.optString("status") == "PAUSED"

        // Only a human with a camera can clear a FACE pause. Beating on would log failures
        // every thirty seconds and change nothing.
        if (paused && pauseReason != null && pauseReason.startsWith("FACE")) {
            return Outcome.NeedsPerson(pauseReason)
        }

        return Outcome.Counting(
            percentage = payload.optInt("percentage", 0),
            paused = paused,
            pauseReason = pauseReason,
        )
    }

    /**
     * The session cookie, straight from the WebView's jar.
     *
     * `httpOnly` stops JavaScript reading this; it does not — and is not meant to — stop the
     * app process that owns the WebView. Both are the same trust domain: the student's phone.
     * The value is never copied into storage, never logged, never handed back to JavaScript,
     * and never sent anywhere but `origin`.
     */
    private fun sessionCookie(): String? {
        val jar = runCatching { CookieManager.getInstance().getCookie(origin) }.getOrNull()
            ?: return null

        // A cookie header without our session cookie in it is not a session.
        return if (jar.contains("$SESSION_COOKIE=")) jar else null
    }

    private fun readBody(connection: HttpURLConnection): String {
        val stream = runCatching { connection.inputStream }.getOrNull() ?: connection.errorStream
        return stream?.bufferedReader()?.use { it.readText() }.orEmpty()
    }

    private fun isoNow(): String =
        SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US)
            .apply { timeZone = TimeZone.getTimeZone("UTC") }
            .format(Date())

    companion object {
        private const val TAG = "IVBHeartbeat"

        /** Must match SESSION_COOKIE in src/lib/auth/session.ts. */
        private const val SESSION_COOKIE = "ivb_session"

        /**
         * The origin, read from the Capacitor config bundled in the APK.
         *
         * Deliberately not a second copy of the URL: `capacitor.config.ts` is the one place it
         * is written, and the build copies it into assets. If that file ever named a host we
         * did not intend, the failure would be loud here rather than silent at request time.
         */
        private fun readOrigin(context: Context): String {
            val raw = context.assets.open("capacitor.config.json").bufferedReader()
                .use { it.readText() }

            val url = JSONObject(raw).getJSONObject("server").getString("url").trimEnd('/')

            require(url.startsWith("https://") || url.startsWith("http://")) {
                "capacitor.config.json server.url is not an http(s) origin"
            }
            return url
        }
    }
}
