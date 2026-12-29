package expo.modules.tsmaxcore

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import tsmaxcore.KeyStoreBridge
import java.nio.ByteBuffer
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

interface CipherEngine {
  fun encrypt(plaintext: ByteArray): ByteArray
  fun decrypt(ciphertext: ByteArray): ByteArray
}

internal class AndroidKeystoreCipherEngine(
  private val keyAlias: String = DEFAULT_KEY_ALIAS
) : CipherEngine {

  private fun getOrCreateKey(): SecretKey {
    val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
    val existing = ks.getKey(keyAlias, null) as? SecretKey
    if (existing != null) {
      return existing
    }
    val keyGenerator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
    val spec = KeyGenParameterSpec.Builder(
      keyAlias,
      KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
    )
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setKeySize(256)
      .build()
    keyGenerator.init(spec)
    return keyGenerator.generateKey()
  }

  override fun encrypt(plaintext: ByteArray): ByteArray {
    val key = getOrCreateKey()
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.ENCRYPT_MODE, key)
    val iv = cipher.iv
    val encrypted = cipher.doFinal(plaintext)
    val out = ByteBuffer.allocate(4 + iv.size + encrypted.size)
    out.putInt(iv.size)
    out.put(iv)
    out.put(encrypted)
    return out.array()
  }

  override fun decrypt(ciphertext: ByteArray): ByteArray {
    val buffer = ByteBuffer.wrap(ciphertext)
    val ivLen = buffer.int
    require(ivLen in 12..32) { "Invalid GCM IV length: $ivLen" }
    val iv = ByteArray(ivLen)
    buffer.get(iv)
    val encrypted = ByteArray(buffer.remaining())
    buffer.get(encrypted)

    val key = getOrCreateKey()
    val cipher = Cipher.getInstance(TRANSFORMATION)
    cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv))
    return cipher.doFinal(encrypted)
  }

  companion object {
    private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    private const val DEFAULT_KEY_ALIAS = "tsmax_master_key_v1"
    private const val TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_LENGTH_BITS = 128
  }
}

