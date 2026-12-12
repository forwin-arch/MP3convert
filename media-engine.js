import { getLanguageByCode } from "./language-catalog.js";

const FFMPEG_PACKAGE = "https://cdn.jsdelivr.net/npm/@ffmpeg/ffmpeg@0.12.10/dist/esm/";
const FFMPEG_CORE = "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm/";
const GEMINI_MODEL = "gemini-3.8-flash";
export const MAX_INLINE_AUDIO_BYTES = 10 * 1024 * 1024;
export const FFMPEG_MAX_INPUT_BYTES = 2 * 1024 * 1024 * 1024;
export const SUBTITLE_AUDIO_SEGMENT_SECONDS = 180;
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504]);

let ffmpegInstance = null;
let ffmpegLoadPromise = null;
let ffmpegProgressHandler = null;
let ffmpegProgressStartedAt = null;
const mediaElementAudioGraphs = new WeakMap();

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
        ffmpegProgressHandler(`로컬 오디오 추출 중 ${Math.round(normalizedProgress * 100)}%`, etaSeconds);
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

function getMediaElementAudioGraph(videoElement) {
  const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextConstructor) {
    throw new Error("이 브라우저는 대용량 영상의 오디오 캡처를 지원하지 않습니다.");
  }

  let graph = mediaElementAudioGraphs.get(videoElement);
  if (!graph) {
    const context = new AudioContextConstructor();
    const source = context.createMediaElementSource(videoElement);
    source.connect(context.destination);
    graph = { context, source };
    mediaElementAudioGraphs.set(videoElement, graph);
  }

  const destination = graph.context.createMediaStreamDestination();
  graph.source.connect(destination);
  return {
    context: graph.context,
    stream: destination.stream,
    cleanup() {
      graph.source.disconnect(destination);
      destination.stream.getTracks().forEach((track) => track.stop());
    }
  };
}

function getAudioRecorderOptions() {
  const mimeTypes = [
    "audio/mp4;codecs=mp4a.40.2",
    "audio/mp4",
    "audio/webm;codecs=opus",
    "audio/ogg;codecs=opus",
    "audio/webm"
  ];
  const mimeType = typeof MediaRecorder.isTypeSupported === "function"
    ? mimeTypes.find((type) => MediaRecorder.isTypeSupported(type))
    : "";
  const options = { audioBitsPerSecond: 64_000 };
  if (mimeType) options.mimeType = mimeType;
  return options;
}

function waitForVideoSegment(videoElement, startTime, segmentSeconds, onProgress, segmentNumber) {
  return new Promise((resolve, reject) => {
    let lastReportedSecond = -1;
    let lastAdvancedAt = Date.now();
    let lastCurrentTime = startTime;
    const intervalId = window.setInterval(() => {
      if (videoElement.error) {
        window.clearInterval(intervalId);
        reject(new Error("브라우저가 영상 재생 중 오류를 보고했습니다."));
        return;
      }
      if (videoElement.ended) {
        window.clearInterval(intervalId);
        resolve();
        return;
      }
      if (videoElement.paused) {
        window.clearInterval(intervalId);
        reject(new Error("오디오 캡처 중 영상이 일시 중지됐습니다. 변환 중에는 재생을 멈추지 마세요."));
        return;
      }

      const currentTime = videoElement.currentTime;
      const elapsedSeconds = Math.max(0, currentTime - startTime);
      if (currentTime > lastCurrentTime + 0.1) {
        lastCurrentTime = currentTime;
        lastAdvancedAt = Date.now();
      } else if (Date.now() - lastAdvancedAt > 60_000) {
        window.clearInterval(intervalId);
        reject(new Error("영상 재생이 1분 이상 진행되지 않아 오디오 캡처를 중단했습니다."));
        return;
      }

      const reportedSecond = Math.floor(elapsedSeconds);
      if (reportedSecond !== lastReportedSecond) {
        lastReportedSecond = reportedSecond;
        onProgress(
          `대용량 영상 오디오 캡처 중 · 구간 ${segmentNumber} · ${Math.min(reportedSecond, segmentSeconds)}/${segmentSeconds}초`,
          null
        );
      }

      if (elapsedSeconds >= segmentSeconds) {
        window.clearInterval(intervalId);
        resolve();
      }
    }, 250);
  });
}

