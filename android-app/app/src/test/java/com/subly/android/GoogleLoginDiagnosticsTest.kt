package com.subly.android

import org.junit.Assert.assertTrue
import org.junit.Test

class GoogleLoginDiagnosticsTest {
    @Test
    fun oauthConfigurationErrorNamesRequiredFirebaseSettings() {
        val message = GoogleLoginDiagnostics.forGoogleStatus(10)

        assertTrue(message.contains("SHA-1/SHA-256"))
        assertTrue(message.contains("Web application client ID"))
    }

    @Test
    fun firebaseRejectedTokenHasActionableGuidance() {
        assertTrue(GoogleLoginDiagnostics.forFirebaseCode("ERROR_INVALID_CREDENTIAL").contains("Google ID 토큰"))
    }
}