package expo.modules.tsmaxcore

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log

class TsmaxVpnBroadcastReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent?) {
    val action = intent?.action ?: return
    if (action == ACTION_DISCONNECT_TAILSCALE || action == TsmaxVpnService.ACTION_STOP_VPN) {
      Log.i(TAG, "Received Disconnect broadcast action: $action")
      TailscaleController.stopTailscale(context)
    }
  }

  companion object {
    private const val TAG = "TsmaxVpnReceiver"
    const val ACTION_DISCONNECT_TAILSCALE = "expo.modules.tsmaxcore.ACTION_DISCONNECT_TAILSCALE"
  }
}
