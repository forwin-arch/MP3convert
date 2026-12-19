package com.subly.android.data

import androidx.room.Entity
import androidx.room.PrimaryKey

@Entity(tableName = "subtitle_jobs")
data class SubtitleJob(
    @PrimaryKey val jobId: String,
    val firebaseUid: String,
    val videoUri: String,
    val persistableUriPermission: Boolean,
    val status: String,
    val durationSeconds: Double,
    val segmentDurationSeconds: Int,
    val expectedSegmentCount: Int,
    val nextSegmentIndex: Int,
    val sourceLanguage: String,
    val targetLanguage: String,
    val speechProvider: String,
    val translationProvider: String,
    val srtPath: String,
    val previewReady: Boolean,
    val quoteId: String?,
    val quoteCoins: Int?,
    val quoteExpiresAtMillis: Long?,
    val chargeStatus: String,
    val exportUri: String?,
    val lastError: String?,
    val updatedAtMillis: Long
) {
    val isGuestTest: Boolean get() = firebaseUid == GUEST_UID
    val isLocalGeminiTest: Boolean get() = isGuestTest
        && speechProvider == GUEST_PROVIDER
        && translationProvider == GUEST_PROVIDER

    companion object {
        const val GUEST_UID = "__local_gemini_test__"
        const val GUEST_PROVIDER = "gemini-local"
    }
}