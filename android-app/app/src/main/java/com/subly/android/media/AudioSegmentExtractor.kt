package com.subly.android.media

import android.content.Context
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import java.io.File
import java.nio.ByteBuffer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.withContext

data class AudioStreamInfo(
    val durationSeconds: Double,
    val segmentDurationSeconds: Int,
    val mimeType: String
) {
    val segmentCount: Int get() = kotlin.math.ceil(durationSeconds / segmentDurationSeconds).toInt()
}

data class AudioSegmentFile(
    val index: Int,
    val startSeconds: Double,
    val endSeconds: Double,
    val file: File,
    val mimeType: String
)

object AudioSegmentExtractor {
    const val MAX_FUNCTION_AUDIO_BYTES = 5_500_000L
    private const val TARGET_SEGMENT_SECONDS = 180
    private const val MIN_SEGMENT_SECONDS = 30
    private const val SAFE_BITRATE_BYTES = 4_000_000L

    fun inspect(context: Context, uri: Uri): AudioStreamInfo {
        val extractor = MediaExtractor()
        try {
            extractor.setDataSource(context, uri, null)
            val audioTrackIndex = findAudioTrack(extractor)
            val format = extractor.getTrackFormat(audioTrackIndex)
            val mimeType = format.getString(MediaFormat.KEY_MIME)
                ?: error("오디오 형식을 확인할 수 없습니다.")
            val durationUs = format.getLong(MediaFormat.KEY_DURATION)
            if (durationUs <= 0L) error("오디오 길이를 확인할 수 없습니다.")
            val bitrate = if (format.containsKey(MediaFormat.KEY_BIT_RATE)) {
                format.getInteger(MediaFormat.KEY_BIT_RATE).coerceAtLeast(0)
            } else {
                0
            }
            val safeSeconds = if (bitrate > 0) {
                ((SAFE_BITRATE_BYTES * 8) / bitrate).toInt().coerceIn(MIN_SEGMENT_SECONDS, TARGET_SEGMENT_SECONDS)
            } else {
                TARGET_SEGMENT_SECONDS
            }
            return AudioStreamInfo(durationUs / 1_000_000.0, safeSeconds, mimeType)
        } finally {
            extractor.release()
        }
    }

