const { normalizeDeepLUsage, requestJson } = require("./common");
const { parseSrt } = require("./srt");

function getApiBase(apiKey) {
  return apiKey.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
}

async function requestTranslations({ apiKey, texts, sourceLanguage, targetLanguage, fetchImpl, sleep }) {
  const body = {
    text: texts,
    target_lang: targetLanguage.toUpperCase()
  };
  if (sourceLanguage) body.source_lang = sourceLanguage.toUpperCase();
  return requestJson(`${getApiBase(apiKey)}/v2/translate`, {
    method: "POST",
    headers: {
      Authorization: `DeepL-Auth-Key ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  }, "DeepL", { fetchImpl, sleep });
}

async function translateSubtitle({ apiKey, srtText, sourceLanguage, targetLanguage, fetchImpl, sleep }) {
  const cues = parseSrt(srtText);
  const translatedTexts = [];
  const usage = [];
  for (let index = 0; index < cues.length; index += 50) {
    const batch = cues.slice(index, index + 50);
    const payload = await requestTranslations({
      apiKey,
      texts: batch.map((cue) => cue.text),
      sourceLanguage,
      targetLanguage,
      fetchImpl,
      sleep
    });
    const translations = payload.translations || [];
    if (translations.length !== batch.length || translations.some((item) => typeof item.text !== "string")) {
      throw new Error("DeepL returned an incomplete translation response.");
    }
    translatedTexts.push(...translations.map((item) => item.text));
    usage.push(...translations);
  }
  const translatedSrt = cues.map((cue, index) => `${cue.number}\n${cue.timestamp}\n${translatedTexts[index]}`).join("\n\n");
  return { srtText: translatedSrt, usage: normalizeDeepLUsage(usage) };
}

async function translateText({ apiKey, text, sourceLanguage, targetLanguage, fetchImpl, sleep }) {
  const payload = await requestTranslations({
    apiKey,
    texts: [text],
    sourceLanguage,
    targetLanguage,
    fetchImpl,
    sleep
  });
  const translations = payload.translations || [];
  if (translations.length !== 1 || typeof translations[0].text !== "string") {
    throw new Error("DeepL returned an incomplete translation response.");
  }
  return { text: translations[0].text, usage: normalizeDeepLUsage(translations) };
}

module.exports = { translateSubtitle, translateText };