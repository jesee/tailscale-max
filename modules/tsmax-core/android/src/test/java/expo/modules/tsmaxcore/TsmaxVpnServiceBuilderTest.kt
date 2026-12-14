package expo.modules.tsmaxcore

import android.net.IpPrefix
import android.net.VpnService
import android.os.Build
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.any
import org.mockito.Mockito
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TsmaxVpnServiceBuilderTest {

  @Test
  fun forwardsRoutesAddressesAndMtuToTarget() {
    val calls = mutableListOf<String>()
    val fakeTarget = object : VpnBuilderTarget {
      override fun setMtu(mtu: Int) { calls.add("mtu:$mtu") }
      override fun addDnsServer(address: String) { calls.add("dns:$address") }
      override fun addSearchDomain(domain: String) { calls.add("search:$domain") }
      override fun addRoute(address: String, prefixLength: Int) { calls.add("route:$address/$prefixLength") }
      override fun excludeRoute(address: String, prefixLength: Int) { calls.add("exclude:$address/$prefixLength") }
      override fun addAddress(address: String, prefixLength: Int) { calls.add("addr:$address/$prefixLength") }
      override fun establish(): libtailscale.ParcelFileDescriptor? = null
    }

    val builder = TsmaxVpnServiceBuilder(fakeTarget)
    builder.setMTU(1280)
    builder.addAddress("100.64.0.2", 32)
    builder.addRoute("100.64.0.0", 10)
    builder.excludeRoute("192.168.1.0", 24)
    builder.addDNSServer("100.100.100.100")
    builder.addSearchDomain("tail1234.ts.net")
    builder.establish()

    assertEquals(
      listOf(
        "mtu:1280",
        "addr:100.64.0.2/32",
        "route:100.64.0.0/10",
        "exclude:192.168.1.0/24",
        "dns:100.100.100.100",
        "search:tail1234.ts.net"
      ),
      calls
    )
  }

  @Test
  fun androidVpnBuilderTargetOnlyCallsExcludeRouteOnApi33Plus() {
    val androidBuilder31 = Mockito.mock(VpnService.Builder::class.java)
    val target31 = AndroidVpnBuilderTarget(androidBuilder31, sdkInt = Build.VERSION_CODES.S)
    target31.excludeRoute("192.168.1.0", 24)
    Mockito.verifyNoInteractions(androidBuilder31)

    val androidBuilder33 = Mockito.mock(VpnService.Builder::class.java)
    val target33 = AndroidVpnBuilderTarget(androidBuilder33, sdkInt = Build.VERSION_CODES.TIRAMISU)
    target33.excludeRoute("192.168.1.0", 24)
    Mockito.verify(androidBuilder33).excludeRoute(any(IpPrefix::class.java))
  }
}
