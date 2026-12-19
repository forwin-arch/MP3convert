package com.subly.android

import org.junit.Assert.assertTrue
import org.junit.Test

class RuntimeIssueDiagnosticsTest {
    @Test
    fun missingCallableIdentifiesFunctionProjectAndDeploymentAction() {
        val message = FirebaseFunctionErrorPresentation.message(
            action = "잔액 조회",
            functionName = "getCreditBalance",
            code = "NOT_FOUND",
            projectId = "subly-test",
            region = "asia-northeast3"
        )

        assertTrue(message.contains("getCreditBalance"))
        assertTrue(message.contains("subly-test"))
        assertTrue(message.contains("asia-northeast3"))
        assertTrue(message.contains("firebase deploy --only functions"))
    }

    @Test
    fun unsupportedVideoCodecRecommendsDeviceCompatibleMp4Encoding() {
        val message = VideoPlaybackDiagnostics.trackStatus("video/hevc", isSupported = false)

        assertTrue(message.contains("video/hevc"))
        assertTrue(message.contains("H.264/AVC"))
        assertTrue(message.contains("AAC"))
    }

    @Test
    fun missingVideoTrackIsDistinguishedFromUnsupportedCodec() {
        assertTrue(VideoPlaybackDiagnostics.noVideoTrack().contains("영상 트랙"))
    }
}