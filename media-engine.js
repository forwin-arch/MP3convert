import { getLanguageByCode } from "./language-catalog.js";

const FFMPEG_PACKAGE = "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/";
const FFMPEG_CORE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/";
const GEMINI_MODEL = "gemini-3.8-flash";
const MAX_INLINE_AUDIO_BYTES = 10 * 1024 * 1024;
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);

let ffmpegInstance = null;
let ffmpegLoadPromise = null;
let ffmpegProgressHandler = null;
let ffmpegProgressStartedAt = null;

async function getFfmpeg() {
  if (ffmpegInstance && ffmpegInstance.loaded) return ffmpegInstance;
  if (ffmpegLoadPromise) return ffmpegLoadPromise;

  ffmpegLoadPromise = (async () => {
    const { FFmpeg } = await import(`${FFMPEG_PACKAGE}index.js`);
    const workerResponse = await fetch(`${FFMPEG_PACKAGE}worker.js`);
    if (!workerResponse.ok) throw new Error(`FFmpeg 작업자를 불러오지 못했습니다 (HTTP ${workerResponse.status}).`);

    const workerSource = (await workerResponse.text())
      .split("./const.js").join(`${FFMPEG_PACKAGE}const.js`)
      .split("./errors.js").join(`${FFMPEG_PACKAGE}errors.js`);
    const classWorkerURL = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
    const ffmpeg = new FFmpeg();
    ffmpeg.on("progress", ({ progress }) => {
      if (ffmpegProgressHandler && Number.isFinite(progress)) {
        const normalizedProgress = Math.min(1, Math.max(0, progress));
        const elapsedSeconds = ffmpegProgressStartedAt
          ? (performance.now() - ffmpegProgressStartedAt) / 1000
          : 0;
        const etaSeconds = normalizedProgress > 0 && normalizedProgress < 1
          ? Math.ceil(elapsedSeconds * (1 - normalizedProgress) / normalizedProgress)
          : null;
        ffmpegProgressHandler(`MP3 추출 중 ${Math.round(normalizedProgress * 100)}%`, etaSeconds);
      }
    });

    try {
      await ffmpeg.load({
        classWorkerURL,
        coreURL: `${FFMPEG_CORE}ffmpeg-core.js`,
        wasmURL: `${FFMPEG_CORE}ffmpeg-core.wasm`
      });
    } finally {
      URL.revokeObjectURL(classWorkerURL);
    }

    ffmpegInstance = ffmpeg;
    return ffmpeg;
  })().catch((error) => {
    ffmpegLoadPromise = null;
    throw error;
  });

  return ffmpegLoadPromise;
}

export async function extractMp3(videoSource, onProgress = () => {}) {
  const ffmpeg = await getFfmpeg();
  const suffix = crypto.randomUUID();
  const inputPath = `source-${suffix}.video`;
  const outputPath = `audio-${suffix}.mp3`;
  ffmpegProgressHandler = onProgress;

  try {
    onProgress("영상 파일을 로컬에서 읽는 중...", null);
    let currentVideoFile;
    let videoBytes;
    try {
      currentVideoFile = videoSource && typeof videoSource.getFile === "function"
        ? await videoSource.getFile()
        : videoSource;
      if (!currentVideoFile || typeof currentVideoFile.arrayBuffer !== "function") {
        throw new Error("영상 파일 참조를 확인할 수 없습니다.");
      }
      videoBytes = new Uint8Array(await currentVideoFile.arrayBuffer());
    } catch (error) {
      throw new Error(`영상 파일을 다시 읽지 못했습니다. 파일이 이동·삭제되지 않았는지 확인하고, OneDrive 등 클라우드 파일이면 기기에 내려받아 주세요. 폴더를 다시 열어도 해결되지 않으면 로컬 폴더로 복사해 시도하세요. (${error.message})`);
    }
    await ffmpeg.writeFile(inputPath, videoBytes);
    onProgress("영상에서 MP3 음성을 추출하는 중...", null);
    ffmpegProgressStartedAt = performance.now();
    const exitCode = await ffmpeg.exec([
      "-i", inputPath,
      "-vn",
      "-ac", "1",
      "-ar", "16000",
      "-b:a", "64k",
      outputPath
    ]);
    if (exitCode !== 0) throw new Error("이 영상에서 음성을 추출하지 못했습니다. 영상에 오디오가 있는지 확인해 주세요.");

    const audioBytes = await ffmpeg.readFile(outputPath);
    if (!audioBytes.length) throw new Error("추출된 MP3가 비어 있습니다.");
    return new Blob([audioBytes], { type: "audio/mpeg" });
  } finally {
    ffmpegProgressHandler = null;
    ffmpegProgressStartedAt = null;
    for (const path of [inputPath, outputPath]) {
      try {
        await ffmpeg.deleteFile(path);
      } catch (error) {
        console.warn(`FFmpeg 임시 파일 정리 실패 (${path}):`, error);
      }
    }
  }
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function normalizeSrt(text) {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/^```(?:srt)?\s*/i, "")
    .replace(/\s*```$/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
}

function validateSrt(text) {
  const cleaned = normalizeSrt(text);
  const blocks = cleaned.split(/\n\s*\n/).filter(Boolean);
  if (!blocks.length) throw new Error("Gemini가 자막 문장을 반환하지 않았습니다.");

  return blocks.map((block, index) => {
    const lines = block.split("\n");
    const cueNumber = lines[0].trim();
    const timestamp = lines[1] && lines[1].trim();
    if (cueNumber !== String(index + 1)
        || !/^\d{2,}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2,}:\d{2}:\d{2}[,.]\d{3}$/.test(timestamp || "")
        || !lines.slice(2).join("\n").trim()) {
      throw new Error("Gemini가 올바른 SRT 번호, 타임코드 또는 자막 문장을 반환하지 않았습니다.");
    }
    return `${cueNumber}\n${timestamp}\n${lines.slice(2).join("\n").trim()}`;
  }).join("\n\n");
}

