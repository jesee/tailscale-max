package expo.modules.tsmaxcore

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TsmaxSecureStoreAndAppContextTest {

  private class XorTestCipherEngine : CipherEngine {
    override fun encrypt(plaintext: ByteArray): ByteArray =
      plaintext.map { (it.toInt() xor 0x5A).toByte() }.toByteArray()

    override fun decrypt(ciphertext: ByteArray): ByteArray =
      ciphertext.map { (it.toInt() xor 0x5A).toByte() }.toByteArray()
  }

  private fun createTestStore(suffix: String): TsmaxSecureStore {
    val context = ApplicationProvider.getApplicationContext<Application>()
    val statePrefs = context.getSharedPreferences("tsmax_test_state_$suffix", Context.MODE_PRIVATE)
    val profilesPrefs = context.getSharedPreferences("tsmax_test_profiles_$suffix", Context.MODE_PRIVATE)
    statePrefs.edit().clear().commit()
    profilesPrefs.edit().clear().commit()
    return TsmaxSecureStore(statePrefs, profilesPrefs, XorTestCipherEngine())
  }

  @Test
  fun saveConnectionProfileDeletesSecretWhenHasSavedPasswordIsExplicitlyFalse() {
    val store = createTestStore("secret_delete")
    val profileId = "prof-ssh-1"

    val savedJson = JSONArray(
      store.saveConnectionProfile(
        """{"id":"$profileId","name":"Prod","host":"100.64.0.10","port":22,"username":"ubuntu","authMode":"password"}""",
        "s3cr3t!"
      )
    ).getJSONObject(0)
    assertTrue(savedJson.getBoolean("hasSavedPassword"))
    assertEquals("s3cr3t!", store.loadProfileSecret(profileId))

    // Editing profile metadata without changing password preserves secret.
    val preservedJson = JSONArray(
      store.saveConnectionProfile(
        """{"id":"$profileId","name":"Prod Renamed","host":"100.64.0.10","port":22,"username":"ubuntu","authMode":"password","hasSavedPassword":true}""",
        null
      )
    ).getJSONObject(0)
    assertTrue(preservedJson.getBoolean("hasSavedPassword"))
    assertEquals("s3cr3t!", store.loadProfileSecret(profileId))

    // Explicitly clearing password deletes stored secret.
    val clearedJson = JSONArray(
      store.saveConnectionProfile(
        """{"id":"$profileId","name":"Prod Renamed","host":"100.64.0.10","port":22,"username":"ubuntu","authMode":"tailscale_ssh","hasSavedPassword":false}""",
        null
      )
    ).getJSONObject(0)
    assertFalse(clearedJson.getBoolean("hasSavedPassword"))
    assertEquals("", store.loadProfileSecret(profileId))
  }

  @Test
  fun encryptToPrefAndDecryptFromPrefAndStateKeysRoundTrip() {
    val store = createTestStore("pref_roundtrip")
    store.encryptToPref("statestore-nodekey", "privkey:abc123")
    store.encryptToPref("non-statestore-key", "ignored")
    assertEquals("privkey:abc123", store.decryptFromPref("statestore-nodekey"))

    val keys = JSONArray(store.getStateStoreKeysJson())
    assertEquals(1, keys.length())
    assertEquals("nodekey", keys.getString(0))

    store.deleteConnectionProfile("nonexistent")
  }

  @Test
  fun appContextHonors23MethodContractAndSyspolicyNoSuchKeyExceptions() {
    val context = ApplicationProvider.getApplicationContext<Application>()
    val store = createTestStore("app_context")
    val appCtx = TsmaxAppContext(context, store)

    assertTrue(appCtx.getSDKInt() > 0L)
    assertTrue(appCtx.getOSVersion().isNotBlank())
    assertTrue(appCtx.getDeviceName().isNotBlank())
    assertEquals("tsmax", appCtx.getInstallSource())
    assertTrue(appCtx.shouldUseGoogleDNSFallback())
    assertFalse(appCtx.isChromeOS())
    assertFalse(appCtx.isClientLoggingEnabled())
    assertFalse(appCtx.hardwareAttestationKeySupported())
    assertNotNull(appCtx.getUserCACertsPEM())

    val interfacesJson = JSONArray(appCtx.getInterfacesAsJson())
    assertNotNull(interfacesJson)

    TsmaxNetworkMonitor.cachedDefaultNetwork = null
    assertFalse(appCtx.bindSocketToNetwork(0))

    try {
      appCtx.getSyspolicyStringValue("ControlURL")
      fail("Expected Exception(\"no such key\")")
    } catch (e: Exception) {
      assertEquals("no such key", e.message)
    }

    try {
      appCtx.getSyspolicyBooleanValue("EnableTailscale")
      fail("Expected Exception(\"no such key\")")
    } catch (e: Exception) {
      assertEquals("no such key", e.message)
    }

    try {
      appCtx.getSyspolicyStringArrayJSONValue("AllowedSuggestedExitNodes")
      fail("Expected Exception(\"no such key\")")
    } catch (e: Exception) {
      assertEquals("no such key", e.message)
    }
  }
}
