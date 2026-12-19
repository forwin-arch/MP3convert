const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function normalizeTokenUsage(provider, model, rawUsage, fields) {
  const raw = {};
  for (const [name, value] of Object.entries(fields)) {
    raw[name] = safeCount(value === undefined || value === null ? null : Number(value));
  }
  const input = raw.input;
  const output = raw.output;
  const reportedTotal = raw.total;
  if (input === null && output === null && reportedTotal === null) {
    return { provider, model, unit: "unreported", raw: null };
  }
  return {
    provider,
    model,
    unit: "tokens",
    input,
    output,
    total: reportedTotal === null && input !== null && output !== null ? input + output : reportedTotal,
    raw
  };
}

function normalizeGeminiTokenUsage(usage) {
  return normalizeTokenUsage("gemini", process.env.GEMINI_TRANSLATION_MODEL || "gemini-3.5-flash-lite", usage, {
    input: usage && usage.promptTokenCount,
    output: usage && usage.candidatesTokenCount,
    total: usage && usage.totalTokenCount
  });
}

function normalizeOpenAiTokenUsage(provider, model, usage) {
  return normalizeTokenUsage(provider, model, usage, {
    input: usage && (usage.prompt_tokens ?? usage.input_tokens),
    output: usage && (usage.completion_tokens ?? usage.output_tokens),
    total: usage && usage.total_tokens
  });
}

function normalizeAnthropicTokenUsage(usage) {
  return normalizeTokenUsage("anthropic", process.env.ANTHROPIC_TRANSLATION_MODEL || "claude-haiku-5-5", usage, {
    input: usage && usage.input_tokens,
    output: usage && usage.output_tokens,
    total: usage && usage.total_tokens
  });
}

function normalizeDeepLUsage(translations) {
  const billedCharacters = translations
    .map((translation) => safeCount(translation.billed_characters))
    .filter((value) => value !== null);
  return {
    provider: "deepl",
    model: translations.find((translation) => translation.model_type_used)?.model_type_used || null,
    unit: billedCharacters.length ? "characters" : "unreported",
    input: billedCharacters.length ? billedCharacters.reduce((total, value) => total + value, 0) : null,
    output: null,
    total: null,
    raw: billedCharacters.length ? { billedCharacters } : null
  };
}

function normalizeAudioUsage(provider, model, usage) {
  if (usage && Number.isFinite(Number(usage.seconds)) && Number(usage.seconds) >= 0) {
    const seconds = Number(usage.seconds);
    return { provider, model, unit: "audio_seconds", input: seconds, output: null, total: null, raw: { seconds } };
  }
  return normalizeOpenAiTokenUsage(provider, model, usage);
}

function normalizeGeminiAudioUsage(model, usage) {
  if (usage && Number.isFinite(Number(usage.seconds)) && Number(usage.seconds) >= 0) {
    const seconds = Number(usage.seconds);
    return { provider: "gemini", model, unit: "audio_seconds", input: seconds, output: null, total: null, raw: { seconds } };
  }
  return normalizeTokenUsage("gemini", model, usage, {
    input: usage && (usage.input_tokens ?? usage.prompt_tokens),
    output: usage && (usage.output_tokens ?? usage.candidates_tokens),
    total: usage && usage.total_tokens
  });
}

async function requestJson(url, options, provider, {
  fetchImpl = fetch,
  sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
} = {}) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, options);
    } catch (error) {
      throw new Error(`${provider} network request failed.`);
    }
    if (response.ok) {
      try {
        return await response.json();
      } catch (error) {
        throw new Error(`${provider} returned an invalid response.`);
      }
    }
    if (!RETRYABLE_STATUSES.has(response.status) || attempt === 2) {
      throw new Error(`${provider} request failed (HTTP ${response.status}).`);
    }
    const retryAfter = Number(response.headers && response.headers.get("retry-after"));
    const delay = Number.isFinite(retryAfter) && retryAfter > 0
      ? Math.min(retryAfter * 1000, 5000)
      : 500 * (attempt + 1);
    await sleep(delay);
  }
  throw new Error(`${provider} request failed.`);
}

function extractGeminiText(payload) {
  return payload.candidates
    ?.flatMap((candidate) => candidate.content?.parts || [])
    .map((part) => part.text || "")
    .join("")
    .trim();
}

function extractOpenAiText(payload) {
  return payload.choices?.[0]?.message?.content?.trim() || "";
}

function extractAnthropicText(payload) {
  return payload.content
    ?.filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim() || "";
}

function getLanguagePrompt(sourceLanguage, targetLanguage) {
  const { getLanguageName } = require("./languages");
  const sourceName = getLanguageName(sourceLanguage);
  const targetName = getLanguageName(targetLanguage);
  if (!sourceName || !targetName) throw new Error("Source and target language codes are not supported.");
  return { sourceName, targetName };
}

function buildSubtitleTranslationInstruction(sourceLanguage, targetLanguage) {
  const { sourceName, targetName } = getLanguagePrompt(sourceLanguage, targetLanguage);
  return [
    `Translate only subtitle dialogue from ${sourceName} to ${targetName}.`,
    "Return only valid SRT without markdown.",
    "Preserve every cue number, timestamp, cue order, and line break exactly. Translate only dialogue text."
  ].join(" ");
}

function buildTextTranslationInstruction(sourceLanguage, targetLanguage) {
  const { sourceName, targetName } = getLanguagePrompt(sourceLanguage, targetLanguage);
  return `Translate the following text from ${sourceName} to ${targetName}. Preserve line breaks and meaning. Return only the translation without markdown.`;
}

module.exports = {
  normalizeGeminiTokenUsage,
  normalizeOpenAiTokenUsage,
  normalizeAnthropicTokenUsage,
  normalizeDeepLUsage,
  normalizeAudioUsage,
  normalizeGeminiAudioUsage,
  requestJson,
  extractGeminiText,
  extractOpenAiText,
  extractAnthropicText,
  buildSubtitleTranslationInstruction,
  buildTextTranslationInstruction
};