export function createVideoAudioCapture(videoElement, {
  startAtSeconds = 0,
  segmentSeconds = SUBTITLE_AUDIO_SEGMENT_SECONDS,
  pauseBetweenSegments = true,
  onProgress = () => {}
} = {}) {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("이 브라우저는 오디오 녹음을 지원하지 않아 대용량 영상을 처리할 수 없습니다.");
  }
  if (!videoElement || typeof videoElement.play !== "function") {
    throw new Error("대용량 영상을 재생할 수 있는 플레이어를 찾지 못했습니다.");
  }

  const recorderOptions = getAudioRecorderOptions();
  const audioGraph = getMediaElementAudioGraph(videoElement);
  const originalCurrentTime = videoElement.currentTime;
  const wasPaused = videoElement.paused;
  let shouldResumePlayback = !wasPaused;
  const startTime = Number.isFinite(startAtSeconds) && startAtSeconds >= 0
    ? startAtSeconds
    : 0;
  const startsAtEnd = Number.isFinite(videoElement.duration)
    && startTime >= videoElement.duration - 0.05;
  videoElement.currentTime = startTime;

  let disposed = false;
  let segmentNumber = 0;

  return {
    async nextSegment() {
      if (disposed) throw new Error("오디오 캡처가 이미 종료됐습니다.");
      if (videoElement.ended || startsAtEnd) return null;
      if (Number.isFinite(videoElement.duration) && videoElement.currentTime >= videoElement.duration - 0.05) {
        return null;
      }

      segmentNumber += 1;
      const segmentStartTime = videoElement.currentTime;
      const chunks = [];
      let recorderError = null;
      const contextReady = audioGraph.context.resume();
      const recorder = new MediaRecorder(audioGraph.stream, recorderOptions);
      const stopped = new Promise((resolve) => {
        recorder.addEventListener("dataavailable", (event) => {
          if (event.data.size) chunks.push(event.data);
        });
        recorder.addEventListener("error", (event) => {
          recorderError = event.error || new Error("오디오 녹음에 실패했습니다.");
        });
        recorder.addEventListener("stop", resolve, { once: true });
      });

      recorder.start();
      try {
        const playbackReady = videoElement.paused
          ? videoElement.play()
          : Promise.resolve();
        await Promise.all([contextReady, playbackReady]);
      } catch (error) {
        if (videoElement.paused) shouldResumePlayback = false;
        if (recorder.state !== "inactive") recorder.stop();
        await stopped;
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`대용량 영상 재생을 시작하지 못했습니다: ${detail}`);
      }

      try {
        await waitForVideoSegment(
          videoElement,
          segmentStartTime,
          segmentSeconds,
          onProgress,
          segmentNumber
        );
      } catch (error) {
        if (videoElement.paused) shouldResumePlayback = false;
        videoElement.pause();
        if (recorder.state !== "inactive") recorder.stop();
        await stopped;
        throw error;
      }
      if (pauseBetweenSegments) videoElement.pause();
      const segmentEndTime = videoElement.currentTime;
      if (recorder.state !== "inactive") recorder.stop();
      await stopped;
      if (recorderError) throw recorderError;

      const audioBlob = new Blob(chunks, {
        type: recorder.mimeType || recorderOptions.mimeType || "audio/webm"
      });
      if (!audioBlob.size) {
        throw new Error("이 영상에서 오디오를 캡처하지 못했습니다. 영상에 지원되는 오디오 트랙이 있는지 확인해 주세요.");
      }
      if (audioBlob.size > MAX_INLINE_AUDIO_BYTES) {
        throw new Error("녹음된 오디오 구간이 10MB를 넘었습니다. 더 짧은 오디오 구간으로 다시 시도해 주세요.");
      }

      return {
        audioBlob,
        startTime: segmentStartTime,
        endTime: segmentEndTime
      };
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      videoElement.pause();
      try {
        videoElement.currentTime = originalCurrentTime;
      } catch (error) {
        console.warn("영상 재생 위치 복원 실패:", error);
      }
      audioGraph.cleanup();
      if (shouldResumePlayback && !videoElement.ended) {
        try {
          await videoElement.play();
        } catch (error) {
          console.warn("변환 후 영상 재생 복원 실패:", error);
        }
      }
    }
  };
}

