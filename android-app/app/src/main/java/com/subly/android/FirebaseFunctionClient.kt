package com.subly.android

import com.google.firebase.FirebaseApp
import com.google.firebase.functions.FirebaseFunctions
import kotlinx.coroutines.tasks.await

object FirebaseFunctionClient {
    const val FUNCTIONS_REGION = "asia-northeast3"

    suspend fun call(name: String, data: Map<String, Any?> = emptyMap()): Map<String, Any?> {
        val result = FirebaseFunctions.getInstance(FirebaseApp.getInstance(), FUNCTIONS_REGION)
            .getHttpsCallable(name)
            .call(data)
            .await()
        @Suppress("UNCHECKED_CAST")
        return result.getData() as? Map<String, Any?> ?: emptyMap()
    }
}