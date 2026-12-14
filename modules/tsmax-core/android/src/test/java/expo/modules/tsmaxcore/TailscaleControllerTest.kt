package expo.modules.tsmaxcore

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TailscaleControllerTest {

  private fun sampleStatusJson(): JSONObject = JSONObject(
    """
    {
      "BackendState": "Running",
      "AuthURL": "",
      "CurrentTailnet": {
        "Name": "tail1234.ts.net",
        "MagicDNSSuffix": "tail1234.ts.net"
      },
      "Self": {
        "ID": "self-id",
        "UserID": 42,
        "HostName": "pixel-8",
        "DNSName": "pixel-8.tail1234.ts.net.",
        "TailscaleIPs": ["100.64.0.2"],
        "OS": "android",
        "Online": true,
        "Active": true,
        "ExitNode": false,
        "ExitNodeOption": false
      },
      "User": {
        "42": { "LoginName": "alice@example.com" }
      },
      "Peer": {
        "k1": {
          "ID": "peer-exit",
          "HostName": "homelab",
          "DNSName": "homelab.tail1234.ts.net.",
          "TailscaleIPs": ["100.64.0.10"],
          "OS": "linux",
          "Online": true,
          "Active": false,
          "ExitNode": false,
          "ExitNodeOption": true,
          "sshHostKeys": ["ssh-ed25519 AAAA..."],
          "Tags": ["tag:server"]
        }
      }
    }
    """.trimIndent()
  )

  @Test
  fun aggregatesUserspaceModeWithTailnetConnectedTrueAndVpnActiveFalse() {
    val prefsJson = JSONObject("""{"ExitNodeID": "peer-exit"}""")
    val profilesJson = JSONArray(
      """
      [
        {"ID": "prof-1", "Name": "alice@example.com", "NetworkProfile": "tail1234.ts.net"}
      ]
      """.trimIndent()
    )
    val currentProfileJson = JSONObject("""{"ID": "prof-1", "Name": "alice@example.com"}""")

    val aggregated = TailscaleController.aggregateTailscaleStatus(
      statusJson = sampleStatusJson(),
      prefsJson = prefsJson,
      profilesJson = profilesJson,
      currentProfileJson = currentProfileJson,
      networkingMode = NetworkingModeValues.USERSPACE,
      vpnTunnelActive = false,
      fallbackAuthUrl = null
    )

    assertEquals("Running", aggregated["backendState"])
    assertEquals("userspace", aggregated["networkingMode"])
    assertFalse(aggregated["vpnActive"] as Boolean)
    assertTrue(aggregated["tailnetConnected"] as Boolean)
    assertEquals("tail1234.ts.net", aggregated["tailnetName"])

    val body = TailscaleController.formatNotificationBody(aggregated, NetworkingModeValues.USERSPACE)
    assertTrue(body.contains("tail1234.ts.net"))
    assertTrue(body.contains("100.64.0.2"))
    assertTrue(body.contains("Coexisting with external VPNs"))
  }

  @Test
  fun aggregatesVpnModeWithVpnActiveAndExitNode() {
    val prefsJson = JSONObject("""{"ExitNodeID": "peer-exit"}""")
    val profilesJson = JSONArray(
      """
      [
        {"ID": "prof-1", "Name": "alice@example.com", "NetworkProfile": "tail1234.ts.net"},
        {"ID": "prof-2", "Name": "work@corp.com", "NetworkProfile": "corp.ts.net"}
      ]
      """.trimIndent()
    )
    val currentProfileJson = JSONObject("""{"ID": "prof-1", "Name": "alice@example.com"}""")

    val aggregated = TailscaleController.aggregateTailscaleStatus(
      statusJson = sampleStatusJson(),
      prefsJson = prefsJson,
      profilesJson = profilesJson,
      currentProfileJson = currentProfileJson,
      networkingMode = NetworkingModeValues.VPN,
      vpnTunnelActive = true,
      fallbackAuthUrl = null
    )

    assertEquals("Running", aggregated["backendState"])
    assertEquals("vpn", aggregated["networkingMode"])
    assertTrue(aggregated["vpnActive"] as Boolean)
    assertTrue(aggregated["tailnetConnected"] as Boolean)
    assertEquals("alice@example.com", aggregated["currentAccount"])
    assertEquals("peer-exit", aggregated["exitNodeId"])

    @Suppress("UNCHECKED_CAST")
    val peers = aggregated["peers"] as List<Map<String, Any?>>
    assertEquals(1, peers.size)
    assertEquals("homelab", peers[0]["hostName"])
    assertTrue(peers[0]["exitNode"] as Boolean)
    assertTrue(peers[0]["exitNodeOption"] as Boolean)

    @Suppress("UNCHECKED_CAST")
    val profiles = aggregated["profiles"] as List<Map<String, Any?>>
    assertEquals(2, profiles.size)
    assertTrue(profiles[0]["current"] as Boolean)
    assertFalse(profiles[1]["current"] as Boolean)

    val body = TailscaleController.formatNotificationBody(aggregated, NetworkingModeValues.VPN)
    assertTrue(body.contains("tail1234.ts.net"))
    assertTrue(body.contains("100.64.0.2"))
    assertTrue(body.contains("1 peers"))
    assertTrue(body.contains("Exit Node: homelab"))
  }

  @Test
  fun parsesNetworkProfileAsJsonObjectDomainNameAndFallsBackToString() {
    val profilesJson = JSONArray(
      """
      [
        {
          "ID": "prof-obj",
          "Name": "alice@example.com",
          "NetworkProfile": { "DomainName": "corp.ts.net", "MagicDNSName": "corp.ts.net" }
        },
        {
          "ID": "prof-str",
          "Name": "",
          "UserProfile": { "LoginName": "bob@example.com" },
          "NetworkProfile": "legacy.ts.net"
        }
      ]
      """.trimIndent()
    )
    val currentProfileJson = JSONObject("""{"ID": "prof-obj", "Name": "alice@example.com"}""")

    val aggregated = TailscaleController.aggregateTailscaleStatus(
      statusJson = sampleStatusJson(),
      prefsJson = null,
      profilesJson = profilesJson,
      currentProfileJson = currentProfileJson,
      networkingMode = NetworkingModeValues.USERSPACE,
      vpnTunnelActive = false,
      fallbackAuthUrl = null
    )

    @Suppress("UNCHECKED_CAST")
    val profiles = aggregated["profiles"] as List<Map<String, Any?>>
    assertEquals(2, profiles.size)
    assertEquals("corp.ts.net", profiles[0]["tailnetName"])
    assertTrue(profiles[0]["current"] as Boolean)
    assertEquals("bob@example.com", profiles[1]["name"])
    assertEquals("legacy.ts.net", profiles[1]["tailnetName"])
    assertFalse(profiles[1]["current"] as Boolean)
  }

  @Test
  fun notifyLocalVpnStoppedResetsConnectionFlagsAndEmitsStatus() {
    var emitted: Map<String, Any?>? = null
    TailscaleController.setStatusListener { status ->
      emitted = status
    }
    try {
      TailscaleController.notifyLocalVpnStopped(null)
      val status = TailscaleController.lastStatus
      assertEquals("Stopped", status?.get("backendState"))
      assertFalse(status?.get("vpnActive") as Boolean)
      assertFalse(status?.get("tailnetConnected") as Boolean)
      assertEquals("Stopped", emitted?.get("backendState"))
    } finally {
      TailscaleController.setStatusListener(null)
    }
  }

  @Test
  fun ignoresJsonNullBrowseToUrlAndAuthUrlInsteadOfCoercingToLiteralNullString() {
    TailscaleController.handleNotifyJson(JSONObject("""{"BrowseToURL": null}"""))

    val needsLoginStatus = JSONObject(
      """
      {
        "BackendState": "NeedsLogin",
        "AuthURL": null,
        "CurrentTailnet": null,
        "Self": null
      }
      """.trimIndent()
    )
    val prefsNull = JSONObject("""{"ControlURL": null, "ExitNodeID": null}""")

    val aggregatedBeforeLogin = TailscaleController.aggregateTailscaleStatus(
      statusJson = needsLoginStatus,
      prefsJson = prefsNull,
      profilesJson = null,
      currentProfileJson = null,
      networkingMode = NetworkingModeValues.USERSPACE,
      vpnTunnelActive = false,
      fallbackAuthUrl = null
    )

    assertNull(aggregatedBeforeLogin["authUrl"])
    assertNull(aggregatedBeforeLogin["controlUrl"])
    assertNull(aggregatedBeforeLogin["exitNodeId"])
    assertNull(aggregatedBeforeLogin["tailnetName"])

    // Simulate real BrowseToURL arriving from Tailscale after starting interactive login / daemon.
    TailscaleController.handleNotifyJson(
      JSONObject("""{"BrowseToURL": "https://login.tailscale.com/a/deadbeef1234"}""")
    )
    val aggregatedDuringLogin = TailscaleController.aggregateTailscaleStatus(
      statusJson = needsLoginStatus,
      prefsJson = prefsNull,
      profilesJson = null,
      currentProfileJson = null,
      networkingMode = NetworkingModeValues.USERSPACE,
      vpnTunnelActive = false,
      fallbackAuthUrl = TailscaleController.let {
        // LoginFinished cleanup resets fallback URL as well.
        "https://login.tailscale.com/a/deadbeef1234"
      }
    )
    assertEquals("https://login.tailscale.com/a/deadbeef1234", aggregatedDuringLogin["authUrl"])

    TailscaleController.handleNotifyJson(JSONObject("""{"LoginFinished": {}}"""))
  }

  @Test
  fun parsesPeerCurAddrAndAddrsEndpointsSafely() {
    val statusJson = JSONObject(
      """
      {
        "BackendState": "Running",
        "Self": { "ID": "self-1", "UserID": 1, "HostName": "phone", "DNSName": "phone.ts.net.", "TailscaleIPs": ["100.64.0.1"], "OS": "android", "Online": true },
        "Peer": {
          "p1": {
            "ID": "peer-ep",
            "HostName": "ali124",
            "DNSName": "ali124.ts.net.",
            "TailscaleIPs": ["100.64.0.9"],
            "OS": "linux",
            "Online": true,
            "CurAddr": "27.38.160.167:47085",
            "Addrs": ["10.0.0.130:41641", "27.38.160.167:47085", null]
          },
          "p2": {
            "ID": "peer-null-ep",
            "HostName": "offline-box",
            "DNSName": "offline-box.ts.net.",
            "TailscaleIPs": ["100.64.0.10"],
            "OS": "linux",
            "Online": false,
            "CurAddr": null,
            "Addrs": null
          }
        }
      }
      """.trimIndent()
    )

    val aggregated = TailscaleController.aggregateTailscaleStatus(
      statusJson = statusJson,
      prefsJson = null,
      profilesJson = null,
      currentProfileJson = null,
      networkingMode = NetworkingModeValues.USERSPACE,
      vpnTunnelActive = false,
      fallbackAuthUrl = null
    )

    @Suppress("UNCHECKED_CAST")
    val peers = aggregated["peers"] as List<Map<String, Any?>>
    val epPeer = peers.first { it["id"] == "peer-ep" }
    assertEquals("27.38.160.167:47085", epPeer["curAddr"])
    assertEquals(listOf("10.0.0.130:41641", "27.38.160.167:47085"), epPeer["endpoints"])

    val nullPeer = peers.first { it["id"] == "peer-null-ep" }
    assertEquals("", nullPeer["curAddr"])
    assertEquals(emptyList<String>(), nullPeer["endpoints"])
  }
}
