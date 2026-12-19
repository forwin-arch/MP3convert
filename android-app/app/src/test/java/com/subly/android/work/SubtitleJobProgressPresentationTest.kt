package com.subly.android.work

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class SubtitleJobProgressPresentationTest {
    @Test
    fun runningWorkShowsCurrentStageSegmentAndCompletedProgress() {
        val message = SubtitleJobProgressPresentation.message(
            state = "RUNNING",
            stage = SubtitleJobProgressPresentation.STAGE_TRANSCRIBING,
            segmentNumber = 2,
            totalSegments = 8,
            completedPercent = 12
        )

        assertTrue(message.contains("음성 자막 생성 중"))
        assertTrue(message.contains("구간 2/8"))
        assertTrue(message.contains("완료 12%"))
    }

    @Test
    fun queuedWorkExplainsThatItIsWaiting() {
        assertTrue(SubtitleJobProgressPresentation.message("ENQUEUED", null, 1, 4, 0).contains("작업 대기 중"))
    }

    @Test
    fun failedWorkSurfacesTheFailureReason() {
        assertTrue(SubtitleJobProgressPresentation.message("FAILED", null, 1, 4, 0, "잘못된 API 키").contains("잘못된 API 키"))
    }

    @Test
    fun segmentProgressIsBoundedToZeroAndOneHundred() {
        assertEquals(0, SubtitleJobProgressPresentation.percent(-1, 8))
        assertEquals(50, SubtitleJobProgressPresentation.percent(4, 8))
        assertEquals(100, SubtitleJobProgressPresentation.percent(9, 8))
        assertEquals(0, SubtitleJobProgressPresentation.percent(1, 0))
    }
}