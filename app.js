import {
  commonLanguageCodes,
  getLanguageByCode,
  getLanguageLabel,
  supportedLanguages
} from "./language-catalog.js";
import {
  createVideoAudioCapture,
  transcribeAudio
} from "./media-engine.js";

const videoInput = document.querySelector("#video-input");
const subtitleInput = document.querySelector("#subtitle-input");
const downloadSubtitleButton = document.querySelector("#download-subtitle-button");
const stopSubtitleButton = document.querySelector("#stop-subtitle-button");
const videoList = document.querySelector("#video-list");
const videoPlayer = document.querySelector("#video-player");
const playerPlaceholder = document.querySelector("#player-placeholder");
const liveSubtitlePreview = document.querySelector("#live-subtitle-preview");
const activeVideoName = document.querySelector("#active-video-name");
const subtitleSelect = document.querySelector("#subtitle-select");
const subtitleStatus = document.querySelector("#subtitle-status");
const playerMessage = document.querySelector("#player-message");
const videoCount = document.querySelector("#video-count");
const sourceText = document.querySelector("#source-text");
const translatedText = document.querySelector("#translated-text");
const sourceLanguageSelect = document.querySelector("#source-language");
const targetLanguageSelect = document.querySelector("#target-language");
const translateButton = document.querySelector("#translate-button");
const translationStatus = document.querySelector("#translation-status");
const characterCount = document.querySelector("#character-count");
const transcriptionLanguage = document.querySelector("#transcription-language");
const subtitleTargetLanguage = document.querySelector("#subtitle-target-language");
const detectedLanguageStatus = document.querySelector("#detected-language-status");
const subtitleTranslationNote = document.querySelector("#subtitle-translation-note");
const detectedSourceLanguageNote = document.querySelector("#detected-source-language-note");
const useDetectedSourceLanguageButton = document.querySelector("#use-detected-source-language");
const geminiApiKeyInput = document.querySelector("#gemini-api-key");
const saveAiSettingsButton = document.querySelector("#save-ai-settings");
const removeAiSettingsButton = document.querySelector("#remove-ai-settings");
const aiSettingsStatus = document.querySelector("#ai-settings-status");
const geminiRequestCount = document.querySelector("#gemini-request-count");
const geminiInputTokens = document.querySelector("#gemini-input-tokens");
const geminiOutputTokens = document.querySelector("#gemini-output-tokens");
const geminiTotalTokens = document.querySelector("#gemini-total-tokens");
const geminiUsageStatus = document.querySelector("#gemini-usage-status");
const subtitleAiSettingsHint = document.querySelector("#subtitle-ai-settings-hint");

const AI_SETTINGS_STORAGE_KEY = "subly.ai-settings.v1";
const GEMINI_USAGE_STORAGE_KEY = "subly.gemini-usage.v1";
const LIVE_TRANSLATION_SEGMENT_SECONDS = 15;
const videos = [];
let activeVideoId = null;
let playerObjectUrl = null;
let activeTrackUrl = null;
let conversionInProgress = false;
let conversionTimer = null;
let translationInProgress = false;
let lastDetectedLanguageCode = null;
let geminiApiKey = "";
let geminiUsage = {
  requestCount: 0,
  inputTokens: 0,
  outputTokens: 0,
  totalTokens: 0
};
let settingsStorageError = "";
let usageStorageError = "";

function readStoredApiKey() {
  try {
    const stored = window.localStorage.getItem(AI_SETTINGS_STORAGE_KEY);
    if (!stored) return "";
    const settings = JSON.parse(stored);
    if (!settings || typeof settings.geminiApiKey !== "string") {
      throw new Error("저장된 키 설정 형식이 올바르지 않습니다.");
    }
    return settings.geminiApiKey.trim();
  } catch (error) {
    settingsStorageError = error.message;
    return "";
  }
}

function isHeaderSafeGeminiApiKey(apiKey) {
  return typeof apiKey === "string" && /^[\x21-\x7E]+$/.test(apiKey);
}

function readStoredGeminiUsage() {
  try {
    const stored = window.localStorage.getItem(GEMINI_USAGE_STORAGE_KEY);
    if (!stored) return geminiUsage;
    const usage = JSON.parse(stored);
    const countOrZero = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    return {
      requestCount: countOrZero(usage.requestCount),
      inputTokens: countOrZero(usage.inputTokens),
      outputTokens: countOrZero(usage.outputTokens),
      totalTokens: countOrZero(usage.totalTokens)
    };
  } catch (error) {
    usageStorageError = error.message;
    return geminiUsage;
  }
}

function formatUsageCount(value) {
  return value.toLocaleString("ko-KR");
}

function renderGeminiUsage() {
  geminiRequestCount.textContent = `${formatUsageCount(geminiUsage.requestCount)}회`;
  geminiInputTokens.textContent = formatUsageCount(geminiUsage.inputTokens);
  geminiOutputTokens.textContent = formatUsageCount(geminiUsage.outputTokens);
  geminiTotalTokens.textContent = formatUsageCount(geminiUsage.totalTokens);
  geminiUsageStatus.textContent = usageStorageError
    ? `사용량 기록을 저장하지 못했습니다: ${usageStorageError}`
    : "이 브라우저에서 API 응답으로 확인된 누적치입니다. 계정 전체 사용량이나 잔여 한도는 아닙니다.";
}

function updateAiSettingsHint() {
  const link = document.createElement("a");
  link.href = "#ai-settings";
  link.textContent = hasGeminiApiKey() ? "AI 설정 관리" : "AI 설정에서 API 키 등록";
  subtitleAiSettingsHint.replaceChildren(
    document.createTextNode(hasGeminiApiKey() ? "변환 AI: Gemini · API 키가 설정되어 있습니다. " : "변환 AI: Gemini · "),
    link
  );
  removeAiSettingsButton.disabled = !hasGeminiApiKey();
}