export async function extractMp3Segments(videoFile, {
  segmentSeconds = SUBTITLE_AUDIO_SEGMENT_SECONDS,
  onProgress = () => {}
} = {}) {
  const suffix = crypto.randomUUID();
  const inputPath = `source-${suffix}.video`;
  const segmentPrefix = `audio-${suffix}-`;
  const segmentListPath = `audio-${suffix}.csv`;
  const outputPattern = `${segmentPrefix}%03d.mp3`;
  const segmentPaths = [];
  ffmpegProgressHandler = onProgress;
  let ffmpeg;

  try {
    onProgress("영상 파일을 로컬에서 읽는 중...", null);
    const [loadedFfmpeg, videoBytes] = await Promise.all([
      getFfmpeg(),
      readVideoBytes(videoFile)
    ]);
    ffmpeg = loadedFfmpeg;
    await ffmpeg.writeFile(inputPath, videoBytes);
    onProgress("영상에서 오디오 구간을 추출하는 중...", null);
    ffmpegProgressStartedAt = performance.now();
    const exitCode = await ffmpeg.exec([
      "-i", inputPath,
      "-map", "0:a:0",
      "-vn",
      "-ac", "1",
      "-ar", "16000",
      "-b:a", "64k",
      "-f", "segment",
      "-segment_time", String(segmentSeconds),
      "-reset_timestamps", "1",
      "-segment_list", segmentListPath,
      "-segment_list_type", "csv",
      "-segment_format", "mp3",
      outputPattern
    ]);
    if (exitCode !== 0) throw new Error("이 영상에서 음성을 추출하지 못했습니다. 영상에 오디오가 있는지 확인해 주세요.");

    const listBytes = await ffmpeg.readFile(segmentListPath);
    const rows = new TextDecoder().decode(listBytes).trim().split(/\r?\n/).filter(Boolean);
    const segments = [];
    for (const row of rows) {
      const [path, startText, endText] = row.split(",");
      const startTime = Number(startText);
      const endTime = Number(endText);
      if (!path || !Number.isFinite(startTime) || !Number.isFinite(endTime)) {
        throw new Error("FFmpeg 오디오 구간 목록을 읽지 못했습니다.");
      }
      if (!path.startsWith(segmentPrefix)) {
        throw new Error("FFmpeg가 예상하지 못한 오디오 파일을 생성했습니다.");
      }
      segmentPaths.push(path);
      const audioBytes = await ffmpeg.readFile(path);
      if (!audioBytes.length) throw new Error("추출된 MP3 구간이 비어 있습니다.");
      const audioBlob = new Blob([audioBytes], { type: "audio/mpeg" });
      if (audioBlob.size > MAX_INLINE_AUDIO_BYTES) {
        throw new Error("추출된 오디오 구간이 Gemini의 10MB 전송 한도를 넘었습니다.");
      }
      segments.push({ audioBlob, startTime, endTime });
      onProgress(`로컬 오디오 ${segments.length}개 구간 준비 완료`, null);
    }
    if (!segments.length) throw new Error("영상에서 처리할 오디오를 추출하지 못했습니다.");
    return segments;
  } finally {
    ffmpegProgressHandler = null;
    ffmpegProgressStartedAt = null;
    if (ffmpeg) {
      try {
        const files = await ffmpeg.listDir("/");
        for (const file of files) {
          if (!file.isDir && file.name.startsWith(segmentPrefix)) {
            segmentPaths.push(file.name);
          }
        }
      } catch (error) {
        console.warn("FFmpeg 임시 오디오 목록 확인 실패:", error);
      }
      for (const path of new Set([inputPath, segmentListPath, ...segmentPaths])) {
        try {
          await ffmpeg.deleteFile(path);
        } catch (error) {
          console.warn(`FFmpeg 임시 파일 정리 실패 (${path}):`, error);
        }
      }
    }
  }
}

async function readVideoBytes(videoFile) {
  try {
    if (!videoFile || typeof videoFile.arrayBuffer !== "function") {
      throw new Error("영상 파일 참조를 확인할 수 없습니다.");
    }
    return new Uint8Array(await videoFile.arrayBuffer());
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`영상 파일을 읽지 못했습니다. 파일을 다시 선택하고, OneDrive 등 클라우드 파일이면 기기에 내려받아 주세요. (${detail})`);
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

async function transcribeWithGemini(audioBlob, apiKey, requestedLanguageCode, targetLanguageCode, onProgress, onLanguageDetected, onUsage) {
  if (audioBlob.size > MAX_INLINE_AUDIO_BYTES) {
    throw new Error("Gemini 인라인 전송은 오디오 10MB 이하만 지원합니다. 더 짧은 오디오 구간으로 나눠 다시 시도해 주세요.");
  }

  const requestedLanguage = requestedLanguageCode === "auto"
    ? null
    : getLanguageByCode(requestedLanguageCode);
  if (requestedLanguageCode !== "auto" && !requestedLanguage) {
    throw new Error("원본 언어를 다시 선택해 주세요.");
  }
  const targetLanguage = targetLanguageCode ? getLanguageByCode(targetLanguageCode) : null;
  if (targetLanguageCode && !targetLanguage) {
    throw new Error("변환 언어를 다시 선택해 주세요.");
  }

  const languageInstruction = requestedLanguage
    ? `Transcribe the speech in ${requestedLanguage.name}. Use languageCode "${requestedLanguage.code}".`
    : "Detect the primary spoken language and use its supported ISO language code in languageCode.";
  const subtitleInstruction = targetLanguage
    ? `Create subtitles in ${targetLanguage.name}. Translate the dialogue into this language; if the speech is already in this language, transcribe it directly. Do not summarize.`
    : "Transcribe the speech verbatim in its original language. Do not translate or summarize.";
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
              subtitleInstruction,
              "Return a JSON object with exactly two string properties: languageCode and srtText.",
              "srtText must be valid SRT with sequential cue numbers and HH:MM:SS,mmm timestamps."
            ].join(" ")
          },
          {
            inlineData: {
              mimeType: audioBlob.type.split(";")[0] || "audio/mpeg",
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

export async function transcribeAudio(audioBlob, {
  apiKey,
  languageCode,
  targetLanguageCode,
  onProgress = () => {},
  onLanguageDetected = () => {},
  onUsage = () => {}
}) {
  if (!apiKey) throw new Error("Gemini API 키를 입력해 주세요.");
  return transcribeWithGemini(audioBlob, apiKey, languageCode, targetLanguageCode, onProgress, onLanguageDetected, onUsage);
}
