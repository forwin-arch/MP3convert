const languageCodes = [
  "af", "am", "ar", "as", "az", "ba", "be", "bg", "bn", "bo", "br", "bs", "ca", "cs", "cy", "da",
  "de", "el", "en", "es", "et", "eu", "fa", "fi", "fo", "fr", "gl", "gu", "ha", "haw", "he", "hi",
  "hr", "ht", "hu", "hy", "id", "is", "it", "ja", "jw", "ka", "kk", "km", "kn", "ko", "la", "lb",
  "ln", "lo", "lt", "lv", "mg", "mi", "mk", "ml", "mn", "mr", "ms", "mt", "my", "ne", "nl", "nn",
  "no", "oc", "pa", "pl", "ps", "pt", "ro", "ru", "sa", "sd", "si", "sk", "sl", "sn", "so", "sq",
  "sr", "su", "sv", "sw", "ta", "te", "tg", "th", "tk", "tl", "tr", "tt", "uk", "ur", "uz", "vi",
  "yi", "yo", "yue", "zh"
];

const languageNames = new Map();
const languageDisplayNames = new Intl.DisplayNames(["en"], { type: "language" });
for (const code of languageCodes) {
  const name = languageDisplayNames.of(code);
  if (name) languageNames.set(name.toLowerCase(), code);
}
languageNames.set("mandarin", "zh");
languageNames.set("chinese", "zh");
languageNames.set("cantonese", "yue");

function normalizeLanguageCode(value) {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase().replace(/_/g, "-");
  if (languageCodes.includes(normalized)) return normalized;
  const baseCode = normalized.split("-")[0];
  if (languageCodes.includes(baseCode)) return baseCode;
  return languageNames.get(normalized) || null;
}

function getLanguageName(code) {
  const normalizedCode = normalizeLanguageCode(code);
  return normalizedCode ? languageDisplayNames.of(normalizedCode) || normalizedCode : null;
}

module.exports = {
  languageCodes,
  normalizeLanguageCode,
  getLanguageName
};