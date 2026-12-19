function normalizeSrt(text) {
  return String(text || "")
    .replace(/^\uFEFF/, "")
    .replace(/^```(?:srt)?\s*/i, "")
    .replace(/\s*```$/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
}

function parseTimestamp(value) {
  const match = value.match(/^(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})\s+-->\s+(\d{2,}):(\d{2}):(\d{2})[,.](\d{3})$/);
  if (!match) return null;
  const [, startHours, startMinutes, startSeconds, startMilliseconds, endHours, endMinutes, endSeconds, endMilliseconds] = match;
  if ([startMinutes, startSeconds, endMinutes, endSeconds].some((part) => Number(part) > 59)) return null;
  const start = (((Number(startHours) * 60 + Number(startMinutes)) * 60 + Number(startSeconds)) * 1000) + Number(startMilliseconds);
  const end = (((Number(endHours) * 60 + Number(endMinutes)) * 60 + Number(endSeconds)) * 1000) + Number(endMilliseconds);
  if (end <= start) return null;
  return { start, end };
}

function parseSrt(text) {
  const normalized = normalizeSrt(text);
  if (!normalized) throw new Error("SRT가 비어 있습니다.");
  const blocks = normalized.split(/\n\s*\n/).filter(Boolean);
  return blocks.map((block, index) => {
    const lines = block.split("\n");
    const number = lines[0].trim();
    const timestamp = lines[1] && lines[1].trim();
    const timing = parseTimestamp(timestamp || "");
    const dialogue = lines.slice(2).join("\n").trim();
    if (number !== String(index + 1) || !timing || !dialogue) {
      throw new Error("SRT cue 번호, 타임코드 또는 대사가 올바르지 않습니다.");
    }
    return { number, timestamp, start: timing.start, end: timing.end, text: dialogue };
  });
}

function validateTranslatedSrt(sourceSrt, translatedSrt) {
  const sourceCues = parseSrt(sourceSrt);
  const translatedText = normalizeSrt(translatedSrt);
  const translatedCues = parseSrt(translatedText);
  if (sourceCues.length !== translatedCues.length
      || sourceCues.some((cue, index) => cue.number !== translatedCues[index].number
        || cue.timestamp !== translatedCues[index].timestamp)) {
    throw new Error("Translation changed SRT cue numbers or timestamps.");
  }
  return translatedText;
}

function formatSrtTime(milliseconds) {
  const safeMilliseconds = Math.max(0, Math.round(milliseconds));
  const hours = Math.floor(safeMilliseconds / 3_600_000);
  const minutes = Math.floor((safeMilliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((safeMilliseconds % 60_000) / 1000);
  const fraction = safeMilliseconds % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(fraction).padStart(3, "0")}`;
}

function buildSrtFromSegments(segments) {
  const cues = segments
    .filter((segment) => typeof segment.text === "string" && segment.text.trim())
    .map((segment, index) => {
      const start = Number(segment.start);
      const end = Number(segment.end);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
        throw new Error("Speech provider returned invalid subtitle timestamps.");
      }
      return `${index + 1}\n${formatSrtTime(start * 1000)} --> ${formatSrtTime(end * 1000)}\n${segment.text.trim()}`;
    });
  if (!cues.length) throw new Error("Speech provider returned no timestamped subtitle segments.");
  return cues.join("\n\n");
}

function parseOffset(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value * 1000;
  if (typeof value !== "string") return null;
  const seconds = value.trim().match(/^(\d+(?:\.\d+)?)s$/i);
  return seconds ? Number(seconds[1]) * 1000 : null;
}

function appendWord(current, next, languageCode) {
  if (!current) return next;
  if (/^\s/.test(next) || /\s$/.test(current) || /^[,.;:!?，。！？、)]/.test(next)) return `${current}${next}`;
  if (/^(ja|zh|yue)$/.test(languageCode)) return `${current}${next}`;
  return `${current} ${next}`;
}

function buildSrtFromTimedWords(words, languageCode) {
  if (!Array.isArray(words) || !words.length) {
    throw new Error("Speech provider returned no word-level timestamps.");
  }
  const cues = [];
  let current = null;
  const flush = () => {
    if (!current) return;
    cues.push(`${cues.length + 1}\n${formatSrtTime(current.start)} --> ${formatSrtTime(Math.max(current.start + 1, current.end))}\n${current.text.trim()}`);
    current = null;
  };

  for (const word of words) {
    const text = typeof word.text === "string" ? word.text : "";
    const start = parseOffset(word.start_offset);
    const end = parseOffset(word.end_offset);
    if (!text.trim() || start === null || end === null || end <= start) {
      throw new Error("Speech provider returned an invalid word timestamp.");
    }
    const wordLanguage = String(word.language_code || languageCode || "").toLowerCase().split("-")[0];
    const sentenceEnded = current && /[.!?。！？][\"'”’)}\]]*$/.test(current.text);
    const shouldBreak = current && (start - current.end > 700
      || current.text.length + text.length > 42
      || start - current.start > 6000
      || sentenceEnded);
    if (shouldBreak) flush();
    if (!current) {
      current = { start, end, text };
    } else {
      current.text = appendWord(current.text, text, wordLanguage);
      current.end = Math.max(current.end, end);
    }
  }
  flush();
  if (!cues.length) throw new Error("Speech provider returned no timestamped subtitle cues.");
  return cues.join("\n\n");
}

module.exports = {
  normalizeSrt,
  parseSrt,
  validateTranslatedSrt,
  buildSrtFromSegments,
  buildSrtFromTimedWords
};