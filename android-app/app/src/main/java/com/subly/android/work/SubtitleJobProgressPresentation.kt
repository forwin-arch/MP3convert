package com.subly.android.work

internal object SubtitleJobProgressPresentation {
    const val STAGE_PREPARING = "preparing"
    const val STAGE_EXTRACTING = "extracting"
    const val STAGE_TRANSCRIBING = "transcribing"
    const val STAGE_TRANSLATING = "translating"
    const val STAGE_SAVING = "saving"
    const val STAGE_SEGMENT_COMPLETE = "segment_complete"
    const val STAGE_COMPLETE = "complete"

    fun percent(completedSegments: Int, totalSegments: Int): Int {
        if (totalSegments <= 0) return 0
        return (completedSegments.coerceIn(0, totalSegments) * 100 / totalSegments).coerceIn(0, 100)
    }

    fun stageLabel(stage: String?): String = when (stage) {
        STAGE_PREPARING -> "작업 준비 중"
        STAGE_EXTRACTING -> "오디오 구간 추출 중"
        STAGE_TRANSCRIBING -> "음성 자막 생성 중"
        STAGE_TRANSLATING -> "텍스트 번역 중"
        STAGE_SAVING -> "자막 구간 저장 중"
        STAGE_SEGMENT_COMPLETE -> "구간 처리 완료"
        STAGE_COMPLETE -> "전체 작업 완료"
        else -> "작업 상태 확인 중"
    }

    fun message(
        state: String,
        stage: String?,
        segmentNumber: Int,
        totalSegments: Int,
        completedPercent: Int,
        error: String? = null
    ): String = when (state) {
        "ENQUEUED" -> "작업 대기 중 · 네트워크와 기기 자원이 준비되면 시작합니다."
        "BLOCKED" -> "다른 백그라운드 작업이 끝나기를 기다리는 중입니다."
        "SUCCEEDED" -> "전체 오디오 구간 처리가 완료되었습니다."
        "FAILED" -> "작업 실패: ${error?.takeIf { it.isNotBlank() } ?: "오류 내용을 확인할 수 없습니다."}"
        "CANCELLED" -> "작업이 취소되었습니다. 완료된 구간은 기기에 보존되어 있습니다."
        "RUNNING" -> if (stage == STAGE_COMPLETE) {
            "전체 오디오 구간 처리가 완료되었습니다."
        } else {
            val position = if (totalSegments > 0) {
                "구간 ${segmentNumber.coerceIn(1, totalSegments)}/$totalSegments"
            } else {
                "구간 준비 중"
            }
            "${stageLabel(stage)} · $position · 완료 $completedPercent%"
        }
        else -> "작업 상태를 불러오는 중입니다."
    }
}