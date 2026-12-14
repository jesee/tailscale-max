package expo.modules.tsmaxcore

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.util.Log
import libtailscale.Libtailscale
import tsmaxcore.Tsmaxcore
import java.net.Inet4Address
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

data class NetworkCandidate<T>(
  val value: T,
  val internet: Boolean,
  val notVpn: Boolean,
  val validated: Boolean,
  val hasDns: Boolean,
  val nonMetered: Boolean,
  val isWifi: Boolean = false
)

object NetworkSelector {
  fun <T> pickPreferredNetwork(candidates: List<NetworkCandidate<T>>): T? {
    fun pick(requireValidated: Boolean, requireDns: Boolean): T? {
      val matching = candidates.filter {
        it.internet &&
          it.notVpn &&
          (!requireValidated || it.validated) &&
          (!requireDns || it.hasDns)
      }
      return matching.firstOrNull { it.isWifi && it.nonMetered }?.value
        ?: matching.firstOrNull { it.isWifi }?.value
        ?: matching.firstOrNull { it.nonMetered }?.value
        ?: matching.firstOrNull()?.value
    }

    return pick(requireValidated = true, requireDns = true)
      ?: pick(requireValidated = true, requireDns = false)
      ?: pick(requireValidated = false, requireDns = true)
      ?: pick(requireValidated = false, requireDns = false)
  }
}

object TsmaxNetworkMonitor {
  private const val TAG = "TsmaxNetworkMonitor"

  private data class NetworkInfo(
    var caps: NetworkCapabilities,
    var linkProps: LinkProperties?
  )

  private data class PublishedNetwork(
    val network: Network?,
    val interfaceName: String,
    val gateway: String,
    val dnsConfig: String
  )

  private val registered = AtomicBoolean(false)
  private val lock = ReentrantLock()
  private val activeNetworks = mutableMapOf<Network, NetworkInfo>()
  private var lastPublished: PublishedNetwork? = null
  private var callback: ConnectivityManager.NetworkCallback? = null

  @Volatile
  var cachedDefaultNetwork: Network? = null
    internal set

  @Volatile
  var cachedDefaultInterfaceName: String? = null
    private set

  @Volatile
  private var cachedDefaultInfo: NetworkInfo? = null

  @Volatile
  private var underlyingNetworkListener: ((Network?) -> Unit)? = null

  fun setUnderlyingNetworkListener(listener: ((Network?) -> Unit)?) {
    underlyingNetworkListener = listener
    if (TsmaxVpnService.isServiceRunning.get()) {
      listener?.invoke(cachedDefaultNetwork)
    }
  }

  fun register(context: Context) {
    if (!registered.compareAndSet(false, true)) {
      return
    }
    val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    val request = NetworkRequest.Builder()
      .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
      .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
      .build()

    val cb = object : ConnectivityManager.NetworkCallback() {
      override fun onAvailable(network: Network) {
        lock.withLock {
          activeNetworks[network] = NetworkInfo(NetworkCapabilities(), null)
          recomputeDefaultNetworkLocked("onAvailable")
        }
      }

      override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
        lock.withLock {
          val info = activeNetworks.getOrPut(network) { NetworkInfo(capabilities, null) }
          info.caps = capabilities
          if (recomputeDefaultNetworkLocked("onCapabilitiesChanged")) {
            publishNetworkUpdateLocked("onCapabilitiesChanged")
          }
        }
      }

      override fun onLinkPropertiesChanged(network: Network, linkProperties: LinkProperties) {
        lock.withLock {
          val info = activeNetworks.getOrPut(network) { NetworkInfo(NetworkCapabilities(), linkProperties) }
          info.linkProps = linkProperties
          recomputeDefaultNetworkLocked("onLinkPropertiesChanged")
          publishNetworkUpdateLocked("onLinkPropertiesChanged")
        }
      }

      override fun onLost(network: Network) {
        lock.withLock {
          activeNetworks.remove(network)
          recomputeDefaultNetworkLocked("onLost")
          publishNetworkUpdateLocked("onLost")
        }
      }
    }

