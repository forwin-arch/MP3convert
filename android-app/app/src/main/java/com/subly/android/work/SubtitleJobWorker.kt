package com.subly.android.work

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.ServiceInfo
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.work.CoroutineWorker
import androidx.work.ForegroundInfo
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.functions.FirebaseFunctionsException
import com.subly.android.FirebaseFunctionClient
import com.subly.android.GeminiApiException
import com.subly.android.GeminiDirectClient
import com.subly.android.LocalGeminiKeyStore
import com.subly.android.data.SublyDatabase
import com.subly.android.data.SubtitleJob
import com.subly.android.data.SubtitleSegment
import com.subly.android.media.AudioSegmentExtractor
import com.subly.android.media.SrtMerger
import java.io.File
import java.io.IOException
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.withContext
import org.json.JSONObject

class SubtitleJobWorker(
    appContext: Context,
    workerParameters: WorkerParameters
) : CoroutineWorker(appContext, workerParameters) {
    private val dao = SublyDatabase.getInstance(applicationContext).subtitleJobDao()

    override suspend fun doWork(): Result {
        val jobId = inputData.getString(KEY_JOB_ID) ?: return Result.failure()
        var job = dao.getJob(jobId) ?: return Result.failure()
        val user = runCatching { FirebaseAuth.getInstance().currentUser }.getOrNull()
        val guestTest = job.isGuestTest
        if (!guestTest && (user == null || job.firebaseUid != user.uid)) return Result.retry()
        if (guestTest && !job.isLocalGeminiTest) return Result.failure()
        if (job.status == STATUS_COMPLETED) return Result.success()

        try {
            job = job.copy(status = STATUS_PROCESSING, lastError = null, updatedAtMillis = System.currentTimeMillis())
            dao.saveJob(job)
            publishProgress(job, SubtitleJobProgressPresentation.STAGE_PREPARING)
            val uri = Uri.parse(job.videoUri)
            val streamInfo = withContext(Dispatchers.IO) {
                AudioSegmentExtractor.inspect(applicationContext, uri)
            }
            if (streamInfo.durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
                throw IllegalArgumentException("영상 오디오 길이는 최대 4시간까지 지원합니다.")
            }
            if (streamInfo.segmentCount != job.expectedSegmentCount
                || streamInfo.segmentDurationSeconds != job.segmentDurationSeconds) {
                throw IllegalStateException("저장된 작업 구간 정보가 현재 영상과 일치하지 않습니다.")
            }

            if (!guestTest) {
                FirebaseFunctionClient.call("startSubtitleJob", mapOf(
                    "jobId" to job.jobId,
                    "speechProvider" to job.speechProvider,
                    "translationProvider" to job.translationProvider,
                    "sourceLanguage" to job.sourceLanguage,
                    "targetLanguage" to job.targetLanguage,
                    "expectedSegmentCount" to job.expectedSegmentCount
                ))
            }

            var sourceLanguageHint = job.sourceLanguage
            dao.getSegments(jobId).lastOrNull()?.sourceLanguage?.let { sourceLanguageHint = it }
            val outputFile = File(job.srtPath)
            val guestApiKey = if (guestTest) {
                LocalGeminiKeyStore.read(applicationContext)
                    ?: throw IllegalStateException("기기에 저장된 Gemini API 키가 없습니다. 앱에서 키를 다시 설정해 주세요.")
            } else {
                null
            }

            publishProgress(job, SubtitleJobProgressPresentation.STAGE_EXTRACTING)
            AudioSegmentExtractor.extractFrom(
                applicationContext,
                uri,
                File(applicationContext.cacheDir, "audio-segments/$jobId"),
                streamInfo,
                job.nextSegmentIndex
            ).collect { segment ->
                if (isStopped) throw CancellationException("Worker was stopped.")
                require(segment.index == job.nextSegmentIndex) { "Audio segment checkpoint is out of order." }
                val audioBytes = withContext(Dispatchers.IO) { segment.file.readBytes() }
                require(audioBytes.size.toLong() <= AudioSegmentExtractor.MAX_FUNCTION_AUDIO_BYTES) {
                    "Audio segment exceeds the Firebase request size limit."
                }
                publishProgress(
                    job,
                    SubtitleJobProgressPresentation.STAGE_TRANSCRIBING,
                    segment.index + 1
                )

                val sourceSrt: String
                val detectedLanguage: String
                val speechUsageJson: String?
                if (guestTest) {
                    val transcription = withContext(Dispatchers.IO) {
                        GeminiDirectClient.transcribe(
                            guestApiKey ?: error("Gemini API 키가 없습니다."),
                            audioBytes,
                            segment.mimeType,
                            sourceLanguageHint
                        )
                    }
                    sourceSrt = transcription.srtText
                    detectedLanguage = transcription.languageCode
                    speechUsageJson = null
                } else {
                    val transcription = FirebaseFunctionClient.call("transcribeAudioSegment", mapOf(
                        "jobId" to job.jobId,
                        "segmentIndex" to segment.index,
                        "languageCode" to sourceLanguageHint,
                        "mimeType" to segment.mimeType,
                        "audioBase64" to android.util.Base64.encodeToString(audioBytes, android.util.Base64.NO_WRAP)
                    ))
                    sourceSrt = transcription["srtText"] as? String
                        ?: throw IllegalStateException("Speech provider returned no SRT.")
                    detectedLanguage = transcription["languageCode"] as? String
                        ?: throw IllegalStateException("Speech provider returned no source language.")
                    speechUsageJson = (transcription["usage"] as? Map<*, *>)?.let { JSONObject(it).toString() }
                }
                sourceLanguageHint = detectedLanguage
                val translatedSrt: String
                val translationUsageJson: String?
                if (detectedLanguage != job.targetLanguage) {
                    publishProgress(
                        job,
                        SubtitleJobProgressPresentation.STAGE_TRANSLATING,
                        segment.index + 1
                    )
                }
                if (guestTest) {
                    translatedSrt = if (detectedLanguage == job.targetLanguage) {
                        sourceSrt
                    } else {
                        withContext(Dispatchers.IO) {
                            GeminiDirectClient.translate(
                                guestApiKey ?: error("Gemini API 키가 없습니다."),
                                sourceSrt,
                                detectedLanguage,
                                job.targetLanguage
                            )
                        }
                    }
                    translationUsageJson = null
                } else {
                    val translation = FirebaseFunctionClient.call("translateSubtitleSrt", mapOf(
                        "jobId" to job.jobId,
                        "segmentIndex" to segment.index,
                        "provider" to job.translationProvider
                    ))
                    translatedSrt = translation["srtText"] as? String
                        ?: throw IllegalStateException("Translation provider returned no SRT.")
                    translationUsageJson = (translation["usage"] as? Map<*, *>)?.let { JSONObject(it).toString() }
                }
                publishProgress(
                    job,
                    SubtitleJobProgressPresentation.STAGE_SAVING,
                    segment.index + 1
                )
                val record = SubtitleSegment(
                    jobId = job.jobId,
                    segmentIndex = segment.index,
                    startSeconds = segment.startSeconds,
                    endSeconds = segment.endSeconds,
                    sourceLanguage = detectedLanguage,
                    sourceSrt = sourceSrt,
                    translatedSrt = translatedSrt,
                    speechUsageJson = speechUsageJson,
                    translationUsageJson = translationUsageJson,
                    completedAtMillis = System.currentTimeMillis()
                )
                dao.saveSegment(record)
                val mergedSrt = SrtMerger.merge(dao.getSegments(jobId))
                writeSrtCheckpoint(outputFile, mergedSrt)
                job = job.copy(
                    status = STATUS_PROCESSING,
                    nextSegmentIndex = segment.index + 1,
                    previewReady = true,
                    updatedAtMillis = System.currentTimeMillis()
                )
                dao.saveJob(job)
                publishProgress(
                    job,
                    SubtitleJobProgressPresentation.STAGE_SEGMENT_COMPLETE,
                    segment.index + 1,
                    job.nextSegmentIndex
                )
                withContext(Dispatchers.IO) { segment.file.delete() }
            }

            job = dao.getJob(jobId) ?: job
            if (job.nextSegmentIndex != job.expectedSegmentCount) return Result.retry()
            if (guestTest) {
                job = job.copy(
                    status = STATUS_COMPLETED,
                    chargeStatus = "guest",
                    quoteId = null,
                    quoteCoins = null,
                    quoteExpiresAtMillis = null,
                    updatedAtMillis = System.currentTimeMillis()
                )
            } else {
                val completed = FirebaseFunctionClient.call("completeSubtitleJob", mapOf("jobId" to jobId))
                val processedSeconds = (completed["processedAudioSeconds"] as? Number)?.toDouble()
                val quote = FirebaseFunctionClient.call("createJobChargeQuote", mapOf("jobId" to jobId))
                val quoteExpiry = (quote["expiresAt"] as? String)?.let { Instant.parse(it).toEpochMilli() }
                job = job.copy(
                    status = STATUS_COMPLETED,
                    durationSeconds = processedSeconds ?: job.durationSeconds,
                    quoteId = quote["quoteId"] as? String,
                    quoteCoins = (quote["coinAmount"] as? Number)?.toInt(),
                    quoteExpiresAtMillis = quoteExpiry,
                    updatedAtMillis = System.currentTimeMillis()
                )
            }
            dao.saveJob(job)
            publishProgress(
                job,
                SubtitleJobProgressPresentation.STAGE_COMPLETE,
                job.expectedSegmentCount,
                job.expectedSegmentCount
            )
            cleanupAudioSegments(jobId)
            return Result.success()
        } catch (error: CancellationException) {
            cleanupAudioSegments(jobId)
            throw error
        } catch (error: Exception) {
            cleanupAudioSegments(jobId)
            val latest = dao.getJob(jobId) ?: job
            dao.saveJob(latest.copy(
                status = STATUS_PAUSED,
                lastError = error.message,
                updatedAtMillis = System.currentTimeMillis()
            ))
            val retryGemini = error is IOException && (error !is GeminiApiException
                || error.statusCode == 429 || error.statusCode >= 500)
            return if (retryGemini || error is FirebaseFunctionsException && error.code in RETRYABLE_FUNCTION_CODES) {
                Result.retry()
            } else {
                Result.failure(workDataOf(KEY_ERROR to (error.message ?: "Subtitle processing failed.")))
            }
        }
    }

    private suspend fun publishProgress(
        job: SubtitleJob,
        stage: String,
        segmentNumber: Int = (job.nextSegmentIndex + 1).coerceAtMost(job.expectedSegmentCount),
        completedSegments: Int = job.nextSegmentIndex
    ) {
        val progress = SubtitleJobProgressPresentation.percent(completedSegments, job.expectedSegmentCount)
        val message = if (stage == SubtitleJobProgressPresentation.STAGE_COMPLETE) {
            "전체 자막 처리가 완료되었습니다. 코인 확인 후 SRT를 내보내세요."
        } else {
            "${SubtitleJobProgressPresentation.stageLabel(stage)} · 구간 ${segmentNumber.coerceAtLeast(1)}/${job.expectedSegmentCount}"
        }
        setProgress(workDataOf(
            KEY_PROGRESS to progress,
            KEY_JOB_ID to job.jobId,
            KEY_STAGE to stage,
            KEY_SEGMENT to segmentNumber,
            KEY_TOTAL_SEGMENTS to job.expectedSegmentCount
        ))
        setForeground(createForegroundInfo(progress, message))
    }

    private suspend fun createForegroundInfo(progress: Int, message: String): ForegroundInfo {
        createNotificationChannel()
        val notification = NotificationCompat.Builder(applicationContext, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("Subly · 대용량 자막 작업")
            .setContentText(message)
            .setProgress(100, progress, false)
            .setOngoing(progress < 100)
            .setOnlyAlertOnce(true)
            .build()
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ForegroundInfo(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        } else {
            ForegroundInfo(NOTIFICATION_ID, notification)
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = applicationContext.getSystemService(NotificationManager::class.java)
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Subtitle processing", NotificationManager.IMPORTANCE_LOW)
        )
    }

    private suspend fun writeSrtCheckpoint(file: File, content: String) = withContext(Dispatchers.IO) {
        file.parentFile?.mkdirs()
        val temporary = File(file.parentFile, "${file.name}.tmp")
        temporary.writeText(content)
        if (file.exists() && !file.delete()) throw IOException("Could not replace the subtitle checkpoint.")
        if (!temporary.renameTo(file)) throw IOException("Could not save the subtitle checkpoint.")
    }

    private suspend fun cleanupAudioSegments(jobId: String) = withContext(Dispatchers.IO) {
        File(applicationContext.cacheDir, "audio-segments/$jobId").deleteRecursively()
    }

    companion object {
        const val KEY_JOB_ID = "jobId"
        const val KEY_PROGRESS = "progress"
        const val KEY_STAGE = "stage"
        const val KEY_SEGMENT = "segment"
        const val KEY_TOTAL_SEGMENTS = "totalSegments"
        const val KEY_ERROR = "error"
        const val STATUS_PROCESSING = "processing"
        const val STATUS_COMPLETED = "completed"
        const val STATUS_PAUSED = "paused"
        private const val CHANNEL_ID = "subly-long-media"
        private const val NOTIFICATION_ID = 4512
        private const val MAX_VIDEO_DURATION_SECONDS = 4 * 60 * 60
        private val RETRYABLE_FUNCTION_CODES = setOf(
            FirebaseFunctionsException.Code.UNAVAILABLE,
            FirebaseFunctionsException.Code.DEADLINE_EXCEEDED,
            FirebaseFunctionsException.Code.ABORTED,
            FirebaseFunctionsException.Code.RESOURCE_EXHAUSTED
        )
    }
}