function recordGeminiUsage(metadata) {
  const countOrZero = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  geminiUsage = {
    requestCount: geminiUsage.requestCount + 1,
    inputTokens: geminiUsage.inputTokens + countOrZero(metadata && metadata.promptTokenCount),
    outputTokens: geminiUsage.outputTokens + countOrZero(metadata && metadata.candidatesTokenCount),
    totalTokens: geminiUsage.totalTokens + countOrZero(metadata && metadata.totalTokenCount)
  };
  try {
    window.localStorage.setItem(GEMINI_USAGE_STORAGE_KEY, JSON.stringify(geminiUsage));
    usageStorageError = "";
  } catch (error) {
    usageStorageError = error.message;
  }
  renderGeminiUsage();
}

function hasGeminiApiKey() {
  return Boolean(geminiApiKey);
}

function openAiSettings(message) {
  if (message) aiSettingsStatus.textContent = message;
  window.location.hash = "ai-settings";
  updateMainNavigation();
  document.querySelector("#ai-settings").scrollIntoView({ behavior: "smooth" });
  geminiApiKeyInput.focus();
}

function updateMainNavigation() {
  const activeHash = window.location.hash || "#workspace";
  document.querySelectorAll(".main-nav .nav-link").forEach((link) => {
    link.classList.toggle("active", link.getAttribute("href") === activeHash);
  });
}

geminiApiKey = readStoredApiKey();
geminiUsage = readStoredGeminiUsage();
aiSettingsStatus.textContent = settingsStorageError
  ? `AI 설정을 읽지 못했습니다: ${settingsStorageError}`
  : hasGeminiApiKey()
    ? "Gemini API 키가 이 브라우저에 저장되어 있습니다. 보안을 위해 입력창에는 표시하지 않습니다."
    : "Gemini API 키가 설정되지 않았습니다. 키를 등록한 뒤 변환을 시작하세요.";
updateAiSettingsHint();
renderGeminiUsage();
window.addEventListener("hashchange", updateMainNavigation);
updateMainNavigation();

saveAiSettingsButton.addEventListener("click", () => {
  const apiKey = geminiApiKeyInput.value.trim();
  if (!apiKey) {
    aiSettingsStatus.textContent = "저장할 Gemini API 키를 입력해 주세요.";
    geminiApiKeyInput.focus();
    return;
  }
  if (!isHeaderSafeGeminiApiKey(apiKey)) {
    aiSettingsStatus.textContent = "Gemini API 키에는 ASCII 문자만 포함될 수 있습니다. Google AI Studio에서 키를 다시 복사해 주세요.";
    geminiApiKeyInput.focus();
    return;
  }
  try {
    window.localStorage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify({
      provider: "gemini",
      geminiApiKey: apiKey
    }));
    geminiApiKey = apiKey;
    geminiApiKeyInput.value = "";
    settingsStorageError = "";
    aiSettingsStatus.textContent = "Gemini API 키를 이 브라우저에 저장했습니다.";
    updateAiSettingsHint();
    updateTranslationSelection();
    renderVideos();
  } catch (error) {
    aiSettingsStatus.textContent = `API 키를 저장하지 못했습니다: ${error.message}`;
  }
});

removeAiSettingsButton.addEventListener("click", () => {
  if (!hasGeminiApiKey()) return;
  if (!window.confirm("이 브라우저에 저장된 Gemini API 키를 삭제할까요?")) return;
  try {
    window.localStorage.removeItem(AI_SETTINGS_STORAGE_KEY);
    geminiApiKey = "";
    settingsStorageError = "";
    aiSettingsStatus.textContent = "저장된 Gemini API 키를 삭제했습니다.";
    updateAiSettingsHint();
    updateTranslationSelection();
    renderVideos();
  } catch (error) {
    aiSettingsStatus.textContent = `저장된 API 키를 삭제하지 못했습니다: ${error.message}`;
  }
});

function populateLanguageOptions(select, { placeholder, autoDetect = false } = {}) {
  select.replaceChildren();
  if (autoDetect) {
    const option = document.createElement("option");
    option.value = "auto";
    option.textContent = "자동 감지 · Gemini";
    option.selected = true;
    select.append(option);
  } else {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = placeholder;
    option.disabled = true;
    option.selected = true;
    select.append(option);
  }

  const orderedCommonLanguageCodes = [...new Set([getSystemLanguageCode(), ...commonLanguageCodes])];
  const commonLanguages = new Set(orderedCommonLanguageCodes);
  const groups = [
    {
      label: "자주 사용하는 언어",
      languages: orderedCommonLanguageCodes.map((code) => getLanguageByCode(code)).filter(Boolean)
    },
    {
      label: "그 외 언어 (A-Z)",
      languages: supportedLanguages
        .filter((language) => !commonLanguages.has(language.code))
        .sort((left, right) => left.name.localeCompare(right.name, "en"))
    }
  ];

  for (const group of groups) {
    const optgroup = document.createElement("optgroup");
    optgroup.label = group.label;
    for (const language of group.languages) {
      const option = document.createElement("option");
      option.value = language.code;
      option.textContent = getLanguageLabel(language.code);
      optgroup.append(option);
    }
    select.append(optgroup);
  }
}

function getSystemLanguageCode() {
  const systemLanguages = [...(navigator.languages || []), navigator.language]
    .filter(Boolean)
    .map((language) => language.replace("_", "-").split("-")[0].toLowerCase());
  return systemLanguages.find((code) => getLanguageByCode(code)) || "en";
}

populateLanguageOptions(transcriptionLanguage, { autoDetect: true });
populateLanguageOptions(sourceLanguageSelect, { placeholder: "원본 언어 선택" });
populateLanguageOptions(targetLanguageSelect, { placeholder: "번역 언어 선택" });
populateLanguageOptions(subtitleTargetLanguage, { placeholder: "변환 언어 선택" });
subtitleTargetLanguage.value = getSystemLanguageCode();

