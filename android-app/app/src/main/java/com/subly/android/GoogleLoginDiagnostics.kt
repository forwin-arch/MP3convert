package com.subly.android

internal object GoogleLoginDiagnostics {
    fun forGoogleStatus(statusCode: Int): String = when (statusCode) {
        10 -> "Google OAuth 설정 오류(code 10). Firebase Android 앱의 패키지명, 설치한 APK 서명 SHA-1/SHA-256, Google 로그인 사용 설정, Web application client ID를 확인하세요."
        7 -> "Google 로그인 네트워크에 연결하지 못했습니다(code 7). 인터넷 연결과 Google Play services를 확인한 뒤 다시 시도하세요."
        12500 -> "Google 로그인을 완료하지 못했습니다(code 12500). Firebase Google provider, Web application client ID, OAuth 동의 화면 및 SHA 지문 설정을 확인하세요."
        12501 -> "Google 계정 선택이 취소되었거나 완료되지 않았습니다(code 12501). 계정을 선택해 다시 시도하거나 로그인 없이 Gemini 테스트를 계속할 수 있습니다."
        else -> "Google 로그인 실패(code $statusCode). Firebase Google provider, Web application client ID와 APK 서명 SHA 지문을 확인하세요."
    }

    fun forFirebaseCode(errorCode: String): String = when (errorCode) {
        "ERROR_INVALID_CREDENTIAL" -> "Firebase가 Google ID 토큰을 거부했습니다. Web application client ID와 Firebase Authentication의 Google provider 설정을 확인하세요."
        "ERROR_ACCOUNT_EXISTS_WITH_DIFFERENT_CREDENTIAL" -> "이 이메일은 다른 로그인 방식에 연결되어 있습니다. Firebase Authentication의 계정 연결 설정을 확인하세요."
        "ERROR_NETWORK_REQUEST_FAILED" -> "Firebase 인증 서버에 연결하지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도하세요."
        else -> "Firebase 인증 실패($errorCode). Google provider와 OAuth 설정을 확인하세요."
    }
}