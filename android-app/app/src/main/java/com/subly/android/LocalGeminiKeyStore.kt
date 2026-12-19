package com.subly.android

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

object LocalGeminiKeyStore {
    private const val KEY_ALIAS = "subly_local_gemini_key"
    private const val PREFERENCES_NAME = "local_gemini_credentials"
    private const val VALUE_KEY = "encrypted_key"
    private const val IV_KEY = "iv"

    fun save(context: Context, apiKey: String) {
        val value = apiKey.trim()
        require(value.isNotEmpty()) { "Gemini API 키를 입력해 주세요." }

        val encrypted = LocalGeminiKeyCipher.encrypt(value, getOrCreateSecretKey())
        preferences(context).edit()
            .putString(VALUE_KEY, Base64.encodeToString(encrypted.ciphertext, Base64.NO_WRAP))
            .putString(IV_KEY, Base64.encodeToString(encrypted.iv, Base64.NO_WRAP))
            .apply()
    }

    fun read(context: Context): String? {
        val stored = preferences(context)
        val encrypted = stored.getString(VALUE_KEY, null) ?: return null
        val iv = stored.getString(IV_KEY, null) ?: return null
        return LocalGeminiKeyCipher.decrypt(
            Base64.decode(encrypted, Base64.NO_WRAP),
            Base64.decode(iv, Base64.NO_WRAP),
            getOrCreateSecretKey()
        )
    }

    fun clear(context: Context) {
        preferences(context).edit().clear().apply()
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (keyStore.containsAlias(KEY_ALIAS)) keyStore.deleteEntry(KEY_ALIAS)
    }

    private fun preferences(context: Context) =
        context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

    private fun getOrCreateSecretKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }
}