    fun extractFrom(
        context: Context,
        uri: Uri,
        outputDirectory: File,
        streamInfo: AudioStreamInfo,
        firstSegmentIndex: Int
    ): Flow<AudioSegmentFile> = channelFlow {
        withContext(Dispatchers.IO) {
            outputDirectory.mkdirs()
            val extractor = MediaExtractor()
            var muxer: MediaMuxer? = null
            var muxerTrack = -1
            var currentFile: File? = null
            var segmentStartUs: Long? = null
            var lastSampleTimeUs = -1L
            var segmentIndex = firstSegmentIndex
            val segmentLengthUs = streamInfo.segmentDurationSeconds * 1_000_000L
            val requestedStartUs = firstSegmentIndex * segmentLengthUs

            suspend fun finishSegment(endTimeUs: Long) {
                val activeMuxer = muxer ?: return
                val activeFile = currentFile ?: return
                var muxerStopped = false
                try {
                    activeMuxer.stop()
                    muxerStopped = true
                } finally {
                    activeMuxer.release()
                    muxer = null
                    muxerTrack = -1
                    if (!muxerStopped) activeFile.delete()
                }
                val startUs = segmentStartUs ?: endTimeUs
                if (activeFile.length() > MAX_FUNCTION_AUDIO_BYTES) {
                    activeFile.delete()
                    error("오디오 구간이 Functions 요청 한도보다 큽니다. 더 짧은 구간으로 다시 작업해 주세요.")
                }
                if (activeFile.length() == 0L || endTimeUs <= startUs) {
                    activeFile.delete()
                    error("오디오 구간을 만들지 못했습니다.")
                }
                this@channelFlow.send(
                    AudioSegmentFile(
                        index = segmentIndex,
                        startSeconds = startUs / 1_000_000.0,
                        endSeconds = endTimeUs / 1_000_000.0,
                        file = activeFile,
                        mimeType = "audio/mp4"
                    )
                )
                currentFile = null
                segmentStartUs = null
            }

            try {
                extractor.setDataSource(context, uri, null)
                val audioTrackIndex = findAudioTrack(extractor)
                val format = extractor.getTrackFormat(audioTrackIndex)
                val audioMimeType = format.getString(MediaFormat.KEY_MIME)
                    ?: error("오디오 형식을 확인할 수 없습니다.")
                if (audioMimeType != "audio/mp4a-latm") {
                    error("이 기기에서 ${audioMimeType} 오디오를 MP4 구간으로 변환할 수 없습니다. AAC 오디오가 포함된 영상을 사용해 주세요.")
                }
                extractor.selectTrack(audioTrackIndex)
                extractor.seekTo(requestedStartUs, MediaExtractor.SEEK_TO_PREVIOUS_SYNC)
                val maxInputSize = if (format.containsKey(MediaFormat.KEY_MAX_INPUT_SIZE)) {
                    format.getInteger(MediaFormat.KEY_MAX_INPUT_SIZE).coerceIn(64 * 1024, 2 * 1024 * 1024)
                } else {
                    512 * 1024
                }
                val sampleBuffer = ByteBuffer.allocateDirect(maxInputSize)

                while (true) {
                    val sampleTimeUs = extractor.sampleTime
                    if (sampleTimeUs < 0L) break
                    if (sampleTimeUs < requestedStartUs) {
                        if (!extractor.advance()) break
                        continue
                    }
                    if (segmentStartUs == null) {
                        segmentStartUs = sampleTimeUs
                        currentFile = File(outputDirectory, "segment_${segmentIndex.toString().padStart(4, '0')}.m4a")
                        currentFile?.delete()
                        muxer = MediaMuxer(currentFile!!.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                        muxerTrack = muxer!!.addTrack(format)
                        muxer!!.start()
                    } else if (sampleTimeUs - segmentStartUs!! >= segmentLengthUs) {
                        finishSegment(sampleTimeUs)
                        segmentIndex += 1
                        segmentStartUs = sampleTimeUs
                        currentFile = File(outputDirectory, "segment_${segmentIndex.toString().padStart(4, '0')}.m4a")
                        currentFile?.delete()
                        muxer = MediaMuxer(currentFile!!.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
                        muxerTrack = muxer!!.addTrack(format)
                        muxer!!.start()
                    }

                    sampleBuffer.clear()
                    val sampleSize = extractor.readSampleData(sampleBuffer, 0)
                    if (sampleSize < 0) break
                    sampleBuffer.position(0)
                    sampleBuffer.limit(sampleSize)
                    val relativeTimeUs = sampleTimeUs - (segmentStartUs ?: sampleTimeUs)
                    val sampleInfo = MediaExtractorSampleInfo(extractor.sampleFlags, relativeTimeUs, sampleSize).toBufferInfo()
                    muxer?.writeSampleData(muxerTrack, sampleBuffer, sampleInfo)
                    lastSampleTimeUs = sampleTimeUs
                    if (!extractor.advance()) break
                }

                if (muxer != null) {
                    val streamEndUs = format.getLong(MediaFormat.KEY_DURATION)
                    val estimatedEndUs = if (streamEndUs > lastSampleTimeUs) streamEndUs else lastSampleTimeUs + 20_000L
                    finishSegment(estimatedEndUs)
                }
            } finally {
                try {
                    muxer?.stop()
                } catch (_: Exception) {
                    currentFile?.delete()
                }
                muxer?.release()
                extractor.release()
            }
        }
    }.buffer(Channel.RENDEZVOUS)

    private fun findAudioTrack(extractor: MediaExtractor): Int {
        for (index in 0 until extractor.trackCount) {
            val mimeType = extractor.getTrackFormat(index).getString(MediaFormat.KEY_MIME)
            if (mimeType?.startsWith("audio/") == true) return index
        }
        error("영상에서 오디오 트랙을 찾지 못했습니다.")
    }

    private data class MediaExtractorSampleInfo(val flags: Int, val presentationTimeUs: Long, val size: Int) {
        fun toBufferInfo() = android.media.MediaCodec.BufferInfo().apply {
            set(0, size, presentationTimeUs, flags)
        }
    }
}