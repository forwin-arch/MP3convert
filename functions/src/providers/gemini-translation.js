const {
  buildSubtitleTranslationInstruction,
  buildTextTranslationInstruction,
  extractGeminiText,
  normalizeGeminiTokenUsage,
  requestJson
} = require("./common");

const API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

async function generateText({ apiKey, instruction, text, fetchImpl, sleep }) {
  const model = process.env.GEMINI_TRANSLATION_MODEL || "gemini-3.5-flash-lite";
  const payload = await requestJson(`${API_BASE}/${encodeURIComponent(model)}:generateContent`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: instruction }] },
      contents: [{ role: "user", parts: [{ text }] }],
      generationConfig: { temperature: 0.1 }
    })
  }, "Gemini", { fetchImpl, sleep });
  const output = extractGeminiText(payload);
  if (!output) throw new Error("Gemini returned no translation text.");
  return {
    text: output,
    usage: normalizeGeminiTokenUsage(payload.usageMetadata)
  };
}

async function translateSubtitle(options) {
  const result = await generateText({
    ...options,
    instruction: buildSubtitleTranslationInstruction(options.sourceLanguage, options.targetLanguage),
    text: options.srtText
  });
  return { srtText: result.text, usage: result.usage };
}

async function translateText(options) {
  return generateText({
    ...options,
    instruction: buildTextTranslationInstruction(options.sourceLanguage, options.targetLanguage),
    text: options.text
  });
}

module.exports = { translateSubtitle, translateText };