    callback = cb
    try {
      cm.registerNetworkCallback(request, cb)
    } catch (e: Throwable) {
      registered.set(false)
      callback = null
      Log.e(TAG, "Failed to register network callback: ${e.message}", e)
    }
  }

  fun unregister(context: Context) {
    if (!registered.compareAndSet(true, false)) {
      return
    }
    val cb = callback ?: return
    callback = null
    try {
      val cm = context.applicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
      cm.unregisterNetworkCallback(cb)
    } catch (e: Throwable) {
      Log.w(TAG, "Failed to unregister network callback: ${e.message}")
    }
    lock.withLock {
      activeNetworks.clear()
      cachedDefaultNetwork = null
      cachedDefaultInfo = null
      cachedDefaultInterfaceName = null
      lastPublished = null
    }
  }

  private fun recomputeDefaultNetworkLocked(why: String): Boolean {
    val oldNetwork = cachedDefaultNetwork
    val candidates = activeNetworks.map { (network, info) ->
      NetworkCandidate(
        value = network,
        internet = info.caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET),
        notVpn = info.caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN),
        validated = info.caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
        hasDns = info.linkProps?.dnsServers?.isNotEmpty() == true,
        nonMetered = info.caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED),
        isWifi = info.caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
      )
    }
    val newNetwork = NetworkSelector.pickPreferredNetwork(candidates)
    cachedDefaultNetwork = newNetwork
    val info = if (newNetwork != null) activeNetworks[newNetwork] else null
    cachedDefaultInfo = info
    cachedDefaultInterfaceName = info?.linkProps?.interfaceName

    Log.d(TAG, "$why: defaultNetwork=$newNetwork iface=${cachedDefaultInterfaceName ?: "none"}")
    if (newNetwork != oldNetwork) {
      if (TsmaxVpnService.isServiceRunning.get()) {
        underlyingNetworkListener?.invoke(newNetwork)
      }
      return true
    }
    return false
  }

  private fun publishNetworkUpdateLocked(why: String) {
    val defaultNet = cachedDefaultNetwork
    val next = if (defaultNet == null) {
      PublishedNetwork(null, "", "", "")
    } else {
      val info = cachedDefaultInfo ?: return
      val props = info.linkProps
      if (props == null) {
        val prevNet = lastPublished?.network
        if (prevNet == null || prevNet in activeNetworks) {
          return
        }
        PublishedNetwork(null, "", "", "")
      } else {
        val sb = StringBuilder()
        for (ip in props.dnsServers) {
          sb.append(ip.hostAddress).append(' ')
        }
        props.domains?.let { sb.append('\n').append(it) }
        val gateway = props.routes
          .filter { it.isDefaultRoute && it.gateway != null }
          .sortedBy { if (it.gateway is Inet4Address) 0 else 1 }
          .firstNotNullOfOrNull { it.gateway?.hostAddress } ?: ""

        PublishedNetwork(
          network = defaultNet,
          interfaceName = props.interfaceName ?: "",
          gateway = gateway,
          dnsConfig = sb.toString()
        )
      }
    }

    if (next == lastPublished) return
    lastPublished = next

    val handle = next.network?.networkHandle ?: 0L
    try {
      Libtailscale.onAndroidNetworkChanged(
        next.interfaceName,
        handle,
        next.gateway,
        next.dnsConfig
      )
    } catch (e: Throwable) {
      Log.w(TAG, "$why: Libtailscale.onAndroidNetworkChanged failed: ${e.message}")
    }

    try {
      Tsmaxcore.notifyNetworkChanged(next.interfaceName)
    } catch (e: Throwable) {
      Log.w(TAG, "$why: Tsmaxcore.notifyNetworkChanged failed: ${e.message}")
    }
  }
}
