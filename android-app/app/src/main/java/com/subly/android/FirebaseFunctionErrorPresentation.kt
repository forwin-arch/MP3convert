package com.subly.android

import com.google.firebase.functions.FirebaseFunctionsException

internal object FirebaseFunctionErrorPresentation {
    fun message(
        action: String,
        functionName: String,
        error: Exception,
        projectId: String,
        region: String
    ): String {
        val code = (error as? FirebaseFunctionsException)?.code?.name ?: "UNKNOWN"
        return message(action, functionName, code, projectId, region)
    }

    fun message(
        action: String,
        functionName: String,
        code: String,
        projectId: String,
        region: String
    ): String = when (code) {
        "NOT_FOUND" -> "$action 실패: Firebase 함수 '$functionName'을 찾지 못했습니다 (NOT_FOUND). " +
            "Functions를 프로젝트 '${projectId.ifBlank { "미설정" }}'의 '$region' 리전에 배포하고 APK의 Firebase 프로젝트 설정과 일치하는지 확인하세요. " +
            "배포 명령: firebase deploy --only functions"
        "UNAUTHENTICATED" -> "$action 실패: 로그인 세션을 확인할 수 없습니다 (UNAUTHENTICATED). 로그아웃 후 다시 로그인해 주세요."
        "PERMISSION_DENIED" -> "$action 실패: Firebase 요청이 거부되었습니다 (PERMISSION_DENIED). App Check 설정과 Functions 권한을 확인하세요."
        "UNAVAILABLE", "DEADLINE_EXCEEDED" -> "$action 실패: Firebase Functions에 연결할 수 없습니다 ($code). 네트워크 상태를 확인한 뒤 다시 시도하세요."
        else -> "$action 실패: Firebase 함수 '$functionName' 호출 오류 ($code). 연결과 Functions 배포 상태를 확인한 뒤 다시 시도하세요."
    }
}