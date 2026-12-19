package com.subly.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GoogleCredentialFallbackPolicyTest {
    @Test
    fun missingCredentialsOpensAccountPicker() {
        assertTrue(GoogleCredentialFallbackPolicy.shouldLaunchAccountPicker(Exception("No credentials available")))
    }

    @Test
    fun userCancellationDoesNotOpenAccountPickerAgain() {
        assertFalse(GoogleCredentialFallbackPolicy.shouldLaunchAccountPicker(Exception("User cancelled")))
    }
}