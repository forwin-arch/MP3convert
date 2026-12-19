package com.subly.android

import javax.crypto.KeyGenerator
import javax.crypto.AEADBadTagException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

class LocalGeminiKeyCipherTest {
    @Test
    fun encryptsAndDecryptsApiKey() {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val apiKey = "test-gemini-api-key"

        val encrypted = LocalGeminiKeyCipher.encrypt(apiKey, key)

        assertEquals(apiKey, LocalGeminiKeyCipher.decrypt(encrypted.ciphertext, encrypted.iv, key))
        assertFalse(String(encrypted.ciphertext, Charsets.UTF_8).contains(apiKey))
    }

    @Test(expected = AEADBadTagException::class)
    fun rejectsCiphertextTampering() {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        val encrypted = LocalGeminiKeyCipher.encrypt("test-gemini-api-key", key)
        encrypted.ciphertext[0] = (encrypted.ciphertext[0].toInt() xor 1).toByte()

        LocalGeminiKeyCipher.decrypt(encrypted.ciphertext, encrypted.iv, key)
    }
}