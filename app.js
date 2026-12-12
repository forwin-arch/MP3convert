import {
  commonLanguageCodes,
  getLanguageByCode,
  getLanguageLabel,
  supportedLanguages
} from "./language-catalog.js";
import { extractMp3, transcribeMp3 } from "./media-engine.js";

const videoInput = document.querySelector("#video-input");
const videoFolderButton = document.querySelector("#video-folder-button");
const folderSaveStatus = document.querySelector("#folder-save-status");
const subtitleInput = document.querySelector("#subtitle-input");
const videoList = document.querySelector("#video-list");
const videoPlayer = document.querySelector("#video-player");
const playerPlaceholder = document.querySelector("#player-placeholder");
const activeVideoName = document.querySelector("#active-video-name");
const subtitleSelect = document.querySelector("#subtitle-select");
const subtitleStatus = document.querySelector("#subtitle-status");
const playerMessage = document.querySelector("#player-message");
const videoCount = document.querySelector("#video-count");
const sourceText = document.querySelector("#source-text");
const translatedText = document.querySelector("#translated-text");
const sourceLanguageSelect = document.querySelector("#source-language");
const targetLanguageSelect = document.querySelector("#target-language");
const apiKeyInput = document.querySelector("#api-key");
const translateButton = document.querySelector("#translate-button");
const translationStatus = document.querySelector("#translation-status");
const characterCount = document.querySelector("#character-count");
const transcriptionProvider = document.querySelector("#transcription-provider");
const transcriptionLanguage = document.querySelector("#transcription-language");
const subtitleTargetLanguage = document.querySelector("#subtitle-target-language");
const detectedLanguageStatus = document.querySelector("#detected-language-status");
const subtitleTranslationNote = document.querySelector("#subtitle-translation-note");
const detectedSourceLanguageNote = document.querySelector("#detected-source-language-note");
const useDetectedSourceLanguageButton = document.querySelector("#use-detected-source-language");
const subtitleApiKeyInput = document.querySelector("#subtitle-api-key");
const subtitleApiKeyRow = document.querySelector("#subtitle-api-key-row");
const srtDownload = document.querySelector("#srt-download");
const translationProvider = document.querySelector("#translation-provider");
const translationProviderNote = document.querySelector("#translation-provider-note");
const translationApiKeyRow = document.querySelector("#translation-api-key-row");

const videos = [];
let activeVideoId = null;
let playerObjectUrl = null;
let activeTrackUrl = null;
let conversionInProgress = false;
let conversionTimer = null;
let translationInProgress = false;
let lastDetectedLanguageCode = null;

