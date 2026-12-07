package com.dmworkspaceapp

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Encrypts what Messenger keeps on the phone (chats, recent messages, drafts, the outgoing
 * queue: src/messenger/box.ts) with AES-GCM, as the iPhone's SecureBox.swift does. The key is
 * made on first use inside Android's Keystore and never leaves it, so a copied app folder
 * can't be read without the phone (the app also has allowBackup="false").
 *
 * Sealed text is "dmbox1:" + base64(iv + ciphertext). Text without the prefix was saved
 * before encryption and is returned as it is.
 */
object SecureBox {
  private const val ALIAS = "dm-messenger-cache"
  private const val PREFIX = "dmbox1:"
  private const val IV_BYTES = 12
  private const val TAG_BITS = 128

  @Volatile private var cached: SecretKey? = null

  @Synchronized
  private fun key(): SecretKey {
    cached?.let { return it }
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let {
      cached = it
      return it
    }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey().also { cached = it }
  }

  // Null when it can't (no Keystore): the caller then stores the text as before.
  fun seal(text: String): String? = try {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val sealed = cipher.doFinal(text.toByteArray(Charsets.UTF_8))
    PREFIX + Base64.encodeToString(cipher.iv + sealed, Base64.NO_WRAP)
  } catch (e: Exception) {
    Telemetry.problem("cache seal failed", e)
    null
  }

  // Null when it can't be read (another key, damaged): Messenger loads from the server again.
  fun open(stored: String): String? {
    if (!stored.startsWith(PREFIX)) return stored
    return try {
      val bytes = Base64.decode(stored.substring(PREFIX.length), Base64.NO_WRAP)
      if (bytes.size <= IV_BYTES) return null
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
      String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES), Charsets.UTF_8)
    } catch (e: Exception) {
      null
    }
  }
}