function updateTranscriptionLanguageStatus() {
  if (transcriptionLanguage.value === "auto") {
    detectedLanguageStatus.textContent = "Gemini가 원본 음성 언어를 자동 감지합니다.";
  } else {
    detectedLanguageStatus.textContent = `수동 선택: ${getLanguageLabel(transcriptionLanguage.value)}.`;
  }
  updateSubtitleTranslationSettings();
}

function updateSubtitleTranslationSettings() {
  const sourceCode = transcriptionLanguage.value;
  const targetCode = subtitleTargetLanguage.value;

  if (sourceCode === "auto") {
    subtitleTranslationNote.textContent = "Gemini가 원본 언어를 감지하고 선택한 변환 언어 자막을 15초 구간별로 생성합니다.";
  } else if (sourceCode === targetCode) {
    subtitleTranslationNote.textContent = `${getLanguageLabel(sourceCode)} 음성에서 같은 언어의 자막을 15초 구간별로 생성합니다.`;
  } else {
    subtitleTranslationNote.textContent = `${getLanguageLabel(sourceCode)} 음성을 인식해 ${getLanguageLabel(targetCode)} 자막으로 15초 구간별 번역합니다.`;
  }
}

function setSubtitleConversionControlsDisabled(disabled) {
  transcriptionLanguage.disabled = disabled;
  subtitleTargetLanguage.disabled = disabled;
}

function showDetectedLanguage(code) {
  lastDetectedLanguageCode = code;
  transcriptionLanguage.value = code;
  const languageLabel = getLanguageLabel(code);
  detectedLanguageStatus.textContent = `Gemini 자동 감지: ${languageLabel}.`;
  detectedSourceLanguageNote.textContent = `최근 영상에서 자동 감지: ${languageLabel}. 원본 언어로 사용하려면 직접 선택해 주세요.`;
  useDetectedSourceLanguageButton.disabled = false;
  updateSubtitleTranslationSettings();
}

transcriptionLanguage.addEventListener("change", () => {
  for (const entry of videos) {
    if (entry.pendingLiveTranslation
        && entry.pendingLiveTranslation.languageCode !== transcriptionLanguage.value) {
      entry.pendingLiveTranslation = null;
    }
  }
  updateTranscriptionLanguageStatus();
});
subtitleTargetLanguage.addEventListener("change", () => {
  for (const entry of videos) {
    if (entry.pendingLiveTranslation
        && entry.pendingLiveTranslation.targetLanguageCode !== subtitleTargetLanguage.value) {
      entry.pendingLiveTranslation = null;
    }
  }
  updateSubtitleTranslationSettings();
});
useDetectedSourceLanguageButton.addEventListener("click", () => {
  if (!lastDetectedLanguageCode) return;
  sourceLanguageSelect.value = lastDetectedLanguageCode;
  sourceLanguageSelect.dispatchEvent(new Event("change"));
});

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function createVideoEntry(file) {
  return {
    id: crypto.randomUUID(),
    file,
    subtitles: [],
    processing: false,
    pendingLiveTranslation: null,
    stopRequested: false,
    progressMessage: "",
    startedAt: null,
    etaSeconds: null,
    etaUpdatedAt: null
  };
}

function isVideoFile(file) {
  return file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm|avi|mkv|mpeg|mpg|wmv)$/i.test(file.name);
}

function renderVideos() {
  videoCount.textContent = `${videos.length}개`;
  videoList.replaceChildren();

  if (!videos.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "아직 영상이 없어요. 위에서 파일을 열어보세요.";
    videoList.append(empty);
    return;
  }

  videos.forEach((entry) => {
    const row = document.createElement("div");
    row.className = `video-item${entry.id === activeVideoId ? " selected" : ""}`;

    const select = document.createElement("button");
    select.type = "button";
    select.className = "video-select";
    select.setAttribute("aria-label", `${entry.file.name} 선택`);
    const thumb = document.createElement("span");
    thumb.className = "video-thumb";
    thumb.setAttribute("aria-hidden", "true");
    thumb.textContent = "▶";

    const info = document.createElement("span");
    info.className = "video-info";
    const name = document.createElement("strong");
    name.textContent = entry.file.name;
    const size = document.createElement("small");
    const aiConfigured = hasGeminiApiKey();
    size.textContent = entry.progressMessage || formatBytes(entry.file.size);
    info.append(name, size);

    const badge = document.createElement("span");
    badge.className = `video-badge${entry.subtitles.length ? " has-subtitles" : ""}`;
    badge.textContent = entry.subtitles.length ? "자막 있음" : "자막 없음";

    select.append(thumb, info, badge);
    select.addEventListener("click", () => selectVideo(entry.id));

    const actions = document.createElement("div");
    actions.className = "video-item-actions";
    const generate = document.createElement("button");
    generate.type = "button";
    generate.className = "video-action";
    generate.textContent = entry.processing
      ? "실시간 번역 중…"
      : !aiConfigured
        ? "AI 설정"
          : entry.pendingLiveTranslation
            ? "이어 번역"
            : entry.subtitles.length ? "다시 번역" : "실시간 번역 시작";
    generate.disabled = conversionInProgress;
    generate.title = !aiConfigured ? "변환을 시작하려면 Gemini API 키를 설정하세요." : "";
    generate.addEventListener("click", () => runSubtitleGeneration(entry.id));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "video-delete";
    remove.setAttribute("aria-label", `${entry.file.name} 삭제`);
    remove.title = "목록에서 삭제";
    remove.textContent = "×";
    remove.disabled = entry.processing;
    remove.addEventListener("click", () => removeVideo(entry.id));

    actions.append(generate, remove);
    row.append(select, actions);
    videoList.append(row);
  });
}

