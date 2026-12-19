package com.subly.android

import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class EncryptedGeminiKey(
    val ciphertext: ByteArray,
    val iv: ByteArray
)

internal object LocalGeminiKeyCipher {
    fun encrypt(value: String, key: SecretKey): EncryptedGeminiKey {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        return EncryptedGeminiKey(
            ciphertext = cipher.doFinal(value.toByteArray(Charsets.UTF_8)),
            iv = cipher.iv
        )
    }

    fun decrypt(ciphertext: ByteArray, iv: ByteArray, key: SecretKey): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        return String(cipher.doFinal(ciphertext), Charsets.UTF_8)
    }
}