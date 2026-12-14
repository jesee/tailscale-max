package expo.modules.tsmaxcore

import android.app.Application
import android.app.Notification
import android.app.Service
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import androidx.test.core.app.ApplicationProvider
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TsmaxPhase2LifecycleAndNotificationTest {

  private lateinit var app: Application

  private class XorTestCipherEngine : CipherEngine {
    override fun encrypt(plaintext: ByteArray): ByteArray =
      plaintext.map { (it.toInt() xor 0x5A).toByte() }.toByteArray()

    override fun decrypt(ciphertext: ByteArray): ByteArray =
      ciphertext.map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
  }

  @Before
  fun setUp() {
    app = ApplicationProvider.getApplicationContext()
    resetAllState()
    Shadows.shadowOf(app).clearStartedServices()
  }

  @After
  fun tearDown() {
    resetAllState()
    Shadows.shadowOf(app).clearStartedServices()
  }

  private fun resetAllState() {
    TsmaxPhase2Bridge.resetForTest()
    TailscaleController.setAppContextForTest(null)
    TailscaleController.setDesiredRunning(false)
    TailscaleController.keepAliveStartedForLoginOnly.set(false)
    TailscaleController.persistNetworkingMode(app, NetworkingModeValues.USERSPACE)
    TsmaxVpnService.isServiceRunning.set(false)
    TsmaxVpnService.isForegroundActive.set(false)
    TsmaxVpnService.isStartPending.set(false)
    TsmaxVpnService.isVpnTunnelActive.set(false)
    TsmaxKeepAliveService.isServiceRunning.set(false)
    TsmaxKeepAliveService.isForegroundActive.set(false)
    TsmaxKeepAliveService.isStartPending.set(false)
    TsmaxKeepAliveService.isOperationsOnly.set(false)
  }

  private fun drainStartedServiceActions(): List<String?> {
    val shadowApp = Shadows.shadowOf(app)
    val actions = mutableListOf<String?>()
    while (true) {
      val next = shadowApp.nextStartedService ?: break
      actions.add(next.action)
    }
    return actions
  }

  private fun waitUntil(timeoutMs: Long = 3_000L, predicate: () -> Boolean) {
    val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs)
    while (!predicate() && System.nanoTime() < deadline) {
      Thread.sleep(10)
    }
    assertTrue("Condition timed out after ${timeoutMs}ms", predicate())
  }

  @Test
  fun portForwardStatusJsonIsParsedIntoMapAndTracksActiveTunnels() {
    val emitted = CopyOnWriteArrayList<Pair<String, Map<String, Any?>>>()
    val activityEvents = CopyOnWriteArrayList<Pair<Int, Int>>()
    TsmaxPhase2Bridge.activityChangeNotifier = { _, tunnels, transfers ->
      activityEvents.add(tunnels to transfers)
    }
    TsmaxPhase2Bridge.setModuleContext(app) { name, payload ->
      emitted.add(name to payload)
    }

    TsmaxPhase2Bridge.onPortForwardStatusChanged(
      """
      {
        "ruleId": "pf-web",
        "direction": "local",
        "state": "active",
        "detail": "",
        "boundLocalPort": 18080,
        "boundRemotePort": 80,
        "activeConnections": 2,
        "totalConnections": 5,
        "bytesTx": 1024,
        "bytesRx": 8192,
        "checkAuthUrl": "",
        "lastHostKeyFingerprint": "SHA256:abc123"
      }
      """.trimIndent()
    )

    assertEquals(1, emitted.size)
    val (eventName, payload) = emitted[0]
    assertEquals("onPortForwardStatusChanged", eventName)
    assertEquals("pf-web", payload["ruleId"])
    assertEquals("local", payload["direction"])
    assertEquals("active", payload["state"])
    assertNull(payload["detail"])
    assertEquals(18080, payload["boundLocalPort"])
    assertEquals(80, payload["boundRemotePort"])
    assertEquals(2, payload["activeConnections"])
    assertEquals(5L, payload["totalConnections"])
    assertEquals(1024L, payload["bytesTx"])
    assertEquals(8192L, payload["bytesRx"])
    assertNull(payload["checkAuthUrl"])
    assertEquals("SHA256:abc123", payload["lastHostKeyFingerprint"])

    assertEquals(Phase2ActivitySummary(1, 0), TsmaxPhase2Bridge.getActiveSummary())
    assertEquals(listOf(1 to 0), activityEvents)

    TsmaxPhase2Bridge.onPortForwardStatusChanged(
      """{"ruleId":"pf-web","direction":"local","state":"stopped","detail":"closed","boundLocalPort":0,"boundRemotePort":80,"activeConnections":0,"totalConnections":5,"bytesTx":1024,"bytesRx":8192,"checkAuthUrl":"","lastHostKeyFingerprint":""}"""
    )

    assertEquals(Phase2ActivitySummary(0, 0), TsmaxPhase2Bridge.getActiveSummary())
    assertEquals(listOf(1 to 0, 0 to 0), activityEvents)
  }

  @Test
  fun uploadStagingCleanupDeletesOnTerminalStateAndPrunesStaleOnContextSet() {
    val stagingDir = File(app.cacheDir, TsmaxPhase2Bridge.UPLOAD_STAGING_DIR).apply { mkdirs() }
    val staleFile = File(stagingDir, "stale-old.txt").apply { writeText("stale") }
    val activePendingFile = File(stagingDir, "pending-new.txt").apply { writeText("pending") }
    val transferFile = File(stagingDir, "active-xfer.txt").apply { writeText("upload-data") }

    TsmaxPhase2Bridge.registerStagedUploadPath(activePendingFile.absolutePath)
    TsmaxPhase2Bridge.uploadStagingPaths["xfer-1"] = transferFile.absolutePath

    // Setting module context prunes untracked stale files but keeps tracked ones.
    TsmaxPhase2Bridge.setModuleContext(app) { _, _ -> }

    assertFalse(staleFile.exists())
    assertTrue(activePendingFile.exists())
    assertTrue(transferFile.exists())

    // Running state keeps staged upload file and increments active transfer count.
    TsmaxPhase2Bridge.onSftpTransferProgress(
      transferID = "xfer-1",
      connID = "sftp-1",
      direction = "upload",
      remotePath = "/tmp/active-xfer.txt",
      localPath = transferFile.absolutePath,
      bytesTransferred = 5L,
      totalBytes = 11L,
      state = "running",
      detail = ""
    )
    assertEquals(Phase2ActivitySummary(0, 1), TsmaxPhase2Bridge.getActiveSummary())
    assertTrue(transferFile.exists())

    // Terminal state deletes staged upload file and decrements active transfer count.
    TsmaxPhase2Bridge.onSftpTransferProgress(
      transferID = "xfer-1",
      connID = "sftp-1",
      direction = "upload",
      remotePath = "/tmp/active-xfer.txt",
      localPath = transferFile.absolutePath,
      bytesTransferred = 11L,
      totalBytes = 11L,
      state = "completed",
      detail = ""
    )
    assertEquals(Phase2ActivitySummary(0, 0), TsmaxPhase2Bridge.getActiveSummary())
    assertFalse(transferFile.exists())

    // Clean up test file.
    activePendingFile.delete()
  }

  @Test
  fun mediaStoreExportRunsOnIoBeforeEmittingCompletedEventToJs() {
    val emitted = CopyOnWriteArrayList<Pair<String, Map<String, Any?>>>()
    val exportOrder = CopyOnWriteArrayList<String>()
    val completedLatch = CountDownLatch(1)

    val stagingDir = File(
      app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: app.filesDir,
      TsmaxPhase2Bridge.DOWNLOAD_STAGING_DIR
    ).apply { mkdirs() }
    val downloadedFile = File(stagingDir, "nginx.conf").apply { writeText("server {}") }

    TsmaxPhase2Bridge.downloadStagingTargets["xfer-dl-1"] = DownloadTarget(
      localPath = downloadedFile.absolutePath,
      suggestedName = "nginx.conf",
      autoExport = true
    )

    TsmaxPhase2Bridge.mediaStoreExporter = { _, target ->
      assertFalse(
        "MediaStore export must run off the Main thread",
        android.os.Looper.getMainLooper().thread === Thread.currentThread()
      )
      exportOrder.add("export:${target.suggestedName}")
      MediaStoreExportResult(
        savedPath = "Downloads/TailscaleMax/${target.suggestedName}",
        exportedUri = "content://media/external/downloads/999"
      )
    }

    TsmaxPhase2Bridge.setModuleContext(app) { name, payload ->
      if (name == "onSftpTransferProgress" && payload["state"] == "completed") {
        exportOrder.add("emit:completed")
        emitted.add(name to payload)
        completedLatch.countDown()
      }
    }

    TsmaxPhase2Bridge.onSftpTransferProgress(
      transferID = "xfer-dl-1",
      connID = "sftp-1",
      direction = "download",
      remotePath = "/etc/nginx/nginx.conf",
      localPath = downloadedFile.absolutePath,
      bytesTransferred = 9L,
      totalBytes = 9L,
      state = "completed",
      detail = ""
    )

    assertTrue("Timed out waiting for completed event", completedLatch.await(3, TimeUnit.SECONDS))
    assertEquals(listOf("export:nginx.conf", "emit:completed"), exportOrder)
    assertEquals(1, emitted.size)
    val payload = emitted[0].second
    assertEquals(downloadedFile.absolutePath, payload["localPath"])
    assertEquals("Downloads/TailscaleMax/nginx.conf", payload["savedPath"])
    assertEquals("content://media/external/downloads/999", payload["exportedUri"])

    downloadedFile.delete()
  }

  @Test
  fun operationsKeepAliveStartsAndStopsWithoutCallingWantRunningFalseOrDisconnectAll() {
    val disconnectCalls = AtomicInteger(0)
    TsmaxPhase2Bridge.stopAllPortForwardsHook = { disconnectCalls.incrementAndGet() }

    TsmaxPhase2Bridge.onPortForwardStatusChanged(
      """{"ruleId":"pf-1","direction":"local","state":"active","boundLocalPort":18080,"boundRemotePort":80}"""
    )

    val controller = Robolectric.buildService(TsmaxKeepAliveService::class.java).create()
    val service = controller.get()
    try {
      val startResult = service.onStartCommand(
        Intent(app, TsmaxKeepAliveService::class.java).apply {
          action = TsmaxKeepAliveService.ACTION_START_OPERATIONS_KEEPALIVE
        },
        0,
        1
      )
      assertEquals(Service.START_NOT_STICKY, startResult)
      assertTrue(TsmaxKeepAliveService.isOperationsOnly.get())

      TsmaxPhase2Bridge.onPortForwardStatusChanged(
        """{"ruleId":"pf-1","direction":"local","state":"stopped","detail":"closed"}"""
      )

      val stopResult = service.onStartCommand(
        Intent(app, TsmaxKeepAliveService::class.java).apply {
          action = TsmaxKeepAliveService.ACTION_STOP_OPERATIONS_KEEPALIVE
        },
        0,
        2
      )
      assertEquals(Service.START_NOT_STICKY, stopResult)
      waitUntil { Shadows.shadowOf(service).isStoppedBySelf }
      assertFalse(TsmaxKeepAliveService.isOperationsOnly.get())
      assertEquals(0, disconnectCalls.get())
    } finally {
      controller.destroy()
    }

    val notification = TsmaxKeepAliveService.buildKeepAliveNotification(
      context = app,
      tailnetConnected = false,
      subtitle = "1 tunnel",
      operationsOnly = true
    )
    assertEquals(
      "Tailscale Max — Active Tunnels/Transfers",
      notification.extras.getString(Notification.EXTRA_TITLE)
    )
    assertEquals("1 tunnel", notification.extras.getString(Notification.EXTRA_TEXT))
  }

  @Test
  fun phase2ActivityChangedStartsAndStopsOperationsKeepAliveWhenTailscaleStopped() {
    TailscaleController.onPhase2ActivityChanged(app, activeTunnels = 1, activeTransfers = 0)
    assertEquals(
      listOf(TsmaxKeepAliveService.ACTION_START_OPERATIONS_KEEPALIVE),
      drainStartedServiceActions()
    )
    assertTrue(TsmaxKeepAliveService.isOperationsOnly.get())
    assertTrue(TsmaxKeepAliveService.isServiceActiveOrPending())

    TailscaleController.onPhase2ActivityChanged(app, activeTunnels = 0, activeTransfers = 0)
    assertEquals(
      listOf(TsmaxKeepAliveService.ACTION_STOP_OPERATIONS_KEEPALIVE),
      drainStartedServiceActions()
    )
  }

  @Test
  fun cleanupLoginKeepAliveIfVpnModePreservesKeepAliveWhilePhase2OperationsActive() {
    TailscaleController.persistNetworkingMode(app, NetworkingModeValues.VPN)
    TailscaleController.setAppContextForTest(app)
    TsmaxKeepAliveService.isServiceRunning.set(true)

    // Case 1: Active tunnel exists -> keep service alive in operations-only mode, no stopForHandoff.
    TailscaleController.keepAliveStartedForLoginOnly.set(true)
    TsmaxPhase2Bridge.activeTunnelIds["pf-1"] = "active"
    TailscaleController.cleanupLoginKeepAliveIfVpnMode()

    assertFalse(TailscaleController.keepAliveStartedForLoginOnly.get())
    assertTrue(TsmaxKeepAliveService.isOperationsOnly.get())
    assertEquals(emptyList<String?>(), drainStartedServiceActions())

    // Case 2: No active tunnels/transfers -> stopForHandoff is dispatched.
    TsmaxPhase2Bridge.activeTunnelIds.clear()
    TailscaleController.keepAliveStartedForLoginOnly.set(true)
    TailscaleController.cleanupLoginKeepAliveIfVpnMode()

    assertFalse(TailscaleController.keepAliveStartedForLoginOnly.get())
    assertEquals(
      listOf(TsmaxKeepAliveService.ACTION_STOP_FOR_HANDOFF),
      drainStartedServiceActions()
    )
  }

  @Test
  fun stopAllOnDisconnectPreventsReentrantOperationsStopAndInvokesGoCleanupHooks() {
    val stopPfCount = AtomicInteger(0)
    val cancelSftpCount = AtomicInteger(0)
    val disconnectSftpCount = AtomicInteger(0)

    TsmaxKeepAliveService.isServiceRunning.set(true)
    TsmaxKeepAliveService.isOperationsOnly.set(true)
    TsmaxPhase2Bridge.setModuleContext(app) { _, _ -> }

    TsmaxPhase2Bridge.onPortForwardStatusChanged(
      """{"ruleId":"pf-reentrant","direction":"local","state":"active","boundLocalPort":18080,"boundRemotePort":80}"""
    )
    TsmaxPhase2Bridge.onSftpTransferProgress(
      transferID = "xfer-reentrant",
      connID = "sftp-1",
      direction = "download",
      remotePath = "/etc/hosts",
      localPath = "/tmp/hosts",
      bytesTransferred = 10L,
      totalBytes = 100L,
      state = "running",
      detail = ""
    )
    drainStartedServiceActions()

    TsmaxPhase2Bridge.stopAllPortForwardsHook = {
      stopPfCount.incrementAndGet()
      // Simulate Go emitting stopped callback synchronously during teardown.
      TsmaxPhase2Bridge.onPortForwardStatusChanged(
        """{"ruleId":"pf-reentrant","direction":"local","state":"stopped","detail":"closed"}"""
      )
    }
    TsmaxPhase2Bridge.cancelAllSftpTransfersHook = {
      cancelSftpCount.incrementAndGet()
      TsmaxPhase2Bridge.onSftpTransferProgress(
        transferID = "xfer-reentrant",
        connID = "sftp-1",
        direction = "download",
        remotePath = "/etc/hosts",
        localPath = "/tmp/hosts",
        bytesTransferred = 10L,
        totalBytes = 100L,
        state = "cancelled",
        detail = ""
      )
    }
    TsmaxPhase2Bridge.disconnectAllSftpHook = {
      disconnectSftpCount.incrementAndGet()
    }

    TsmaxPhase2Bridge.stopAllOnDisconnect()

    assertEquals(1, stopPfCount.get())
    assertEquals(1, cancelSftpCount.get())
    assertEquals(1, disconnectSftpCount.get())
    assertEquals(Phase2ActivitySummary(0, 0), TsmaxPhase2Bridge.getActiveSummary())
    // Re-entrancy guard prevents emitting ACTION_STOP_OPERATIONS_KEEPALIVE during disconnect.
    assertEquals(emptyList<String?>(), drainStartedServiceActions())
  }

  @Test
  fun secureStoreSavePortForwardRuleMirrorsPasswordPreserveAndClearSemantics() {
    val statePrefs = app.getSharedPreferences("tsmax_p2_state", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }
    val profilesPrefs = app.getSharedPreferences("tsmax_p2_profiles", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }
    val pfPrefs = app.getSharedPreferences("tsmax_p2_rules", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }
    val store = TsmaxSecureStore(statePrefs, profilesPrefs, XorTestCipherEngine(), pfPrefs)
    val ruleId = "pf-rule-1"

    // 1. Save with non-empty password -> stores encrypted secret and sets hasSavedPassword=true.
    val created = JSONArray(
      store.savePortForwardRule(
        """{"id":"$ruleId","name":"Web","direction":"local","sshHost":"100.64.0.5","sshPort":22,"sshUsername":"ubuntu","authMode":"password","localHost":"127.0.0.1","localPort":8080,"remoteHost":"127.0.0.1","remotePort":80}""",
        "pf-secret-1"
      )
    ).getJSONObject(0)
    assertTrue(created.getBoolean("hasSavedPassword"))
    assertEquals("pf-secret-1", store.loadPortForwardSecret(ruleId))

    // 2. Save with password=null -> preserves existing secret.
    val preserved = JSONArray(
      store.savePortForwardRule(
        """{"id":"$ruleId","name":"Web Updated","direction":"local","sshHost":"100.64.0.5","sshPort":22,"sshUsername":"ubuntu","authMode":"password","localHost":"127.0.0.1","localPort":8081,"remoteHost":"127.0.0.1","remotePort":80}""",
        null
      )
    ).getJSONObject(0)
    assertTrue(preserved.getBoolean("hasSavedPassword"))
    assertEquals("pf-secret-1", store.loadPortForwardSecret(ruleId))

    // 3. Save with empty string password="" -> clears secret.
    val clearedByEmpty = JSONArray(
      store.savePortForwardRule(
        """{"id":"$ruleId","name":"Web Updated","direction":"local","sshHost":"100.64.0.5","sshPort":22,"sshUsername":"ubuntu","authMode":"password","localHost":"127.0.0.1","localPort":8081,"remoteHost":"127.0.0.1","remotePort":80,"hasSavedPassword":true}""",
        ""
      )
    ).getJSONObject(0)
    assertFalse(clearedByEmpty.getBoolean("hasSavedPassword"))
    assertEquals("", store.loadPortForwardSecret(ruleId))

    // 4. Re-save secret then clear via hasSavedPassword=false + password=null.
    store.savePortForwardRule(
      """{"id":"$ruleId","name":"Web Updated","direction":"local","sshHost":"100.64.0.5","sshPort":22,"sshUsername":"ubuntu","authMode":"password","localHost":"127.0.0.1","localPort":8081,"remoteHost":"127.0.0.1","remotePort":80}""",
      "pf-secret-2"
    )
    assertEquals("pf-secret-2", store.loadPortForwardSecret(ruleId))

    val clearedByFlag = JSONArray(
      store.savePortForwardRule(
        """{"id":"$ruleId","name":"Web Updated","direction":"local","sshHost":"100.64.0.5","sshPort":22,"sshUsername":"ubuntu","authMode":"tailscale","hasSavedPassword":false,"localHost":"127.0.0.1","localPort":8081,"remoteHost":"127.0.0.1","remotePort":80}""",
        null
      )
    ).getJSONObject(0)
    assertFalse(clearedByFlag.getBoolean("hasSavedPassword"))
    assertEquals("", store.loadPortForwardSecret(ruleId))

    // 5. Delete rule removes rule and secret.
    store.savePortForwardRule(
      """{"id":"$ruleId","name":"Web Updated","direction":"local","sshHost":"100.64.0.5","sshPort":22,"sshUsername":"ubuntu","authMode":"password","localHost":"127.0.0.1","localPort":8081,"remoteHost":"127.0.0.1","remotePort":80}""",
      "pf-secret-3"
    )
    val remaining = JSONArray(store.deletePortForwardRule(ruleId))
    assertEquals(0, remaining.length())
    assertEquals("", store.loadPortForwardSecret(ruleId))
  }

  @Test
  fun formatNotificationBodyIncludesActiveTunnelsAndTransfers() {
    assertEquals(
      "2 tunnels • 1 transfer",
      TailscaleController.formatNotificationBody(
        status = null,
        mode = NetworkingModeValues.USERSPACE,
        activeTunnels = 2,
        activeTransfers = 1
      )
    )

    val stoppedStatus = mapOf(
      "backendState" to "Stopped",
      "networkingMode" to NetworkingModeValues.VPN,
      "peers" to emptyList<Map<String, Any?>>()
    )
    assertEquals(
      "1 tunnel",
      TailscaleController.formatNotificationBody(
        status = stoppedStatus,
        mode = NetworkingModeValues.VPN,
        activeTunnels = 1,
        activeTransfers = 0
      )
    )

    val connectedStatus = mapOf(
      "backendState" to "Running",
      "tailnetName" to "tail1234.ts.net",
      "selfNode" to mapOf("tailscaleIPs" to listOf("100.64.0.2")),
      "peers" to listOf(mapOf("id" to "p1", "online" to true)),
      "networkingMode" to NetworkingModeValues.USERSPACE
    )
    val connectedBody = TailscaleController.formatNotificationBody(
      status = connectedStatus,
      mode = NetworkingModeValues.USERSPACE,
      activeTunnels = 1,
      activeTransfers = 2
    )
    assertTrue(connectedBody.contains("tail1234.ts.net"))
    assertTrue(connectedBody.contains("1 tunnel"))
    assertTrue(connectedBody.contains("2 transfers"))
  }

  @Test
  fun safRequestCodesAndFileStagingRoundTripWork() {
    assertEquals(4111, TsmaxCoreModule.REQUEST_CODE_PICK_LOCAL_FILE)
    assertEquals(4112, TsmaxCoreModule.REQUEST_CODE_SAVE_DOWNLOADED_FILE)

    val sourceFile = File(app.cacheDir, "sample-pick.txt").apply {
      writeText("hello-tsmax-sftp")
    }
    val sourceUri = Uri.fromFile(sourceFile)
    val staged = TsmaxCoreModule.stagePickedUriToCache(app, sourceUri)
    val stagedLocalPath = staged["localPath"] as String
    val stagedFile = File(stagedLocalPath)
    assertTrue(stagedFile.exists())
    assertEquals("hello-tsmax-sftp", stagedFile.readText())
    assertTrue(TsmaxPhase2Bridge.isStagedUploadPath(stagedLocalPath))

    val destFile = File(app.cacheDir, "saved-dest.txt")
    TsmaxCoreModule.copyFileToContentUri(app, stagedFile, Uri.fromFile(destFile))
    assertEquals("hello-tsmax-sftp", destFile.readText())

    sourceFile.delete()
    stagedFile.delete()
    destFile.delete()
  }

  @Test
  fun fastMediaStoreExportsClearPendingExportJobsWithoutRace() {
    val exportCount = 25
    val completedLatch = CountDownLatch(exportCount)
    val stagingDir = File(
      app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: app.filesDir,
      TsmaxPhase2Bridge.DOWNLOAD_STAGING_DIR
    ).apply { mkdirs() }
    val downloadedFile = File(stagingDir, "fast.txt").apply { writeText("ok") }

    TsmaxPhase2Bridge.mediaStoreExporter = { _, target ->
      MediaStoreExportResult(
        savedPath = "Downloads/TailscaleMax/${target.suggestedName}",
        exportedUri = "content://media/external/downloads/1"
      )
    }

    TsmaxPhase2Bridge.setModuleContext(app) { name, payload ->
      if (name == "onSftpTransferProgress" && payload["state"] == "completed") {
        completedLatch.countDown()
      }
    }

    for (i in 0 until exportCount) {
      val xferId = "xfer-fast-$i"
      TsmaxPhase2Bridge.downloadStagingTargets[xferId] = DownloadTarget(
        localPath = downloadedFile.absolutePath,
        suggestedName = "fast-$i.txt",
        autoExport = true
      )
      TsmaxPhase2Bridge.onSftpTransferProgress(
        transferID = xferId,
        connID = "sftp-1",
        direction = "download",
        remotePath = "/tmp/fast-$i.txt",
        localPath = downloadedFile.absolutePath,
        bytesTransferred = 2L,
        totalBytes = 2L,
        state = "completed",
        detail = ""
      )
    }

    assertTrue("Timed out waiting for fast exports", completedLatch.await(5, TimeUnit.SECONDS))
    waitUntil { !TsmaxPhase2Bridge.hasPendingExportsForTest() }
    assertFalse(TsmaxPhase2Bridge.hasPendingExportsForTest())

    downloadedFile.delete()
  }

  @Test
  fun concurrentStartAndStopActivityNotificationsRemainSerializedAndConsistent() {
    val recordedNotifications = CopyOnWriteArrayList<Pair<Int, Int>>()
    TsmaxPhase2Bridge.activityChangeNotifier = { _, tunnels, transfers ->
      // Slow down first notification slightly to surface out-of-order races if unlocked.
      Thread.sleep(5)
      recordedNotifications.add(tunnels to transfers)
    }
    TsmaxPhase2Bridge.setModuleContext(app) { _, _ -> }

    val iterations = 20
    val startLatch = CountDownLatch(1)
    val doneLatch = CountDownLatch(2)

    val starter = Thread {
      startLatch.await()
      for (i in 0 until iterations) {
        TsmaxPhase2Bridge.onPortForwardStatusChanged(
          """{"ruleId":"pf-race-$i","direction":"local","state":"active","boundLocalPort":18080,"boundRemotePort":80}"""
        )
      }
      doneLatch.countDown()
    }

    val stopper = Thread {
      startLatch.await()
      for (i in 0 until iterations) {
        TsmaxPhase2Bridge.onPortForwardStatusChanged(
          """{"ruleId":"pf-race-$i","direction":"local","state":"stopped","detail":"closed"}"""
        )
      }
      doneLatch.countDown()
    }

    starter.start()
    stopper.start()
    startLatch.countDown()
    assertTrue("Concurrent threads timed out", doneLatch.await(10, TimeUnit.SECONDS))

    // Ensure any rules that stopped before they started are also brought to stopped cleanly,
    // then verify final summary & serialized notification delivery.
    for (i in 0 until iterations) {
      TsmaxPhase2Bridge.onPortForwardStatusChanged(
        """{"ruleId":"pf-race-$i","direction":"local","state":"stopped","detail":"closed"}"""
      )
    }
    assertEquals(Phase2ActivitySummary(0, 0), TsmaxPhase2Bridge.getActiveSummary())
    if (recordedNotifications.isNotEmpty()) {
      assertEquals(0 to 0, recordedNotifications.last())
    }
  }
}
