package expo.modules.tsmaxcore

import android.content.Context
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.Settings
import android.util.Base64
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.net.NetworkInterface
import java.security.KeyStore
import java.util.Collections
import java.util.Locale

class TsmaxAppContext(
  private val context: Context,
  private val secureStore: TsmaxSecureStore
) : libtailscale.AppContext {

  private val appContext = context.applicationContext

  override fun log(tag: String, logLine: String) {
    Log.d(tag, logLine)
  }

  override fun encryptToPref(key: String, value: String) {
    secureStore.encryptToPref(key, value)
  }

  override fun decryptFromPref(key: String): String {
    return secureStore.decryptFromPref(key)
  }

  override fun getStateStoreKeysJSON(): String {
    return secureStore.getStateStoreKeysJson()
  }

  override fun getOSVersion(): String {
    return try {
      Build.VERSION.RELEASE ?: "Android"
    } catch (_: Throwable) {
      "Android"
    }
  }

  override fun getSDKInt(): Long {
    return try {
      Build.VERSION.SDK_INT.toLong()
    } catch (_: Throwable) {
      26L
    }
  }

  override fun getDeviceName(): String {
    return try {
      val globalName = Settings.Global.getString(
        appContext.contentResolver,
        Settings.Global.DEVICE_NAME
      )
      if (!globalName.isNullOrBlank()) {
        return globalName
      }
      val manu = Build.MANUFACTURER ?: ""
      var model = Build.MODEL ?: "Android"
      val idx = if (manu.isNotEmpty()) {
        model.lowercase(Locale.getDefault()).indexOf(manu.lowercase(Locale.getDefault()))
      } else {
        -1
      }
      if (idx != -1) {
        model = model.substring(idx + manu.length).trim()
      }
      listOf(manu, model).filter { it.isNotBlank() }.joinToString(" ").ifBlank { "Android" }
    } catch (_: Throwable) {
      "Android"
    }
  }

  override fun getInstallSource(): String {
    return try {
      val pm = appContext.packageManager
      val pkg = appContext.packageName
      val installer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        pm.getInstallSourceInfo(pkg).installingPackageName
      } else {
        @Suppress("DEPRECATION")
        pm.getInstallerPackageName(pkg)
      }
      installer?.takeIf { it.isNotBlank() } ?: "tsmax"
    } catch (_: Throwable) {
      "tsmax"
    }
  }

  override fun shouldUseGoogleDNSFallback(): Boolean {
    return true
  }

  override fun isChromeOS(): Boolean {
    return try {
      appContext.packageManager.hasSystemFeature("android.hardware.type.pc")
    } catch (_: Throwable) {
      false
    }
  }

  override fun isClientLoggingEnabled(): Boolean {
    return false
  }

  override fun getInterfacesAsJson(): String {
    return try {
      val enumeration = NetworkInterface.getNetworkInterfaces() ?: return "[]"
      val interfaces = Collections.list(enumeration)
      val array = JSONArray()
      for (nif in interfaces) {
        try {
          val obj = JSONObject()
          obj.put("name", nif.name ?: "")
          obj.put("index", nif.index)
          obj.put("mtu", nif.mtu)
          obj.put("up", nif.isUp)
          obj.put("broadcast", nif.supportsMulticast())
          obj.put("loopback", nif.isLoopback)
          obj.put("pointToPoint", nif.isPointToPoint)
          obj.put("multicast", nif.supportsMulticast())

          val addrsArr = JSONArray()
          for (ia in nif.interfaceAddresses) {
            val addr = ia.address ?: continue
            val host = addr.hostAddress ?: continue
            val addrObj = JSONObject()
            addrObj.put("ip", host)
            addrObj.put("prefixLen", ia.networkPrefixLength.toInt())
            addrsArr.put(addrObj)
          }
          obj.put("addrs", addrsArr)
          array.put(obj)
        } catch (_: Throwable) {
          continue
        }
      }
      array.toString()
    } catch (_: Throwable) {
      "[]"
    }
  }

  @Throws(Exception::class)
  override fun getSyspolicyStringValue(key: String): String {
    throw Exception("no such key")
  }

  @Throws(Exception::class)
  override fun getSyspolicyBooleanValue(key: String): Boolean {
    throw Exception("no such key")
  }

  @Throws(Exception::class)
  override fun getSyspolicyStringArrayJSONValue(key: String): String {
    throw Exception("no such key")
  }

  override fun hardwareAttestationKeySupported(): Boolean = false

  override fun hardwareAttestationKeyCreate(): String {
    throw UnsupportedOperationException("hardware attestation disabled in Phase 1")
  }

  override fun hardwareAttestationKeyRelease(id: String) {
    throw UnsupportedOperationException("hardware attestation disabled in Phase 1")
  }

  override fun hardwareAttestationKeyPublic(id: String): ByteArray {
    throw UnsupportedOperationException("hardware attestation disabled in Phase 1")
  }

  override fun hardwareAttestationKeySign(id: String, data: ByteArray): ByteArray {
    throw UnsupportedOperationException("hardware attestation disabled in Phase 1")
  }

  override fun hardwareAttestationKeyLoad(id: String) {
    throw UnsupportedOperationException("hardware attestation disabled in Phase 1")
  }

  override fun bindSocketToNetwork(fd: Int): Boolean {
    val net = TsmaxNetworkMonitor.cachedDefaultNetwork ?: return false
    return try {
      ParcelFileDescriptor.fromFd(fd).use { pfd ->
        net.bindSocket(pfd.fileDescriptor)
      }
      true
    } catch (e: Throwable) {
      Log.w(TAG, "bindSocketToNetwork failed for fd=$fd: ${e.message}")
      false
    }
  }

  override fun getUserCACertsPEM(): ByteArray {
    return try {
      val ks = KeyStore.getInstance("AndroidCAStore")
      ks.load(null)
      val sb = StringBuilder()
      for (alias in ks.aliases()) {
        if (!alias.startsWith("user:")) continue
        val cert = ks.getCertificate(alias) ?: continue
        val pem = Base64.encodeToString(cert.encoded, Base64.NO_WRAP)
        sb.append("-----BEGIN CERTIFICATE-----\n")
        pem.chunked(64).forEach { sb.append(it).append('\n') }
        sb.append("-----END CERTIFICATE-----\n")
      }
      sb.toString().toByteArray(Charsets.UTF_8)
    } catch (_: Throwable) {
      ByteArray(0)
    }
  }

  companion object {
    private const val TAG = "TsmaxAppContext"
  }
}
