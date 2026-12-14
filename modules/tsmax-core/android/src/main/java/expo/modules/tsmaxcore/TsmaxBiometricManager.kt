package expo.modules.tsmaxcore

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.os.Build
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean

data class BiometricAvailability(
  val biometricAvailable: Boolean,
  val hasHardware: Boolean,
  val enrolled: Boolean,
  val deviceCredentialAvailable: Boolean,
  val statusCode: String // "available" | "no_hardware" | "none_enrolled" | "unavailable"
)

data class SecuritySettingsState(
  val biometricAvailable: Boolean,
  val hasHardware: Boolean,
  val enrolled: Boolean,
  val deviceCredentialAvailable: Boolean,
  val statusCode: String,
  val launchLockEnabled: Boolean,
  val keyProtectEnabled: Boolean
) {
  fun toJson(): String = JSONObject().apply {
    put("biometricAvailable", biometricAvailable)
    put("hasHardware", hasHardware)
    put("enrolled", enrolled)
    put("deviceCredentialAvailable", deviceCredentialAvailable)
    put("statusCode", statusCode)
    put("launchLockEnabled", launchLockEnabled)
    put("keyProtectEnabled", keyProtectEnabled)
  }.toString()
}

data class BiometricAuthResultState(
  val success: Boolean,
  val degraded: Boolean = false,
  val errorCode: String? = null,
  val errorMessage: String? = null
) {
  fun toJson(): String = JSONObject().apply {
    put("success", success)
    put("degraded", degraded)
    if (errorCode != null) put("errorCode", errorCode)
    if (errorMessage != null) put("errorMessage", errorMessage)
  }.toString()
}

object TsmaxBiometricManager {
  private val promptInFlight = AtomicBoolean(false)

  @Volatile
  internal var availabilityInspector: (Context) -> BiometricAvailability = { ctx ->
    inspectSystemAvailability(ctx)
  }

  @Volatile
  internal var promptRunner: suspend (FragmentActivity, String) -> BiometricAuthResultState = { activity, reason ->
    runSystemBiometricPrompt(activity, reason)
  }

