package com.subly.android.media

import com.subly.android.data.SubtitleSegment

object SrtMerger {
    private val timestampPattern = Regex("^(\\d{2,}):(\\d{2}):(\\d{2})[,.](\\d{3}) --> (\\d{2,}):(\\d{2}):(\\d{2})[,.](\\d{3})$")

    fun merge(segments: List<SubtitleSegment>): String {
        var cueNumber = 1
        return segments.sortedBy { it.segmentIndex }.flatMap { segment ->
            parse(segment.translatedSrt).map { cue ->
                val offsetMillis = (segment.startSeconds * 1000).toLong()
                val startMillis = toMillis(cue.timestamp, true) + offsetMillis
                val endMillis = toMillis(cue.timestamp, false) + offsetMillis
                "${cueNumber++}\n${formatTimestamp(startMillis)} --> ${formatTimestamp(endMillis)}\n${cue.text}"
            }
        }.joinToString("\n\n")
    }

    private data class Cue(val timestamp: String, val text: String)

    data class TimedCue(val startMillis: Long, val endMillis: Long, val text: String)

    fun parseTimedCues(srt: String): List<TimedCue> = parse(srt).map { cue ->
        TimedCue(
            startMillis = toMillis(cue.timestamp, true),
            endMillis = toMillis(cue.timestamp, false),
            text = cue.text
        )
    }

    fun captionAt(cues: List<TimedCue>, positionMillis: Long): String? {
        var low = 0
        var high = cues.lastIndex
        while (low <= high) {
            val middle = (low + high) ushr 1
            val cue = cues[middle]
            when {
                positionMillis < cue.startMillis -> high = middle - 1
                positionMillis > cue.endMillis -> low = middle + 1
                else -> return cue.text
            }
        }
        return null
    }

    fun captionAt(srt: String, positionMillis: Long): String? = captionAt(parseTimedCues(srt), positionMillis)

    fun validateSrt(srt: String) {
        require(parse(srt).isNotEmpty()) { "SRT 자막이 비어 있습니다." }
    }

    fun preserveCueStructure(sourceSrt: String, translatedSrt: String): String {
        val sourceCues = parse(sourceSrt)
        val translatedCues = parse(translatedSrt)
        require(sourceCues.isNotEmpty()) { "원본 SRT 자막이 비어 있습니다." }
        require(sourceCues.size == translatedCues.size) { "번역 결과의 자막 구간 수가 원본과 다릅니다." }
        require(sourceCues.zip(translatedCues).all { (source, translated) ->
            source.timestamp == translated.timestamp
        }) { "번역 결과가 원본 타임코드를 변경했습니다." }

        return sourceCues.zip(translatedCues).mapIndexed { index, (source, translated) ->
            "${index + 1}\n${source.timestamp.replace('.', ',')}\n${translated.text}"
        }.joinToString("\n\n")
    }

    private fun parse(srt: String): List<Cue> {
        if (srt.isBlank()) return emptyList()
        return srt.trim().split(Regex("\\r?\\n\\s*\\r?\\n")).map { block ->
            val lines = block.split(Regex("\\r?\\n"))
            require(lines.size >= 3 && lines[0].trim().toIntOrNull() != null) { "SRT cue is invalid." }
            val timestamp = lines[1].trim().replace(',', '.')
            require(timestampPattern.matches(timestamp)) { "SRT timestamp is invalid." }
            Cue(timestamp, lines.drop(2).joinToString("\n").trim())
        }.filter { it.text.isNotBlank() }
    }

    private fun toMillis(timestamp: String, isStart: Boolean): Long {
        val match = timestampPattern.matchEntire(timestamp) ?: error("SRT timestamp is invalid.")
        val offset = if (isStart) 1 else 5
        val hours = match.groupValues[offset].toLong()
        val minutes = match.groupValues[offset + 1].toLong()
        val seconds = match.groupValues[offset + 2].toLong()
        val millis = match.groupValues[offset + 3].toLong()
        return (((hours * 60 + minutes) * 60 + seconds) * 1000) + millis
    }

    private fun formatTimestamp(milliseconds: Long): String {
        val safe = milliseconds.coerceAtLeast(0)
        val hours = safe / 3_600_000
        val minutes = (safe % 3_600_000) / 60_000
        val seconds = (safe % 60_000) / 1000
        val fraction = safe % 1000
        return "%02d:%02d:%02d,%03d".format(hours, minutes, seconds, fraction)
    }
}