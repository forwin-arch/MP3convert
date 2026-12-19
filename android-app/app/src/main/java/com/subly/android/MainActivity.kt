package com.subly.android

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.common.PlaybackException
import androidx.media3.common.Tracks
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.LiveData
import androidx.lifecycle.Observer
import com.google.android.gms.auth.api.signin.GoogleSignIn
import com.google.android.gms.auth.api.signin.GoogleSignInOptions
import com.google.android.gms.common.api.ApiException
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkInfo
import androidx.work.workDataOf
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.appcheck.FirebaseAppCheck
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthException
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.functions.FirebaseFunctionsException
import com.subly.android.data.SublyDatabase
import com.subly.android.data.SubtitleJob
import com.subly.android.media.AudioSegmentExtractor
import com.subly.android.media.SrtMerger
import com.subly.android.work.SubtitleJobWorker
import com.subly.android.work.SubtitleJobProgressPresentation
import java.io.File
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    private lateinit var statusText: TextView
    private lateinit var jobProgressText: TextView
    private lateinit var jobProgressBar: ProgressBar
    private lateinit var balanceText: TextView
    private lateinit var selectedVideoText: TextView
    private lateinit var previewText: TextView
    private lateinit var quoteText: TextView
    private lateinit var videoView: PlayerView
    private lateinit var videoPreviewStatusText: TextView
    private lateinit var signInButton: Button
    private lateinit var signOutButton: Button
    private lateinit var refreshKeysButton: Button
    private lateinit var chooseVideoButton: Button
    private lateinit var startJobButton: Button
    private lateinit var confirmChargeButton: Button
    private lateinit var exportSrtButton: Button
    private lateinit var topupButton: Button
    private lateinit var localGeminiKeyInput: EditText
    private lateinit var localGeminiKeyStatusText: TextView
    private lateinit var speechCredentialSpinner: Spinner
    private lateinit var translationCredentialSpinner: Spinner
    private lateinit var accountProviderSettings: LinearLayout
    private lateinit var guestProviderHint: TextView
    private lateinit var sourceLanguageSpinner: Spinner
    private lateinit var targetLanguageSpinner: Spinner

    private val credentialManager by lazy { CredentialManager.create(this) }
    private val database by lazy { SublyDatabase.getInstance(this) }
    private val handler = Handler(Looper.getMainLooper())
    private var videoPlayer: ExoPlayer? = null
    private var firebaseAuth: FirebaseAuth? = null
    private var selectedVideoUri: Uri? = null
    private var selectedJobId: String? = null
    private var observedJobId: String? = null
    private var observedFirebaseUid: String? = null
    private var jobsObserver: Job? = null
    private var jobObserver: Job? = null
    private var segmentObserver: Job? = null
    private var observedWorkJobId: String? = null
    private var workInfoLiveData: LiveData<List<WorkInfo>>? = null
    private var workInfoObserver: Observer<List<WorkInfo>>? = null
    private var credentials: List<ProviderCredential> = emptyList()
    private var localGeminiKeyConfigured = false
    private var suppressCredentialSelection = false
    private var hasPersistableVideoPermission = false
    private var captionCues: List<SrtMerger.TimedCue> = emptyList()
    private var currentBalance: Int? = null

    private val languages = listOf(
        LanguageChoice("자동 감지", "auto"),
        LanguageChoice("한국어", "ko"),
        LanguageChoice("English", "en"),
        LanguageChoice("日本語", "ja"),
        LanguageChoice("简体中文", "zh"),
        LanguageChoice("Español", "es"),
        LanguageChoice("Français", "fr"),
        LanguageChoice("Deutsch", "de"),
        LanguageChoice("Português", "pt"),
        LanguageChoice("Italiano", "it"),
        LanguageChoice("Русский", "ru"),
        LanguageChoice("العربية", "ar"),
        LanguageChoice("हिन्दी", "hi"),
        LanguageChoice("ไทย", "th"),
        LanguageChoice("Tiếng Việt", "vi")
    )

    private val openVideo = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) onVideoSelected(uri)
    }

    private val createSrtDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("application/x-subrip")
    ) { uri ->
        if (uri != null) lifecycleScope.launch { exportSrt(uri) }
    }

    private val legacyGoogleSignIn = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        val data = result.data
        if (data == null) {
            statusText.text = "Google 로그인이 취소됐습니다. 로그인 없이 Gemini 테스트 키를 설정할 수 있습니다."
            signInButton.isEnabled = firebaseAuth != null && firebaseAuth?.currentUser == null
            return@registerForActivityResult
        }
        lifecycleScope.launch {
            try {
                val account = GoogleSignIn.getSignedInAccountFromIntent(data).getResult(ApiException::class.java)
                signInWithIdToken(account.idToken ?: error("Google ID 토큰이 없습니다. Web client ID 설정을 확인하세요."))
            } catch (error: Exception) {
                statusText.text = "Google 로그인이 실패했습니다: ${googleLoginError(error)}"
            } finally {
                signInButton.isEnabled = firebaseAuth?.currentUser == null
            }
        }
    }

    private val captionTicker = object : Runnable {
        override fun run() {
            val player = videoPlayer
            if (::videoView.isInitialized && ::previewText.isInitialized && player?.isPlaying == true) {
                previewText.text = SrtMerger.captionAt(captionCues, player.currentPosition).orEmpty()
            }
            handler.postDelayed(this, 350)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        createContent()
        initializeFirebase()
        refreshLocalGeminiKeyStatus()
        requestNotificationPermission()
        handler.post(captionTicker)
    }

    override fun onDestroy() {
        handler.removeCallbacks(captionTicker)
        videoPlayer?.release()
        videoPlayer = null
        jobObserver?.cancel()
        segmentObserver?.cancel()
        workInfoObserver?.let { workInfoLiveData?.removeObserver(it) }
        super.onDestroy()
    }

    override fun onStop() {
        videoPlayer?.pause()
        super.onStop()
    }

    private fun createContent() {
        val scrollView = ScrollView(this)
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(18), dp(20), dp(18), dp(24))
            setBackgroundColor(0xFF101522.toInt())
        }
        val title = makeText("Subly 대용량 자막 앱", 23f, 0xFFF3F5FA.toInt())
        statusText = makeText("Firebase 로그인 설정을 확인합니다.", 12f, 0xFFB5BED0.toInt())
        jobProgressText = makeText("작업 진행 정보가 여기에 표시됩니다.", 12f, 0xFFB5BED0.toInt())
        jobProgressBar = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            visibility = View.GONE
        }
        balanceText = makeText("잔액: -- 코인", 13f, 0xFFC9BFFF.toInt())
        signInButton = Button(this).apply {
            text = "Google 로그인"
            isEnabled = false
            setOnClickListener { signIn() }
        }
        signOutButton = Button(this).apply {
            text = "로그아웃"
            visibility = View.GONE
            setOnClickListener { firebaseAuth?.signOut() }
        }
        quoteText = makeText("작업 완료 후 실제 오디오 길이로 계산한 코인이 표시됩니다.", 12f, 0xFFE4DDFF.toInt())
        confirmChargeButton = Button(this).apply {
            text = "코인 차감 확정"
            isEnabled = false
            setOnClickListener { confirmCharge() }
        }
        exportSrtButton = Button(this).apply {
            text = "확정 후 SRT 저장"
            isEnabled = false
            setOnClickListener { createSrtDocument.launch("Subly-subtitles.srt") }
        }
        topupButton = Button(this).apply {
            text = "웹에서 코인 충전"
            visibility = View.GONE
            setOnClickListener {
                startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("${BuildConfig.SUBLY_WEB_URL}#coins")))
            }
        }
        refreshKeysButton = Button(this).apply {
            text = "계정 키/잔액 새로고침"
            isEnabled = false
            setOnClickListener { lifecycleScope.launch { loadAccountData() } }
        }
        localGeminiKeyStatusText = makeText("기기 전용 Gemini 테스트 키: 확인 중", 11f, 0xFFFFCF8A.toInt())
        localGeminiKeyInput = EditText(this).apply {
            hint = "Gemini API 키 입력 (로그인 없이 테스트)"
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            setSingleLine(true)
            isSaveEnabled = false
            setTextColor(0xFFF3F5FA.toInt())
            setHintTextColor(0xFF8995AA.toInt())
        }
        val saveLocalGeminiKeyButton = Button(this).apply {
            text = "기기에 Gemini 키 저장"
            setOnClickListener { saveLocalGeminiKey() }
        }
        val clearLocalGeminiKeyButton = Button(this).apply {
            text = "로컬 키 삭제"
            setOnClickListener { clearLocalGeminiKey() }
        }
        selectedVideoText = makeText("영상을 선택해 주세요.", 11f, 0xFFB5BED0.toInt())
        chooseVideoButton = Button(this).apply {
            text = "기기에서 영상 선택"
            setOnClickListener { openVideo.launch(arrayOf("video/*")) }
        }
        videoPreviewStatusText = makeText(
            "영상 미리보기 준비 중입니다. 오디오만 나오면 기기의 영상 코덱 호환 여부를 확인하세요.",
            11f,
            0xFFB5BED0.toInt()
        )
        videoView = PlayerView(this).apply {
            setBackgroundColor(0xFF070A10.toInt())
            useController = true
        }
        videoPlayer = ExoPlayer.Builder(this).build().also { player ->
            videoView.player = player
            player.addListener(object : Player.Listener {
                override fun onTracksChanged(tracks: Tracks) {
                    val videoTrack = tracks.groups.firstOrNull { it.type == C.TRACK_TYPE_VIDEO }
                    videoPreviewStatusText.text = if (videoTrack == null) {
                        VideoPlaybackDiagnostics.noVideoTrack()
                    } else {
                        VideoPlaybackDiagnostics.trackStatus(
                            videoTrack.getTrackFormat(0).sampleMimeType,
                            videoTrack.isSupported
                        )
                    }
                }

                override fun onPlaybackStateChanged(playbackState: Int) {
                    if (playbackState == Player.STATE_BUFFERING) {
                        videoPreviewStatusText.text = "영상 데이터를 불러오는 중입니다."
                    }
                }

                override fun onVideoSizeChanged(videoSize: androidx.media3.common.VideoSize) {
                    if (videoSize.width > 0 && videoSize.height > 0) {
                        videoPreviewStatusText.text = "영상 프레임 출력 중 · ${videoSize.width}×${videoSize.height}"
                    }
                }

                override fun onPlayerError(error: PlaybackException) {
                    val message = VideoPlaybackDiagnostics.playbackError(error.errorCodeName)
                    videoPreviewStatusText.text = message
                    statusText.text = message
                }
            })
        }
        val videoFrame = FrameLayout(this).apply {
            addView(videoView, FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(230)
            ))
            previewText = makeText("첫 3분 자막 미리보기는 작업이 시작되면 표시됩니다.", 14f, 0xFFFFFFFF.toInt()).apply {
                setBackgroundColor(0xB8000000.toInt())
                setPadding(dp(12), dp(8), dp(12), dp(8))
                gravity = Gravity.CENTER
            }
            addView(previewText, FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM
            ))
        }

        sourceLanguageSpinner = addSpinner(content, "원본 언어")
        sourceLanguageSpinner.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, languages).also {
            it.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        sourceLanguageSpinner.setSelection(0)
        targetLanguageSpinner = addSpinner(content, "변환 언어")
        targetLanguageSpinner.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, languages.filter { it.code != "auto" }).also {
            it.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        targetLanguageSpinner.setSelection(0)

        accountProviderSettings = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        speechCredentialSpinner = addSpinner(accountProviderSettings, "계정 음성 자막 생성 공급자 키")
        translationCredentialSpinner = addSpinner(accountProviderSettings, "계정 텍스트 번역 공급자 키")
        guestProviderHint = makeText("", 11f, 0xFFFFCF8A.toInt()).apply { visibility = View.GONE }
        val keyHelp = makeText(
            "로그인 작업은 계정 공급자 키를 사용합니다. 로그아웃 상태의 테스트 작업은 아래 Gemini 키를 음성 자막과 번역 모두에 사용합니다. 로컬 키는 이 기기에 암호화 저장되며 Gemini API 사용료는 해당 키 소유자의 Google 계정에 청구됩니다. 게스트 테스트에는 코인·충전 기능이 없습니다.",
            10f,
            0xFF8995AA.toInt()
        )
        startJobButton = Button(this).apply {
            text = "대용량 자막 작업 시작 / 재개"
            setOnClickListener { startOrResumeJob() }
        }

        content.addView(title, matchWrap())
        content.addView(statusText, marginWrap(bottom = 6))
        content.addView(jobProgressText, marginWrap(bottom = 2))
        content.addView(jobProgressBar, marginWrap(bottom = 8))
        content.addView(balanceText, marginWrap(bottom = 6))
        content.addView(signInButton, marginWrap(bottom = 6))
        content.addView(signOutButton, marginWrap(bottom = 6))
        content.addView(localGeminiKeyStatusText, marginWrap(top = 8, bottom = 2))
        content.addView(localGeminiKeyInput, marginWrap(bottom = 4))
        content.addView(saveLocalGeminiKeyButton, marginWrap(bottom = 4))
        content.addView(clearLocalGeminiKeyButton, marginWrap(bottom = 6))
        content.addView(refreshKeysButton, marginWrap(bottom = 6))
        content.addView(chooseVideoButton, marginWrap(top = 12))
        content.addView(selectedVideoText, marginWrap(bottom = 8))
        content.addView(videoFrame, marginWrap(bottom = 10))
        content.addView(videoPreviewStatusText, marginWrap(bottom = 8))
        content.addView(accountProviderSettings, marginWrap())
        content.addView(guestProviderHint, marginWrap(top = 8, bottom = 4))
        content.addView(keyHelp, marginWrap(top = 4, bottom = 8))
        content.addView(startJobButton, marginWrap(bottom = 12))
        content.addView(quoteText, marginWrap(top = 12))
        content.addView(confirmChargeButton, marginWrap(bottom = 6))
        content.addView(exportSrtButton, marginWrap(bottom = 6))
        content.addView(topupButton, marginWrap(bottom = 6))
        scrollView.addView(content)
        setContentView(scrollView)
    }

    private fun initializeFirebase() {
        val configured = BuildConfig.FIREBASE_API_KEY.isNotBlank()
            && BuildConfig.FIREBASE_APP_ID.isNotBlank()
            && BuildConfig.FIREBASE_PROJECT_ID.isNotBlank()
            && BuildConfig.FIREBASE_MESSAGING_SENDER_ID.isNotBlank()
            && BuildConfig.FIREBASE_WEB_CLIENT_ID.isNotBlank()
        if (!configured) {
            statusText.text = "Firebase 설정이 없어 계정 로그인은 사용할 수 없습니다. 로그인 없이 Gemini 테스트 키를 설정할 수 있습니다."
            updateProviderMode(isLoggedIn = false)
            observeLocalJobs(SubtitleJob.GUEST_UID)
            return
        }

        val options = FirebaseOptions.Builder()
            .setApiKey(BuildConfig.FIREBASE_API_KEY)
            .setApplicationId(BuildConfig.FIREBASE_APP_ID)
            .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
            .setGcmSenderId(BuildConfig.FIREBASE_MESSAGING_SENDER_ID)
            .build()
        val app = FirebaseApp.getApps(this).firstOrNull()
            ?: FirebaseApp.initializeApp(this, options)
            ?: run {
                statusText.text = "Firebase 앱을 초기화하지 못했습니다."
                return
            }
        if (BuildConfig.ENFORCE_APP_CHECK) {
            FirebaseAppCheck.getInstance(app).installAppCheckProviderFactory(
                PlayIntegrityAppCheckProviderFactory.getInstance()
            )
        }
        firebaseAuth = FirebaseAuth.getInstance(app)
        signInButton.isEnabled = true
        firebaseAuth?.addAuthStateListener { auth ->
            val user = auth.currentUser
            if (user == null) {
                jobsObserver?.cancel()
                jobObserver?.cancel()
                segmentObserver?.cancel()
                clearWorkProgressObservation()
                selectedJobId = null
                observedJobId = null
                observedFirebaseUid = null
                selectedVideoUri = null
                credentials = emptyList()
                captionCues = emptyList()
                currentBalance = null
                speechCredentialSpinner.adapter = credentialAdapter(emptyList())
                translationCredentialSpinner.adapter = credentialAdapter(emptyList())
                updateProviderMode(isLoggedIn = false)
                videoPlayer?.stop()
                videoPlayer?.clearMediaItems()
                selectedVideoText.text = "영상을 선택해 주세요."
                previewText.text = "첫 3분 자막 미리보기는 작업이 시작되면 표시됩니다."
                statusText.text = "로그인하면 계정 기능을 사용할 수 있습니다. 로그인 없이 Gemini 테스트 키로 작업할 수도 있습니다."
                balanceText.text = "계정 잔액: 로그인 후 표시"
                signInButton.visibility = View.VISIBLE
                signOutButton.visibility = View.GONE
                refreshKeysButton.isEnabled = false
                confirmChargeButton.isEnabled = false
                exportSrtButton.isEnabled = false
                topupButton.visibility = View.GONE
                quoteText.text = "로그인한 뒤 계정 작업의 코인 quote를 확인할 수 있습니다."
                updateStartButtonState()
                observeLocalJobs(SubtitleJob.GUEST_UID)
            } else {
                if (observedFirebaseUid != user.uid) {
                    jobsObserver?.cancel()
                    jobObserver?.cancel()
                    segmentObserver?.cancel()
                    clearWorkProgressObservation()
                    selectedJobId = null
                    observedJobId = null
                    selectedVideoUri = null
                    currentBalance = null
                    credentials = emptyList()
                    captionCues = emptyList()
                }
                observedFirebaseUid = user.uid
                updateProviderMode(isLoggedIn = true)
                statusText.text = "${user.email ?: "로그인됨"}\nFirebase UID: ${user.uid}"
                signInButton.visibility = View.GONE
                signOutButton.visibility = View.VISIBLE
                refreshKeysButton.isEnabled = true
                updateStartButtonState()
                lifecycleScope.launch { loadAccountData() }
                observeLocalJobs(user.uid)
            }
        }
    }

    private suspend fun loadAccountData() {
        val errors = mutableListOf<String>()
        currentBalance = null
        balanceText.text = "잔액: 확인 중"
        statusText.text = "계정 잔액과 공급자 키를 불러오는 중입니다."
        try {
            val result = FirebaseFunctionClient.call("getCreditBalance")
            currentBalance = (result["balance"] as? Number)?.toInt()
                ?: error("Firebase 응답에 잔액이 없습니다.")
            balanceText.text = "잔액: $currentBalance 코인"
        } catch (error: Exception) {
            balanceText.text = "잔액: 조회 실패"
            errors += FirebaseFunctionErrorPresentation.message(
                action = "계정 잔액 조회",
                functionName = "getCreditBalance",
                error = error,
                projectId = BuildConfig.FIREBASE_PROJECT_ID,
                region = FirebaseFunctionClient.FUNCTIONS_REGION
            )
        }
        try {
            loadProviderCredentials()
        } catch (error: Exception) {
            credentials = emptyList()
            populateCredentialSpinners()
            errors += FirebaseFunctionErrorPresentation.message(
                action = "공급자 키 목록 조회",
                functionName = "listProviderCredentials",
                error = error,
                projectId = BuildConfig.FIREBASE_PROJECT_ID,
                region = FirebaseFunctionClient.FUNCTIONS_REGION
            )
        }
        updateStartButtonState()
        selectedJobId?.let { database.subtitleJobDao().getJob(it)?.let(::updateJobActions) }
        if (errors.isNotEmpty()) statusText.text = errors.joinToString("\n")
    }

    private suspend fun loadProviderCredentials() {
        val result = FirebaseFunctionClient.call("listProviderCredentials")
        val rows = (result["credentials"] as? List<*>)?.mapNotNull { item ->
            val row = item as? Map<*, *> ?: return@mapNotNull null
            val id = row["credentialId"] as? String ?: return@mapNotNull null
            val provider = row["provider"] as? String ?: return@mapNotNull null
            ProviderCredential(
                credentialId = id,
                provider = provider,
                label = row["label"] as? String ?: provider,
                maskedKey = row["maskedKey"] as? String ?: "",
                isSelected = row["isSelected"] as? Boolean ?: false
            )
        }.orEmpty()
        credentials = rows
        populateCredentialSpinners()
    }

    private fun populateCredentialSpinners() {
        suppressCredentialSelection = true
        val speechRows = credentials.filter { it.provider == "gemini" || it.provider == "openai" }
        val translationRows = credentials
        speechCredentialSpinner.adapter = credentialAdapter(speechRows)
        translationCredentialSpinner.adapter = credentialAdapter(translationRows)
        speechRows.indexOfFirst { it.isSelected }.takeIf { it >= 0 }?.let(speechCredentialSpinner::setSelection)
        translationRows.indexOfFirst { it.isSelected }.takeIf { it >= 0 }?.let(translationCredentialSpinner::setSelection)
        speechCredentialSpinner.isEnabled = speechRows.isNotEmpty()
        translationCredentialSpinner.isEnabled = translationRows.isNotEmpty()
        speechCredentialSpinner.onItemSelectedListener = credentialSelectionListener()
        translationCredentialSpinner.onItemSelectedListener = credentialSelectionListener()
        speechCredentialSpinner.post { suppressCredentialSelection = false }
        updateProviderMode(isLoggedIn = firebaseAuth?.currentUser != null)
        updateStartButtonState()
        if (speechRows.isEmpty() && firebaseAuth?.currentUser != null) {
            statusText.text = "웹 AI 설정에서 Gemini 또는 OpenAI 음성 키를 등록해 주세요."
        } else if (translationRows.isEmpty() && firebaseAuth?.currentUser != null) {
            statusText.text = "웹 AI 설정에서 텍스트 번역 공급자 키를 등록해 주세요."
        }
    }

    private fun updateProviderMode(isLoggedIn: Boolean) {
        accountProviderSettings.visibility = if (isLoggedIn) View.VISIBLE else View.GONE
        guestProviderHint.visibility = if (isLoggedIn) View.GONE else View.VISIBLE
        if (!isLoggedIn) {
            guestProviderHint.text = if (localGeminiKeyConfigured) {
                "게스트 테스트 모드 · 음성 자막: 이 기기의 Gemini 키 · 텍스트 번역: 같은 Gemini 키"
            } else {
                "게스트 테스트 모드 · Gemini 키를 저장하면 음성 자막과 텍스트 번역에 같은 키를 사용합니다."
            }
        }
    }

    private fun updateStartButtonState() {
        val user = firebaseAuth?.currentUser
        startJobButton.isEnabled = if (user == null) {
            localGeminiKeyConfigured
        } else {
            currentBalance != null && credentials.any { it.provider == "gemini" || it.provider == "openai" }
        }
        startJobButton.text = if (user == null) "Gemini 테스트 작업 시작 / 재개" else "대용량 자막 작업 시작 / 재개"
    }

    private fun refreshLocalGeminiKeyStatus() {
        lifecycleScope.launch {
            try {
                localGeminiKeyConfigured = withContext(Dispatchers.IO) {
                    LocalGeminiKeyStore.read(this@MainActivity) != null
                }
                localGeminiKeyStatusText.text = if (localGeminiKeyConfigured) {
                    "기기 전용 Gemini 테스트 키: 암호화 저장됨"
                } else {
                    "기기 전용 Gemini 테스트 키: 설정되지 않음"
                }
            } catch (error: Exception) {
                localGeminiKeyConfigured = false
                localGeminiKeyStatusText.text = "기기 전용 Gemini 키를 읽지 못했습니다. 다시 저장해 주세요."
            }
            updateProviderMode(isLoggedIn = firebaseAuth?.currentUser != null)
            updateStartButtonState()
        }
    }

    private fun saveLocalGeminiKey() {
        val apiKey = localGeminiKeyInput.text.toString()
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { LocalGeminiKeyStore.save(this@MainActivity, apiKey) }
                localGeminiKeyInput.text.clear()
                localGeminiKeyConfigured = true
                localGeminiKeyStatusText.text = "기기 전용 Gemini 테스트 키: 암호화 저장됨"
                updateProviderMode(isLoggedIn = firebaseAuth?.currentUser != null)
                statusText.text = "Gemini 테스트 키를 이 기기에 저장했습니다. 로그인하지 않은 작업에서만 사용됩니다."
            } catch (error: Exception) {
                statusText.text = "Gemini 테스트 키를 저장하지 못했습니다: ${error.localizedMessage}"
            }
            updateStartButtonState()
        }
    }

    private fun clearLocalGeminiKey() {
        lifecycleScope.launch {
            try {
                withContext(Dispatchers.IO) { LocalGeminiKeyStore.clear(this@MainActivity) }
                localGeminiKeyConfigured = false
                localGeminiKeyStatusText.text = "기기 전용 Gemini 테스트 키: 삭제됨"
                updateProviderMode(isLoggedIn = firebaseAuth?.currentUser != null)
                statusText.text = "기기에 저장된 Gemini 테스트 키를 삭제했습니다."
            } catch (error: Exception) {
                statusText.text = "Gemini 테스트 키를 삭제하지 못했습니다: ${error.localizedMessage}"
            }
            updateStartButtonState()
        }
    }

    private fun credentialAdapter(rows: List<ProviderCredential>): ArrayAdapter<ProviderCredential> =
        ArrayAdapter(this, android.R.layout.simple_spinner_item, rows).also {
            it.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }

    private fun credentialSelectionListener() = object : AdapterView.OnItemSelectedListener {
        override fun onNothingSelected(parent: AdapterView<*>?) = Unit

        override fun onItemSelected(parent: AdapterView<*>?, view: View?, position: Int, id: Long) {
            if (suppressCredentialSelection) return
            val selected = parent?.getItemAtPosition(position) as? ProviderCredential ?: return
            if (!selected.isSelected) lifecycleScope.launch { selectCredential(selected) }
        }
    }

    private suspend fun selectCredential(credential: ProviderCredential): Boolean {
        try {
            FirebaseFunctionClient.call("selectProviderCredential", mapOf("credentialId" to credential.credentialId))
        } catch (error: Exception) {
            statusText.text = FirebaseFunctionErrorPresentation.message(
                action = "공급자 키 선택",
                functionName = "selectProviderCredential",
                error = error,
                projectId = BuildConfig.FIREBASE_PROJECT_ID,
                region = FirebaseFunctionClient.FUNCTIONS_REGION
            )
            return false
        }
        return try {
            loadProviderCredentials()
            true
        } catch (error: Exception) {
            statusText.text = FirebaseFunctionErrorPresentation.message(
                action = "공급자 키 목록 조회",
                functionName = "listProviderCredentials",
                error = error,
                projectId = BuildConfig.FIREBASE_PROJECT_ID,
                region = FirebaseFunctionClient.FUNCTIONS_REGION
            )
            false
        }
    }

    private fun onVideoSelected(uri: Uri) {
        selectedVideoUri = uri
        selectedJobId = null
        observedJobId = null
        jobObserver?.cancel()
        segmentObserver?.cancel()
        val persistable = try {
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            true
        } catch (_: SecurityException) {
            false
        }
        hasPersistableVideoPermission = persistable
        selectedVideoText.text = "선택한 영상: ${queryDisplayName(uri)} · 권한 ${if (persistable) "보존됨" else "현재 세션만"}"
        prepareVideo(uri)
        statusText.text = "영상 본문은 서버로 전송하지 않습니다. 기기에서 오디오 구간만 추출합니다."
    }

    private fun prepareVideo(uri: Uri) {
        val player = videoPlayer ?: return
        videoPreviewStatusText.text = "영상 트랙과 코덱을 확인하고 있습니다."
        player.setMediaItem(MediaItem.fromUri(uri))
        player.prepare()
        player.play()
    }

    private fun queryDisplayName(uri: Uri): String {
        return contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else "선택한 영상"
        } ?: "선택한 영상"
    }

    private fun startOrResumeJob() {
        lifecycleScope.launch {
            val user = firebaseAuth?.currentUser
            val guestTest = user == null
            val ownerId = user?.uid ?: SubtitleJob.GUEST_UID
            if (guestTest) {
                val localKey = runCatching {
                    withContext(Dispatchers.IO) { LocalGeminiKeyStore.read(this@MainActivity) }
                }.getOrNull()
                if (localKey.isNullOrBlank()) {
                    localGeminiKeyConfigured = false
                    updateStartButtonState()
                    statusText.text = "로그인 없이 테스트하려면 먼저 Gemini API 키를 저장해 주세요."
                    return@launch
                }
            }
            val uri = selectedVideoUri
            if (uri == null) {
                statusText.text = "먼저 기기에서 영상을 선택해 주세요."
                return@launch
            }
            val speech = if (guestTest) null else speechCredentialSpinner.selectedItem as? ProviderCredential
            val translation = if (guestTest) null else translationCredentialSpinner.selectedItem as? ProviderCredential
            if (!guestTest && speech == null) {
                statusText.text = "음성 자막 생성을 위한 Gemini 또는 OpenAI 키를 웹에서 등록해 주세요."
                return@launch
            }
            val source = sourceLanguageSpinner.selectedItem as LanguageChoice
            val target = targetLanguageSpinner.selectedItem as LanguageChoice
            if (!guestTest && source.code != "auto" && source.code != target.code && translation == null) {
                statusText.text = "번역 키를 웹 AI 설정에서 등록해 주세요."
                return@launch
            }
            if (speech != null && !speech.isSelected && !selectCredential(speech)) return@launch
            if (translation != null && !translation.isSelected && !selectCredential(translation)) return@launch
            val speechProvider = speech?.provider ?: SubtitleJob.GUEST_PROVIDER
            val translationProvider = translation?.provider
                ?: if (guestTest) SubtitleJob.GUEST_PROVIDER else "gemini"

            startJobButton.isEnabled = false
            try {
                val existingJob = selectedJobId?.let { database.subtitleJobDao().getJob(it) }
                val sameSpeechConfiguration = existingJob != null
                    && existingJob.firebaseUid == ownerId
                    && existingJob.videoUri == uri.toString()
                    && existingJob.sourceLanguage == source.code
                    && existingJob.speechProvider == speechProvider
                    && existingJob.chargeStatus != "charged"
                if (sameSpeechConfiguration) {
                    val changedTranslation = existingJob.targetLanguage != target.code
                        || existingJob.translationProvider != translationProvider
                    if (changedTranslation) {
                        database.subtitleJobDao().deleteSegments(existingJob.jobId)
                        withContext(Dispatchers.IO) { File(existingJob.srtPath).delete() }
                        val revisedJob = existingJob.copy(
                            status = "queued",
                            targetLanguage = target.code,
                            translationProvider = translationProvider,
                            nextSegmentIndex = 0,
                            previewReady = false,
                            quoteId = null,
                            quoteCoins = null,
                            quoteExpiresAtMillis = null,
                            chargeStatus = if (guestTest) "guest" else "unconfirmed",
                            lastError = null,
                            updatedAtMillis = System.currentTimeMillis()
                        )
                        database.subtitleJobDao().saveJob(revisedJob)
                        observeJob(revisedJob.jobId)
                        enqueueJob(revisedJob.jobId)
                        statusText.text = "저장된 음성 결과를 재사용해 새 번역 설정으로 재개합니다."
                        return@launch
                    }
                    if (existingJob.status != "completed") {
                        observeJob(existingJob.jobId)
                        enqueueJob(existingJob.jobId)
                        statusText.text = "저장된 체크포인트에서 작업을 재개합니다."
                        return@launch
                    }
                    if (guestTest) {
                        updateJobActions(existingJob)
                        statusText.text = "Gemini 게스트 테스트가 완료됐습니다. 코인 차감 없이 SRT를 저장할 수 있습니다."
                        return@launch
                    }
                    if (existingJob.quoteId.isNullOrBlank()) {
                        try {
                            val quote = FirebaseFunctionClient.call("createJobChargeQuote", mapOf("jobId" to existingJob.jobId))
                            val quotedJob = existingJob.copy(
                                quoteId = quote["quoteId"] as? String,
                                quoteCoins = (quote["coinAmount"] as? Number)?.toInt(),
                                quoteExpiresAtMillis = (quote["expiresAt"] as? String)?.let { java.time.Instant.parse(it).toEpochMilli() },
                                updatedAtMillis = System.currentTimeMillis()
                            )
                            database.subtitleJobDao().saveJob(quotedJob)
                            updateJobActions(quotedJob)
                            statusText.text = "실제 처리량으로 코인 quote를 만들었습니다. 확인 후 확정하세요."
                        } catch (error: Exception) {
                            statusText.text = "코인 quote를 만들지 못했습니다: ${error.localizedMessage}"
                        }
                        return@launch
                    }
                    statusText.text = "작업이 이미 완료됐습니다. 자막 미리보기와 코인 확인 상태를 확인하세요."
                    return@launch
                }
                val info = withContext(Dispatchers.IO) { AudioSegmentExtractor.inspect(this@MainActivity, uri) }
                if (info.durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
                    throw IllegalArgumentException("대용량 Android 앱은 최대 4시간 영상까지 지원합니다.")
                }
                if (info.segmentCount !in 1..480) throw IllegalArgumentException("오디오 구간 수가 지원 범위를 넘었습니다.")
                val id = UUID.randomUUID().toString()
                val srtFile = File(filesDir, "subtitles/$id/final.srt")
                srtFile.parentFile?.mkdirs()
                val job = SubtitleJob(
                    jobId = id,
                    firebaseUid = ownerId,
                    videoUri = uri.toString(),
                    persistableUriPermission = hasPersistableVideoPermission,
                    status = "queued",
                    durationSeconds = info.durationSeconds,
                    segmentDurationSeconds = info.segmentDurationSeconds,
                    expectedSegmentCount = info.segmentCount,
                    nextSegmentIndex = 0,
                    sourceLanguage = source.code,
                    targetLanguage = target.code,
                    speechProvider = speechProvider,
                    translationProvider = translationProvider,
                    srtPath = srtFile.absolutePath,
                    previewReady = false,
                    quoteId = null,
                    quoteCoins = null,
                    quoteExpiresAtMillis = null,
                    chargeStatus = if (guestTest) "guest" else "unconfirmed",
                    exportUri = null,
                    lastError = null,
                    updatedAtMillis = System.currentTimeMillis()
                )
                database.subtitleJobDao().saveJob(job)
                selectedJobId = id
                observeJob(id)
                enqueueJob(id)
                statusText.text = "백그라운드 자막 작업을 시작했습니다. 첫 3분 자막을 우선 미리보기합니다."
            } catch (error: Exception) {
                statusText.text = "작업을 시작하지 못했습니다: ${error.localizedMessage}"
            } finally {
                updateStartButtonState()
            }
        }
    }

    private fun enqueueJob(jobId: String) {
        val constraints = Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build()
        val work = OneTimeWorkRequestBuilder<SubtitleJobWorker>()
            .setInputData(workDataOf(SubtitleJobWorker.KEY_JOB_ID to jobId))
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(this).enqueueUniqueWork("subly-$jobId", ExistingWorkPolicy.KEEP, work)
    }

    private fun observeLocalJobs(uid: String) {
        jobsObserver?.cancel()
        jobsObserver = lifecycleScope.launch {
            database.subtitleJobDao().observeJobs().collectLatest { jobs ->
                if (uid == SubtitleJob.GUEST_UID) {
                    if (firebaseAuth?.currentUser != null) return@collectLatest
                } else if (firebaseAuth?.currentUser?.uid != uid) {
                    return@collectLatest
                }
                val job = selectedJobId?.let { selected -> jobs.firstOrNull { it.jobId == selected && it.firebaseUid == uid } }
                    ?: jobs.firstOrNull {
                        it.firebaseUid == uid && (uid == SubtitleJob.GUEST_UID || it.status != "completed")
                    }
                if (job != null) {
                    selectedJobId = job.jobId
                    val jobUri = Uri.parse(job.videoUri)
                    if (selectedVideoUri != jobUri) {
                        selectedVideoUri = jobUri
                        hasPersistableVideoPermission = job.persistableUriPermission
                        prepareVideo(jobUri)
                        selectedVideoText.text = "저장된 영상 작업 · ${job.jobId.take(8)}"
                    }
                    languages.indexOfFirst { it.code == job.sourceLanguage }.takeIf { it >= 0 }?.let(sourceLanguageSpinner::setSelection)
                    val targetIndex = languages.filter { it.code != "auto" }.indexOfFirst { it.code == job.targetLanguage }
                    if (targetIndex >= 0) targetLanguageSpinner.setSelection(targetIndex)
                    val speechKeyIndex = credentials.indexOfFirst { it.provider == job.speechProvider && it.isSelected }
                    if (speechKeyIndex >= 0) speechCredentialSpinner.setSelection(speechKeyIndex)
                    val translationKeyIndex = credentials.indexOfFirst { it.provider == job.translationProvider && it.isSelected }
                    if (translationKeyIndex >= 0) translationCredentialSpinner.setSelection(translationKeyIndex)
                    if (observedJobId != job.jobId) observeJob(job.jobId)
                }
            }
        }
    }

    private fun observeJob(jobId: String) {
        if (observedJobId == jobId) return
        observedJobId = jobId
        observeWorkProgress(jobId)
        jobObserver?.cancel()
        segmentObserver?.cancel()
        jobObserver = lifecycleScope.launch {
            database.subtitleJobDao().observeJob(jobId).collectLatest { job ->
                if (job == null) return@collectLatest
                selectedJobId = jobId
                selectedVideoText.text = "작업 ${jobId.take(8)} · 다음 구간 ${job.nextSegmentIndex}/${job.expectedSegmentCount}"
                statusText.text = when (job.status) {
                    "completed" -> if (job.isGuestTest) {
                        "Gemini 게스트 테스트 완료 · 코인 차감 없이 SRT 저장 가능"
                    } else {
                        "전체 작업 완료 · 코인 확인 후 SRT 내보내기"
                    }
                    "paused" -> "작업이 중단됐습니다. 이어하기를 눌러 구간 ${job.nextSegmentIndex + 1}부터 재개하세요. ${job.lastError.orEmpty()}"
                    else -> "백그라운드 처리 중 · ${job.nextSegmentIndex}/${job.expectedSegmentCount}개 구간"
                }
                startJobButton.text = when {
                    job.status == "completed" && job.isGuestTest -> "새 Gemini 테스트 시작"
                    job.status == "completed" -> "새 작업 시작"
                    job.isGuestTest -> "Gemini 테스트 이어하기"
                    else -> "작업 재개 / 이어하기"
                }
                updateJobActions(job)
            }
        }
        segmentObserver = lifecycleScope.launch {
            database.subtitleJobDao().observeSegments(jobId).collectLatest { segments ->
                val srt = SrtMerger.merge(segments)
                if (srt.isNotBlank()) {
                    captionCues = SrtMerger.parseTimedCues(srt)
                    previewText.text = SrtMerger.captionAt(captionCues, videoPlayer?.currentPosition ?: 0L)
                        ?: captionCues.firstOrNull()?.text
                        ?: "앞부분 자막을 생성했습니다. 영상을 재생해 미리보세요."
                }
            }
        }
    }

    private fun observeWorkProgress(jobId: String) {
        if (observedWorkJobId == jobId) return
        workInfoObserver?.let { workInfoLiveData?.removeObserver(it) }
        observedWorkJobId = jobId
        val liveData = WorkManager.getInstance(this).getWorkInfosForUniqueWorkLiveData("subly-$jobId")
        val observer = Observer<List<WorkInfo>> { workInfos ->
            val workInfo = workInfos.firstOrNull() ?: return@Observer
            val progress = workInfo.progress
            val completedPercent = progress.getInt(SubtitleJobWorker.KEY_PROGRESS, 0).coerceIn(0, 100)
            val stage = progress.getString(SubtitleJobWorker.KEY_STAGE)
            val error = workInfo.outputData.getString(SubtitleJobWorker.KEY_ERROR)
            jobProgressText.text = SubtitleJobProgressPresentation.message(
                state = workInfo.state.name,
                stage = stage,
                segmentNumber = progress.getInt(SubtitleJobWorker.KEY_SEGMENT, 0),
                totalSegments = progress.getInt(SubtitleJobWorker.KEY_TOTAL_SEGMENTS, 0),
                completedPercent = completedPercent,
                error = error
            )
            jobProgressBar.progress = completedPercent
            jobProgressBar.isIndeterminate = workInfo.state == WorkInfo.State.ENQUEUED
                || workInfo.state == WorkInfo.State.BLOCKED
                || workInfo.state == WorkInfo.State.RUNNING && stage == null
            jobProgressBar.visibility = View.VISIBLE
        }
        workInfoLiveData = liveData
        workInfoObserver = observer
        liveData.observe(this, observer)
    }

    private fun clearWorkProgressObservation() {
        workInfoObserver?.let { workInfoLiveData?.removeObserver(it) }
        workInfoObserver = null
        workInfoLiveData = null
        observedWorkJobId = null
        jobProgressBar.isIndeterminate = false
        jobProgressBar.visibility = View.GONE
        jobProgressText.text = "작업 진행 정보가 여기에 표시됩니다."
    }

    private fun signIn() {
        lifecycleScope.launch {
            signInButton.isEnabled = false
            statusText.text = "Google 계정으로 로그인하는 중입니다."
            val idToken = try {
                val googleOption = GetGoogleIdOption.Builder()
                    .setServerClientId(BuildConfig.FIREBASE_WEB_CLIENT_ID)
                    .setFilterByAuthorizedAccounts(false)
                    .setAutoSelectEnabled(false)
                    .build()
                val request = GetCredentialRequest.Builder().addCredentialOption(googleOption).build()
                val response = credentialManager.getCredential(this@MainActivity, request)
                GoogleIdTokenCredential.createFrom(response.credential.data).idToken
            } catch (error: Exception) {
                if (!GoogleCredentialFallbackPolicy.shouldLaunchAccountPicker(error)) {
                    statusText.text = "Google 로그인이 취소됐습니다. 로그인 없이 Gemini 테스트 키를 설정할 수 있습니다."
                    signInButton.isEnabled = firebaseAuth?.currentUser == null
                } else {
                    statusText.text = "사용 가능한 Google 자격 증명이 없어 계정 선택창을 엽니다."
                    launchGoogleSignInFallback()
                }
                return@launch
            }
            try {
                signInWithIdToken(idToken)
            } catch (error: Exception) {
                statusText.text = "Firebase 로그인이 실패했습니다: ${googleLoginError(error)}"
            } finally {
                signInButton.isEnabled = firebaseAuth?.currentUser == null
            }
        }
    }

    private fun launchGoogleSignInFallback() {
        try {
            val options = GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
                .requestEmail()
                .requestIdToken(BuildConfig.FIREBASE_WEB_CLIENT_ID)
                .build()
            legacyGoogleSignIn.launch(GoogleSignIn.getClient(this, options).signInIntent)
        } catch (error: Exception) {
            statusText.text = "Google 계정 선택창을 열지 못했습니다: ${googleLoginError(error)}"
            signInButton.isEnabled = firebaseAuth?.currentUser == null
        }
    }

    private suspend fun signInWithIdToken(idToken: String) {
        val firebaseCredential = GoogleAuthProvider.getCredential(idToken, null)
        firebaseAuth?.signInWithCredential(firebaseCredential)?.await()
            ?: error("Firebase 인증이 초기화되지 않았습니다.")
    }

    private fun googleLoginError(error: Exception): String {
        if (error is ApiException) {
            return GoogleLoginDiagnostics.forGoogleStatus(error.statusCode)
        }
        if (error is FirebaseAuthException) {
            return "${GoogleLoginDiagnostics.forFirebaseCode(error.errorCode)} ${error.localizedMessage.orEmpty()}".trim()
        }
        return error.localizedMessage ?: error.javaClass.simpleName.ifBlank { "인증 오류" }
    }

    private fun updateJobActions(job: SubtitleJob) {
        if (job.isGuestTest) {
            quoteText.text = if (job.status == "completed") {
                "게스트 테스트 · ${formatDuration(job.durationSeconds)} · 코인 차감 없음"
            } else {
                "게스트 테스트 작업 · 코인 차감 없음"
            }
            confirmChargeButton.isEnabled = false
            exportSrtButton.isEnabled = job.status == "completed" && job.chargeStatus == "guest" && job.exportUri == null
            topupButton.visibility = View.GONE
            return
        }
        val quoteCoins = job.quoteCoins
        quoteText.text = if (quoteCoins != null) {
            "실제 오디오 ${formatDuration(job.durationSeconds)} · 차감 ${quoteCoins} 코인"
        } else {
            "작업 완료 후 실제 오디오 길이로 계산한 코인이 표시됩니다."
        }
        confirmChargeButton.isEnabled = job.status == "completed"
            && job.chargeStatus != "charged"
            && !job.quoteId.isNullOrBlank()
        exportSrtButton.isEnabled = job.chargeStatus == "charged" && job.exportUri == null
        topupButton.visibility = if (quoteCoins != null && currentBalance != null && currentBalance!! < quoteCoins) {
            View.VISIBLE
        } else {
            View.GONE
        }
        if (job.chargeStatus == "charged") {
            quoteText.text = "${formatDuration(job.durationSeconds)} · ${quoteCoins ?: 0} 코인 차감 완료 · SRT를 내보낼 수 있습니다."
        } else if (quoteCoins != null && currentBalance != null && currentBalance!! < quoteCoins) {
            quoteText.text = "${formatDuration(job.durationSeconds)} · ${quoteCoins} 코인 필요 · 현재 ${currentBalance} 코인"
        }
    }

    private fun formatDuration(seconds: Double): String {
        val totalSeconds = seconds.toLong().coerceAtLeast(0)
        val hours = totalSeconds / 3600
        val minutes = (totalSeconds % 3600) / 60
        val remainder = totalSeconds % 60
        return if (hours > 0) "%02d:%02d:%02d".format(hours, minutes, remainder)
        else "%02d:%02d".format(minutes, remainder)
    }

    private fun confirmCharge() {
        val jobId = selectedJobId ?: return
        lifecycleScope.launch {
            val job = database.subtitleJobDao().getJob(jobId) ?: return@launch
            if (job.isGuestTest) {
                statusText.text = "게스트 테스트 작업에는 코인 차감이 적용되지 않습니다."
                return@launch
            }
            val quoteId = job.quoteId ?: return@launch
            confirmChargeButton.isEnabled = false
            statusText.text = "서버에서 코인 quote와 잔액을 확인하고 있습니다."
            try {
                val result = FirebaseFunctionClient.call("confirmJobCharge", mapOf(
                    "jobId" to job.jobId,
                    "quoteId" to quoteId
                ))
                val balance = (result["balance"] as? Number)?.toInt()
                if (balance != null) {
                    currentBalance = balance
                    balanceText.text = "잔액: $balance 코인"
                }
                val chargedJob = job.copy(chargeStatus = "charged", lastError = null, updatedAtMillis = System.currentTimeMillis())
                database.subtitleJobDao().saveJob(chargedJob)
                statusText.text = "${result["coinAmount"] ?: job.quoteCoins} 코인 차감 확정 · SRT를 저장할 수 있습니다."
                updateJobActions(chargedJob)
            } catch (error: Exception) {
                if (error is FirebaseFunctionsException && error.code == FirebaseFunctionsException.Code.DEADLINE_EXCEEDED) {
                    try {
                        val renewed = FirebaseFunctionClient.call("createJobChargeQuote", mapOf("jobId" to job.jobId))
                        val refreshed = job.copy(
                            quoteId = renewed["quoteId"] as? String,
                            quoteCoins = (renewed["coinAmount"] as? Number)?.toInt(),
                            quoteExpiresAtMillis = (renewed["expiresAt"] as? String)?.let { java.time.Instant.parse(it).toEpochMilli() },
                            updatedAtMillis = System.currentTimeMillis()
                        )
                        database.subtitleJobDao().saveJob(refreshed)
                        statusText.text = "Quote가 만료되어 다시 계산했습니다. 차감액을 확인하고 다시 확정하세요."
                        updateJobActions(refreshed)
                    } catch (quoteError: Exception) {
                        statusText.text = "새 코인 quote를 만들지 못했습니다: ${quoteError.localizedMessage}"
                    }
                } else {
                    statusText.text = "차감이 확정되지 않았습니다: ${error.localizedMessage}"
                    if (error is FirebaseFunctionsException && error.code == FirebaseFunctionsException.Code.RESOURCE_EXHAUSTED) {
                        topupButton.visibility = View.VISIBLE
                    }
                }
            } finally {
                confirmChargeButton.isEnabled = database.subtitleJobDao().getJob(jobId)?.let {
                    it.status == "completed" && it.chargeStatus != "charged" && !it.quoteId.isNullOrBlank()
                } == true
            }
        }
    }

    private suspend fun exportSrt(uri: Uri) {
        val jobId = selectedJobId ?: return
        val job = database.subtitleJobDao().getJob(jobId) ?: return
        val exportAllowed = job.chargeStatus == "charged"
            || job.isGuestTest && job.status == "completed" && job.chargeStatus == "guest"
        if (!exportAllowed || job.exportUri != null) {
            statusText.text = if (job.isGuestTest) {
                "게스트 테스트는 작업 완료 후에만 SRT를 저장할 수 있습니다."
            } else {
                "SRT 내보내기는 코인 차감 확정 후 한 번만 가능합니다."
            }
            return
        }
        try {
            withContext(Dispatchers.IO) {
                val output = contentResolver.openOutputStream(uri, "wt")
                    ?: throw IllegalStateException("선택한 위치에 파일을 만들 수 없습니다.")
                File(job.srtPath).inputStream().use { input -> output.use { input.copyTo(it) } }
            }
            val exported = job.copy(exportUri = uri.toString(), updatedAtMillis = System.currentTimeMillis())
            database.subtitleJobDao().saveJob(exported)
            statusText.text = "SRT를 선택한 위치에 저장했습니다."
            updateJobActions(exported)
        } catch (error: Exception) {
            statusText.text = "SRT를 저장하지 못했습니다: ${error.localizedMessage}"
        }
    }

    private fun requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(android.Manifest.permission.POST_NOTIFICATIONS), REQUEST_NOTIFICATION_PERMISSION)
        }
    }

    private fun addSpinner(parent: LinearLayout, label: String): Spinner {
        parent.addView(makeText(label, 11f, 0xFFB5BED0.toInt()), marginWrap(top = 9, bottom = 4))
        return Spinner(this).also { parent.addView(it, matchWrap()) }
    }

    private fun makeText(value: String, size: Float, color: Int) = TextView(this).apply {
        text = value
        textSize = size
        setTextColor(color)
        setPadding(0, dp(5), 0, dp(5))
    }

    private fun matchWrap() = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
    )

    private fun marginWrap(top: Int = 0, bottom: Int = 0) = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
    ).apply {
        topMargin = dp(top)
        bottomMargin = dp(bottom)
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private data class ProviderCredential(
        val credentialId: String,
        val provider: String,
        val label: String,
        val maskedKey: String,
        val isSelected: Boolean
    ) {
        override fun toString(): String = "$provider · $label $maskedKey"
    }

    private data class LanguageChoice(val label: String, val code: String) {
        override fun toString(): String = label
    }

    companion object {
        private const val REQUEST_NOTIFICATION_PERMISSION = 701
        private const val MAX_VIDEO_DURATION_SECONDS = 4 * 60 * 60
    }
}