const test = require("node:test");
const assert = require("node:assert/strict");
const {
  transcribeAudio,
  translateSubtitle,
  translateText
} = require("../src/providers");

const sourceSrt = [
  "1",
  "00:00:00,100 --> 00:00:01,200",
  "Hello there.",
  "",
  "2",
  "00:00:01,500 --> 00:00:02,800",
  "How are you?"
].join("\n");

const translatedSrt = [
  "1",
  "00:00:00,100 --> 00:00:01,200",
  "안녕하세요.",
  "",
  "2",
  "00:00:01,500 --> 00:00:02,800",
  "어떻게 지내세요?"
].join("\n");

function response({ status = 200, body = {}, headers = {} } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name.toLowerCase()] || null },
    json: async () => body
  };
}

test("Gemini speech adapter creates timed source SRT and deletes the uploaded audio", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url, options });
    if (url.endsWith("/upload/v1beta/files")) {
      return response({ headers: { "x-goog-upload-url": "https://upload.example/audio" } });
    }
    if (url === "https://upload.example/audio") {
      return response({ body: { file: { name: "files/audio-1", uri: "https://files.example/audio-1", mimeType: "audio/mpeg" } } });
    }
    if (url.endsWith("/v1beta/interactions")) {
      const requestBody = JSON.parse(options.body);
      assert.equal(requestBody.model, "gemini-transcribe-1");
      assert.deepEqual(requestBody.generation_config.transcription_config.language_codes, []);
      assert.deepEqual(requestBody.generation_config.transcription_config.mode.timestamp_granularities, ["word"]);
      return response({
        body: {
          steps: [{ content: [{ annotations: [
            { type: "word_info", text: "Hello", start_offset: "0.100s", end_offset: "0.500s", language_code: "en" },
            { type: "word_info", text: "there.", start_offset: "0.600s", end_offset: "1.200s", language_code: "en" }
          ] }] }],
          usage: { input_tokens: 40, output_tokens: 10, total_tokens: 50 }
        }
      });
    }
    if (options.method === "DELETE") return response();
    throw new Error(`Unexpected request: ${url}`);
  };

  const result = await transcribeAudio("gemini", {
    apiKey: "server-only-test-key",
    audioBuffer: Buffer.from("audio bytes"),
    mimeType: "audio/mpeg",
    languageCode: "auto",
    fetchImpl
  });

  assert.equal(result.languageCode, "en");
  assert.match(result.srtText, /00:00:00,100 --> 00:00:01,200/);
  assert.match(result.srtText, /Hello there\./);
  assert.equal(result.usage.provider, "gemini");
  assert.equal(calls.at(-1).options.method, "DELETE");
  assert.equal(JSON.stringify(result).includes("server-only-test-key"), false);
});

test("OpenAI speech adapter preserves provider timestamps and detects a language", async () => {
  const result = await transcribeAudio("openai", {
    apiKey: "server-only-test-key",
    audioBuffer: Buffer.from("audio bytes"),
    mimeType: "audio/mpeg",
    languageCode: "auto",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.openai.com/v1/audio/transcriptions");
      assert.equal(options.body.get("model"), "gpt-4o-transcribe-diarize");
      assert.equal(options.body.get("response_format"), "diarized_json");
      assert.equal(options.body.get("chunking_strategy"), "auto");
      return response({
        body: {
          language: "english",
          segments: [{ start: 0.1, end: 1.2, text: "Hello there." }],
          usage: { type: "duration", seconds: 1.1 }
        }
      });
    }
  });

  assert.equal(result.languageCode, "en");
  assert.match(result.srtText, /00:00:00,100 --> 00:00:01,200/);
  assert.match(result.srtText, /Hello there\./);
  assert.equal(result.usage.unit, "audio_seconds");
});

