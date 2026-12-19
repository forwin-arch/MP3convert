package com.subly.android.media

import com.subly.android.data.SubtitleSegment
import org.junit.Assert.assertEquals
import org.junit.Test

class SrtMergerTest {
    @Test
    fun mergesSegmentTimesIntoOneSequentialTrack() {
        val result = SrtMerger.merge(listOf(
            segment(0, 0.0, "1\n00:00:00,100 --> 00:00:01,000\nHello"),
            segment(1, 180.0, "1\n00:00:00,200 --> 00:00:01,200\nWorld")
        ))

        assertEquals(
            "1\n00:00:00,100 --> 00:00:01,000\nHello\n\n2\n00:03:00,200 --> 00:03:01,200\nWorld",
            result
        )
    }

    @Test
    fun selectsCaptionAtPlaybackPosition() {
        val srt = "1\n00:00:01,000 --> 00:00:02,000\nPreview caption"
        assertEquals("Preview caption", SrtMerger.captionAt(srt, 1500))
        assertEquals(null, SrtMerger.captionAt(srt, 2500))
    }

    @Test
    fun translatedSrtKeepsOriginalCueNumbersAndTimestamps() {
        val source = "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld"
        val translated = "1\n00:00:01,000 --> 00:00:02,000\n안녕\n\n2\n00:00:03,000 --> 00:00:04,000\n세상"

        assertEquals(translated, SrtMerger.preserveCueStructure(source, translated))
    }

    @Test(expected = IllegalArgumentException::class)
    fun translatedSrtRejectsChangedTimestamps() {
        val source = "1\n00:00:01,000 --> 00:00:02,000\nHello"
        val translated = "1\n00:00:02,000 --> 00:00:03,000\n안녕"

        SrtMerger.preserveCueStructure(source, translated)
    }

    @Test(expected = IllegalArgumentException::class)
    fun translatedSrtRejectsMissingCues() {
        val source = "1\n00:00:01,000 --> 00:00:02,000\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nWorld"
        val translated = "1\n00:00:01,000 --> 00:00:02,000\n안녕"

        SrtMerger.preserveCueStructure(source, translated)
    }

    private fun segment(index: Int, start: Double, translatedSrt: String) = SubtitleSegment(
        jobId = "job",
        segmentIndex = index,
        startSeconds = start,
        endSeconds = start + 180,
        sourceLanguage = "en",
        sourceSrt = translatedSrt,
        translatedSrt = translatedSrt,
        speechUsageJson = null,
        translationUsageJson = null,
        completedAtMillis = 0
    )
}