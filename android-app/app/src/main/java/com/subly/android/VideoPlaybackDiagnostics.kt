package com.subly.android

internal object VideoPlaybackDiagnostics {
    fun trackStatus(mimeType: String?, isSupported: Boolean): String {
        val codec = mimeType?.takeIf { it.isNotBlank() } ?: "코덱 정보 없음"
        return if (isSupported) {
            "기기 지원 영상 트랙 확인됨 ($codec). 재생을 준비합니다."
        } else {
            "기기에서 영상 코덱($codec)을 지원하지 않습니다. H.264/AVC 영상과 AAC 오디오 MP4로 변환해 다시 선택하세요."
        }
    }

    fun noVideoTrack(): String = "파일에서 재생 가능한 영상 트랙을 찾지 못했습니다. 영상이 포함된 MP4를 선택하세요."

    fun playbackError(errorCodeName: String): String = when (errorCodeName) {
        "ERROR_CODE_DECODING_FORMAT_UNSUPPORTED", "ERROR_CODE_DECODING_FORMAT_EXCEEDS_CAPABILITIES" ->
            "기기가 이 영상 코덱을 지원하지 않습니다. H.264/AVC 영상과 AAC 오디오 MP4로 변환해 다시 선택하세요."
        "ERROR_CODE_IO_FILE_NOT_FOUND", "ERROR_CODE_IO_NO_PERMISSION" ->
            "영상 파일에 접근할 수 없습니다. 파일을 다시 선택하고 접근 권한을 허용하세요."
        else -> "영상 재생에 실패했습니다 ($errorCodeName). H.264/AVC 영상과 AAC 오디오 MP4를 사용하고 파일이 손상되지 않았는지 확인하세요."
    }
}