const test = require("node:test");
const assert = require("node:assert/strict");
const {
  maskApiKey,
  normalizeCredentialInput,
  toCredentialSummary
} = require("../src/provider-credentials");

test("accepts supported providers and normalizes display labels", () => {
  assert.deepEqual(normalizeCredentialInput({
    provider: "gemini",
    label: "  personal key  ",
    apiKey: "AIza-example-key-1234"
  }), {
    provider: "gemini",
    label: "personal key",
    apiKey: "AIza-example-key-1234"
  });
});

test("rejects unsupported providers, invalid keys, and unsafe labels", () => {
  assert.throws(() => normalizeCredentialInput({ provider: "unknown", label: "key", apiKey: "12345678" }));
  assert.throws(() => normalizeCredentialInput({ provider: "gemini", label: "key", apiKey: "short" }));
  assert.throws(() => normalizeCredentialInput({ provider: "gemini", label: "bad\nlabel", apiKey: "abcdefgh1234" }));
});

test("masks key material and only returns credential metadata", () => {
  const apiKey = "private-api-key-9876";
  assert.equal(maskApiKey(apiKey), "••••9876");
  const summary = toCredentialSummary("credential-id", {
    provider: "openai",
    label: "work",
    apiKey,
    maskedKey: maskApiKey(apiKey),
    createdAt: null
  }, "credential-id");
  assert.deepEqual(summary, {
    credentialId: "credential-id",
    provider: "openai",
    label: "work",
    maskedKey: "••••9876",
    isSelected: true,
    createdAt: null
  });
  assert.equal(JSON.stringify(summary).includes(apiKey), false);
});