const test = require("node:test");
const assert = require("node:assert/strict");
const { getAudioDurationSeconds } = require("../src/audio-duration");

function createPcmWav(durationSeconds) {
  const sampleRate = 16000;
  const channels = 1;
  const bitsPerSample = 16;
  const dataSize = sampleRate * channels * (bitsPerSample / 8) * durationSeconds;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * (bitsPerSample / 8), 28);
  buffer.writeUInt16LE(channels * (bitsPerSample / 8), 32);
  buffer.writeUInt16LE(bitsPerSample, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

test("measures duration from uploaded audio bytes rather than a client value", async () => {
  const duration = await getAudioDurationSeconds(createPcmWav(2), "audio/wav");
  assert.ok(Math.abs(duration - 2) < 0.01);
});

test("rejects malformed or overlong audio segments", async () => {
  await assert.rejects(getAudioDurationSeconds(Buffer.from("not audio"), "audio/wav"));
  await assert.rejects(getAudioDurationSeconds(createPcmWav(241), "audio/wav"), /segment duration/i);
});