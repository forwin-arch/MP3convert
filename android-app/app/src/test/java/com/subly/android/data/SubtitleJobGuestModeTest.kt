package com.subly.android.data

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SubtitleJobGuestModeTest {
    @Test
    fun localGeminiRouteRequiresGuestUidAndBothLocalProviders() {
        assertTrue(job(SubtitleJob.GUEST_UID, SubtitleJob.GUEST_PROVIDER, SubtitleJob.GUEST_PROVIDER).isLocalGeminiTest)
        assertFalse(job("firebase-user", SubtitleJob.GUEST_PROVIDER, SubtitleJob.GUEST_PROVIDER).isLocalGeminiTest)
        assertFalse(job(SubtitleJob.GUEST_UID, "openai", SubtitleJob.GUEST_PROVIDER).isLocalGeminiTest)
    }

    private fun job(uid: String, speech: String, translation: String) = SubtitleJob(
        jobId = "job-id",
        firebaseUid = uid,
        videoUri = "content://video",
        persistableUriPermission = true,
        status = "queued",
        durationSeconds = 120.0,
        segmentDurationSeconds = 180,
        expectedSegmentCount = 1,
        nextSegmentIndex = 0,
        sourceLanguage = "auto",
        targetLanguage = "en",
        speechProvider = speech,
        translationProvider = translation,
        srtPath = "subtitles.srt",
        previewReady = false,
        quoteId = null,
        quoteCoins = null,
        quoteExpiresAtMillis = null,
        chargeStatus = "guest",
        exportUri = null,
        lastError = null,
        updatedAtMillis = 0L
    )
}