test("all text providers preserve SRT cue numbers and timestamps", async (context) => {
  const providers = [
    {
      name: "gemini",
      body: { candidates: [{ content: { parts: [{ text: translatedSrt }] } }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 12, totalTokenCount: 32 } },
      usage: { unit: "tokens", input: 20, output: 12, total: 32 },
      assertRequest: (url) => assert.match(url, /generativelanguage\.googleapis\.com/)
    },
    {
      name: "openai",
      body: { choices: [{ message: { content: translatedSrt } }], usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 } },
      usage: { unit: "tokens", input: 20, output: 12, total: 32 },
      assertRequest: (url) => assert.equal(url, "https://api.openai.com/v1/chat/completions")
    },
    {
      name: "deepl",
      body: { translations: [{ text: "안녕하세요.", billed_characters: 12 }, { text: "어떻게 지내세요?", billed_characters: 14 }] },
      usage: { unit: "characters", input: 26, output: null, total: null },
      assertRequest: (url) => assert.match(url, /deepl\.com\/v2\/translate/)
    },
    {
      name: "anthropic",
      body: { content: [{ type: "text", text: translatedSrt }], usage: { input_tokens: 20, output_tokens: 12 } },
      usage: { unit: "tokens", input: 20, output: 12, total: 32 },
      assertRequest: (url) => assert.equal(url, "https://api.anthropic.com/v1/messages")
    }
  ];

  for (const provider of providers) {
    await context.test(provider.name, async () => {
      const result = await translateSubtitle(provider.name, {
        apiKey: "server-only-test-key",
        srtText: sourceSrt,
        sourceLanguage: "en",
        targetLanguage: "ko",
        fetchImpl: async (url) => {
          provider.assertRequest(url);
          return response({ body: provider.body });
        },
        sleep: async () => {}
      });
      assert.equal(result.srtText, translatedSrt);
      assert.equal(result.usage.provider, provider.name);
      assert.deepEqual({
        unit: result.usage.unit,
        input: result.usage.input,
        output: result.usage.output,
        total: result.usage.total
      }, provider.usage);
      assert.equal(JSON.stringify(result).includes("server-only-test-key"), false);
    });
  }
});

test("translation rejects altered timestamps and retries a throttled provider response", async () => {
  let requests = 0;
  const result = await translateSubtitle("openai", {
    apiKey: "server-only-test-key",
    srtText: sourceSrt,
    sourceLanguage: "en",
    targetLanguage: "ko",
    fetchImpl: async () => {
      requests += 1;
      if (requests === 1) return response({ status: 429 });
      return response({ body: { choices: [{ message: { content: translatedSrt } }] } });
    },
    sleep: async () => {}
  });
  assert.equal(requests, 2);
  assert.equal(result.srtText, translatedSrt);

  await assert.rejects(translateSubtitle("gemini", {
    apiKey: "server-only-test-key",
    srtText: sourceSrt,
    sourceLanguage: "en",
    targetLanguage: "ko",
    fetchImpl: async () => response({
      body: { candidates: [{ content: { parts: [{ text: translatedSrt.replace("00:00:01,500", "00:00:01,700") }] } }] }
    })
  }), /timestamp|타임코드/i);
});

test("same-language SRT translation skips all provider requests", async () => {
  let requests = 0;
  const result = await translateSubtitle("deepl", {
    apiKey: "server-only-test-key",
    srtText: sourceSrt,
    sourceLanguage: "en",
    targetLanguage: "en",
    fetchImpl: async () => {
      requests += 1;
      return response();
    }
  });
  assert.equal(result.srtText, sourceSrt);
  assert.equal(result.skipped, true);
  assert.equal(requests, 0);
});

test("plain-text translation shares the normalized provider contract", async () => {
  const result = await translateText("anthropic", {
    apiKey: "server-only-test-key",
    text: "Hello",
    sourceLanguage: "en",
    targetLanguage: "ko",
    fetchImpl: async () => response({ body: {
      content: [{ type: "text", text: "안녕하세요" }],
      usage: { input_tokens: 3, output_tokens: 4 }
    } })
  });
  assert.equal(result.text, "안녕하세요");
  assert.equal(result.usage.unit, "tokens");
});