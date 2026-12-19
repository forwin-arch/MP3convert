package com.subly.android.data

import androidx.room.Dao
import androidx.room.Query
import androidx.room.Upsert
import kotlinx.coroutines.flow.Flow

@Dao
interface SubtitleJobDao {
    @Query("SELECT * FROM subtitle_jobs ORDER BY updatedAtMillis DESC")
    fun observeJobs(): Flow<List<SubtitleJob>>

    @Query("SELECT * FROM subtitle_jobs WHERE jobId = :jobId LIMIT 1")
    suspend fun getJob(jobId: String): SubtitleJob?

    @Query("SELECT * FROM subtitle_jobs WHERE jobId = :jobId LIMIT 1")
    fun observeJob(jobId: String): Flow<SubtitleJob?>

    @Query("SELECT * FROM subtitle_segments WHERE jobId = :jobId ORDER BY segmentIndex")
    fun observeSegments(jobId: String): Flow<List<SubtitleSegment>>

    @Query("SELECT * FROM subtitle_segments WHERE jobId = :jobId ORDER BY segmentIndex")
    suspend fun getSegments(jobId: String): List<SubtitleSegment>

    @Upsert
    suspend fun saveJob(job: SubtitleJob)

    @Upsert
    suspend fun saveSegment(segment: SubtitleSegment)

    @Query("DELETE FROM subtitle_jobs WHERE jobId = :jobId")
    suspend fun deleteJob(jobId: String)

    @Query("DELETE FROM subtitle_segments WHERE jobId = :jobId")
    suspend fun deleteSegments(jobId: String)
}