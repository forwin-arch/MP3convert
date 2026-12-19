package com.subly.android

import android.util.Base64
import com.subly.android.media.SrtMerger
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

data class GeminiTranscription(
    val languageCode: String,
    val srtText: String
)

class GeminiApiException(
    val statusCode: Int,
    message: String
) : IOException(message)

object GeminiDirectClient {
    private const val API_URL =
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent"

    fun transcribe(apiKey: String, audio: ByteArray, mimeType: String, languageCode: String): GeminiTranscription {
        val languageInstruction = if (languageCode == "auto") {
            "Detect the spoken language and return its ISO 639-1 code."
        } else {
            "The expected spoken language has ISO 639-1 code $languageCode."
        }
        val prompt = """
            Transcribe the attached audio into a valid SubRip (SRT) subtitle.
            $languageInstruction
            Return only a JSON object with exactly these string fields: languageCode and srtText.
            languageCode must be the detected language's ISO 639-1 code.
            srtText must contain numbered cues and timestamps in HH:MM:SS,mmm --> HH:MM:SS,mmm format.
            Timestamps must be relative to the beginning of this audio clip. Do not include markdown fences.
        """.trimIndent()
        val schema = JSONObject()
            .put("type", "OBJECT")
            .put("properties", JSONObject()
                .put("languageCode", JSONObject().put("type", "STRING"))
                .put("srtText", JSONObject().put("type", "STRING")))
            .put("required", JSONArray().put("languageCode").put("srtText"))
        val response = generate(apiKey, prompt, audio, mimeType, schema)
        val payload = JSONObject(GeminiResponseParser.extractText(response))
        val detectedLanguage = payload.optString("languageCode").trim()
        require(Regex("^[a-z]{2,3}$").matches(detectedLanguage)) {
            "Gemini가 유효한 ISO 언어 코드를 반환하지 않았습니다."
        }
        val srtText = payload.optString("srtText").trim()
        SrtMerger.validateSrt(srtText)
        return GeminiTranscription(detectedLanguage, srtText)
    }

    fun translate(apiKey: String, srtText: String, sourceLanguage: String, targetLanguage: String): String {
        val prompt = """
            Translate only the dialogue text in the SRT below from language code $sourceLanguage to $targetLanguage.
            Preserve every cue number, timestamp, cue order, and blank-line boundary exactly.
            Return only the translated SRT. Do not add explanations or markdown fences.

            SRT:
            $srtText
        """.trimIndent()
        val response = generate(apiKey, prompt, null, null, null)
        return SrtMerger.preserveCueStructure(srtText, GeminiResponseParser.extractText(response).trim())
    }

    private fun generate(
        apiKey: String,
        prompt: String,
        audio: ByteArray?,
        mimeType: String?,
        responseSchema: JSONObject?
    ): String {
        require(apiKey.isNotBlank()) { "기기에 저장된 Gemini API 키가 없습니다." }
        val parts = JSONArray().put(JSONObject().put("text", prompt))
        if (audio != null) {
            require(audio.size <= 5_500_000) { "오디오 구간이 Gemini 테스트 요청 한도를 넘었습니다." }
            parts.put(JSONObject().put("inline_data", JSONObject()
                .put("mime_type", mimeType ?: "audio/aac")
                .put("data", Base64.encodeToString(audio, Base64.NO_WRAP))))
        }
        val generationConfig = JSONObject()
        if (responseSchema != null) {
            generationConfig.put("responseMimeType", "application/json")
            generationConfig.put("responseSchema", responseSchema)
        }
        val body = JSONObject()
            .put("contents", JSONArray().put(JSONObject().put("parts", parts)))
            .put("generationConfig", generationConfig)
            .toString()

        val connection = (URL(API_URL).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 30_000
            readTimeout = 180_000
            doOutput = true
            setRequestProperty("x-goog-api-key", apiKey)
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
        }
        try {
            connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            val statusCode = connection.responseCode
            val responseStream = if (statusCode in 200..299) connection.inputStream else connection.errorStream
            val response = responseStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            if (statusCode !in 200..299) {
                val message = runCatching { JSONObject(response).optJSONObject("error")?.optString("message") }
                    .getOrNull()
                    ?.takeIf { it.isNotBlank() }
                throw GeminiApiException(statusCode, "Gemini API 오류 (HTTP $statusCode)${message?.let { ": $it" }.orEmpty()}")
            }
            return response
        } finally {
            connection.disconnect()
        }
    }
}

internal object GeminiResponseParser {
    fun extractText(response: String): String {
        val root = JSONObject(response)
        val error = root.optJSONObject("error")
        if (error != null) throw IOException(error.optString("message", "Gemini API 요청이 실패했습니다."))
        val candidates = root.optJSONArray("candidates")
            ?: throw IOException("Gemini 응답에 결과가 없습니다.")
        val content = candidates.optJSONObject(0)?.optJSONObject("content")
            ?: throw IOException("Gemini가 자막 결과를 반환하지 않았습니다.")
        val parts = content.optJSONArray("parts") ?: throw IOException("Gemini 응답이 비어 있습니다.")
        val text = buildString {
            for (index in 0 until parts.length()) {
                parts.optJSONObject(index)?.optString("text")?.takeIf { it.isNotBlank() }?.let(::append)
            }
        }.trim()
        if (text.isBlank()) throw IOException("Gemini 응답에 텍스트가 없습니다.")
        return text.removePrefix("```json").removePrefix("```").removeSuffix("```").trim()
    }
}