class TsmaxSecureStore internal constructor(
  private val prefs: SharedPreferences,
  private val profilesPrefs: SharedPreferences,
  private val cipherEngine: CipherEngine,
  private val portForwardPrefs: SharedPreferences = profilesPrefs,
  private val settingsPrefs: SharedPreferences = portForwardPrefs
) : KeyStoreBridge {

  constructor(context: Context) : this(
    prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE),
    profilesPrefs = context.applicationContext.getSharedPreferences(PROFILES_PREFS_NAME, Context.MODE_PRIVATE),
    cipherEngine = AndroidKeystoreCipherEngine(),
    portForwardPrefs = context.applicationContext.getSharedPreferences(PORT_FORWARD_PREFS_NAME, Context.MODE_PRIVATE),
    settingsPrefs = context.applicationContext.getSharedPreferences(SETTINGS_PREFS_NAME, Context.MODE_PRIVATE)
  )

  private val lock = Any()

  fun encryptToPref(key: String, value: String) {
    synchronized(lock) {
      val encrypted = cipherEngine.encrypt(value.toByteArray(Charsets.UTF_8))
      val encoded = VALUE_PREFIX + Base64.encodeToString(encrypted, Base64.NO_WRAP)
      if (!prefs.edit().putString(key, encoded).commit()) {
        throw IllegalStateException("Failed to persist encrypted preference for key=$key")
      }
    }
  }

  fun decryptFromPref(key: String): String {
    synchronized(lock) {
      val raw = prefs.getString(key, null) ?: return ""
      if (!raw.startsWith(VALUE_PREFIX)) {
        return ""
      }
      val payload = Base64.decode(raw.removePrefix(VALUE_PREFIX), Base64.NO_WRAP)
      return cipherEngine.decrypt(payload).toString(Charsets.UTF_8)
    }
  }

  fun getStateStoreKeysJson(): String {
    synchronized(lock) {
      val keys = prefs.all.keys
        .filter { it.startsWith(STATESTORE_PREFIX) }
        .map { it.removePrefix(STATESTORE_PREFIX) }
        .sorted()
      return JSONArray(keys).toString()
    }
  }

  @Throws(Exception::class)
  override fun saveSecret(key: String, value: String) {
    encryptToPref(SECRET_PREFIX + key, value)
  }

  @Throws(Exception::class)
  override fun loadSecret(key: String): String {
    return decryptFromPref(SECRET_PREFIX + key)
  }

  @Throws(Exception::class)
  override fun deleteSecret(key: String) {
    synchronized(lock) {
      prefs.edit().remove(SECRET_PREFIX + key).commit()
    }
  }

  @Throws(Exception::class)
  override fun listSecretKeys(prefix: String): String {
    synchronized(lock) {
      val fullPrefix = SECRET_PREFIX + prefix
      val matching = prefs.all.keys
        .filter { it.startsWith(fullPrefix) }
        .map { it.removePrefix(SECRET_PREFIX) }
        .sorted()
      return JSONArray(matching).toString()
    }
  }

  private fun readEncryptedListJson(targetPrefs: SharedPreferences, key: String): String {
    val raw = targetPrefs.getString(key, null) ?: return "[]"
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return "[]"
    if (raw.startsWith(VALUE_PREFIX)) {
      val payload = Base64.decode(raw.removePrefix(VALUE_PREFIX), Base64.NO_WRAP)
      val decrypted = cipherEngine.decrypt(payload).toString(Charsets.UTF_8).trim()
      return decrypted.ifEmpty { "[]" }
    }
    if (trimmed.startsWith("[")) {
      // Transparent one-time migration from legacy plaintext JSON array.
      JSONArray(trimmed)
      writeEncryptedListJson(targetPrefs, key, trimmed)
      return trimmed
    }
    return "[]"
  }

  private fun writeEncryptedListJson(targetPrefs: SharedPreferences, key: String, jsonArrayString: String) {
    val encrypted = cipherEngine.encrypt(jsonArrayString.toByteArray(Charsets.UTF_8))
    val encoded = VALUE_PREFIX + Base64.encodeToString(encrypted, Base64.NO_WRAP)
    if (!targetPrefs.edit().putString(key, encoded).commit()) {
      throw IllegalStateException("Failed to persist encrypted list for key=$key")
    }
  }

  fun listConnectionProfilesJson(): String {
    synchronized(lock) {
      return readEncryptedListJson(profilesPrefs, KEY_PROFILES_LIST)
    }
  }

  fun saveConnectionProfile(profileJson: String, password: String?): String {
    synchronized(lock) {
      val incoming = JSONObject(profileJson)
      val id = incoming.getString("id")
      if (!password.isNullOrEmpty()) {
        saveSecret(PROFILE_SECRET_PREFIX + id, password)
        incoming.put("hasSavedPassword", true)
      } else if (incoming.has("hasSavedPassword") && !incoming.optBoolean("hasSavedPassword", false)) {
        deleteSecret(PROFILE_SECRET_PREFIX + id)
        incoming.put("hasSavedPassword", false)
      } else {
        val existingSecret = loadSecret(PROFILE_SECRET_PREFIX + id)
        if (!incoming.has("hasSavedPassword")) {
          incoming.put("hasSavedPassword", existingSecret.isNotEmpty())
        }
      }

      val existingArr = JSONArray(readEncryptedListJson(profilesPrefs, KEY_PROFILES_LIST))
      val updatedArr = JSONArray()
      var replaced = false
      for (i in 0 until existingArr.length()) {
        val item = existingArr.optJSONObject(i) ?: continue
        if (item.optString("id") == id) {
          updatedArr.put(incoming)
          replaced = true
        } else {
          updatedArr.put(item)
        }
      }
      if (!replaced) {
        updatedArr.put(incoming)
      }
      val serialized = updatedArr.toString()
      writeEncryptedListJson(profilesPrefs, KEY_PROFILES_LIST, serialized)
      return serialized
    }
  }

  fun deleteConnectionProfile(profileId: String): String {
    synchronized(lock) {
      deleteSecret(PROFILE_SECRET_PREFIX + profileId)
      val existingArr = JSONArray(readEncryptedListJson(profilesPrefs, KEY_PROFILES_LIST))
      val updatedArr = JSONArray()
      for (i in 0 until existingArr.length()) {
        val item = existingArr.optJSONObject(i) ?: continue
        if (item.optString("id") != profileId) {
          updatedArr.put(item)
        }
      }
      val serialized = updatedArr.toString()
      writeEncryptedListJson(profilesPrefs, KEY_PROFILES_LIST, serialized)
      return serialized
    }
  }

  fun clearAllConnectionProfiles() {
    synchronized(lock) {
      val existingSecretKeys = JSONArray(listSecretKeys(PROFILE_SECRET_PREFIX))
      for (i in 0 until existingSecretKeys.length()) {
        deleteSecret(existingSecretKeys.getString(i))
      }
      writeEncryptedListJson(profilesPrefs, KEY_PROFILES_LIST, "[]")
    }
  }

  fun loadProfileSecret(profileId: String): String {
    if (profileId.isBlank()) return ""
    return loadSecret(PROFILE_SECRET_PREFIX + profileId)
  }

  fun listRdpProfilesJson(): String {
    synchronized(lock) {
      return readEncryptedListJson(profilesPrefs, KEY_RDP_PROFILES_LIST)
    }
  }

  fun saveRdpProfile(profileJson: String, password: String?): String {
    synchronized(lock) {
      val incoming = JSONObject(profileJson)
      val id = incoming.getString("id")
      if (!password.isNullOrEmpty()) {
        saveSecret(RDP_PROFILE_SECRET_PREFIX + id, password)
        incoming.put("hasSavedPassword", true)
      } else if (password == "" || (incoming.has("hasSavedPassword") && !incoming.optBoolean("hasSavedPassword", false))) {
        deleteSecret(RDP_PROFILE_SECRET_PREFIX + id)
        incoming.put("hasSavedPassword", false)
      } else {
        val existingSecret = loadSecret(RDP_PROFILE_SECRET_PREFIX + id)
        if (!incoming.has("hasSavedPassword")) {
          incoming.put("hasSavedPassword", existingSecret.isNotEmpty())
        }
      }

      val existingArr = JSONArray(readEncryptedListJson(profilesPrefs, KEY_RDP_PROFILES_LIST))
      val updatedArr = JSONArray()
      var replaced = false
      for (i in 0 until existingArr.length()) {
        val item = existingArr.optJSONObject(i) ?: continue
        if (item.optString("id") == id) {
          updatedArr.put(incoming)
          replaced = true
        } else {
          updatedArr.put(item)
        }
      }
      if (!replaced) {
        updatedArr.put(incoming)
      }
      val serialized = updatedArr.toString()
      writeEncryptedListJson(profilesPrefs, KEY_RDP_PROFILES_LIST, serialized)
      return serialized
    }
  }

  fun deleteRdpProfile(profileId: String): String {
    synchronized(lock) {
      deleteSecret(RDP_PROFILE_SECRET_PREFIX + profileId)
      val existingArr = JSONArray(readEncryptedListJson(profilesPrefs, KEY_RDP_PROFILES_LIST))
      val updatedArr = JSONArray()
      for (i in 0 until existingArr.length()) {
        val item = existingArr.optJSONObject(i) ?: continue
        if (item.optString("id") != profileId) {
          updatedArr.put(item)
        }
      }
      val serialized = updatedArr.toString()
      writeEncryptedListJson(profilesPrefs, KEY_RDP_PROFILES_LIST, serialized)
      return serialized
    }
  }

  fun loadRdpProfileSecret(profileId: String): String {
    if (profileId.isBlank()) return ""
    return loadSecret(RDP_PROFILE_SECRET_PREFIX + profileId)
  }

  fun listPortForwardRulesJson(): String {
    synchronized(lock) {
      return readEncryptedListJson(portForwardPrefs, KEY_RULES_LIST)
    }
  }

  fun savePortForwardRule(ruleJson: String, password: String?): String {
    synchronized(lock) {
      val incoming = JSONObject(ruleJson)
      val id = incoming.getString("id")
      if (!password.isNullOrEmpty()) {
        saveSecret(PORT_FORWARD_SECRET_PREFIX + id, password)
        incoming.put("hasSavedPassword", true)
      } else if (password == "" || (incoming.has("hasSavedPassword") && !incoming.optBoolean("hasSavedPassword", false))) {
        deleteSecret(PORT_FORWARD_SECRET_PREFIX + id)
        incoming.put("hasSavedPassword", false)
      } else {
        val existingSecret = loadSecret(PORT_FORWARD_SECRET_PREFIX + id)
        if (!incoming.has("hasSavedPassword")) {
          incoming.put("hasSavedPassword", existingSecret.isNotEmpty())
        }
      }

      val existingArr = JSONArray(readEncryptedListJson(portForwardPrefs, KEY_RULES_LIST))
      val updatedArr = JSONArray()
      var replaced = false
      for (i in 0 until existingArr.length()) {
        val item = existingArr.optJSONObject(i) ?: continue
        if (item.optString("id") == id) {
          updatedArr.put(incoming)
          replaced = true
        } else {
          updatedArr.put(item)
        }
      }
      if (!replaced) {
        updatedArr.put(incoming)
      }
      val serialized = updatedArr.toString()
      writeEncryptedListJson(portForwardPrefs, KEY_RULES_LIST, serialized)
      return serialized
    }
  }

  fun deletePortForwardRule(ruleId: String): String {
    synchronized(lock) {
      deleteSecret(PORT_FORWARD_SECRET_PREFIX + ruleId)
      val existingArr = JSONArray(readEncryptedListJson(portForwardPrefs, KEY_RULES_LIST))
      val updatedArr = JSONArray()
      for (i in 0 until existingArr.length()) {
        val item = existingArr.optJSONObject(i) ?: continue
        if (item.optString("id") != ruleId) {
          updatedArr.put(item)
        }
      }
      val serialized = updatedArr.toString()
      writeEncryptedListJson(portForwardPrefs, KEY_RULES_LIST, serialized)
      return serialized
    }
  }

  fun clearAllPortForwardRules() {
    synchronized(lock) {
      val existingSecretKeys = JSONArray(listSecretKeys(PORT_FORWARD_SECRET_PREFIX))
      for (i in 0 until existingSecretKeys.length()) {
        deleteSecret(existingSecretKeys.getString(i))
      }
      writeEncryptedListJson(portForwardPrefs, KEY_RULES_LIST, "[]")
    }
  }

  fun loadPortForwardSecret(ruleId: String): String {
    if (ruleId.isBlank()) return ""
    return loadSecret(PORT_FORWARD_SECRET_PREFIX + ruleId)
  }

  fun loadTaildropReceivedMetaJson(): String {
    synchronized(lock) {
      val raw = decryptFromPref(KEY_TAILDROP_RECEIVED_META).trim()
      return if (raw.startsWith("[")) raw else "[]"
    }
  }

  fun saveTaildropReceivedMetaJson(jsonArrayString: String) {
    synchronized(lock) {
      encryptToPref(KEY_TAILDROP_RECEIVED_META, jsonArrayString)
    }
  }

  fun listCustomControlUrls(): List<String> {
    synchronized(lock) {
      val raw = decryptFromPref(KEY_CUSTOM_CONTROL_URLS).trim()
      if (!raw.startsWith("[")) return emptyList()
      val arr = JSONArray(raw)
      val out = mutableListOf<String>()
      for (i in 0 until arr.length()) {
        arr.optString(i, "").trim().takeIf { it.isNotEmpty() }?.let { url ->
          if (!out.contains(url)) out.add(url)
        }
      }
      return out
    }
  }

  fun addCustomControlUrl(url: String): List<String> {
    val trimmed = url.trim()
    synchronized(lock) {
      val current = listCustomControlUrls().toMutableList()
      if (trimmed.isNotEmpty() && !current.contains(trimmed)) {
        current.add(trimmed)
        encryptToPref(KEY_CUSTOM_CONTROL_URLS, JSONArray(current).toString())
      }
      return current
    }
  }

  fun replaceCustomControlUrls(urls: List<String>) {
    synchronized(lock) {
      val deduped = urls.map { it.trim() }.filter { it.isNotEmpty() }.distinct()
      encryptToPref(KEY_CUSTOM_CONTROL_URLS, JSONArray(deduped).toString())
    }
  }

  fun loadSecuritySettingsJson(): String {
    synchronized(lock) {
      return decryptFromPref(KEY_SECURITY_SETTINGS)
    }
  }

  fun saveSecuritySettingsJson(json: String) {
    synchronized(lock) {
      encryptToPref(KEY_SECURITY_SETTINGS, json)
    }
  }

  fun loadAppPreferencesJson(): String {
    synchronized(lock) {
      val plain = settingsPrefs.getString(KEY_APP_PREFERENCES_PLAIN, null)?.trim().orEmpty()
      if (plain.startsWith("{")) {
        return plain
      }
      val decrypted = runCatching { decryptFromPref(KEY_APP_PREFERENCES).trim() }.getOrDefault("")
      if (decrypted.startsWith("{")) {
        settingsPrefs.edit().putString(KEY_APP_PREFERENCES_PLAIN, decrypted).commit()
        return decrypted
      }
      return "{}"
    }
  }

  fun saveAppPreferencesJson(json: String) {
    synchronized(lock) {
      val trimmed = json.trim().ifEmpty { "{}" }
      settingsPrefs.edit().putString(KEY_APP_PREFERENCES_PLAIN, trimmed).commit()
      runCatching { encryptToPref(KEY_APP_PREFERENCES, trimmed) }
    }
  }

  companion object {
    private const val PREFS_NAME = "tsmax_secure_prefs"
    private const val PROFILES_PREFS_NAME = "tsmax_profiles_prefs"
    internal const val KEY_PROFILES_LIST = "connection_profiles_json"
    internal const val KEY_RDP_PROFILES_LIST = "rdp_profiles_json"
    private const val PORT_FORWARD_PREFS_NAME = "tsmax_port_forward_prefs"
    private const val SETTINGS_PREFS_NAME = "tsmax_settings_prefs"
    internal const val KEY_RULES_LIST = "port_forward_rules_json"
    internal const val KEY_TAILDROP_RECEIVED_META = "taildrop_received_meta_json"
    internal const val KEY_CUSTOM_CONTROL_URLS = "custom_control_urls_json"
    internal const val KEY_SECURITY_SETTINGS = "security_settings_json"
    internal const val KEY_APP_PREFERENCES = "app_preferences_json"
    internal const val KEY_APP_PREFERENCES_PLAIN = "app_preferences_plain_json"
    private const val VALUE_PREFIX = "v1:"
    private const val STATESTORE_PREFIX = "statestore-"
    private const val SECRET_PREFIX = "secret-"
    const val PROFILE_SECRET_PREFIX = "ssh-profile-secret-"
    const val RDP_PROFILE_SECRET_PREFIX = "rdp_profile_secret:"
    const val PORT_FORWARD_SECRET_PREFIX = "pf-rule-secret-"
  }
}