  internal fun inspectSystemAvailability(context: Context): BiometricAvailability {
    val appCtx = context.applicationContext
    val keyguard = appCtx.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    val deviceCredentialAvailable = runCatching { keyguard?.isDeviceSecure == true }.getOrDefault(false)
    val biometricManager = BiometricManager.from(appCtx)

    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val bioOnly = biometricManager.canAuthenticate(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or BiometricManager.Authenticators.BIOMETRIC_WEAK
      )
      val bioOrDevice = biometricManager.canAuthenticate(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.BIOMETRIC_WEAK or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL
      )
      val hasHardware = bioOnly != BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE &&
        bioOnly != BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE
      val enrolled = bioOnly == BiometricManager.BIOMETRIC_SUCCESS
      val biometricAvailable = bioOrDevice == BiometricManager.BIOMETRIC_SUCCESS
      val statusCode = when {
        biometricAvailable -> "available"
        bioOnly == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "no_hardware"
        bioOnly == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "none_enrolled"
        else -> "unavailable"
      }
      BiometricAvailability(
        biometricAvailable = biometricAvailable,
        hasHardware = hasHardware,
        enrolled = enrolled,
        deviceCredentialAvailable = deviceCredentialAvailable,
        statusCode = statusCode
      )
    } else {
      val bioOnly = biometricManager.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK)
      val hasHardware = bioOnly != BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE &&
        bioOnly != BiometricManager.BIOMETRIC_ERROR_HW_UNAVAILABLE
      val enrolled = bioOnly == BiometricManager.BIOMETRIC_SUCCESS
      val biometricAvailable = enrolled || deviceCredentialAvailable
      val statusCode = when {
        biometricAvailable -> "available"
        bioOnly == BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "no_hardware"
        bioOnly == BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "none_enrolled"
        else -> "unavailable"
      }
      BiometricAvailability(
        biometricAvailable = biometricAvailable,
        hasHardware = hasHardware,
        enrolled = enrolled,
        deviceCredentialAvailable = deviceCredentialAvailable,
        statusCode = statusCode
      )
    }
  }

  fun getSecuritySettings(context: Context, store: TsmaxSecureStore = TailscaleController.getSecureStore(context)): SecuritySettingsState {
    val availability = availabilityInspector(context)
    val saved = runCatching { store.loadSecuritySettingsJson() }.getOrDefault("")
    val json = if (saved.startsWith("{")) runCatching { JSONObject(saved) }.getOrNull() else null
    return SecuritySettingsState(
      biometricAvailable = availability.biometricAvailable,
      hasHardware = availability.hasHardware,
      enrolled = availability.enrolled,
      deviceCredentialAvailable = availability.deviceCredentialAvailable,
      statusCode = availability.statusCode,
      launchLockEnabled = json?.optBoolean("launchLockEnabled", false) ?: false,
      keyProtectEnabled = json?.optBoolean("keyProtectEnabled", false) ?: false
    )
  }

  fun setSecuritySettings(
    context: Context,
    launchLockEnabled: Boolean,
    keyProtectEnabled: Boolean,
    store: TsmaxSecureStore = TailscaleController.getSecureStore(context)
  ): SecuritySettingsState {
    val payload = JSONObject().apply {
      put("launchLockEnabled", launchLockEnabled)
      put("keyProtectEnabled", keyProtectEnabled)
    }.toString()
    store.saveSecuritySettingsJson(payload)
    return getSecuritySettings(context, store)
  }

  suspend fun authenticate(
    context: Context,
    activity: Activity?,
    reason: String
  ): BiometricAuthResultState {
    val availability = availabilityInspector(context)
    if (!availability.biometricAvailable) {
      return BiometricAuthResultState(success = true, degraded = true)
    }
    val fragmentActivity = activity as? FragmentActivity
      ?: return BiometricAuthResultState(success = true, degraded = true)

    if (!promptInFlight.compareAndSet(false, true)) {
      return BiometricAuthResultState(
        success = false,
        degraded = false,
        errorCode = "ERR_BIOMETRIC_IN_PROGRESS",
        errorMessage = "Biometric authentication is already in progress"
      )
    }

    return try {
      promptRunner(fragmentActivity, reason)
    } finally {
      promptInFlight.set(false)
    }
  }

  private suspend fun runSystemBiometricPrompt(
    activity: FragmentActivity,
    reason: String
  ): BiometricAuthResultState {
    val deferred = CompletableDeferred<BiometricAuthResultState>()
    withContext(Dispatchers.Main) {
      try {
        val builder = BiometricPrompt.PromptInfo.Builder()
          .setTitle("Tailscale Max")
          .setSubtitle(reason.ifBlank { "Authenticate to continue" })

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
          builder.setAllowedAuthenticators(
            BiometricManager.Authenticators.BIOMETRIC_STRONG or
              BiometricManager.Authenticators.BIOMETRIC_WEAK or
              BiometricManager.Authenticators.DEVICE_CREDENTIAL
          )
        } else {
          @Suppress("DEPRECATION")
          builder.setDeviceCredentialAllowed(true)
        }

        val promptInfo = builder.build()
        val prompt = BiometricPrompt(
          activity,
          ContextCompat.getMainExecutor(activity),
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
              deferred.complete(BiometricAuthResultState(success = true, degraded = false))
            }

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
              val outcome = when (errorCode) {
                BiometricPrompt.ERROR_USER_CANCELED,
                BiometricPrompt.ERROR_NEGATIVE_BUTTON,
                BiometricPrompt.ERROR_CANCELED -> BiometricAuthResultState(
                  success = false,
                  degraded = false,
                  errorCode = "ERR_BIOMETRIC_CANCELLED",
                  errorMessage = errString.toString()
                )
                BiometricPrompt.ERROR_NO_BIOMETRICS,
                BiometricPrompt.ERROR_HW_NOT_PRESENT,
                BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL -> BiometricAuthResultState(
                  success = true,
                  degraded = true
                )
                else -> BiometricAuthResultState(
                  success = false,
                  degraded = false,
                  errorCode = "ERR_BIOMETRIC_FAILED",
                  errorMessage = errString.toString()
                )
              }
              deferred.complete(outcome)
            }

            override fun onAuthenticationFailed() {
              // Non-terminal: system prompt stays visible for retry.
            }
          }
        )
        prompt.authenticate(promptInfo)
      } catch (t: Throwable) {
        deferred.complete(
          BiometricAuthResultState(
            success = false,
            degraded = false,
            errorCode = "ERR_BIOMETRIC_FAILED",
            errorMessage = t.message ?: "Failed to show BiometricPrompt"
          )
        )
      }
    }
    return deferred.await()
  }

  internal fun resetForTest() {
    promptInFlight.set(false)
    availabilityInspector = { ctx -> inspectSystemAvailability(ctx) }
    promptRunner = { activity, reason -> runSystemBiometricPrompt(activity, reason) }
  }
}