function formatDuration(seconds) {
  const totalSeconds = Math.max(0, Math.ceil(seconds));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainder = totalSeconds % 60;
  return hours
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function updateConversionStatus(entry) {
  if (entry.id !== activeVideoId || !entry.startedAt) return;

  const elapsedSeconds = (Date.now() - entry.startedAt) / 1000;
  const details = [`경과 ${formatDuration(elapsedSeconds)}`];
  if (Number.isFinite(entry.etaSeconds) && Number.isFinite(entry.etaUpdatedAt)) {
    const remainingSeconds = Math.max(0, entry.etaSeconds - (Date.now() - entry.etaUpdatedAt) / 1000);
    details.push(`예상 남은 시간 ${formatDuration(remainingSeconds)}`);
  }
  subtitleStatus.textContent = [entry.progressMessage, ...details].filter(Boolean).join(" · ");
}

function updateSubtitleMenu(entry) {
  subtitleSelect.replaceChildren();
  const noSubtitle = document.createElement("option");
  noSubtitle.value = "";
  noSubtitle.textContent = entry.subtitles.length ? "자막 끄기" : "자막 없음";
  subtitleSelect.append(noSubtitle);

  entry.subtitles.forEach((subtitle, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = subtitle.name;
    subtitleSelect.append(option);
  });

  subtitleSelect.disabled = !entry.subtitles.length;
  subtitleInput.disabled = false;
  subtitleStatus.textContent = entry.subtitles.length
    ? `${entry.subtitles.length}개 자막 · 목록에서 언어를 선택하세요.`
    : "자막 없음 · Gemini로 자막을 만들 수 있어요.";
  updateSubtitleDownloadButton(entry);
}

function updateSubtitleDownloadButton(entry) {
  const selectedIndex = Number.parseInt(subtitleSelect.value, 10);
  const selectedSubtitle = entry && Number.isInteger(selectedIndex)
    ? entry.subtitles[selectedIndex]
    : null;
  const canDownload = Boolean(selectedSubtitle && selectedSubtitle.srtBlob);
  downloadSubtitleButton.hidden = !canDownload;
  downloadSubtitleButton.disabled = !canDownload;
  downloadSubtitleButton.title = canDownload ? `SRT 다운로드: ${selectedSubtitle.name}` : "";
}

function downloadSrt(fileName, blob) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

function selectVideo(id) {
  const entry = videos.find((video) => video.id === id);
  if (!entry) return;

  activeVideoId = id;
  playerMessage.textContent = "";
  liveSubtitlePreview.hidden = true;
  liveSubtitlePreview.textContent = "";
  activeVideoName.textContent = entry.file.name;
  playerPlaceholder.classList.add("hidden");

  if (playerObjectUrl) URL.revokeObjectURL(playerObjectUrl);
  playerObjectUrl = URL.createObjectURL(entry.file);
  videoPlayer.src = playerObjectUrl;
  updateSubtitleMenu(entry);
  renderVideos();
  attachSelectedSubtitle();
}

function removeVideo(id) {
  const index = videos.findIndex((entry) => entry.id === id);
  if (index < 0 || videos[index].processing) return;

  const [entry] = videos.splice(index, 1);

  if (activeVideoId === id) {
    if (playerObjectUrl) URL.revokeObjectURL(playerObjectUrl);
    if (activeTrackUrl) URL.revokeObjectURL(activeTrackUrl);
    playerObjectUrl = null;
    activeTrackUrl = null;
    videoPlayer.pause();
    videoPlayer.removeAttribute("src");
    videoPlayer.load();
    activeVideoId = null;
    activeVideoName.textContent = "영상 선택 대기 중";
    liveSubtitlePreview.hidden = true;
    liveSubtitlePreview.textContent = "";
    playerPlaceholder.classList.remove("hidden");
    subtitleSelect.replaceChildren(new Option("자막 없음", ""));
    subtitleSelect.disabled = true;
    subtitleInput.disabled = true;
    downloadSubtitleButton.hidden = true;
    downloadSubtitleButton.disabled = true;
    subtitleStatus.textContent = "자막이 없는 영상은 음성에서 원어 자막을 만들 수 있어요.";
    playerMessage.textContent = "";
    if (videos.length) selectVideo(videos[Math.min(index, videos.length - 1)].id);
  }
  renderVideos();
}

function attachSelectedSubtitle() {
  videoPlayer.querySelectorAll("track[data-managed='true']").forEach((track) => track.remove());
  if (activeTrackUrl) {
    URL.revokeObjectURL(activeTrackUrl);
    activeTrackUrl = null;
  }

  const entry = videos.find((video) => video.id === activeVideoId);
  const selected = Number.parseInt(subtitleSelect.value, 10);
  if (!entry || !Number.isInteger(selected) || !entry.subtitles[selected]) {
    updateSubtitleDownloadButton(null);
    return;
  }

  const subtitle = entry.subtitles[selected];
  updateSubtitleDownloadButton(entry);
  activeTrackUrl = URL.createObjectURL(subtitle.blob);
  const track = document.createElement("track");
  track.dataset.managed = "true";
  track.kind = "subtitles";
  track.label = subtitle.name;
  track.srclang = subtitle.language;
  track.src = activeTrackUrl;
  track.default = true;
  track.addEventListener("load", () => {
    track.track.mode = "showing";
  }, { once: true });
  videoPlayer.append(track);
}

function srtToVtt(contents) {
  const normalized = contents.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return `WEBVTT\n\n${normalized
    .replace(/^\s*\d+\s*$/gm, "")
    .replace(/(\d{2}:\d{2}:\d{2})[,.](\d{3})/g, "$1.$2")
    .trim()}`;
}

function offsetSrtTimestamp(timestamp, offsetMilliseconds) {
  const match = /^(\d+):(\d{2}):(\d{2})[,.](\d{3})$/.exec(timestamp);
  if (!match) throw new Error("음성 구간에서 올바른 SRT 타임코드를 받지 못했습니다.");

  const milliseconds = (((Number(match[1]) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000)
    + Number(match[4])
    + offsetMilliseconds;
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((milliseconds % 60_000) / 1000);
  const remainder = milliseconds % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(remainder).padStart(3, "0")}`;
}

function mergeSrtSegments(segments) {
  let cueNumber = 1;
  return segments.map((segment) => {
    const offsetMilliseconds = Math.round(segment.startTime * 1000);
    return segment.srtText.split(/\n\s*\n/).filter(Boolean).map((block) => {
      const lines = block.split("\n");
      const timestamps = lines[1] && lines[1].match(/^(.+?)\s+-->\s+(.+)$/);
      if (!timestamps) throw new Error("음성 구간의 SRT 타임코드를 합치지 못했습니다.");
      lines[0] = String(cueNumber);
      cueNumber += 1;
      lines[1] = `${offsetSrtTimestamp(timestamps[1], offsetMilliseconds)} --> ${offsetSrtTimestamp(timestamps[2], offsetMilliseconds)}`;
      return lines.join("\n");
    }).join("\n\n");
  }).filter(Boolean).join("\n\n");
}

async function waitForVideoMetadata() {
  if (videoPlayer.error) throw new Error("영상 정보를 읽지 못했습니다.");
  if (videoPlayer.readyState >= 1) return;
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      videoPlayer.removeEventListener("loadedmetadata", onLoaded);
      videoPlayer.removeEventListener("error", onError);
    };
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error("영상 정보를 읽지 못했습니다."));
    };
    videoPlayer.addEventListener("loadedmetadata", onLoaded, { once: true });
    videoPlayer.addEventListener("error", onError, { once: true });
  });
}

function getSrtDialoguePreview(srtText) {
  return srtText.split(/\n\s*\n/)
    .map((block) => block.split("\n").slice(2).join(" ").trim())
    .filter(Boolean)
    .slice(-5)
    .join("\n");
}

async function transcribeLiveVideo(entry, apiKey, targetLanguageCode) {
  await waitForVideoMetadata();
  const pending = entry.pendingLiveTranslation
      && entry.pendingLiveTranslation.targetLanguageCode === targetLanguageCode
    ? entry.pendingLiveTranslation
    : {
      languageCode: transcriptionLanguage.value === "auto" ? null : transcriptionLanguage.value,
      targetLanguageCode,
      startAtSeconds: videoPlayer.currentTime,
      segments: [],
      subtitleIndex: -1,
      complete: false,
      srtText: ""
    };
  const lastSegment = pending.segments[pending.segments.length - 1];
  const startAtSeconds = lastSegment ? lastSegment.endTime : pending.startAtSeconds;
  if (Number.isFinite(videoPlayer.duration) && startAtSeconds >= videoPlayer.duration - 0.05) {
    throw new Error("현재 위치 뒤에 번역할 영상 구간이 없습니다. 재생 위치를 앞으로 옮겨 주세요.");
  }

  const capture = createVideoAudioCapture(videoPlayer, {
    startAtSeconds,
    segmentSeconds: LIVE_TRANSLATION_SEGMENT_SECONDS,
    restorePosition: false,
    onProgress: (message, etaSeconds) => reportConversionProgress(entry, message, etaSeconds)
  });
  entry.pendingLiveTranslation = pending;
  if (entry.id === activeVideoId) {
    liveSubtitlePreview.hidden = false;
    liveSubtitlePreview.textContent = `현재 위치 ${formatDuration(startAtSeconds)}부터 ${LIVE_TRANSLATION_SEGMENT_SECONDS}초 단위로 번역합니다.`;
  }

  try {
    while (!entry.stopRequested) {
      const segment = await capture.nextSegment();
      if (!segment) {
        pending.complete = true;
        break;
      }

      const transcription = await transcribeAudio(segment.audioBlob, {
        apiKey,
        languageCode: pending.languageCode || transcriptionLanguage.value,
        targetLanguageCode,
        onProgress: (message, etaSeconds) => reportConversionProgress(entry, message, etaSeconds),
        onLanguageDetected: (languageCode) => {
          pending.languageCode = languageCode;
          showDetectedLanguage(languageCode);
        },
        onUsage: recordGeminiUsage
      });
      pending.languageCode = transcription.languageCode;
      pending.segments.push({
        startTime: segment.startTime,
        endTime: segment.endTime,
        srtText: transcription.srtText
      });
      if (Number.isFinite(videoPlayer.duration)
          && segment.endTime >= videoPlayer.duration - 0.05) {
        pending.complete = true;
      }
      pending.srtText = mergeSrtSegments(pending.segments);

      let subtitle = pending.subtitleIndex >= 0
        ? entry.subtitles[pending.subtitleIndex]
        : null;
      if (!subtitle) {
        const baseName = entry.file.name.replace(/\.[^.]+$/, "");
        subtitle = {
          blob: null,
          srtBlob: null,
          language: targetLanguageCode,
          name: `${baseName}.${targetLanguageCode}.srt`
        };
        entry.subtitles.push(subtitle);
        pending.subtitleIndex = entry.subtitles.length - 1;
      }
      subtitle.blob = new Blob([srtToVtt(pending.srtText)], { type: "text/vtt;charset=utf-8" });
      subtitle.srtBlob = new Blob([pending.srtText], { type: "application/x-subrip;charset=utf-8" });

      if (entry.id === activeVideoId) {
        updateSubtitleMenu(entry);
        subtitleSelect.value = String(pending.subtitleIndex);
        attachSelectedSubtitle();
        liveSubtitlePreview.hidden = false;
        liveSubtitlePreview.textContent = `최근 번역 구간 ${formatDuration(segment.startTime)}–${formatDuration(segment.endTime)}\n${getSrtDialoguePreview(transcription.srtText)}`;
        subtitleStatus.textContent = `${getLanguageLabel(targetLanguageCode)} 실시간 번역 · ${pending.segments.length}개 구간`;
        playerMessage.textContent = `현재 위치 ${formatDuration(segment.startTime)}부터 번역 자막을 SRT에 누적했습니다.`;
      }
      reportConversionProgress(
        entry,
        `${pending.segments.length}개 구간 번역 완료 · ${formatDuration(segment.endTime)}까지`,
        null
      );
    }
  } finally {
    await capture.dispose();
  }

  if (!pending.segments.length) {
    if (entry.stopRequested) {
      return {
        srtText: "",
        languageCode: pending.languageCode,
        stopped: true,
        complete: false
      };
    }
    throw new Error("번역 결과가 없습니다. 재생 위치를 확인하고 다시 시도해 주세요.");
  }
  if (pending.complete) entry.pendingLiveTranslation = null;
  return {
    srtText: pending.srtText,
    languageCode: pending.languageCode,
    stopped: entry.stopRequested && !pending.complete,
    complete: pending.complete
  };
}

function parseSubtitle(file, contents) {
  if (file.name.toLowerCase().endsWith(".vtt")) {
    return contents.startsWith("WEBVTT") ? contents : `WEBVTT\n\n${contents}`;
  }
  return srtToVtt(contents);
}

function reportConversionProgress(entry, message, etaSeconds) {
  entry.progressMessage = message;
  if (etaSeconds !== undefined) {
    entry.etaSeconds = Number.isFinite(etaSeconds) ? etaSeconds : null;
    entry.etaUpdatedAt = entry.etaSeconds === null ? null : Date.now();
  }
  if (entry.id === activeVideoId) {
    updateConversionStatus(entry);
    playerMessage.textContent = "";
  }
  renderVideos();
}

async function runSubtitleGeneration(id) {
  const entry = videos.find((video) => video.id === id);
  if (!entry || conversionInProgress) return;
  if (entry.id !== activeVideoId) selectVideo(entry.id);

  const apiKey = geminiApiKey;
  const targetLanguageCode = subtitleTargetLanguage.value;
  if (!apiKey) {
    subtitleStatus.textContent = "변환 전에 Gemini AI 설정이 필요합니다.";
    playerMessage.textContent = "Gemini API 키를 저장한 뒤 다시 변환해 주세요.";
    openAiSettings("변환을 시작하려면 먼저 Gemini API 키를 등록해 주세요.");
    return;
  }
  if (!isHeaderSafeGeminiApiKey(apiKey)) {
    const message = "저장된 Gemini API 키에 한글 등 비 ASCII 문자가 포함되어 있습니다. AI 설정에서 키를 다시 입력해 주세요.";
    subtitleStatus.textContent = "Gemini API 키를 확인해 주세요.";
    playerMessage.textContent = message;
    openAiSettings(message);
    return;
  }
  if (!targetLanguageCode) {
    subtitleStatus.textContent = "변환 언어를 선택해 주세요.";
    subtitleTargetLanguage.focus();
    return;
  }
  if (transcriptionLanguage.value === "auto" && !entry.pendingLiveTranslation) {
    lastDetectedLanguageCode = null;
    useDetectedSourceLanguageButton.disabled = true;
    detectedLanguageStatus.textContent = "Gemini가 이번 영상의 원본 언어를 자동 감지하는 중입니다.";
    detectedSourceLanguageNote.textContent = "Gemini가 언어를 감지하면 여기에 표시됩니다.";
  }

  conversionInProgress = true;
  entry.processing = true;
  entry.stopRequested = false;
  setSubtitleConversionControlsDisabled(true);
  entry.progressMessage = "실시간 번역 준비 중...";
  entry.startedAt = Date.now();
  entry.etaSeconds = null;
  entry.etaUpdatedAt = null;
  stopSubtitleButton.hidden = false;
  stopSubtitleButton.disabled = false;
  stopSubtitleButton.textContent = "중지";
  playerMessage.textContent = "";
  window.clearInterval(conversionTimer);
  conversionTimer = window.setInterval(() => updateConversionStatus(entry), 1000);
  renderVideos();

  try {
    const result = await transcribeLiveVideo(entry, apiKey, targetLanguageCode);
    entry.progressMessage = result.stopped
      ? "실시간 번역 중지됨"
      : "실시간 번역 완료";
    if (entry.id === activeVideoId) {
      subtitleStatus.textContent = result.stopped
        ? result.srtText
          ? `${getLanguageLabel(targetLanguageCode)} 자막 일부를 저장하고 중지했습니다.`
          : "번역을 중지했습니다. 생성된 자막은 아직 없습니다."
        : `${getLanguageLabel(targetLanguageCode)} 실시간 번역이 완료됐어요.`;
      playerMessage.textContent = result.stopped
        ? result.srtText
          ? "현재까지 생성한 SRT는 다운로드할 수 있습니다. 다시 시작하면 마지막 완료 구간부터 이어집니다."
          : "다시 시작하면 현재 재생 위치부터 번역합니다."
        : "생성한 SRT는 다운로드 버튼으로 저장할 수 있습니다.";
    }
  } catch (error) {
    entry.progressMessage = `실패: ${error.message}`;
    if (transcriptionLanguage.value === "auto") {
      detectedLanguageStatus.textContent = "Gemini 자동 감지 또는 자막 생성에 실패했습니다. 아래 오류를 확인해 주세요.";
    }
    if (entry.id === activeVideoId) {
      subtitleStatus.textContent = entry.pendingLiveTranslation
        && entry.pendingLiveTranslation.segments.length
        ? "실시간 번역이 중단됐습니다. 완료된 구간은 SRT로 저장할 수 있습니다."
        : "실시간 번역에 실패했습니다.";
      playerMessage.textContent = entry.pendingLiveTranslation
        && entry.pendingLiveTranslation.segments.length
        ? `${error.message} 완료된 구간의 SRT는 다운로드 버튼에서 받을 수 있습니다.`
        : error.message;
    }
  } finally {
    window.clearInterval(conversionTimer);
    conversionTimer = null;
    entry.processing = false;
    entry.stopRequested = false;
    conversionInProgress = false;
    stopSubtitleButton.hidden = true;
    stopSubtitleButton.disabled = false;
    stopSubtitleButton.textContent = "중지";
    setSubtitleConversionControlsDisabled(false);
    renderVideos();
  }
}

videoInput.addEventListener("change", (event) => {
  const files = Array.from(event.target.files || []);
  files.forEach((file) => {
    if (!isVideoFile(file)) return;
    const entry = createVideoEntry(file);
    videos.push(entry);
    if (!activeVideoId) selectVideo(entry.id);
  });
  renderVideos();
  videoInput.value = "";
});

subtitleInput.addEventListener("change", async (event) => {
  const file = event.target.files && event.target.files[0];
  const entry = videos.find((video) => video.id === activeVideoId);
  if (!file || !entry) return;

  try {
    const raw = await file.text();
    const vtt = parseSubtitle(file, raw);
    const blob = new Blob([vtt], { type: "text/vtt;charset=utf-8" });
    const language = window.prompt("자막 언어 코드를 입력하세요 (예: ko, en, ja)", "ko");
    entry.subtitles.push({
      blob,
      language: /^[a-z]{2,3}(-[A-Z]{2})?$/.test(language || "") ? language : "und",
      name: file.name
    });
    updateSubtitleMenu(entry);
    subtitleSelect.value = String(entry.subtitles.length - 1);
    attachSelectedSubtitle();
    subtitleStatus.textContent = `${file.name} 자막을 추가했어요.`;
    renderVideos();
  } catch (error) {
    playerMessage.textContent = `자막 파일을 읽지 못했습니다: ${error.message}`;
  }
  subtitleInput.value = "";
});

subtitleSelect.addEventListener("change", attachSelectedSubtitle);
downloadSubtitleButton.addEventListener("click", () => {
  const entry = videos.find((video) => video.id === activeVideoId);
  const selectedIndex = Number.parseInt(subtitleSelect.value, 10);
  const subtitle = entry && Number.isInteger(selectedIndex) ? entry.subtitles[selectedIndex] : null;
  if (subtitle && subtitle.srtBlob) downloadSrt(subtitle.name, subtitle.srtBlob);
});
stopSubtitleButton.addEventListener("click", () => {
  const entry = videos.find((video) => video.id === activeVideoId);
  if (!entry || !entry.processing || entry.stopRequested) return;
  entry.stopRequested = true;
  stopSubtitleButton.disabled = true;
  stopSubtitleButton.textContent = "현재 구간 처리 중…";
  subtitleStatus.textContent = "현재 15초 구간의 번역이 끝나면 중지합니다.";
});
stopSubtitleButton.addEventListener("click", () => {
  const entry = videos.find((video) => video.id === activeVideoId);
  if (!entry || !entry.processing || entry.stopRequested) return;
  entry.stopRequested = true;
  stopSubtitleButton.disabled = true;
  stopSubtitleButton.textContent = "현재 구간 처리 중…";
  subtitleStatus.textContent = "현재 15초 구간의 번역이 끝나면 중지합니다.";
});
videoPlayer.addEventListener("error", () => {
  if (!videoPlayer.src) return;
  playerMessage.textContent = "이 브라우저에서 재생할 수 없는 코덱일 수 있어요. MP4(H.264)로 변환해 다시 시도해 주세요. 웹페이지가 기기에 코덱을 설치할 수는 없습니다.";
});
videoPlayer.addEventListener("loadeddata", () => {
  playerMessage.textContent = "";
});

const uploadZone = document.querySelector(".upload-zone");
["dragenter", "dragover"].forEach((eventName) => {
  uploadZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    uploadZone.classList.add("dragging");
  });
});
["dragleave", "drop"].forEach((eventName) => {
  uploadZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    uploadZone.classList.remove("dragging");
  });
});
uploadZone.addEventListener("drop", (event) => {
  const files = Array.from(event.dataTransfer.files || []);
  files.filter((file) => file.type.startsWith("video/") || /\.(avi|mkv)$/i.test(file.name))
    .forEach((file) => videos.push(createVideoEntry(file)));
  if (!activeVideoId && videos.length) selectVideo(videos[0].id);
  renderVideos();
});

updateTranscriptionLanguageStatus();
updateTranslationSelection();

function updateTranslationButton() {
  const sourceLanguage = sourceLanguageSelect.value;
  const targetLanguage = targetLanguageSelect.value;
  const languagesSelected = Boolean(sourceLanguage && targetLanguage);
  translateButton.disabled = translationInProgress
    || !languagesSelected;
  if (!translationInProgress) {
    translateButton.innerHTML = sourceLanguage && sourceLanguage === targetLanguage
      ? '원어 자막 만들기 <span aria-hidden="true">↗</span>'
      : '번역 테스트 <span aria-hidden="true">↗</span>';
  }
}

function updateTranslationSelection() {
  updateTranslationButton();
  if (translationInProgress) return;

  const sourceLanguage = sourceLanguageSelect.value;
  const targetLanguage = targetLanguageSelect.value;
  const languagesSelected = Boolean(sourceLanguage && targetLanguage);
  if (!hasGeminiApiKey()) {
    translationStatus.textContent = "먼저 AI 설정에서 Gemini API 키를 등록해 주세요.";
  } else if (!languagesSelected) {
    translationStatus.textContent = "원본 언어와 번역 언어를 모두 선택해 주세요.";
  } else if (sourceLanguage === targetLanguage) {
    translationStatus.textContent = `${getLanguageLabel(sourceLanguage)} 원어 자막을 만들도록 선택되었습니다.`;
  } else {
    translationStatus.textContent = `${getLanguageLabel(sourceLanguage)} → ${getLanguageLabel(targetLanguage)} 번역으로 선택되었습니다.`;
  }
}

async function requestGeminiText(apiKey, instruction, text) {
  if (!isHeaderSafeGeminiApiKey(apiKey)) {
    throw new Error("Gemini API 키는 ASCII 문자로 입력해 주세요.");
  }
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: instruction }] },
      contents: [{ role: "user", parts: [{ text }] }],
      generationConfig: { temperature: 0.2 }
    })
  });
  const payload = await response.json();
  if (!response.ok) {
    const detail = payload.error && payload.error.message ? payload.error.message : `HTTP ${response.status}`;
    throw new Error(detail);
  }

  const output = payload.candidates
    ?.flatMap((candidate) => candidate.content?.parts || [])
    .map((part) => part.text || "")
    .join("")
    .trim();
  recordGeminiUsage(payload.usageMetadata || null);
  if (!output) throw new Error("Gemini에서 번역 결과를 받지 못했습니다.");
  return output;
}

function getSrtCueSignatures(srtText) {
  const cleaned = srtText
    .replace(/^\uFEFF/, "")
    .replace(/^```(?:srt)?\s*/i, "")
    .replace(/\s*```$/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  const blocks = cleaned.split(/\n\s*\n/).filter(Boolean);
  return blocks.map((block) => {
    const lines = block.split("\n");
    const cueNumber = lines[0].trim();
    const timestamp = lines[1] && lines[1].trim();
    if (!/^\d+$/.test(cueNumber)
        || !/^\d{2}:\d{2}:\d{2}[,.]\d{3}\s+-->\s+\d{2}:\d{2}:\d{2}[,.]\d{3}$/.test(timestamp || "")
        || !lines.slice(2).join("\n").trim()) {
      throw new Error("SRT 형식이 올바르지 않습니다.");
    }
    return `${cueNumber}\n${timestamp}`;
  });
}

async function translateSrtWithGemini(srtText, sourceLanguageCode, targetLanguageCode, apiKey) {
  const sourceLanguage = getLanguageByCode(sourceLanguageCode);
  const targetLanguage = getLanguageByCode(targetLanguageCode);
  if (!sourceLanguage || !targetLanguage) throw new Error("원본 언어와 변환 언어를 확인해 주세요.");

  const sourceCues = getSrtCueSignatures(srtText);
  const instruction = [
    `Translate only the subtitle dialogue from ${sourceLanguage.name} to ${targetLanguage.name}.`,
    "Return only valid SRT without markdown.",
    "Preserve every cue number, timestamp, cue order, and line break exactly. Translate only dialogue text."
  ].join(" ");
  const translatedSrt = (await requestGeminiText(apiKey, instruction, srtText))
    .replace(/^```(?:srt)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  const translatedCues = getSrtCueSignatures(translatedSrt);
  if (sourceCues.length !== translatedCues.length
      || sourceCues.some((cue, index) => cue !== translatedCues[index])) {
    throw new Error("Gemini 번역 결과에서 자막 번호나 타임코드가 변경됐습니다. 다시 시도해 주세요.");
  }
  return translatedSrt;
}

sourceLanguageSelect.addEventListener("change", updateTranslationSelection);
targetLanguageSelect.addEventListener("change", updateTranslationSelection);

sourceText.addEventListener("input", () => {
  characterCount.textContent = sourceText.value.length.toLocaleString("ko-KR");
});
characterCount.textContent = sourceText.value.length.toLocaleString("ko-KR");

translateButton.addEventListener("click", async () => {
  const sourceLanguageCode = sourceLanguageSelect.value;
  const targetLanguageCode = targetLanguageSelect.value;
  if (!sourceLanguageCode || !targetLanguageCode) {
    translationStatus.textContent = "번역 전에 원본 언어와 번역 언어를 모두 선택해 주세요.";
    (sourceLanguageCode ? targetLanguageSelect : sourceLanguageSelect).focus();
    return;
  }
  const sourceLanguage = getLanguageByCode(sourceLanguageCode).name;
  const targetLanguage = getLanguageByCode(targetLanguageCode).name;
  const apiKey = geminiApiKey;
  const text = sourceText.value.trim();
  if (!apiKey) {
    translationStatus.textContent = "먼저 AI 설정에서 Gemini API 키를 등록해 주세요.";
    openAiSettings("번역 테스트를 시작하려면 Gemini API 키를 등록해 주세요.");
    return;
  }
  if (!text) {
    translationStatus.textContent = "번역할 문장이나 SRT를 입력해 주세요.";
    sourceText.focus();
    return;
  }

  translationInProgress = true;
  updateTranslationButton();
  const sameLanguage = sourceLanguageCode === targetLanguageCode;
  translateButton.textContent = sameLanguage ? "자막 생성 중…" : "번역 중…";
  translationStatus.textContent = sameLanguage
    ? `Google Gemini에 ${sourceLanguage} 원어 자막 생성을 요청하고 있어요.`
    : `Google Gemini에 ${sourceLanguage} → ${targetLanguage} 번역을 요청하고 있어요.`;
  translatedText.value = "";

  const instruction = [
    sameLanguage
      ? `Create subtitles in ${sourceLanguage} from the following text without translating it.`
      : `Translate the following subtitle text into ${targetLanguage}.`,
    `The source language is ${sourceLanguage}.`,
    sameLanguage
      ? "Keep dialogue in its original language and wording. Do not translate or paraphrase it."
      : "Preserve all SRT sequence numbers and timestamps exactly. Translate only dialogue lines.",
    "Preserve all SRT sequence numbers and timestamps exactly.",
    "Keep line breaks, speaker labels, and meaning. Return only the translated text without markdown."
  ].join(" ");

  try {
    const output = await requestGeminiText(apiKey, instruction, text);
    translatedText.value = output;
    translationStatus.textContent = sameLanguage
      ? "원어 자막 생성 완료 · 실제 Gemini 응답입니다. 결과를 검토해 주세요."
      : "번역 완료 · 실제 Gemini 응답입니다. 결과를 검토해 주세요.";
  } catch (error) {
    translationStatus.textContent = `번역 요청 실패: ${error.message}`;
  } finally {
    translationInProgress = false;
    updateTranslationButton();
  }
});
