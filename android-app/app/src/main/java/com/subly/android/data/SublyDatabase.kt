package com.subly.android.data

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

@Database(entities = [SubtitleJob::class, SubtitleSegment::class], version = 1, exportSchema = false)
abstract class SublyDatabase : RoomDatabase() {
    abstract fun subtitleJobDao(): SubtitleJobDao

    companion object {
        @Volatile
        private var instance: SublyDatabase? = null

        fun getInstance(context: Context): SublyDatabase = instance ?: synchronized(this) {
            instance ?: Room.databaseBuilder(
                context.applicationContext,
                SublyDatabase::class.java,
                "subly-jobs.db"
            ).build().also { instance = it }
        }
    }
}