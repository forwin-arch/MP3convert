const videoInput = document.querySelector("#video-input");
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
const apiKeyInput = document.querySelector("#api-key");
const translateButton = document.querySelector("#translate-button");
const translationStatus = document.querySelector("#translation-status");
const characterCount = document.querySelector("#character-count");

const videos = [];
let activeVideoId = null;
let playerObjectUrl = null;
let activeTrackUrl = null;

const systemLanguageTargets = {
  ko: "한국어",
  en: "영어",
  ja: "일본어",
  zh: "중국어 간체"
};
const preferredTarget = systemLanguageTargets[navigator.language.split("-")[0].toLowerCase()];
if (preferredTarget) {
  document.querySelector("#target-language").value = preferredTarget;
}

function formatBytes(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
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
    const button = document.createElement("button");
    button.type = "button";
    button.className = `video-item${entry.id === activeVideoId ? " selected" : ""}`;

    const thumb = document.createElement("span");
    thumb.className = "video-thumb";
    thumb.setAttribute("aria-hidden", "true");
    thumb.textContent = "▶";

    const info = document.createElement("span");
    info.className = "video-info";
    const name = document.createElement("strong");
    name.textContent = entry.file.name;
    const size = document.createElement("small");
    size.textContent = formatBytes(entry.file.size);
    info.append(name, size);

    const badge = document.createElement("span");
    badge.className = `video-badge${entry.subtitles.length ? " has-subtitles" : ""}`;
    badge.textContent = entry.subtitles.length ? "자막 있음" : "자막 없음";

    button.append(thumb, info, badge);
    button.addEventListener("click", () => selectVideo(entry.id));
    videoList.append(button);
  });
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
    : "자막 없음 · 자막 파일을 추가하거나 번역 테스트를 해보세요.";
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

function parseSubtitle(file, contents) {
  if (file.name.toLowerCase().endsWith(".vtt")) {
    return contents.startsWith("WEBVTT") ? contents : `WEBVTT\n\n${contents}`;
  }
  const normalized = contents.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return `WEBVTT\n\n${normalized
    .replace(/^\s*\d+\s*$/gm, "")
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")
    .trim()}`;
}

videoInput.addEventListener("change", (event) => {
  const files = Array.from(event.target.files || []);
  files.forEach((file) => {
    if (!file.type.startsWith("video/") && !/\.(avi|mkv)$/i.test(file.name)) return;
    const entry = { id: crypto.randomUUID(), file, subtitles: [] };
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
    .forEach((file) => videos.push({ id: crypto.randomUUID(), file, subtitles: [] }));
  if (!activeVideoId && videos.length) selectVideo(videos[0].id);
  renderVideos();
});

sourceText.addEventListener("input", () => {
  characterCount.textContent = sourceText.value.length.toLocaleString("ko-KR");
});
characterCount.textContent = sourceText.value.length.toLocaleString("ko-KR");

document.querySelector("#clear-key").addEventListener("click", () => {
  apiKeyInput.value = "";
  apiKeyInput.focus();
});

translateButton.addEventListener("click", async () => {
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

  translateButton.disabled = true;
  translateButton.textContent = "번역 중…";
  translationStatus.textContent = "Google Gemini에 번역을 요청하고 있어요.";
  translatedText.value = "";

  const sourceLanguage = document.querySelector("#source-language").value;
  const targetLanguage = document.querySelector("#target-language").value;
  const instruction = [
    `Translate the following subtitle text into ${targetLanguage}.`,
    `The source language is ${sourceLanguage}.`,
    "Preserve all SRT sequence numbers and timestamps exactly. Translate only dialogue lines.",
    "Keep line breaks, speaker labels, and meaning. Return only the translated text without markdown."
  ].join(" ");

  try {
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
    if (!output) throw new Error("번역 결과가 비어 있습니다. API 응답을 확인해 주세요.");
    translatedText.value = output;
    translationStatus.textContent = "번역 완료 · 실제 Gemini 응답입니다. 결과를 검토해 주세요.";
  } catch (error) {
    translationStatus.textContent = `번역 요청 실패: ${error.message}`;
  } finally {
    translateButton.disabled = false;
    translateButton.innerHTML = '번역 테스트 <span aria-hidden="true">↗</span>';
  }
});
