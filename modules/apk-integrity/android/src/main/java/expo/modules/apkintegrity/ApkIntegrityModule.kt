package expo.modules.apkintegrity

import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Debug
import android.os.SystemClock
import android.util.Base64
import android.view.WindowManager
import com.google.android.play.core.integrity.IntegrityManagerFactory
import com.google.android.play.core.integrity.IntegrityServiceException
import com.google.android.play.core.integrity.IntegrityTokenRequest
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Reads the three facts the in-app updater must be able to answer about a downloaded APK before it
 * is handed to the Android installer, enforces runtime integrity (signing certificate anchor,
 * anti-debug, hook detection, clone guard), unseals build-time AES-256-GCM encrypted credentials,
 * and drives the foreground background-download keepalive service.
 */
class ApkIntegrityModule : Module() {

  override fun definition() = ModuleDefinition {
    Name("ExpoApkIntegrity")

    Constants {
      val integrity = verifyRuntimeIntegritySnapshot()
      val sealed = unsealConfigSnapshot()
      mapOf(
        "runtimeIntegrity" to integrity,
        "sealedConfig" to sealed,
      )
    }

    Function("unsealConfig") {
      unsealConfigSnapshot()
    }

    Function("monotonicUptimeMs") {
      SystemClock.elapsedRealtime().toDouble()
    }

    Function("verifyRuntimeIntegrity") {
      verifyRuntimeIntegritySnapshot()
    }

    AsyncFunction("verifyRuntimeIntegrityAsync") {
      verifyRuntimeIntegritySnapshot()
    }

    // AsyncFunction bodies run on Expo's module queue rather than the UI thread, which is where a
    // hash over tens of megabytes belongs.
    AsyncFunction("inspectApk") { path: String ->
      inspect(path)
    }

    // Whether this app may hand an APK to the installer at all. Below API 26 there is no
    // per-app grant to read, so the answer is yes and Android's own prompt decides.
    AsyncFunction("canInstallFromUnknownSources") {
      canInstallFromUnknownSources()
    }

    // The code of the *installed* package. Two releases can share a versionName and Android
    // compares codes, so a gate that cannot read this one reports "up to date" about a build the
    // installer would refuse. Null means the package manager would not say, never zero.
    AsyncFunction("installedVersionCode") {
      installedVersionCode()
    }

    AsyncFunction("startBackgroundDownload") { title: String, body: String, progress: Int, indeterminate: Boolean ->
      val context = appContext.reactContext ?: return@AsyncFunction false
      runCatching {
        val intent = Intent().apply {
          setClassName(context.packageName, "${context.packageName}.DownloadKeepAliveService")
          action = "stream.z.action.DOWNLOAD_KEEPALIVE_UPDATE"
          putExtra("title", title)
          putExtra("body", body)
          putExtra("progress", progress)
          putExtra("indeterminate", indeterminate)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          context.startForegroundService(intent)
        } else {
          context.startService(intent)
        }
        true
      }.getOrDefault(false)
    }

    AsyncFunction("stopBackgroundDownload") {
      val context = appContext.reactContext ?: return@AsyncFunction false
      runCatching {
        val intent = Intent().apply {
          setClassName(context.packageName, "${context.packageName}.DownloadKeepAliveService")
        }
        context.stopService(intent)
      }.getOrDefault(false)
    }

    // Blocks Android's recent-apps thumbnail, screenshots and screen recording while a private
    // VIP surface or VIP playback screen is mounted. Without FLAG_SECURE the app switcher keeps
    // a live snapshot of whatever was on screen after the user leaves the VIP Vault.
    AsyncFunction("setSecureScreen") { enabled: Boolean ->
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      runCatching {
        activity.runOnUiThread {
          if (enabled) {
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
          } else {
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
          }
        }
        true
      }.getOrDefault(false)
    }

    AsyncFunction("requestPlayIntegrityToken") { nonce: String, cloudProjectNumberStr: String, promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.resolve(mapOf("ok" to false, "errorCode" to "MISSING_CONTEXT"))
        return@AsyncFunction
      }
      val cleanNonce = nonce.trim()
      val projectNumber = cloudProjectNumberStr.trim().toLongOrNull()
      if (cleanNonce.length < 16 || cleanNonce.length > 500 || projectNumber == null || projectNumber <= 0L) {
        promise.resolve(mapOf("ok" to false, "errorCode" to "INVALID_ARGS"))
        return@AsyncFunction
      }
      runCatching {
        val manager = IntegrityManagerFactory.create(context.applicationContext)
        val req = IntegrityTokenRequest.builder()
          .setNonce(cleanNonce)
          .setCloudProjectNumber(projectNumber)
          .build()
        manager.requestIntegrityToken(req)
          .addOnSuccessListener { response ->
            promise.resolve(mapOf("ok" to true, "token" to response.token()))
          }
          .addOnFailureListener { err ->
            val code = if (err is IntegrityServiceException) {
              "PLAY_${err.errorCode}"
            } else {
              err::class.java.simpleName
            }
            promise.resolve(mapOf("ok" to false, "errorCode" to code))
          }
      }.onFailure { err ->
        promise.resolve(mapOf("ok" to false, "errorCode" to err::class.java.simpleName))
      }
    }
  }

  private fun readResString(name: String): String {
    val context = appContext.reactContext ?: return ""
    return runCatching {
      val id = context.resources.getIdentifier(name, "string", context.packageName)
      if (id != 0) context.resources.getString(id).trim() else ""
    }.getOrDefault("")
  }

  private fun sha256Hex(input: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(input).toHex()

  private fun sha256Hex(input: String): String =
    sha256Hex(input.toByteArray(StandardCharsets.UTF_8))

  private fun installedSigningCertSha256(): String? {
    val context = appContext.reactContext ?: return null
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      PackageManager.GET_SIGNING_CERTIFICATES
    } else {
      @Suppress("DEPRECATION")
      PackageManager.GET_SIGNATURES
    }
    val info = runCatching { context.packageManager.getPackageInfo(context.packageName, flags) }.getOrNull()
      ?: return null
    val der = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      runCatching { info.signingInfo?.apkContentsSigners?.firstOrNull()?.toByteArray() }.getOrNull()
    } else {
      @Suppress("DEPRECATION")
      info.signatures?.firstOrNull()?.toByteArray()
    } ?: return null
    val cert = runCatching {
      CertificateFactory.getInstance("X.509")
        .generateCertificate(ByteArrayInputStream(der)) as? X509Certificate
    }.getOrNull() ?: return null
    return sha256Hex(cert.encoded)
  }

  private fun hasRuntimeHooks(): Boolean {
    val xposedClass = runCatching {
      Class.forName("de.robv.android.xposed.XposedBridge")
      true
    }.getOrDefault(false)
    if (xposedClass) return true

    val lsposedClass = runCatching {
      Class.forName("org.lsposed.lspd.core.Startup")
      true
    }.getOrDefault(false)
    if (lsposedClass) return true

    val suspiciousTokens = listOf(
      "frida",
      "gum-js-loop",
      "linjector",
      "xposed",
      "lsposed",
      "edxposed",
      "cydiasubstrate",
      "libsubstrate",
      "zygisk_gadget",
    )
    return runCatching {
      val maps = File("/proc/self/maps")
      if (!maps.isFile || !maps.canRead()) return@runCatching false
      maps.useLines { seq ->
        seq.any { line ->
          val lower = line.lowercase()
          suspiciousTokens.any { token -> lower.contains(token) }
        }
      }
    }.getOrDefault(false)
  }

  private fun isClonedEnvironment(packageName: String): Boolean {
    val context = appContext.reactContext ?: return false
    val path = runCatching { context.filesDir.absolutePath }.getOrDefault("")
    if (path.isBlank()) return false
    val lower = path.lowercase()
    if (!lower.contains(packageName.lowercase())) return true
    val cloneTokens = listOf("virtualapp", "parallelspace", "dualspace", "multiaccounts", "lbe.parallel")
    return cloneTokens.any { lower.contains(it) }
  }

  private fun verifyRuntimeIntegritySnapshot(): Map<String, Any?> {
    val context = appContext.reactContext ?: return mapOf(
      "ok" to false,
      "releaseBuild" to false,
      "reasons" to listOf("missing_context"),
      "signingAnchorValid" to false,
      "certAnchor" to "",
      "packageName" to "",
      "monotonicMs" to SystemClock.elapsedRealtime().toDouble(),
    )

    val pkg = context.packageName
    val sealMode = readResString("streamz_seal_mode")
    val releaseBuild = sealMode == "release"
    val expectedAnchor = readResString("streamz_cert_anchor").lowercase()
    val liveCert = installedSigningCertSha256()?.lowercase()
    val liveAnchor = if (liveCert != null) sha256Hex("streamz-cert-anchor:$liveCert:$pkg") else ""

    val reasons = mutableListOf<String>()
    if (pkg != "stream.z") {
      reasons.add("package_mismatch")
    }

    val anchorValid = if (expectedAnchor.isNotEmpty()) {
      liveAnchor.isNotEmpty() && liveAnchor == expectedAnchor
    } else {
      !releaseBuild
    }
    if (!anchorValid) {
      reasons.add("signature_mismatch")
    }

    if (releaseBuild) {
      val isDebuggable = (context.applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
      if (isDebuggable) reasons.add("debuggable_release")
      if (Debug.isDebuggerConnected() || Debug.waitingForDebugger()) reasons.add("debugger_attached")
      if (hasRuntimeHooks()) reasons.add("hook_detected")
      if (isClonedEnvironment(pkg)) reasons.add("cloned_environment")
    }

    return mapOf(
      "ok" to reasons.isEmpty(),
      "releaseBuild" to releaseBuild,
      "reasons" to reasons,
      "signingAnchorValid" to anchorValid,
      "certAnchor" to liveAnchor,
      "packageName" to pkg,
      "monotonicMs" to SystemClock.elapsedRealtime().toDouble(),
    )
  }

  private fun unsealConfigSnapshot(): Map<String, Any?> {
    val context = appContext.reactContext ?: return mapOf("unsealed" to false, "tampered" to true)
    val sealedB64 = readResString("streamz_sealed_creds")
    val nonceHex = readResString("streamz_sealed_nonce")
    val expectedAnchor = readResString("streamz_cert_anchor").lowercase()
    val sealMode = readResString("streamz_seal_mode")

    if (sealedB64.isEmpty() || nonceHex.isEmpty() || expectedAnchor.isEmpty()) {
      return mapOf("unsealed" to false, "tampered" to (sealMode == "release"))
    }

    val certSha = installedSigningCertSha256()?.lowercase()
      ?: return mapOf("unsealed" to false, "tampered" to true)
    val pkg = context.packageName
    val liveAnchor = sha256Hex("streamz-cert-anchor:$certSha:$pkg")
    if (liveAnchor != expectedAnchor) {
      return mapOf("unsealed" to false, "tampered" to true)
    }

    val versionCode = installedVersionCode()
      ?: return mapOf("unsealed" to false, "tampered" to true)

    return runCatching {
      val combined = Base64.decode(sealedB64, Base64.DEFAULT)
      if (combined.size <= 12) return@runCatching mapOf("unsealed" to false, "tampered" to true)
      val iv = combined.copyOfRange(0, 12)
      val ct = combined.copyOfRange(12, combined.size)

      val keyMaterial = "$certSha:$pkg:$nonceHex:streamz-env-seal-v1"
      val keyBytes = MessageDigest.getInstance("SHA-256")
        .digest(keyMaterial.toByteArray(StandardCharsets.UTF_8))
      val aad = "$pkg:$certSha:$versionCode".toByteArray(StandardCharsets.UTF_8)

      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(
        Cipher.DECRYPT_MODE,
        SecretKeySpec(keyBytes, "AES"),
        GCMParameterSpec(128, iv),
      )
      cipher.updateAAD(aad)
      val plainJson = String(cipher.doFinal(ct), StandardCharsets.UTF_8)
      val json = JSONObject(plainJson)

      mapOf(
        "unsealed" to true,
        "tampered" to false,
        "tmdbApiKey" to json.optString("tmdbApiKey", ""),
        "tmdbBaseUrl" to json.optString("tmdbBaseUrl", ""),
        "tmdbImageBaseUrl" to json.optString("tmdbImageBaseUrl", ""),
        "wyzieBaseUrl" to json.optString("wyzieBaseUrl", ""),
        "wyzieApiKey" to json.optString("wyzieApiKey", ""),
        "watchPartyUrl" to json.optString("watchPartyUrl", ""),
        "flixquestApiUrl" to json.optString("flixquestApiUrl", ""),
        "googleWebClientId" to json.optString("googleWebClientId", ""),
      )
    }.getOrElse {
      mapOf("unsealed" to false, "tampered" to true)
    }
  }

  private fun installedVersionCode(): Long? {
    val context = appContext.reactContext ?: return null
    return runCatching {
      val info = context.packageManager.getPackageInfo(context.packageName, 0)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) info.longVersionCode
      else @Suppress("DEPRECATION") info.versionCode.toLong()
    }.getOrNull()
  }

  private fun canInstallFromUnknownSources(): Boolean {
    val context = appContext.reactContext ?: return false
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true
    return runCatching { context.packageManager.canRequestPackageInstalls() }
      .getOrDefault(false)
  }

  private fun inspect(path: String): Map<String, Any?> {
    val file = File(path)
    val readable = file.isFile && file.canRead()
    return mapOf(
      "exists" to readable,
      // A download that stopped early changes both the size and the digest, so the caller can tell
      // a truncated file from a substituted one instead of trusting the HTTP response.
      "sizeBytes" to if (readable) file.length() else null,
      "sha256" to if (readable) runCatching { sha256(file) }.getOrNull() else null,
      "packageName" to if (readable) runCatching { archivePackageName(file) }.getOrNull() else null,
      "signingCertSha256" to if (readable) runCatching { signingCertSha256(file) }.getOrNull() else null
    )
  }

  /**
   * Streamed through a fixed buffer, never loaded whole: the release APK is tens of megabytes and
   * this runs on the low-memory devices the app is distributed to.
   */
  private fun sha256(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(64 * 1024)
      while (true) {
        val read = input.read(buffer)
        if (read == -1) break
        digest.update(buffer, 0, read)
      }
    }
    return digest.digest().toHex()
  }

  private fun archiveInfo(file: File): android.content.pm.PackageInfo? {
    val pm = appContext.reactContext?.packageManager ?: return null
    val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      PackageManager.GET_SIGNING_CERTIFICATES
    } else {
      @Suppress("DEPRECATION")
      PackageManager.GET_SIGNATURES
    }
    return pm.getPackageArchiveInfo(file.absolutePath, flags)
  }

  private fun archivePackageName(file: File): String? = archiveInfo(file)?.packageName

  /**
   * The signer's certificate as DER, from whichever API level the device offers.
   * `Signature#toByteArray` returns the encoded certificate, so the bytes hashed
   * below are the certificate itself on either path.
   *
   * No fallback from the v2 block to the deprecated `signatures` array: an archive
   * whose modern signers cannot be read is refused rather than judged on a weaker
   * signature set.
   */
  private fun signerDer(file: File): ByteArray? {
    val info = archiveInfo(file) ?: return null
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      runCatching {
        val signingInfo = info.signingInfo ?: return@runCatching null
        if (signingInfo.hasMultipleSigners()) return@runCatching null
        signingInfo.apkContentsSigners?.firstOrNull()?.toByteArray()
      }.getOrNull()
    } else {
      @Suppress("DEPRECATION")
      info.signatures?.firstOrNull()?.toByteArray()
    }
  }

  @Suppress("DEPRECATION")
  private fun signingCertSha256(file: File): String? {
    val der = signerDer(file) ?: return null
    val cert = runCatching {
      CertificateFactory.getInstance("X.509")
        .generateCertificate(ByteArrayInputStream(der)) as? X509Certificate
    }.getOrNull() ?: return null
    return MessageDigest.getInstance("SHA-256").digest(cert.encoded).toHex()
  }

  private fun ByteArray.toHex(): String =
    joinToString(separator = "") { byte -> "%02x".format(byte.toInt() and 0xff) }
}
