const {
  buildSubtitleTranslationInstruction,
  buildTextTranslationInstruction,
  extractOpenAiText,
  normalizeOpenAiTokenUsage,
  requestJson
} = require("./common");

async function generateText({ apiKey, instruction, text, fetchImpl, sleep }) {
  const model = process.env.OPENAI_TRANSLATION_MODEL || "gpt-5.4-mini";
  const payload = await requestJson("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: instruction },
        { role: "user", content: text }
      ]
    })
  }, "OpenAI", { fetchImpl, sleep });
  const output = extractOpenAiText(payload);
  if (!output) throw new Error("OpenAI returned no translation text.");
  return {
    text: output,
    usage: normalizeOpenAiTokenUsage("openai", model, payload.usage)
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