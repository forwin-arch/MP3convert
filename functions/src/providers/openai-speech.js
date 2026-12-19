const { normalizeLanguageCode } = require("./languages");
const { buildSrtFromSegments } = require("./srt");
const { normalizeAudioUsage, requestJson } = require("./common");

function getDetectedLanguage(payload, requestedLanguage) {
  if (requestedLanguage && requestedLanguage !== "auto") return normalizeLanguageCode(requestedLanguage);
  const language = payload.languages && payload.languages[0] && payload.languages[0].code
    ? payload.languages[0].code
    : payload.language;
  return normalizeLanguageCode(language);
}

function getAudioFileName(mimeType) {
  const extension = {
    "audio/mpeg": "mp3",
    "audio/mp4": "mp4",
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/aac": "aac"
  }[mimeType] || "mp3";
  return `subly-segment.${extension}`;
}

async function transcribeWithOpenAi({ apiKey, audioBuffer, mimeType, languageCode, fetchImpl = fetch, sleep }) {
  const model = process.env.OPENAI_SPEECH_MODEL || "gpt-4o-transcribe-diarize";
  const useDiarizedJson = model === "gpt-4o-transcribe-diarize";
  const form = new FormData();
  form.append("file", new Blob([audioBuffer], { type: mimeType }), getAudioFileName(mimeType));
  form.append("model", model);
  form.append("response_format", useDiarizedJson ? "diarized_json" : "verbose_json");
  if (useDiarizedJson) form.append("chunking_strategy", "auto");
  else form.append("timestamp_granularities[]", "segment");
  if (!useDiarizedJson && languageCode && languageCode !== "auto") form.append("language", languageCode);

  const payload = await requestJson("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form
  }, "OpenAI speech", { fetchImpl, sleep });
  const segments = (payload.segments || []).filter((segment) => typeof segment.text === "string" && segment.text.trim());
  const detectedLanguage = getDetectedLanguage(payload, languageCode);
  if (!detectedLanguage) throw new Error("OpenAI did not detect a supported source language. Select the source language and retry.");
  return {
    languageCode: detectedLanguage,
    srtText: buildSrtFromSegments(segments),
    usage: normalizeAudioUsage("openai", model, payload.usage)
  };
}

module.exports = { transcribeWithOpenAi };