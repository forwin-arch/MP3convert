package com.subly.android

import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Test

class GeminiDirectClientTest {
    @Test
    fun extractsTextAndRemovesJsonMarkdownFence() {
        val response = """{"candidates":[{"content":{"parts":[{"text":"```json\n{\"ok\":true}\n```"}]}}]}"""

        assertEquals("{\"ok\":true}", GeminiResponseParser.extractText(response))
    }

    @Test(expected = IOException::class)
    fun rejectsGeminiErrorResponse() {
        GeminiResponseParser.extractText("""{"error":{"message":"Invalid API key"}}""")
    }

    @Test(expected = IOException::class)
    fun rejectsEmptyGeminiResponse() {
        GeminiResponseParser.extractText("""{"candidates":[{"content":{"parts":[]}}]}""")
    }
}