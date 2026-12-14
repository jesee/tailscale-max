package expo.modules.tsmaxcore

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NetworkSelectorTest {

  @Test
  fun prefersWifiOver5GCellular() {
    val cellular5g = NetworkCandidate(
      value = "rmnet_data0",
      internet = true,
      notVpn = true,
      validated = true,
      hasDns = true,
      nonMetered = false,
      isWifi = false
    )
    val wifi = NetworkCandidate(
      value = "wlan0",
      internet = true,
      notVpn = true,
      validated = true,
      hasDns = true,
      nonMetered = true,
      isWifi = true
    )

    val picked = NetworkSelector.pickPreferredNetwork(listOf(cellular5g, wifi))
    assertEquals("wlan0", picked)
  }

  @Test
  fun fallsBackTo5GWhenWifiLost() {
    val cellular5g = NetworkCandidate(
      value = "rmnet_data0",
      internet = true,
      notVpn = true,
      validated = true,
      hasDns = true,
      nonMetered = false,
      isWifi = false
    )

    val picked = NetworkSelector.pickPreferredNetwork(listOf(cellular5g))
    assertEquals("rmnet_data0", picked)
  }

  @Test
  fun ignoresVpnAndNonInternetNetworks() {
    val vpnTun = NetworkCandidate(
      value = "tun0",
      internet = true,
      notVpn = false,
      validated = true,
      hasDns = true,
      nonMetered = true,
      isWifi = true
    )
    val localOnly = NetworkCandidate(
      value = "wlan1",
      internet = false,
      notVpn = true,
      validated = true,
      hasDns = true,
      nonMetered = true,
      isWifi = true
    )

    assertNull(NetworkSelector.pickPreferredNetwork(listOf(vpnTun, localOnly)))
  }

  @Test
  fun ranksValidatedAndDnsAboveUnvalidated() {
    val unvalidatedWifi = NetworkCandidate(
      value = "wlan0",
      internet = true,
      notVpn = true,
      validated = false,
      hasDns = true,
      nonMetered = true,
      isWifi = true
    )
    val validatedCellular = NetworkCandidate(
      value = "rmnet_data0",
      internet = true,
      notVpn = true,
      validated = true,
      hasDns = true,
      nonMetered = false,
      isWifi = false
    )

    val picked = NetworkSelector.pickPreferredNetwork(listOf(unvalidatedWifi, validatedCellular))
    assertEquals("rmnet_data0", picked)
  }
}
