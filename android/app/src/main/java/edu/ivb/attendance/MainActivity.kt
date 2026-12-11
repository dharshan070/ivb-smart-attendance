package edu.ivb.attendance

import android.os.Bundle
import android.webkit.CookieManager
import com.getcapacitor.BridgeActivity

/**
 * The shell. It loads the live IVB site and registers the one plugin this app adds.
 *
 * Registration must happen BEFORE super.onCreate() — that is when Capacitor builds the
 * bridge, and a plugin registered afterwards is invisible to JavaScript.
 */
class MainActivity : BridgeActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(AttendancePlugin::class.java)
        registerPlugin(WifiScannerPlugin::class.java)
        super.onCreate(savedInstanceState)
    }

    /**
     * Persist cookies when the activity goes away.
     *
     * The service reads the session cookie from the WebView's jar on every beat. Cookies are
     * written to disk lazily, so a process killed between a sign-in and the next flush could
     * leave the service unable to authenticate a session that is perfectly valid on the
     * server. Flushing here closes that window.
     */
    override fun onPause() {
        runCatching { CookieManager.getInstance().flush() }
        super.onPause()
    }
}
