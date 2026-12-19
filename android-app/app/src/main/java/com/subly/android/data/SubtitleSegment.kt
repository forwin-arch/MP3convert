package com.subly.android.data

import androidx.room.Entity

@Entity(tableName = "subtitle_segments", primaryKeys = ["jobId", "segmentIndex"])
data class SubtitleSegment(
    val jobId: String,
    val segmentIndex: Int,
    val startSeconds: Double,
    val endSeconds: Double,
    val sourceLanguage: String,
    val sourceSrt: String,
    val translatedSrt: String,
    val speechUsageJson: String?,
    val translationUsageJson: String?,
    val completedAtMillis: Long
)