const FFMPEG_PACKAGE = "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/";
const FFMPEG_CORE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/";
const TRANSFORMERS_PACKAGE = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";
const WHISPER_MODEL = "Xenova/whisper-tiny";

let ffmpegInstance = null;
let ffmpegLoadPromise = null;
let transcriber = null;
let transcriberLoadPromise = null;
let ffmpegProgressHandler = null;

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
        ffmpegProgressHandler(`MP3 추출 중 ${Math.round(progress * 100)}%`);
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

export async function extractMp3(videoFile, onProgress = () => {}) {
  const ffmpeg = await getFfmpeg();
  const suffix = crypto.randomUUID();
  const inputPath = `source-${suffix}.video`;
  const outputPath = `audio-${suffix}.mp3`;
  ffmpegProgressHandler = onProgress;

  try {
    onProgress("영상 파일을 로컬에서 읽는 중...");
    await ffmpeg.writeFile(inputPath, new Uint8Array(await videoFile.arrayBuffer()));
    onProgress("영상에서 MP3 음성을 추출하는 중...");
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
    for (const path of [inputPath, outputPath]) {
      try {
        await ffmpeg.deleteFile(path);
      } catch (error) {
        console.warn(`FFmpeg 임시 파일 정리 실패 (${path}):`, error);
      }
    }
  }
}

async function getWhisper(onProgress) {
  if (transcriber) return transcriber;
  if (transcriberLoadPromise) return transcriberLoadPromise;

  transcriberLoadPromise = (async () => {
    const { pipeline, env } = await import(TRANSFORMERS_PACKAGE);
    env.allowLocalModels = false;
    env.backends.onnx.wasm.numThreads = 1;
    return pipeline("automatic-speech-recognition", WHISPER_MODEL, {
      device: "wasm",
      dtype: "q8",
      progress_callback: (detail) => {
        if (detail.status === "progress" && Number.isFinite(detail.progress)) {
          onProgress(`Whisper 모델 다운로드 ${Math.round(detail.progress)}%`);
        } else if (detail.status === "done") {
          onProgress("Whisper 모델 준비 완료");
        }
      }
    });
  })().then((model) => {
    transcriber = model;
    return model;
  }).catch((error) => {
    transcriberLoadPromise = null;
    throw error;
  });

  return transcriberLoadPromise;
}

function formatSrtTime(seconds) {
  const milliseconds = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const wholeSeconds = Math.floor((milliseconds % 60_000) / 1000);
  const remainder = milliseconds % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(wholeSeconds).padStart(2, "0")},${String(remainder).padStart(3, "0")}`;
}

function chunksToSrt(chunks) {
  if (!Array.isArray(chunks) || !chunks.length) {
    throw new Error("음성을 인식했지만 자막 타임코드를 받지 못했습니다.");
  }

  const cues = chunks
    .map((chunk) => ({
      text: String(chunk.text || "").trim(),
      start: Number(chunk.timestamp && chunk.timestamp[0]),
      end: Number(chunk.timestamp && chunk.timestamp[1])
    }))
    .filter((cue) => cue.text);

  if (!cues.length) throw new Error("음성에서 자막 문장을 찾지 못했습니다.");

  return cues.map((cue, index) => {
    const start = Number.isFinite(cue.start) ? cue.start : 0;
    const end = Number.isFinite(cue.end) && cue.end > start ? cue.end : start + 3;
    return `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${cue.text}`;
  }).join("\n\n");
}

async function transcribeWithWhisper(audioBlob, language, onProgress) {
  const model = await getWhisper(onProgress);
  const audioURL = URL.createObjectURL(audioBlob);
  try {
    onProgress("Whisper가 음성을 자막으로 변환하는 중...");
    const result = await model(audioURL, {
      language,
      task: "transcribe",
      return_timestamps: true,
      chunk_length_s: 30,
      stride_length_s: 5
    });
    return chunksToSrt(result.chunks);
  } finally {
    URL.revokeObjectURL(audioURL);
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

function validateSrt(text) {
  const cleaned = text.replace(/^```(?:srt)?\s*/i, "").replace(/\s*```$/, "").trim();
  if (!/^\s*\d+\s*\r?\n\d{2}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}[,.]\d{3}/m.test(cleaned)) {
    throw new Error("Gemini가 유효한 SRT 타임코드를 반환하지 않았습니다. Whisper 로컬 실행을 선택해 다시 시도해 주세요.");
  }
  return cleaned;
}

async function transcribeWithGemini(audioBlob, apiKey, language, onProgress) {
  const maximumInlineAudioBytes = 10 * 1024 * 1024;
  if (audioBlob.size > maximumInlineAudioBytes) {
    throw new Error("Gemini 직접 전송은 MP3 10MB 이하만 지원합니다. 더 긴 영상은 Whisper 로컬 실행을 선택해 주세요.");
  }

  onProgress("MP3 음성을 Gemini로 전송해 자막을 생성하는 중...");
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      contents: [{
        role: "user",
        parts: [
          {
            text: `Transcribe the speech in this audio in ${language}. Return only valid SRT with sequential cue numbers and HH:MM:SS,mmm timestamps. Keep the spoken language; do not translate or summarize.`
          },
          {
            inlineData: {
              mimeType: "audio/mp3",
              data: await blobToBase64(audioBlob)
            }
          }
        ]
      }],
      generationConfig: { temperature: 0.1 }
    })
  });
  const payload = await response.json();
  if (!response.ok) {
    const detail = payload.error && payload.error.message ? payload.error.message : `HTTP ${response.status}`;
    throw new Error(`Gemini 자막 생성 실패: ${detail}`);
  }

  const output = payload.candidates
    ?.flatMap((candidate) => candidate.content?.parts || [])
    .map((part) => part.text || "")
    .join("")
    .trim();
  if (!output) throw new Error("Gemini에서 자막 결과를 받지 못했습니다.");
  return validateSrt(output);
}

export async function transcribeMp3(audioBlob, { provider, apiKey, language, onProgress = () => {} }) {
  if (provider === "gemini") {
    if (!apiKey) throw new Error("Gemini API 키를 입력해 주세요.");
    return transcribeWithGemini(audioBlob, apiKey, language, onProgress);
  }
  return transcribeWithWhisper(audioBlob, language, onProgress);
}
