const { transcribeWithGemini } = require("./gemini-speech");
const { transcribeWithOpenAi } = require("./openai-speech");
const geminiTranslation = require("./gemini-translation");
const openAiTranslation = require("./openai-translation");
const deeplTranslation = require("./deepl-translation");
const anthropicTranslation = require("./anthropic-translation");
const { normalizeLanguageCode } = require("./languages");
const { normalizeSrt, parseSrt, validateTranslatedSrt } = require("./srt");

const speechProviders = {
  gemini: transcribeWithGemini,
  openai: transcribeWithOpenAi
};

const translationProviders = {
  gemini: geminiTranslation,
  openai: openAiTranslation,
  deepl: deeplTranslation,
  anthropic: anthropicTranslation
};

async function transcribeAudio(provider, options) {
  const adapter = speechProviders[provider];
  if (!adapter) throw new Error("Unsupported speech provider.");
  return adapter(options);
}

function validateLanguagePair(sourceLanguage, targetLanguage) {
  const source = normalizeLanguageCode(sourceLanguage);
  const target = normalizeLanguageCode(targetLanguage);
  if (!source || !target) throw new Error("Source and target language codes are not supported.");
  return { source, target };
}

async function translateSubtitle(provider, options) {
  const adapter = translationProviders[provider];
  if (!adapter) throw new Error("Unsupported text translation provider.");
  const sourceSrt = normalizeSrt(options.srtText);
  const sourceCues = parseSrt(sourceSrt);
  const { source, target } = validateLanguagePair(options.sourceLanguage, options.targetLanguage);
  if (source === target) return { srtText: sourceSrt, usage: null, skipped: true };
  const result = await adapter.translateSubtitle({ ...options, srtText: sourceSrt, sourceLanguage: source, targetLanguage: target });
  return {
    srtText: validateTranslatedSrt(sourceSrt, result.srtText),
    usage: result.usage,
    skipped: false,
    cueCount: sourceCues.length
  };
}

async function translateText(provider, options) {
  const adapter = translationProviders[provider];
  if (!adapter) throw new Error("Unsupported text translation provider.");
  const { source, target } = validateLanguagePair(options.sourceLanguage, options.targetLanguage);
  if (source === target) return { text: options.text, usage: null, skipped: true };
  const result = await adapter.translateText({ ...options, sourceLanguage: source, targetLanguage: target });
  return { text: result.text, usage: result.usage, skipped: false };
}

module.exports = {
  speechProviders: Object.keys(speechProviders),
  translationProviders: Object.keys(translationProviders),
  transcribeAudio,
  translateSubtitle,
  translateText
};