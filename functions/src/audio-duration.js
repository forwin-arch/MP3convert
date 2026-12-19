const MAX_SEGMENT_DURATION_SECONDS = 240;

async function getAudioDurationSeconds(audioBuffer, mimeType) {
  if (!Buffer.isBuffer(audioBuffer) || !audioBuffer.length || typeof mimeType !== "string") {
    throw new Error("Audio data is invalid.");
  }
  let metadata;
  try {
    const { parseBuffer } = await import("music-metadata");
    metadata = await parseBuffer(audioBuffer, {
      mimeType,
      size: audioBuffer.length
    }, {
      duration: true,
      skipCovers: true
    });
  } catch (error) {
    throw new Error("Audio duration could not be verified from the uploaded segment.");
  }
  const durationSeconds = metadata && metadata.format && metadata.format.duration;
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > MAX_SEGMENT_DURATION_SECONDS) {
    throw new Error(`Audio segment duration must be greater than 0 and no more than ${MAX_SEGMENT_DURATION_SECONDS} seconds.`);
  }
  return durationSeconds;
}

module.exports = {
  MAX_SEGMENT_DURATION_SECONDS,
  getAudioDurationSeconds
};