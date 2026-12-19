const PROVIDERS = new Set(["gemini", "openai", "deepl", "anthropic"]);

function normalizeCredentialInput({ provider, label, apiKey }) {
  if (typeof provider !== "string" || !PROVIDERS.has(provider)) {
    throw new Error("지원하지 않는 AI 공급자입니다.");
  }
  if (typeof apiKey !== "string" || apiKey.length < 8 || apiKey.length > 4096 || !/^[\x21-\x7E]+$/.test(apiKey)) {
    throw new Error("API 키는 ASCII 문자 8~4096자로 입력해야 합니다.");
  }
  const normalizedLabel = typeof label === "string" ? label.trim() : "";
  if (normalizedLabel.length > 40 || /[\u0000-\u001f\u007f]/.test(normalizedLabel)) {
    throw new Error("표시 이름은 제어 문자를 제외한 40자 이내로 입력해 주세요.");
  }
  return {
    provider,
    label: normalizedLabel || `${provider} key`,
    apiKey
  };
}

function maskApiKey(apiKey) {
  return `••••${apiKey.slice(-4)}`;
}

function toCredentialSummary(credentialId, credential, selectedCredentialId) {
  return {
    credentialId,
    provider: credential.provider,
    label: credential.label,
    maskedKey: credential.maskedKey,
    isSelected: credentialId === selectedCredentialId,
    createdAt: credential.createdAt && typeof credential.createdAt.toDate === "function"
      ? credential.createdAt.toDate().toISOString()
      : null
  };
}

module.exports = {
  normalizeCredentialInput,
  maskApiKey,
  toCredentialSummary
};