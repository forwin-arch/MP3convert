const { normalizeLanguageCode } = require("./languages");
const { buildSrtFromTimedWords } = require("./srt");
const { normalizeGeminiAudioUsage, requestJson } = require("./common");

const API_BASE = "https://generativelanguage.googleapis.com";

function getWordAnnotations(response) {
  return (response.steps || [])
    .flatMap((step) => step.content || [])
    .flatMap((content) => content.annotations || [])
    .filter((annotation) => annotation.type === "word_info");
}

async function transcribeWithGemini({ apiKey, audioBuffer, mimeType, languageCode, fetchImpl = fetch, sleep }) {
  const startResponse = await fetchImpl(`${API_BASE}/upload/v1beta/files`, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(audioBuffer.length),
      "X-Goog-Upload-Header-Content-Type": mimeType,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ file: { display_name: "subly-audio-segment" } })
  });
  if (!startResponse.ok) throw new Error(`Gemini audio upload failed (HTTP ${startResponse.status}).`);
  const uploadUrl = startResponse.headers.get("x-goog-upload-url");
  if (!uploadUrl) throw new Error("Gemini did not return an audio upload URL.");

  const uploadResponse = await fetchImpl(uploadUrl, {
    method: "POST",
    headers: {
      "X-Goog-Upload-Offset": "0",
      "X-Goog-Upload-Command": "upload, finalize",
      "Content-Length": String(audioBuffer.length)
    },
    body: audioBuffer
  });
  if (!uploadResponse.ok) throw new Error(`Gemini audio upload failed (HTTP ${uploadResponse.status}).`);
  const uploaded = await uploadResponse.json();
  const file = uploaded.file || uploaded;
  if (!file.name || !file.uri) throw new Error("Gemini did not return an uploaded audio file reference.");

  try {
    const requestedLanguage = languageCode && languageCode !== "auto" ? [languageCode] : [];
    const response = await requestJson(`${API_BASE}/v1beta/interactions`, {
      method: "POST",
      headers: {
        "x-goog-api-key": apiKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: process.env.GEMINI_SPEECH_MODEL || "gemini-transcribe-1",
        input: [{ type: "audio", uri: file.uri, mime_type: mimeType }],
        generation_config: {
          transcription_config: {
            language_codes: requestedLanguage,
            mode: { type: "verbatim", timestamp_granularities: ["word"] }
          }
        }
      })
    }, "Gemini", { fetchImpl, sleep });
    const words = getWordAnnotations(response);
    const detectedLanguage = words.map((word) => normalizeLanguageCode(word.language_code)).find(Boolean);
    const normalizedLanguage = normalizeLanguageCode(languageCode) || detectedLanguage;
    if (!normalizedLanguage) throw new Error("Gemini did not detect a supported source language.");
    if (!words.length) throw new Error("Gemini returned no word-level timestamps.");
    return {
      languageCode: normalizedLanguage,
      srtText: buildSrtFromTimedWords(words, normalizedLanguage),
      usage: normalizeGeminiAudioUsage(process.env.GEMINI_SPEECH_MODEL || "gemini-transcribe-1", response.usage)
    };
  } finally {
    try {
      await fetchImpl(`${API_BASE}/v1beta/${file.name}`, {
        method: "DELETE",
        headers: { "x-goog-api-key": apiKey }
      });
    } catch (error) {
      // Gemini Files are also automatically removed after their documented retention period.
    }
  }
}

module.exports = { transcribeWithGemini };