package expo.modules.tsmaxcore

import android.net.IpPrefix
import android.net.VpnService
import android.os.Build
import java.net.InetAddress

interface VpnBuilderTarget {
  fun setMtu(mtu: Int)
  fun addDnsServer(address: String)
  fun addSearchDomain(domain: String)
  fun addRoute(address: String, prefixLength: Int)
  fun excludeRoute(address: String, prefixLength: Int)
  fun addAddress(address: String, prefixLength: Int)
  fun establish(): libtailscale.ParcelFileDescriptor?
}

internal class AndroidVpnBuilderTarget(
  private val builder: VpnService.Builder,
  private val sdkInt: Int = Build.VERSION.SDK_INT
) : VpnBuilderTarget {
  override fun setMtu(mtu: Int) {
    builder.setMtu(mtu)
  }

  override fun addDnsServer(address: String) {
    builder.addDnsServer(address)
  }

  override fun addSearchDomain(domain: String) {
    builder.addSearchDomain(domain)
  }

  override fun addRoute(address: String, prefixLength: Int) {
    builder.addRoute(address, prefixLength)
  }

  override fun excludeRoute(address: String, prefixLength: Int) {
    if (sdkInt >= Build.VERSION_CODES.TIRAMISU) {
      val inetAddress = InetAddress.getByName(address)
      builder.excludeRoute(IpPrefix(inetAddress, prefixLength))
    }
  }

  override fun addAddress(address: String, prefixLength: Int) {
    builder.addAddress(address, prefixLength)
  }

  override fun establish(): libtailscale.ParcelFileDescriptor? {
    return builder.establish()?.let { TsmaxParcelFileDescriptor(it) }
  }
}

class TsmaxVpnServiceBuilder(
  private val target: VpnBuilderTarget
) : libtailscale.VPNServiceBuilder {

  constructor(builder: VpnService.Builder) : this(AndroidVpnBuilderTarget(builder))

  override fun addAddress(addr: String, prefixLen: Int) {
    target.addAddress(addr, prefixLen)
  }

  override fun addDNSServer(dns: String) {
    target.addDnsServer(dns)
  }

  override fun addRoute(addr: String, prefixLen: Int) {
    target.addRoute(addr, prefixLen)
  }

  override fun excludeRoute(addr: String, prefixLen: Int) {
    target.excludeRoute(addr, prefixLen)
  }

  override fun addSearchDomain(domain: String) {
    target.addSearchDomain(domain)
  }

  override fun establish(): libtailscale.ParcelFileDescriptor? {
    return target.establish()
  }

  override fun setMTU(mtu: Int) {
    target.setMtu(mtu)
  }
}

class TsmaxParcelFileDescriptor(
  private val pfd: android.os.ParcelFileDescriptor
) : libtailscale.ParcelFileDescriptor {
  override fun detach(): Int {
    return pfd.detachFd()
  }
}
