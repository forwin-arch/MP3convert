package com.subly.android

internal object GoogleCredentialFallbackPolicy {
    fun shouldLaunchAccountPicker(error: Throwable): Boolean {
        val chain = generateSequence(error) { it.cause }.toList()
        val cancelled = chain.any { cause ->
            cause.javaClass.simpleName.contains("Cancellation", ignoreCase = true)
                || cause.message?.contains("cancel", ignoreCase = true) == true
        }
        return !cancelled
    }
}