package app.getitdone.devicekey

import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

private const val ALIAS = "photos"

/** The phone's signing key. It's made in the secure hardware and can't leave it, not even to this app. */
class DeviceKeyModule : Module() {
  private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  override fun definition() = ModuleDefinition {
    Name("DeviceKey")

    /** Make a new key, and return the hardware's certificates for it, its own first. */
    AsyncFunction("attest") { challenge: String ->
      generate(Base64.decode(challenge, Base64.URL_SAFE))
      store.getCertificateChain(ALIAS).map { Base64.encodeToString(it.encoded, Base64.NO_WRAP) }
    }

    /** Sign a photo with where it came from, when, and what it's for. server/signature.ts checks it. */
    AsyncFunction("signPhoto") { uri: String, source: String, at: String, path: String ->
      val bytes = File(requireNotNull(Uri.parse(uri).path)).readBytes()
      val hash = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
      sign("getitdone-photo-v1", source, at, path, hash)
    }

    /** The same for proof that isn't a photo: its kind and value (see server/proof.ts), when, and what it's for. */
    AsyncFunction("signProof") { kind: String, value: String, at: String, path: String ->
      sign("getitdone-proof-v1", kind, value, at, path)
    }
  }

  private fun sign(vararg lines: String): Map<String, String> {
    if (!store.containsAlias(ALIAS)) generate(null)
    val signature = Signature.getInstance("SHA256withECDSA").run {
      initSign(store.getKey(ALIAS, null) as PrivateKey)
      update(lines.joinToString("\n").toByteArray())
      sign()
    }
    return mapOf("device" to encode(point()), "signature" to encode(raw(signature)))
  }

  private fun generate(challenge: ByteArray?) {
    fun make(strongBox: Boolean) {
      val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
        .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
        .setDigests(KeyProperties.DIGEST_SHA256)
        .setIsStrongBoxBacked(strongBox)
      if (challenge != null) spec.setAttestationChallenge(challenge)
      KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").run {
        initialize(spec.build())
        generateKeyPair()
      }
    }
    // StrongBox is a separate chip that not every phone has. The processor's own secure area is the usual place.
    try {
      make(true)
    } catch (e: StrongBoxUnavailableException) {
      make(false)
    }
  }

  private fun point(): ByteArray {
    val w = (store.getCertificate(ALIAS).publicKey as ECPublicKey).w
    return byteArrayOf(4) + fixed(w.affineX) + fixed(w.affineY)
  }

  /** From the DER that Android writes to the plain r and s that browsers write. */
  private fun raw(der: ByteArray): ByteArray {
    // Each number is a type byte, a length byte and the value. For this curve, the lengths always fit one byte.
    val r = der.copyOfRange(4, 4 + der[3])
    val sAt = 4 + der[3] + 2
    val s = der.copyOfRange(sAt, sAt + der[sAt - 1])
    return fixed(BigInteger(1, r)) + fixed(BigInteger(1, s))
  }

  private fun fixed(n: BigInteger): ByteArray {
    val bytes = n.toByteArray().takeLast(32).toByteArray()
    return ByteArray(32 - bytes.size) + bytes
  }

  private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
}