function populateLanguageOptions(select, { placeholder, autoDetect = false } = {}) {
  select.replaceChildren();
  if (autoDetect) {
    const option = document.createElement("option");
    option.value = "auto";
    option.textContent = "자동 감지 · Whisper 권장";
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

  const commonLanguages = new Set(commonLanguageCodes);
  const groups = [
    {
      label: "자주 사용하는 언어",
      languages: commonLanguageCodes.map((code) => getLanguageByCode(code))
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
  if (transcriptionProvider.value === "gemini" && transcriptionLanguage.value === "auto") {
    detectedLanguageStatus.textContent = "Gemini는 자동 감지를 지원하지 않습니다. Whisper를 선택하거나 음성 언어를 직접 지정해 주세요.";
  } else if (transcriptionLanguage.value === "auto") {
    detectedLanguageStatus.textContent = "Whisper가 음성 언어를 자동 감지해 여기에 표시합니다.";
  } else {
    detectedLanguageStatus.textContent = `수동 선택: ${getLanguageLabel(transcriptionLanguage.value)}.`;
  }
  updateSubtitleTranslationSettings();
}

function updateSubtitleTranslationSettings() {
  const sourceCode = transcriptionLanguage.value;
  const targetCode = subtitleTargetLanguage.value;
  const sourceIsUnknown = sourceCode === "auto";
  const needsTranslation = sourceIsUnknown || (sourceCode && targetCode && sourceCode !== targetCode);
  subtitleApiKeyRow.hidden = transcriptionProvider.value !== "gemini" && !needsTranslation;

  if (sourceIsUnknown) {
    subtitleTranslationNote.textContent = "Whisper가 원본 언어를 자동 감지합니다. 변환 언어가 다르면 Gemini API 키로 자막을 번역합니다.";
  } else if (sourceCode === targetCode) {
    subtitleTranslationNote.textContent = `${getLanguageLabel(sourceCode)} 원어 자막을 생성합니다. 이 경우 번역 API 키는 필요하지 않습니다.`;
  } else {
    subtitleTranslationNote.textContent = `${getLanguageLabel(sourceCode)} 음성을 인식한 뒤 ${getLanguageLabel(targetCode)} 자막으로 번역합니다. 번역에는 Gemini API 키가 필요합니다.`;
  }
}

function setSubtitleConversionControlsDisabled(disabled) {
  transcriptionProvider.disabled = disabled;
  transcriptionLanguage.disabled = disabled;
  subtitleTargetLanguage.disabled = disabled;
  subtitleApiKeyInput.disabled = disabled;
}

function showDetectedLanguage(code) {
  lastDetectedLanguageCode = code;
  transcriptionLanguage.value = code;
  const languageLabel = getLanguageLabel(code);
  detectedLanguageStatus.textContent = `Whisper 자동 감지: ${languageLabel}.`;
  detectedSourceLanguageNote.textContent = `최근 영상에서 자동 감지: ${languageLabel}. 원본 언어로 사용하려면 직접 선택해 주세요.`;
  useDetectedSourceLanguageButton.disabled = false;
  updateSubtitleTranslationSettings();
}

transcriptionLanguage.addEventListener("change", () => {
  for (const entry of videos) {
    if (entry.pendingTranscription && entry.pendingTranscription.languageCode !== transcriptionLanguage.value) {
      entry.pendingTranscription = null;
    }
  }
  updateTranscriptionLanguageStatus();
});
subtitleTargetLanguage.addEventListener("change", updateSubtitleTranslationSettings);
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
    directoryHandle: null,
    fileHandle: null,
    subtitles: [],
    srtUrl: null,
    srtName: null,
    processing: false,
    pendingTranscription: null,
    progressMessage: "",
    startedAt: null,
    etaSeconds: null,
    etaUpdatedAt: null
  };
}

function isVideoFile(file) {
  return file.type.startsWith("video/") || /\.(mp4|m4v|mov|webm|avi|mkv|mpeg|mpg|wmv)$/i.test(file.name);
}

if (window.isSecureContext && typeof window.showDirectoryPicker === "function") {
  videoFolderButton.hidden = false;
} else {
  folderSaveStatus.textContent = "이 브라우저는 폴더 직접 저장을 지원하지 않습니다. 영상 파일을 선택한 뒤 생성된 SRT를 원하는 폴더에 저장해 주세요.";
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
      ? "변환 중…"
      : entry.subtitles.length ? "다시 변환" : "변환 시작";
    generate.disabled = conversionInProgress;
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

function renderDownloads(entry) {
  if (entry && entry.srtUrl) {
    srtDownload.href = entry.srtUrl;
    srtDownload.download = entry.srtName;
    srtDownload.hidden = false;
  } else {
    srtDownload.removeAttribute("href");
    srtDownload.hidden = true;
  }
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
    : "자막 없음 · 영상 행의 자막 생성으로 자막을 만들 수 있어요.";
  renderDownloads(entry);
}

function selectVideo(id) {
  const entry = videos.find((video) => video.id === id);
  if (!entry) return;

  activeVideoId = id;
  playerMessage.textContent = "";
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
  if (entry.srtUrl) URL.revokeObjectURL(entry.srtUrl);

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
    playerPlaceholder.classList.remove("hidden");
    subtitleSelect.replaceChildren(new Option("자막 없음", ""));
    subtitleSelect.disabled = true;
    subtitleInput.disabled = true;
    subtitleStatus.textContent = "자막이 없는 영상은 음성에서 원어 자막을 만들 수 있어요.";
    playerMessage.textContent = "";
    renderDownloads(null);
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
  if (!entry || !Number.isInteger(selected) || !entry.subtitles[selected]) return;

  const subtitle = entry.subtitles[selected];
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

  const provider = transcriptionProvider.value;
  const apiKey = subtitleApiKeyInput.value.trim();
  const targetLanguageCode = subtitleTargetLanguage.value;
  if (!targetLanguageCode) {
    subtitleStatus.textContent = "변환 언어를 선택해 주세요.";
    subtitleTargetLanguage.focus();
    return;
  }
  if (provider === "gemini" && transcriptionLanguage.value === "auto") {
    subtitleStatus.textContent = "Gemini는 자동 언어 감지를 지원하지 않습니다. 영상 음성 언어를 선택하거나 Whisper를 사용해 주세요.";
    transcriptionLanguage.focus();
    return;
  }
  if (transcriptionLanguage.value !== "auto"
      && transcriptionLanguage.value !== targetLanguageCode
      && !apiKey) {
    subtitleStatus.textContent = "원본 언어와 변환 언어가 다릅니다. Gemini API 키를 입력해 주세요.";
    subtitleApiKeyInput.focus();
    return;
  }
  if (transcriptionLanguage.value === "auto") {
    lastDetectedLanguageCode = null;
    useDetectedSourceLanguageButton.disabled = true;
    detectedLanguageStatus.textContent = "이번 영상의 음성 언어를 자동 감지하는 중입니다.";
    detectedSourceLanguageNote.textContent = "Whisper가 언어를 감지하면 여기에 표시됩니다.";
  }
  if (provider === "gemini" && !apiKey) {
    subtitleStatus.textContent = "Gemini API 키를 입력해 주세요.";
    subtitleApiKeyInput.focus();
    return;
  }

  conversionInProgress = true;
  entry.processing = true;
  setSubtitleConversionControlsDisabled(true);
  entry.progressMessage = "작업 준비 중...";
  entry.startedAt = Date.now();
  entry.etaSeconds = null;
  entry.etaUpdatedAt = null;
  playerMessage.textContent = "";
  window.clearInterval(conversionTimer);
  conversionTimer = window.setInterval(() => updateConversionStatus(entry), 1000);
  renderVideos();

  let audioBlob = null;
  try {
    let transcription = entry.pendingTranscription;
    if (transcription) {
      reportConversionProgress(entry, "저장된 원어 인식 결과를 불러오는 중...", null);
    } else {
      audioBlob = await extractMp3(entry.file, (message, etaSeconds) => reportConversionProgress(entry, message, etaSeconds));
      transcription = await transcribeMp3(audioBlob, {
        provider,
        apiKey,
        languageCode: transcriptionLanguage.value,
        onProgress: (message, etaSeconds) => reportConversionProgress(entry, message, etaSeconds),
        onLanguageDetected: showDetectedLanguage
      });
    }
    audioBlob = null;

    const sourceLanguageCode = transcription.languageCode;
    let srtText = transcription.srtText;
    if (sourceLanguageCode !== targetLanguageCode) {
      entry.pendingTranscription = transcription;
      if (!apiKey) {
        throw new Error(
          `${getLanguageLabel(sourceLanguageCode)} → ${getLanguageLabel(targetLanguageCode)} 번역에는 Gemini API 키가 필요합니다. 키를 입력한 뒤 다시 변환해 주세요. 원어 인식 결과는 임시 보관되어 다시 처리하지 않습니다.`
        );
      }
      reportConversionProgress(
        entry,
        `${getLanguageLabel(sourceLanguageCode)} 자막을 ${getLanguageLabel(targetLanguageCode)}로 번역 중...`,
        null
      );
      srtText = await translateSrtWithGemini(srtText, sourceLanguageCode, targetLanguageCode, apiKey);
    }
    entry.pendingTranscription = null;

    const baseName = entry.file.name.replace(/\.[^.]+$/, "");
    const subtitleName = `${baseName}.${targetLanguageCode}.srt`;
    const vttBlob = new Blob([srtToVtt(srtText)], { type: "text/vtt;charset=utf-8" });
    let savedBesideVideo = false;
    let saveError = null;
    try {
      savedBesideVideo = await saveSubtitleBesideVideo(entry, subtitleName, srtText);
    } catch (error) {
      saveError = error;
    }

    entry.subtitles.push({
      blob: vttBlob,
      language: targetLanguageCode,
      name: subtitleName
    });
    if (entry.srtUrl) URL.revokeObjectURL(entry.srtUrl);
    entry.srtName = subtitleName;
    entry.srtUrl = savedBesideVideo
      ? null
      : URL.createObjectURL(new Blob([srtText], { type: "application/x-subrip;charset=utf-8" }));
    entry.progressMessage = "자막 변환 완료";

    if (entry.id === activeVideoId) {
      updateSubtitleMenu(entry);
      subtitleSelect.value = String(entry.subtitles.length - 1);
      attachSelectedSubtitle();
      subtitleStatus.textContent = `${getLanguageLabel(targetLanguageCode)} 자막 변환이 완료됐어요.`;
      playerMessage.textContent = savedBesideVideo
        ? `${subtitleName}를 영상 폴더에 저장하고 자막을 적용했어요.`
        : saveError
          ? `자막은 생성했지만 같은 폴더 저장에 실패했습니다: ${saveError.message} SRT 다운로드를 이용해 주세요.`
          : entry.directoryHandle
            ? "같은 이름의 SRT를 덮어쓰지 않았습니다. SRT 다운로드를 이용해 주세요."
            : "자막을 적용했습니다. SRT 다운로드 후 영상 폴더에 저장해 주세요.";
    }
  } catch (error) {
    entry.progressMessage = `실패: ${error.message}`;
    if (provider === "whisper" && transcriptionLanguage.value === "auto") {
      detectedLanguageStatus.textContent = "자동 감지 작업이 실패했습니다. 아래 오류를 확인하고 다시 시도해 주세요.";
    }
    if (entry.id === activeVideoId) {
      subtitleStatus.textContent = "자막 생성에 실패했습니다.";
      playerMessage.textContent = error.message;
    }
  } finally {
    audioBlob = null;
    window.clearInterval(conversionTimer);
    conversionTimer = null;
    entry.processing = false;
    conversionInProgress = false;
    setSubtitleConversionControlsDisabled(false);
    renderVideos();
  }
}

async function saveSubtitleBesideVideo(entry, fileName, contents) {
  if (!entry.directoryHandle || !entry.fileHandle) return false;

  const permission = await entry.directoryHandle.queryPermission({ mode: "readwrite" });
  if (permission !== "granted") {
    throw new Error("폴더 쓰기 권한이 만료됐습니다. 영상 폴더를 다시 열어 주세요.");
  }

  let fileHandle;
  try {
    fileHandle = await entry.directoryHandle.getFileHandle(fileName);
  } catch (error) {
    if (error.name !== "NotFoundError") throw error;
  }

  if (fileHandle && !window.confirm(`${fileName} 파일이 이미 있습니다. 덮어쓸까요?`)) {
    return false;
  }

  fileHandle = await entry.directoryHandle.getFileHandle(fileName, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(contents);
    await writable.close();
  } catch (error) {
    try {
      await writable.abort();
    } catch (abortError) {
      console.warn("SRT 쓰기 작업을 취소하지 못했습니다:", abortError);
    }
    throw error;
  }
  return true;
}

videoFolderButton.addEventListener("click", async () => {
  try {
    const directoryHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    const permission = await directoryHandle.requestPermission({ mode: "readwrite" });
    if (permission !== "granted") {
      throw new Error("SRT를 영상 폴더에 저장하려면 쓰기 권한이 필요합니다.");
    }

    let addedCount = 0;
    for await (const [name, fileHandle] of directoryHandle.entries()) {
      if (fileHandle.kind !== "file" || !/\.(mp4|m4v|mov|webm|avi|mkv|mpeg|mpg|wmv)$/i.test(name)) continue;
      const file = await fileHandle.getFile();
      const entry = createVideoEntry(file);
      entry.directoryHandle = directoryHandle;
      entry.fileHandle = fileHandle;
      videos.push(entry);
      addedCount += 1;
      if (!activeVideoId) selectVideo(entry.id);
    }
    folderSaveStatus.textContent = addedCount
      ? `${directoryHandle.name} 폴더에서 영상 ${addedCount}개를 불러왔습니다. 생성된 SRT는 같은 폴더에 저장됩니다.`
      : `${directoryHandle.name} 폴더에 새로 불러올 동영상이 없습니다.`;
    renderVideos();
  } catch (error) {
    folderSaveStatus.textContent = error.name === "AbortError"
      ? "폴더 선택이 취소됐습니다."
      : `영상 폴더를 열지 못했습니다: ${error.message}`;
  }
});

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

transcriptionProvider.addEventListener("change", () => {
  const useGemini = transcriptionProvider.value === "gemini";
  updateTranscriptionLanguageStatus();
  conversionNote.textContent = useGemini
    ? "Gemini 음성 인식에서는 MP3가 Google로 전송됩니다. Whisper는 음성 인식을 기기에서 처리하며, 변환 언어가 다를 때만 인식된 자막 텍스트를 번역을 위해 Google로 전송합니다."
    : "첫 사용 시 FFmpeg WASM과 Whisper 모델(약 75MB)을 내려받습니다. Whisper 음성 인식은 기기 안에서 처리합니다. 변환 언어가 다르면 인식된 자막 텍스트가 Gemini 번역을 위해 Google로 전송됩니다.";
});

updateTranscriptionLanguageStatus();

translationProvider.addEventListener("change", () => {
  const isGemini = translationProvider.value === "gemini";
  translationApiKeyRow.hidden = !isGemini;
  if (!isGemini) apiKeyInput.value = "";
  translationProviderNote.textContent = isGemini
    ? "테스트 키는 저장되지 않고 Google에 직접 전송됩니다."
    : translationProvider.value
      ? "이 데모에서 실제 연결된 텍스트 번역기는 Gemini뿐입니다."
      : "AI를 선택하면 필요한 설정이 표시됩니다.";
  updateTranslationSelection();
});

function updateTranslationButton() {
  const sourceLanguage = sourceLanguageSelect.value;
  const targetLanguage = targetLanguageSelect.value;
  const languagesSelected = Boolean(sourceLanguage && targetLanguage);
  translateButton.disabled = translationInProgress
    || translationProvider.value !== "gemini"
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
  if (translationProvider.value !== "gemini") {
    translationStatus.textContent = "번역 AI를 선택해 주세요.";
  } else if (!languagesSelected) {
    translationStatus.textContent = "원본 언어와 번역 언어를 모두 선택해 주세요.";
  } else if (sourceLanguage === targetLanguage) {
    translationStatus.textContent = `${getLanguageLabel(sourceLanguage)} 원어 자막을 만들도록 선택되었습니다.`;
  } else {
    translationStatus.textContent = `${getLanguageLabel(sourceLanguage)} → ${getLanguageLabel(targetLanguage)} 번역으로 선택되었습니다.`;
  }
}

async function requestGeminiText(apiKey, instruction, text) {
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

document.querySelector("#clear-key").addEventListener("click", () => {
  apiKeyInput.value = "";
  apiKeyInput.focus();
});

translateButton.addEventListener("click", async () => {
  if (translationProvider.value !== "gemini") {
    translationStatus.textContent = "먼저 Gemini Flash-Lite를 선택해 주세요.";
    return;
  }
  const sourceLanguageCode = sourceLanguageSelect.value;
  const targetLanguageCode = targetLanguageSelect.value;
  if (!sourceLanguageCode || !targetLanguageCode) {
    translationStatus.textContent = "번역 전에 원본 언어와 번역 언어를 모두 선택해 주세요.";
    (sourceLanguageCode ? targetLanguageSelect : sourceLanguageSelect).focus();
    return;
  }
  const sourceLanguage = getLanguageByCode(sourceLanguageCode).name;
  const targetLanguage = getLanguageByCode(targetLanguageCode).name;
  const apiKey = apiKeyInput.value.trim();
  const text = sourceText.value.trim();
  if (!apiKey) {
    translationStatus.textContent = "먼저 Gemini API 키를 입력해 주세요.";
    apiKeyInput.focus();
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
