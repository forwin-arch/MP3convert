const {
  buildSubtitleTranslationInstruction,
  buildTextTranslationInstruction,
  extractAnthropicText,
  normalizeAnthropicTokenUsage,
  requestJson
} = require("./common");

async function generateText({ apiKey, instruction, text, fetchImpl, sleep }) {
  const model = process.env.ANTHROPIC_TRANSLATION_MODEL || "claude-haiku-5-5";
  const payload = await requestJson("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2026-10-21",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model,
      max_tokens: 8192,
      system: instruction,
      messages: [{ role: "user", content: text }]
    })
  }, "Anthropic", { fetchImpl, sleep });
  const output = extractAnthropicText(payload);
  if (!output) throw new Error("Anthropic returned no translation text.");
  return {
    text: output,
    usage: normalizeAnthropicTokenUsage(payload.usage)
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