function normalizeLanguageCode(value) {
  const code = String(value || "").trim().toLowerCase().replace(/_/g, "-").split("-")[0];
  return getLanguageByCode(code) ? code : null;
}

function delay(milliseconds) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

async function requestGeminiContent(apiKey, requestBody, onProgress) {
  const maximumRetries = 2;
  for (let attempt = 0; attempt <= maximumRetries; attempt += 1) {
    let response;
    try {
      response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify(requestBody)
      });
    } catch (error) {
      if (attempt === maximumRetries) throw new Error(`Gemini 네트워크 요청 실패: ${error.message}`);
      onProgress(`Gemini 연결이 일시적으로 실패해 재시도합니다 (${attempt + 1}/${maximumRetries})...`, null);
      await delay(1000 * (attempt + 1));
      continue;
    }

    const payload = await response.json();
    if (response.ok) return payload;

    const detail = payload.error && payload.error.message ? payload.error.message : `HTTP ${response.status}`;
    if (!RETRYABLE_STATUS_CODES.has(response.status) || attempt === maximumRetries) {
      throw new Error(`HTTP ${response.status}: ${detail}`);
    }
    onProgress(`Gemini 서버가 혼잡해 재시도합니다 (${attempt + 1}/${maximumRetries})...`, null);
    await delay(1000 * (attempt + 1));
  }
  throw new Error("Gemini 요청을 완료하지 못했습니다.");
}

function getResponseText(payload) {
  return payload.candidates
    ?.flatMap((candidate) => candidate.content?.parts || [])
    .map((part) => part.text || "")
    .join("")
    .trim();
}

async function transcribeWithGemini(audioBlob, apiKey, requestedLanguageCode, onProgress, onLanguageDetected, onUsage) {
  if (audioBlob.size > MAX_INLINE_AUDIO_BYTES) {
    throw new Error("Gemini 직접 전송은 MP3 10MB 이하만 지원합니다. 영상을 짧은 구간으로 나눠 다시 시도해 주세요.");
  }

  const requestedLanguage = requestedLanguageCode === "auto"
    ? null
    : getLanguageByCode(requestedLanguageCode);
  if (requestedLanguageCode !== "auto" && !requestedLanguage) {
    throw new Error("원본 언어를 다시 선택해 주세요.");
  }

  const languageInstruction = requestedLanguage
    ? `Transcribe the speech in ${requestedLanguage.name}. Use languageCode "${requestedLanguage.code}".`
    : "Detect the primary spoken language and use its supported ISO language code in languageCode.";
  onProgress("Gemini가 음성을 인식하고 원본 언어를 확인하는 중...", null);

  let payload;
  try {
    payload = await requestGeminiContent(apiKey, {
      contents: [{
        role: "user",
        parts: [
          {
            text: [
              languageInstruction,
              "Transcribe the speech verbatim in its original language. Do not translate or summarize.",
              "Return a JSON object with exactly two string properties: languageCode and srtText.",
              "srtText must be valid SRT with sequential cue numbers and HH:MM:SS,mmm timestamps."
            ].join(" ")
          },
          {
            inlineData: {
              mimeType: "audio/mp3",
              data: await blobToBase64(audioBlob)
            }
          }
        ]
      }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: "application/json"
      }
    }, onProgress);
  } catch (error) {
    throw new Error(`Gemini 자막 생성 실패: ${error.message}`);
  }
  onUsage(payload.usageMetadata || null);

  const output = getResponseText(payload);
  if (!output) throw new Error("Gemini에서 자막 결과를 받지 못했습니다.");

  let result;
  try {
    result = JSON.parse(output.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  } catch (error) {
    throw new Error(`Gemini 응답을 JSON으로 읽지 못했습니다: ${error.message}`);
  }
  if (!result || typeof result.srtText !== "string") {
    throw new Error("Gemini 응답에 SRT 자막이 없습니다.");
  }

  const languageCode = requestedLanguage
    ? requestedLanguage.code
    : normalizeLanguageCode(result.languageCode);
  if (!languageCode) {
    throw new Error("Gemini가 원본 언어를 감지하지 못했습니다. 원본 언어를 직접 선택해 다시 시도해 주세요.");
  }

  if (!requestedLanguage) onLanguageDetected(languageCode);
  return {
    srtText: validateSrt(result.srtText),
    languageCode,
    usageMetadata: payload.usageMetadata || null
  };
}

export async function transcribeMp3(audioBlob, {
  apiKey,
  languageCode,
  onProgress = () => {},
  onLanguageDetected = () => {},
  onUsage = () => {}
}) {
  if (!apiKey) throw new Error("Gemini API 키를 입력해 주세요.");
  return transcribeWithGemini(audioBlob, apiKey, languageCode, onProgress, onLanguageDetected, onUsage);
}
