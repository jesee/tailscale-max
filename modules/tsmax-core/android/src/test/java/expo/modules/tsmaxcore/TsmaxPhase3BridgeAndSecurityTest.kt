package expo.modules.tsmaxcore

import android.app.Activity
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.app.Service
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import androidx.fragment.app.FragmentActivity
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.test.runTest
import libtailscale.LocalAPIResponse
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.mockito.ArgumentMatchers.any
import org.mockito.ArgumentMatchers.anyLong
import org.mockito.ArgumentMatchers.anyString
import org.mockito.Mockito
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
class TsmaxPhase3BridgeAndSecurityTest {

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
    resetAll()
    Shadows.shadowOf(app).clearStartedServices()
  }

  @After
  fun tearDown() {
    resetAll()
    Shadows.shadowOf(app).clearStartedServices()
  }

  private fun resetAll() {
    TsmaxPhase2Bridge.resetForTest()
    TsmaxPhase3Bridge.resetForTest()
    TsmaxBiometricManager.resetForTest()
    TailscaleController.setAppContextForTest(null)
    TailscaleController.setLocalApiClientForTest(null)
    TailscaleController.setSecureStoreForTest(null)
    TailscaleController.setDesiredRunning(false)
    TailscaleController.keepAliveStartedForLoginOnly.set(false)
    TailscaleController.persistNetworkingMode(app, NetworkingModeValues.USERSPACE)
    TailscaleController.validateControlUrlHook = { raw -> tsmaxcore.Tsmaxcore.validateControlURL(raw) }
    TailscaleController.startProfileWithAuthKeyHook = { url, key, createNew ->
      libtailscale.Libtailscale.startProfileWithAuthKey(url, key, createNew)
    }
    TailscaleController.beginInteractiveLoginHook = { url, applyControlUrl ->
      libtailscale.Libtailscale.beginInteractiveLogin(url, applyControlUrl)
    }
    TsmaxVpnService.isServiceRunning.set(false)
    TsmaxVpnService.isForegroundActive.set(false)
    TsmaxVpnService.isStartPending.set(false)
    TsmaxVpnService.isVpnTunnelActive.set(false)
    TsmaxKeepAliveService.isServiceRunning.set(false)
    TsmaxKeepAliveService.isForegroundActive.set(false)
    TsmaxKeepAliveService.isStartPending.set(false)
    TsmaxKeepAliveService.isOperationsOnly.set(false)
  }

  private fun createTestStore(suffix: String): TsmaxSecureStore {
    val statePrefs = app.getSharedPreferences("tsmax_p3_state_$suffix", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }
    val profilesPrefs = app.getSharedPreferences("tsmax_p3_profiles_$suffix", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }
    val pfPrefs = app.getSharedPreferences("tsmax_p3_rules_$suffix", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }
    return TsmaxSecureStore(statePrefs, profilesPrefs, XorTestCipherEngine(), pfPrefs)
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

  // --- BUG-02: KeepAlive Stop-vs-Start Race ---

  @Test
  fun bug02OperationsStopAbortsWhenActiveOperationsExistAndRestartsIfForegroundDropped() {
    val controller = Robolectric.buildService(TsmaxKeepAliveService::class.java).create()
    val service = controller.get()
    try {
      service.onStartCommand(
        Intent(app, TsmaxKeepAliveService::class.java).apply {
          action = TsmaxKeepAliveService.ACTION_START_OPERATIONS_KEEPALIVE
        },
        0,
        1
      )
      assertTrue(TsmaxKeepAliveService.isForegroundActive.get())
      assertTrue(TsmaxKeepAliveService.isOperationsOnly.get())

      // Activate a Phase 3 transfer before ACTION_STOP_OPERATIONS_KEEPALIVE runs under opMutex.
      TsmaxPhase3Bridge.activeSendIds["tx-active-race"] = true

      service.onStartCommand(
        Intent(app, TsmaxKeepAliveService::class.java).apply {
          action = TsmaxKeepAliveService.ACTION_STOP_OPERATIONS_KEEPALIVE
        },
        0,
        2
      )
      // Give the coroutine time to acquire opMutex and evaluate the abort check.
      Thread.sleep(150)
      assertFalse("Stop must abort while active operations > 0", Shadows.shadowOf(service).isStoppedBySelf)
      assertTrue(TsmaxKeepAliveService.isForegroundActive.get())
      assertTrue(TsmaxKeepAliveService.isOperationsOnly.get())

      // Now clear active count, stop completes and clears isForegroundActive.
      TsmaxPhase3Bridge.activeSendIds.clear()
      service.onStartCommand(
        Intent(app, TsmaxKeepAliveService::class.java).apply {
          action = TsmaxKeepAliveService.ACTION_STOP_OPERATIONS_KEEPALIVE
        },
        0,
        3
      )
      waitUntil { Shadows.shadowOf(service).isStoppedBySelf }
      assertFalse(TsmaxKeepAliveService.isForegroundActive.get())
      assertFalse(TsmaxKeepAliveService.isOperationsOnly.get())
      assertTrue(TsmaxKeepAliveService.isServiceRunning.get()) // before onDestroy

      // Simulate 0 -> 1 transition while isServiceRunning=true but isForegroundActive=false:
      drainStartedServiceActions()
      TailscaleController.onPhase2ActivityChanged(app, activeTunnels = 0, activeTransfers = 1)
      assertEquals(
        listOf(TsmaxKeepAliveService.ACTION_START_OPERATIONS_KEEPALIVE),
        drainStartedServiceActions()
      )
    } finally {
      controller.destroy()
    }
  }

  // --- BUG-03: Zombie Notification Guard ---

  @Test
  fun bug03UpdateNotificationGuardedByIsForegroundActiveInBothServices() {
    val nm = app.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    val shadowNm = Shadows.shadowOf(nm)

    // 1. KeepAliveService: running=true, foregroundActive=false -> must NOT notify.
    TsmaxKeepAliveService.isServiceRunning.set(true)
    TsmaxKeepAliveService.isForegroundActive.set(false)
    TsmaxKeepAliveService.updateNotificationIfRunning(app, null, 1, 0)
    assertNull(shadowNm.getNotification(TsmaxKeepAliveService.NOTIFICATION_ID_KEEPALIVE))

    // Start foreground -> foregroundActive=true -> notifies.
    val keepAliveCtrl = Robolectric.buildService(TsmaxKeepAliveService::class.java).create()
    try {
      keepAliveCtrl.get().onStartCommand(
        Intent(app, TsmaxKeepAliveService::class.java).apply {
          action = TsmaxKeepAliveService.ACTION_START_OPERATIONS_KEEPALIVE
        },
        0,
        1
      )
      assertTrue(TsmaxKeepAliveService.isForegroundActive.get())
      TsmaxKeepAliveService.updateNotificationIfRunning(app, null, 1, 1)
      assertNotNull(shadowNm.getNotification(TsmaxKeepAliveService.NOTIFICATION_ID_KEEPALIVE))

      // Handoff clears isForegroundActive before stopForegroundCompat; subsequent update is ignored.
      keepAliveCtrl.get().onStartCommand(
        Intent(app, TsmaxKeepAliveService::class.java).apply {
          action = TsmaxKeepAliveService.ACTION_STOP_FOR_HANDOFF
        },
        0,
        2
      )
      assertFalse(TsmaxKeepAliveService.isForegroundActive.get())
      nm.cancel(TsmaxKeepAliveService.NOTIFICATION_ID_KEEPALIVE)
      TsmaxKeepAliveService.updateNotificationIfRunning(app, null, 1, 0)
      assertNull(shadowNm.getNotification(TsmaxKeepAliveService.NOTIFICATION_ID_KEEPALIVE))
    } finally {
      keepAliveCtrl.destroy()
    }

    // 2. VpnService: running=true, foregroundActive=false -> must NOT notify.
    TailscaleController.persistNetworkingMode(app, NetworkingModeValues.VPN)
    TsmaxVpnService.isServiceRunning.set(true)
    TsmaxVpnService.isForegroundActive.set(false)
    TsmaxVpnService.updateNotificationIfRunning(app, null, 0, 0)
    assertNull(shadowNm.getNotification(TsmaxVpnService.NOTIFICATION_ID_VPN))

    val vpnCtrl = Robolectric.buildService(TsmaxVpnService::class.java).create()
    try {
      vpnCtrl.get().onStartCommand(
        Intent(app, TsmaxVpnService::class.java).apply {
          action = TsmaxVpnService.ACTION_START_FOREGROUND_ONLY
        },
        0,
        1
      )
      assertTrue(TsmaxVpnService.isForegroundActive.get())
      TsmaxVpnService.updateNotificationIfRunning(app, null, 1, 0)
      assertNotNull(shadowNm.getNotification(TsmaxVpnService.NOTIFICATION_ID_VPN))

      vpnCtrl.get().disconnectVPN()
      assertFalse(TsmaxVpnService.isForegroundActive.get())
      nm.cancel(TsmaxVpnService.NOTIFICATION_ID_VPN)
      TsmaxVpnService.updateNotificationIfRunning(app, null, 0, 0)
      assertNull(shadowNm.getNotification(TsmaxVpnService.NOTIFICATION_ID_VPN))
    } finally {
      vpnCtrl.destroy()
    }
  }

  // --- BUG-04: Concurrent SFTP Staging Collision & Export KeepAlive Tracking ---

  @Test
  fun bug04SftpDownloadUsesTransferScopedStagingPathAndKeepsExportActiveUntilFinally() {
    val recordedPaths = CopyOnWriteArrayList<String>()
    TsmaxPhase2Bridge.sftpDownloadHook = { _, _, localPath, xferId ->
      recordedPaths.add(localPath)
      xferId
    }
    TsmaxPhase2Bridge.sftpDownload(app, "c1", "/dir1/report.txt", null, "xfer-a")
    TsmaxPhase2Bridge.sftpDownload(app, "c1", "/dir2/report.txt", null, "xfer-b")
    assertEquals(2, recordedPaths.size)
    assertTrue(recordedPaths[0].endsWith("xfer-a_report.txt"))
    assertTrue(recordedPaths[1].endsWith("xfer-b_report.txt"))
    assertTrue(recordedPaths[0] != recordedPaths[1])

    val t1 = TsmaxPhase2Bridge.downloadStagingTargets["xfer-a"]!!
    val t2 = TsmaxPhase2Bridge.downloadStagingTargets["xfer-b"]!!
    assertEquals("report.txt", t1.suggestedName)
    assertEquals("report.txt", t2.suggestedName)

    val file1 = File(t1.localPath).apply { parentFile?.mkdirs(); writeText("first") }
    val file2 = File(t2.localPath).apply { parentFile?.mkdirs(); writeText("second") }

    val exportStarted = CountDownLatch(1)
    val releaseExport = CountDownLatch(1)
    val completedEmitted = CountDownLatch(1)
    val activityCounts = CopyOnWriteArrayList<Int>()

    TsmaxPhase2Bridge.activityChangeNotifier = { _, _, transfers ->
      activityCounts.add(transfers)
    }
    TsmaxPhase2Bridge.mediaStoreExporter = { _, target ->
      exportStarted.countDown()
      assertTrue(releaseExport.await(3, TimeUnit.SECONDS))
      MediaStoreExportResult("Downloads/TailscaleMax/${target.suggestedName}", "content://dl/1")
    }
    TsmaxPhase2Bridge.setModuleContext(app) { name, payload ->
      if (name == "onSftpTransferProgress" && payload["state"] == "completed") {
        completedEmitted.countDown()
      }
    }

    TsmaxPhase2Bridge.downloadStagingTargets["xfer-a"] = t1
    TsmaxPhase2Bridge.onSftpTransferProgress(
      transferID = "xfer-a",
      connID = "c1",
      direction = "download",
      remotePath = "/dir1/report.txt",
      localPath = file1.absolutePath,
      bytesTransferred = 2L,
      totalBytes = 5L,
      state = "running",
      detail = ""
    )
    assertEquals(1, TsmaxPhase2Bridge.getActiveSummary().activeTransfers)

    TsmaxPhase2Bridge.onSftpTransferProgress(
      transferID = "xfer-a",
      connID = "c1",
      direction = "download",
      remotePath = "/dir1/report.txt",
      localPath = file1.absolutePath,
      bytesTransferred = 5L,
      totalBytes = 5L,
      state = "completed",
      detail = ""
    )

    // While MediaStore export is running, activeExports keeps activeTransfers == 1!
    assertTrue(exportStarted.await(3, TimeUnit.SECONDS))
    assertEquals(1, TsmaxPhase2Bridge.getActiveSummary().activeTransfers)
    assertTrue(TsmaxPhase2Bridge.activeExportIds.containsKey("xfer-a"))

    releaseExport.countDown()
    assertTrue(completedEmitted.await(3, TimeUnit.SECONDS))
    waitUntil { TsmaxPhase2Bridge.getActiveSummary().activeTransfers == 0 }
    assertEquals(0, activityCounts.last())

    file1.delete()
    file2.delete()
  }

  // --- BUG-08: Plaintext Profile & Rule Migration to Encrypted Storage ---

  @Test
  fun bug08MigratesLegacyPlaintextProfilesAndRulesToEncryptedPrefsOnFirstRead() {
    val statePrefs = app.getSharedPreferences("tsmax_p3_mig_state", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }
    val profilesPrefs = app.getSharedPreferences("tsmax_p3_mig_profiles", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }
    val pfPrefs = app.getSharedPreferences("tsmax_p3_mig_rules", Context.MODE_PRIVATE).apply {
      edit().clear().commit()
    }

    val legacyProfiles = """[{"id":"p1","name":"prod","host":"100.64.0.10","port":22,"username":"ubuntu","authMode":"tailscale"}]"""
    val legacyRules = """[{"id":"r1","name":"web","direction":"local","sshHost":"100.64.0.10","sshPort":22,"sshUsername":"ubuntu","authMode":"tailscale","localHost":"127.0.0.1","localPort":8080,"remoteHost":"127.0.0.1","remotePort":80}]"""
    profilesPrefs.edit().putString(TsmaxSecureStore.KEY_PROFILES_LIST, legacyProfiles).commit()
    pfPrefs.edit().putString(TsmaxSecureStore.KEY_RULES_LIST, legacyRules).commit()

    val store = TsmaxSecureStore(statePrefs, profilesPrefs, XorTestCipherEngine(), pfPrefs)

    // Reading migrates both to v1: ciphertext without losing data.
    val loadedProfiles = JSONArray(store.listConnectionProfilesJson())
    assertEquals(1, loadedProfiles.length())
    assertEquals("100.64.0.10", loadedProfiles.getJSONObject(0).getString("host"))
    val rawProfilesStored = profilesPrefs.getString(TsmaxSecureStore.KEY_PROFILES_LIST, "")!!
    assertTrue(rawProfilesStored.startsWith("v1:"))
    assertFalse(rawProfilesStored.contains("100.64.0.10"))

    val loadedRules = JSONArray(store.listPortForwardRulesJson())
    assertEquals(1, loadedRules.length())
    assertEquals(8080, loadedRules.getJSONObject(0).getInt("localPort"))
    val rawRulesStored = pfPrefs.getString(TsmaxSecureStore.KEY_RULES_LIST, "")!!
    assertTrue(rawRulesStored.startsWith("v1:"))
    assertFalse(rawRulesStored.contains("8080"))

    // Subsequent saves remain encrypted in SharedPreferences.
    store.saveConnectionProfile(
      """{"id":"p2","name":"db","host":"100.64.0.99","port":22,"username":"pg","authMode":"password"}""",
      "db-pass"
    )
    val rawAfterSave = profilesPrefs.getString(TsmaxSecureStore.KEY_PROFILES_LIST, "")!!
    assertTrue(rawAfterSave.startsWith("v1:"))
    assertFalse(rawAfterSave.contains("100.64.0.99"))

    // Custom control URLs, Taildrop metadata, and security settings are also stored encrypted.
    store.addCustomControlUrl("https://hs.internal.example")
    val rawUrls = statePrefs.getString("secret-" + TsmaxSecureStore.KEY_CUSTOM_CONTROL_URLS, null)
      ?: statePrefs.getString(TsmaxSecureStore.KEY_CUSTOM_CONTROL_URLS, "")!!
    assertTrue(rawUrls.startsWith("v1:"))
    assertFalse(rawUrls.contains("hs.internal.example"))
    assertEquals(listOf("https://hs.internal.example"), store.listCustomControlUrls())
  }

  // --- Biometric Manager ---

  @Test
  fun biometricManagerGracefullyDegradesWhenUnavailableOrNoFragmentActivity() = runTest {
    val store = createTestStore("bio")

    // Case 1: no_hardware -> degraded success so user is never locked out.
    TsmaxBiometricManager.availabilityInspector = {
      BiometricAvailability(
        biometricAvailable = false,
        hasHardware = false,
        enrolled = false,
        deviceCredentialAvailable = false,
        statusCode = "no_hardware"
      )
    }
    val settings = TsmaxBiometricManager.getSecuritySettings(app, store)
    assertFalse(settings.biometricAvailable)
    assertEquals("no_hardware", settings.statusCode)
    assertFalse(settings.launchLockEnabled)
    assertFalse(settings.keyProtectEnabled)

    val updated = TsmaxBiometricManager.setSecuritySettings(app, launchLockEnabled = true, keyProtectEnabled = true, store = store)
    assertTrue(updated.launchLockEnabled)
    assertTrue(updated.keyProtectEnabled)

    val degradedAuth = TsmaxBiometricManager.authenticate(app, null, "Unlock app")
    assertTrue(degradedAuth.success)
    assertTrue(degradedAuth.degraded)

    // Case 2: available hardware, but non-FragmentActivity -> degraded success.
    TsmaxBiometricManager.availabilityInspector = {
      BiometricAvailability(
        biometricAvailable = true,
        hasHardware = true,
        enrolled = true,
        deviceCredentialAvailable = true,
        statusCode = "available"
      )
    }
    val plainActivity = Mockito.mock(Activity::class.java)
    val degradedNonFragment = TsmaxBiometricManager.authenticate(app, plainActivity, "Export key")
    assertTrue(degradedNonFragment.success)
    assertTrue(degradedNonFragment.degraded)

    // Case 3: available + FragmentActivity -> invokes promptRunner and returns its result.
    val fragActivity = Mockito.mock(FragmentActivity::class.java)
    TsmaxBiometricManager.promptRunner = { _, _ ->
      BiometricAuthResultState(success = false, degraded = false, errorCode = "ERR_BIOMETRIC_CANCELLED", errorMessage = "Cancelled")
    }
    val cancelled = TsmaxBiometricManager.authenticate(app, fragActivity, "Export key")
    assertFalse(cancelled.success)
    assertFalse(cancelled.degraded)
    assertEquals("ERR_BIOMETRIC_CANCELLED", cancelled.errorCode)
  }

  // --- Taildrop Bridge: Active Tracking, Export, Notifications, Metadata Reconciliation, FileProvider ---

  @Test
  fun taildropReceiveTracksActiveCountExportsAndReconcilesMetadata() {
    Shadows.shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
    val store = createTestStore("taildrop")
    val stagingDir = File(app.filesDir, "taildrop").apply { mkdirs() }
    val receivedFile = File(stagingDir, "photo.jpg").apply { writeText("jpeg-bytes") }

    val exportedLatch = CountDownLatch(1)
    val postedNotifs = CopyOnWriteArrayList<Pair<Int, Notification>>()
    val emittedEvents = CopyOnWriteArrayList<Map<String, Any?>>()

    TsmaxPhase3Bridge.init(store)
    TsmaxPhase3Bridge.notificationPoster = { _, id, notification ->
      postedNotifs.add(id to notification)
    }
    TsmaxPhase3Bridge.mediaStoreExporter = { _, target ->
      MediaStoreExportResult("Downloads/TailscaleMax/${target.suggestedName}", "content://media/downloads/42")
    }
    TsmaxPhase3Bridge.setModuleContext(app) { name, payload ->
      if (name == "onTaildropTransferProgress") {
        emittedEvents.add(payload)
        if (payload["state"] == "completed") {
          exportedLatch.countDown()
        }
      }
    }

    // 1. Receiving progress increments active count and participates in Phase2 summary.
    TsmaxPhase3Bridge.onTaildropReceiveProgress(
      transferID = "rx-td-1",
      fileName = "photo.jpg",
      senderName = "macbook",
      senderID = "node-mac",
      localPath = receivedFile.absolutePath,
      bytesTransferred = 5L,
      totalBytes = 10L,
      state = "receiving",
      detail = ""
    )
    assertEquals(1, TsmaxPhase3Bridge.getActiveTransferCount())
    assertEquals(1, TsmaxPhase2Bridge.getActiveSummary().activeTransfers)

    // 2. Completed triggers MediaStore export off-main-thread, saves encrypted metadata, and drops active count.
    TsmaxPhase3Bridge.onTaildropReceiveProgress(
      transferID = "rx-td-1",
      fileName = "photo.jpg",
      senderName = "macbook",
      senderID = "node-mac",
      localPath = receivedFile.absolutePath,
      bytesTransferred = 10L,
      totalBytes = 10L,
      state = "completed",
      detail = ""
    )
    assertTrue("Timed out waiting for Taildrop export", exportedLatch.await(3, TimeUnit.SECONDS))
    waitUntil { TsmaxPhase3Bridge.getActiveTransferCount() == 0 }
    assertEquals(0, TsmaxPhase2Bridge.getActiveSummary().activeTransfers)
    assertTrue(postedNotifs.isNotEmpty())

    // Verify completed event contains exportedUri & savedPath.
    val completedEv = emittedEvents.last()
    assertEquals("receive", completedEv["direction"])
    assertEquals("Downloads/TailscaleMax/photo.jpg", completedEv["savedPath"])
    assertEquals("content://media/downloads/42", completedEv["exportedUri"])

    // 3. Reconcile list against Go disk list (includes photo.jpg + an untracked file, prunes missing).
    val extraFile = File(stagingDir, "notes.txt").apply { writeText("hello") }
    TsmaxPhase3Bridge.listReceivedFilesHook = {
      JSONArray().apply {
        put(JSONObject().apply {
          put("name", "photo.jpg")
          put("path", receivedFile.absolutePath)
          put("size", 10L)
          put("modTime", "2026-12-14T00:00:00Z")
        })
        put(JSONObject().apply {
          put("name", "notes.txt")
          put("path", extraFile.absolutePath)
          put("size", 5L)
          put("modTime", "2026-12-14T00:01:00Z")
        })
      }.toString()
    }

    val listed = JSONArray(TsmaxPhase3Bridge.taildropListReceived(app, store))
    assertEquals(2, listed.length())
    val photoMeta = listed.getJSONObject(0)
    assertEquals("photo.jpg", photoMeta.getString("fileName"))
    assertEquals("macbook", photoMeta.getString("senderName"))
    assertEquals("node-mac", photoMeta.getString("senderId"))
    assertEquals("content://media/downloads/42", photoMeta.getString("exportedUri"))

    val notesMeta = listed.getJSONObject(1)
    assertEquals("notes.txt", notesMeta.getString("fileName"))
    assertEquals("", notesMeta.getString("senderName"))

    // 4. Delete by id resolves fileName and removes metadata.
    var deletedName = ""
    TsmaxPhase3Bridge.deleteReceivedFileHook = { name ->
      deletedName = name
      File(stagingDir, name).delete()
    }
    TsmaxPhase3Bridge.taildropDeleteReceived(app, "rx-td-1", store)
    assertEquals("photo.jpg", deletedName)

    extraFile.delete()
    stagingDir.deleteRecursively()
  }

  @Test
  fun taildropSendCleansUpStagedUploadOnSyncThrowTerminalStateAndDisconnect() {
    TsmaxPhase2Bridge.setModuleContext(app) { _, _ -> }
    TsmaxPhase3Bridge.setModuleContext(app) { _, _ -> }
    val stagingDir = File(app.cacheDir, TsmaxPhase2Bridge.UPLOAD_STAGING_DIR).apply { mkdirs() }
    val staged1 = File(stagingDir, "td-upload-1.bin").apply { writeText("abc") }
    val staged2 = File(stagingDir, "td-upload-2.bin").apply { writeText("xyz") }
    val staged3 = File(stagingDir, "td-upload-3.bin").apply { writeText("123") }

    // 1. Synchronous throw cleans up staged file.
    TsmaxPhase2Bridge.registerStagedUploadPath(staged1.absolutePath)
    TsmaxPhase3Bridge.sendFileHook = { _, _, _, _ -> throw IllegalStateException("target offline") }
    try {
      TsmaxPhase3Bridge.taildropSendFile("peer-1", staged1.absolutePath, "td-upload-1.bin", "tx-fail-sync")
      fail("Expected throw")
    } catch (_: IllegalStateException) {
    }
    assertFalse(staged1.exists())

    // 2. Terminal state onTaildropSendProgress cleans up staged file & drops active count.
    TsmaxPhase2Bridge.registerStagedUploadPath(staged3.absolutePath)
    TsmaxPhase3Bridge.sendFileHook = { _, _, _, tid -> tid }
    TsmaxPhase3Bridge.taildropSendFile("peer-1", staged3.absolutePath, "td-upload-3.bin", "tx-term")
    TsmaxPhase3Bridge.onTaildropSendProgress("tx-term", "peer-1", "laptop", "td-upload-3.bin", staged3.absolutePath, 1L, 3L, "running", "")
    assertEquals(1, TsmaxPhase3Bridge.getActiveTransferCount())
    assertTrue(staged3.exists())
    TsmaxPhase3Bridge.onTaildropSendProgress("tx-term", "peer-1", "laptop", "td-upload-3.bin", staged3.absolutePath, 3L, 3L, "completed", "")
    assertEquals(0, TsmaxPhase3Bridge.getActiveTransferCount())
    assertFalse(staged3.exists())

    // 3. Disconnect cleans up staged file & invokes cancelAllSends.
    TsmaxPhase2Bridge.registerStagedUploadPath(staged2.absolutePath)
    val tid = TsmaxPhase3Bridge.taildropSendFile("peer-1", staged2.absolutePath, "td-upload-2.bin", "tx-ok")
    assertEquals("tx-ok", tid)
    assertTrue(staged2.exists())

    TsmaxPhase3Bridge.onTaildropSendProgress("tx-ok", "peer-1", "laptop", "td-upload-2.bin", staged2.absolutePath, 1L, 3L, "running", "")
    assertEquals(1, TsmaxPhase3Bridge.getActiveTransferCount())

    val cancelAllCount = AtomicInteger(0)
    TsmaxPhase3Bridge.cancelAllSendsHook = { cancelAllCount.incrementAndGet() }
    TsmaxPhase2Bridge.stopAllOnDisconnect()
    assertEquals(1, cancelAllCount.get())
    assertEquals(0, TsmaxPhase3Bridge.getActiveTransferCount())
    assertFalse(staged2.exists())
  }

  @Test
  fun openAndShareLocalFilePassContentUriResolveFileProviderAndMapActivityNotFound() {
    val launched = mutableListOf<Intent>()
    TsmaxPhase3Bridge.activityStarter = { _, intent -> launched.add(intent) }

    // 1. content:// URI passthrough
    TsmaxPhase3Bridge.openLocalFile(app, "content://media/external/downloads/123")
    assertEquals(Intent.ACTION_VIEW, launched[0].action)
    assertEquals(Uri.parse("content://media/external/downloads/123"), launched[0].data)
    assertTrue((launched[0].flags and Intent.FLAG_GRANT_READ_URI_PERMISSION) != 0)

    TsmaxPhase3Bridge.shareLocalFile(app, "content://media/external/downloads/123", "demo.pdf")
    assertEquals(Intent.ACTION_CHOOSER, launched[1].action)

    // 2. Local file under filesDir resolves via FileProvider
    val taildropDir = File(app.filesDir, "taildrop").apply { mkdirs() }
    val localFile = File(taildropDir, "readme.txt").apply { writeText("hello") }
    TsmaxPhase3Bridge.openLocalFile(app, localFile.absolutePath)
    assertEquals("content", launched[2].data?.scheme)
    assertEquals("${app.packageName}.fileprovider", launched[2].data?.authority)
    localFile.delete()

    // 3. ActivityNotFoundException maps to ERR_NO_APP_FOR_FILE.
    TsmaxPhase3Bridge.activityStarter = { _, _ -> throw ActivityNotFoundException("no handler") }
    try {
      TsmaxPhase3Bridge.openLocalFile(app, "content://media/external/downloads/123")
      fail("Expected TsmaxCodedException")
    } catch (e: TsmaxCodedException) {
      assertEquals("ERR_NO_APP_FOR_FILE", e.code)
    }
  }

  // --- Multi-Account / Headscale / LocalAPIClient.delete ---

  @Test
  fun localApiClientDeleteAndMultiAccountProfileLifecycle() = runTest {
    val store = createTestStore("multi_acct")
    val mockApp = Mockito.mock(libtailscale.Application::class.java)
    val okResp = Mockito.mock(LocalAPIResponse::class.java)
    Mockito.`when`(okResp.statusCode()).thenReturn(200L)
    Mockito.`when`(okResp.bodyBytes()).thenReturn("{}".toByteArray())
    Mockito.`when`(mockApp.callLocalAPI(anyLong(), anyString(), anyString(), any()))
      .thenReturn(okResp)

    val client = LocalAPIClient({ mockApp }, coroutineContext)
    client.delete("profiles/prof-old")
    Mockito.verify(mockApp).callLocalAPI(
      LocalAPIClient.DEFAULT_TIMEOUT_MS,
      "DELETE",
      "/localapi/v0/profiles/prof-old",
      null
    )

    // ControlURL validation runs BEFORE NewProfile() or prefs mutation.
    TailscaleController.setLocalApiClientForTest(client)
    TailscaleController.validateControlUrlHook = { raw ->
      if (raw.contains("ftp://")) throw TsmaxCodedException("ERR_INVALID_CONTROL_URL", "invalid scheme")
      raw.trimEnd('/')
    }
    try {
      TailscaleController.addTailnetProfile(app, "ftp://bad-headscale", null)
      fail("Expected ERR_INVALID_CONTROL_URL")
    } catch (e: TsmaxCodedException) {
      assertEquals("ERR_INVALID_CONTROL_URL", e.code)
    }
    // PUT profiles/ must NOT have been called for invalid URL.
    Mockito.verify(mockApp, Mockito.never()).callLocalAPI(
      anyLong(),
      Mockito.eq("PUT"),
      Mockito.eq("/localapi/v0/profiles/"),
      any()
    )

    // AuthKey flow invokes startProfileWithAuthKeyHook(normalizedUrl, authKey, createNewProfile = true).
    var capturedArgs: Triple<String, String, Boolean>? = null
    TailscaleController.startProfileWithAuthKeyHook = { url, key, createNew ->
      capturedArgs = Triple(url, key, createNew)
    }
    TailscaleController.addTailnetProfile(app, "https://hs.example.com/", "tskey-auth-123")
    assertEquals(Triple("https://hs.example.com", "tskey-auth-123", true), capturedArgs)
    drainStartedServiceActions()

    // loginWithAuthKey uses createNewProfile = false.
    TailscaleController.loginWithAuthKey(app, "https://hs2.example.com/", "tskey-auth-456")
    assertEquals(Triple("https://hs2.example.com", "tskey-auth-456", false), capturedArgs)
    drainStartedServiceActions()

    // deleteTailnetProfile calls DELETE profiles/<id>.
    TailscaleController.deleteTailnetProfile("prof-delete-1")
    Mockito.verify(mockApp).callLocalAPI(
      LocalAPIClient.DEFAULT_TIMEOUT_MS,
      "DELETE",
      "/localapi/v0/profiles/prof-delete-1",
      null
    )

    // Cold-start getTailscaleStatus() hydrates customControlUrls from TsmaxSecureStore.
    store.replaceCustomControlUrls(listOf("https://hs.example.com", "https://hs2.example.com"))
    TailscaleController.setAppContextForTest(app)
    TailscaleController.setSecureStoreForTest(store)
    val statusResp = Mockito.mock(LocalAPIResponse::class.java)
    Mockito.`when`(statusResp.statusCode()).thenReturn(200L)
    Mockito.`when`(statusResp.bodyBytes()).thenReturn("""{"BackendState":"Running"}""".toByteArray())
    Mockito.`when`(mockApp.callLocalAPI(anyLong(), Mockito.eq("GET"), Mockito.eq("/localapi/v0/status"), any()))
      .thenReturn(statusResp)
    val hydratedStatus = TailscaleController.getTailscaleStatus()
    assertEquals(listOf("https://hs.example.com", "https://hs2.example.com"), hydratedStatus["customControlUrls"])

    // aggregateTailscaleStatus surfaces controlUrl and customControlUrls on TailscaleStatus.
    val aggregated = TailscaleController.aggregateTailscaleStatus(
      statusJson = JSONObject("""{"BackendState":"Running"}"""),
      prefsJson = JSONObject("""{"ControlURL":"https://hs.example.com"}"""),
      profilesJson = JSONArray("""[{"ID":"p1","Name":"u@hs","ControlURL":"https://hs.example.com"}]"""),
      currentProfileJson = JSONObject("""{"ID":"p1","Name":"u@hs","ControlURL":"https://hs.example.com"}"""),
      networkingMode = NetworkingModeValues.USERSPACE,
      vpnTunnelActive = false,
      fallbackAuthUrl = null,
      customControlUrls = listOf("https://hs.example.com", "https://hs2.example.com")
    )
    assertEquals("https://hs.example.com", aggregated["controlUrl"])
    assertEquals(listOf("https://hs.example.com", "https://hs2.example.com"), aggregated["customControlUrls"])
    @Suppress("UNCHECKED_CAST")
    val profiles = aggregated["profiles"] as List<Map<String, Any?>>
    assertEquals("https://hs.example.com", profiles[0]["controlUrl"])
    store.clearAllConnectionProfiles()
  }

  // --- Encrypted Backup Export / Inspect / Merge (keyId Remapping) & Overwrite ---

  @Test
  fun backupInspectMergeWithKeyIdRemappingAndOverwriteImport() {
    val store = createTestStore("backup")

    // Existing key on target device has fingerprint SHA256:shared-fp under id "key_local_existing".
    val existingKeys = mutableListOf(
      JSONObject(
        """{"id":"key_local_existing","name":"Local","algorithm":"ed25519","publicKey":"ssh-ed25519 AAAA","fingerprint":"SHA256:shared-fp","hasPassphrase":false,"createdAt":"2026-12-01T00:00:00Z"}"""
      )
    )
    val deletedKeyIds = mutableListOf<String>()
    val importedSeq = AtomicInteger(1)

    TsmaxPhase3Bridge.listSshKeysHook = { JSONArray(existingKeys).toString() }
    TsmaxPhase3Bridge.deleteSshKeyHook = { id ->
      deletedKeyIds.add(id)
      existingKeys.removeIf { it.optString("id") == id }
    }
    TsmaxPhase3Bridge.importSshKeyHook = { _, _, name ->
      val idx = importedSeq.getAndIncrement()
      val newMeta = JSONObject(
        """{"id":"key_imported_$idx","name":"$name","algorithm":"ed25519","publicKey":"ssh-ed25519 BBBB","fingerprint":"SHA256:new-fp-$idx","hasPassphrase":false,"createdAt":"2026-12-14T00:00:00Z"}"""
      )
      existingKeys.add(newMeta)
      newMeta.toString()
    }
    // Use passthrough envelope hooks to avoid Go JNI dependency in pure Robolectric JVM test.
    TsmaxPhase3Bridge.encryptBackupHook = { payload, pass ->
      JSONObject().put("pass", pass).put("payload", payload).toString()
    }
    TsmaxPhase3Bridge.decryptBackupHook = { bundle, pass ->
      val obj = JSONObject(bundle)
      if (obj.optString("pass") != pass) {
        throw TsmaxCodedException("ERR_BACKUP_WRONG_PASSPHRASE", "wrong passphrase")
      }
      obj.getString("payload")
    }
    TsmaxPhase3Bridge.validateControlUrlHook = { raw -> raw.trim().trimEnd('/') }

    val backupPayload = JSONObject(
      """
      {
        "version": 1,
        "exportedAt": "2026-12-14T00:00:00Z",
        "includePrivateKeys": true,
        "connectionProfiles": [
          {
            "id": "prof-1",
            "name": "ExistingKeyServer",
            "host": "100.64.0.10",
            "port": 22,
            "username": "root",
            "authMode": "key",
            "keyId": "key_backup_shared",
            "password": "pw1",
            "keepaliveIntervalSec": 15,
            "autoReconnect": true,
            "createdAt": "2026-12-14T00:00:00Z",
            "updatedAt": "2026-12-14T00:00:00Z"
          },
          {
            "id": "prof-2",
            "name": "NewKeyServer",
            "host": "100.64.0.20",
            "port": 22,
            "username": "ubuntu",
            "authMode": "key",
            "keyId": "key_backup_new",
            "keepaliveIntervalSec": 15,
            "autoReconnect": true,
            "createdAt": "2026-12-14T00:00:00Z",
            "updatedAt": "2026-12-14T00:00:00Z"
          }
        ],
        "portForwardRules": [
          {
            "id": "pf-1",
            "name": "Tunnel",
            "direction": "local",
            "sshHost": "100.64.0.10",
            "sshPort": 22,
            "sshUsername": "root",
            "authMode": "key",
            "keyId": "key_backup_shared",
            "localHost": "127.0.0.1",
            "localPort": 8080,
            "remoteHost": "127.0.0.1",
            "remotePort": 80,
            "keepaliveIntervalSec": 15,
            "autoReconnect": true,
            "createdAt": "2026-12-14T00:00:00Z",
            "updatedAt": "2026-12-14T00:00:00Z"
          }
        ],
        "sshKeys": [
          {
            "id": "key_backup_shared",
            "name": "Shared",
            "algorithm": "ed25519",
            "publicKey": "ssh-ed25519 AAAA",
            "fingerprint": "SHA256:shared-fp",
            "hasPassphrase": false,
            "createdAt": "2026-12-01T00:00:00Z",
            "privateKeyPem": "-----BEGIN OPENSSH PRIVATE KEY-----\nSHARED\n-----END OPENSSH PRIVATE KEY-----"
          },
          {
            "id": "key_backup_new",
            "name": "Fresh",
            "algorithm": "ed25519",
            "publicKey": "ssh-ed25519 BBBB",
            "fingerprint": "SHA256:fresh-fp",
            "hasPassphrase": false,
            "createdAt": "2026-12-14T00:00:00Z",
            "privateKeyPem": "-----BEGIN OPENSSH PRIVATE KEY-----\nFRESH\n-----END OPENSSH PRIVATE KEY-----"
          }
        ],
        "tailnetServers": ["https://hs.example.com/"],
        "settings": {"defaultSshPort": 2222}
      }
      """.trimIndent()
    )
    val encryptedBundle = TsmaxPhase3Bridge.encryptBackupHook(backupPayload.toString(), "pass123")

    // 1. Inspect does not mutate stores.
    val preview = JSONObject(TsmaxPhase3Bridge.inspectEncryptedBackup(encryptedBundle, "pass123"))
    assertEquals(1, preview.getInt("version"))
    assertTrue(preview.getBoolean("includePrivateKeys"))
    assertEquals(2, preview.getInt("profileCount"))
    assertEquals(2, preview.getInt("keyCount"))
    assertEquals(1, preview.getInt("ruleCount"))
    assertTrue(preview.getBoolean("hasSettings"))
    assertEquals("[]", store.listConnectionProfilesJson())

    // 2. Merge deduplicates SHA256:shared-fp -> remaps key_backup_shared -> key_local_existing,
    //    and imports key_backup_new -> remaps key_backup_new -> key_imported_1!
    val mergeRes = JSONObject(
      TsmaxPhase3Bridge.importEncryptedBackupFromContent(app, encryptedBundle, "pass123", "merge", store)
    )
    assertEquals("merge", mergeRes.getString("strategy"))
    assertEquals(2, mergeRes.getInt("profilesImported"))
    assertEquals(1, mergeRes.getInt("keysImported"))
    assertEquals(1, mergeRes.getInt("keysSkipped"))
    assertEquals(1, mergeRes.getInt("rulesImported"))
    assertTrue(mergeRes.getBoolean("settingsImported"))
    assertTrue(mergeRes.getString("restoredSettingsJson").contains("2222"))

    val mergedProfiles = JSONArray(store.listConnectionProfilesJson())
    assertEquals(2, mergedProfiles.length())
    assertEquals("key_local_existing", mergedProfiles.getJSONObject(0).getString("keyId"))
    assertEquals("key_imported_1", mergedProfiles.getJSONObject(1).getString("keyId"))
    assertEquals("pw1", store.loadProfileSecret("prof-1"))

    val mergedRules = JSONArray(store.listPortForwardRulesJson())
    assertEquals("key_local_existing", mergedRules.getJSONObject(0).getString("keyId"))
    assertEquals(listOf("https://hs.example.com"), store.listCustomControlUrls())

    // 3. Prepare export round-trip captures profiles, secrets, rules, keys, and tailnet servers.
    TsmaxPhase3Bridge.exportSshPrivateKeyHook = { "PEM-CONTENT" }
    val prepared = TsmaxPhase3Bridge.prepareEncryptedBackup(
      app,
      """{"passphrase":"p","includePrivateKeys":true,"settingsSnapshotJson":"{\"theme\":\"dark\"}"}""",
      store,
      mapOf("controlUrl" to "https://hs-live.example.com")
    )
    assertEquals(2, prepared.profileCount)
    assertEquals(1, prepared.ruleCount)
    assertEquals(2, prepared.tailnetCount)

    // 4. Overwrite replaces existing profiles, rules, tailnet servers, and deletes existing SSH keys first.
    store.saveConnectionProfile(
      """{"id":"extra-prof","name":"Extra","host":"100.64.0.99","port":22,"username":"x","authMode":"tailscale"}""",
      null
    )
    val overwriteRes = JSONObject(
      TsmaxPhase3Bridge.importEncryptedBackupFromContent(app, encryptedBundle, "pass123", "overwrite", store)
    )
    assertEquals("overwrite", overwriteRes.getString("strategy"))
    assertEquals(2, overwriteRes.getInt("keysImported"))
    assertEquals(0, overwriteRes.getInt("keysSkipped"))
    assertTrue(deletedKeyIds.contains("key_local_existing"))
    val afterOverwriteProfiles = JSONArray(store.listConnectionProfilesJson())
    assertEquals(2, afterOverwriteProfiles.length())
  }

  @Test
  fun readSshKeyFromContentUriReadsPemAndRejectsOversizedFile() {
    val pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nTEST\n-----END OPENSSH PRIVATE KEY-----\n"
    val validFile = File(app.cacheDir, "work-bastion.pem").apply { writeText(pem) }
    val validUri = Uri.fromFile(validFile)
    try {
      val picked = TsmaxCoreModule.readSshKeyFromContentUri(app, validUri)
      assertEquals("work-bastion.pem", picked["name"])
      assertEquals(pem, picked["content"])
      assertEquals(validUri.toString(), picked["uri"])
    } finally {
      validFile.delete()
    }

    val oversizedFile = File(app.cacheDir, "too-big.bin").apply {
      writeBytes(ByteArray(TsmaxCoreModule.MAX_SSH_KEY_FILE_BYTES + 1024) { 'A'.code.toByte() })
    }
    try {
      var thrown: Throwable? = null
      try {
        TsmaxCoreModule.readSshKeyFromContentUri(app, Uri.fromFile(oversizedFile))
      } catch (t: Throwable) {
        thrown = t
      }
      assertTrue(thrown is TsmaxCodedException)
      assertEquals("ERR_SSH_KEY_FILE_TOO_LARGE", (thrown as TsmaxCodedException).code)
    } finally {
      oversizedFile.delete()
    }
  }

  @Test
  fun startInteractiveLoginAutoStartsUserspaceAndInvokesBeginInteractiveLoginHook() = runTest {
    val store = createTestStore("login_autostart")
    val mockApp = Mockito.mock(libtailscale.Application::class.java)
    val statusResp = Mockito.mock(LocalAPIResponse::class.java)
    Mockito.`when`(statusResp.statusCode()).thenReturn(200L)
    Mockito.`when`(statusResp.bodyBytes()).thenReturn(
      """{"BackendState":"NeedsLogin","AuthURL":"https://login.tailscale.com/a/autostart1"}""".toByteArray()
    )
    Mockito.`when`(mockApp.callLocalAPI(anyLong(), Mockito.eq("GET"), Mockito.eq("/localapi/v0/status"), any()))
      .thenReturn(statusResp)

    TailscaleController.setAppContextForTest(app)
    TailscaleController.setSecureStoreForTest(store)
    TailscaleController.setLocalApiClientForTest(LocalAPIClient({ mockApp }, coroutineContext))
    TailscaleController.persistNetworkingMode(app, NetworkingModeValues.USERSPACE)
    TailscaleController.setDesiredRunning(false)

    TailscaleController.validateControlUrlHook = { raw -> raw.trimEnd('/') }
    var capturedHookArgs: Pair<String, Boolean>? = null
    TailscaleController.beginInteractiveLoginHook = { url, apply ->
      capturedHookArgs = url to apply
    }

    val url = TailscaleController.startInteractiveLogin(app, "https://headscale.example.com/")
    assertEquals("https://login.tailscale.com/a/autostart1", url)
    assertEquals("https://headscale.example.com" to true, capturedHookArgs)
    assertTrue(TailscaleController.desiredRunning.get())
    drainStartedServiceActions()

    // Also verifies appPreferencesJson encrypted round-trip + plain settings backup resilience
    store.saveAppPreferencesJson("""{"defaultUsername":"baby","fontSize":12,"nodeUsernames":{"peer:p1":"ubuntu"}}""")
    assertTrue(store.loadAppPreferencesJson().contains("ubuntu"))
    assertTrue(store.loadAppPreferencesJson().contains("\"fontSize\":12"))
    val statePrefsFile = app.getSharedPreferences("tsmax_p3_state_login_autostart", Context.MODE_PRIVATE)
    assertTrue(statePrefsFile.getString(TsmaxSecureStore.KEY_APP_PREFERENCES, "")!!.startsWith("v1:"))
    // Even if encrypted pref is cleared/invalidated, plain settings pref keeps user preferences intact.
    statePrefsFile.edit().remove(TsmaxSecureStore.KEY_APP_PREFERENCES).commit()
    assertTrue(store.loadAppPreferencesJson().contains("\"fontSize\":12"))
  }
}
