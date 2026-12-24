package com.findthatword.app

import android.Manifest
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.Voice
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

private val BgCream = Color(0xFFFAF7F2)
private val SurfaceWhite = Color(0xFFFFFFFF)
private val SoftCream = Color(0xFFF3EFE8)
private val InkDark = Color(0xFF1B262C)
private val InkMuted = Color(0xFF53646E)
private val SagePrimary = Color(0xFF2A7B6F)
private val AmberBg = Color(0xFFFDF3E3)
private val AmberBorder = Color(0xFFE5C185)
private val AmberInk = Color(0xFF6B4110)
private val BorderSoft = Color(0xFFE2DBD0)

enum class AppStage { TALK, LOADING, RESULTS, FOUND }

class MainActivity : ComponentActivity(), TextToSpeech.OnInitListener {
    private var tts: TextToSpeech? = null
    private lateinit var wordEngine: LocalWordEngine
    private val ttsReadyState = mutableStateOf(false)
    private val availableVoicesState = mutableStateOf<List<Voice>>(emptyList())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        wordEngine = LocalWordEngine(this)
        tts = TextToSpeech(this, this)

        setContent {
            MaterialTheme {
                FindThatWordScreen(
                    wordEngine = wordEngine,
                    availableVoices = availableVoicesState.value,
                    onSpeak = { text, voiceName, speed -> speakOut(text, voiceName, speed) },
                    onStopSpeak = { tts?.stop() }
                )
            }
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            tts?.language = Locale.US
            val voices = tts?.voices
                ?.filter {
                    it.locale.language == "en" &&
                        !it.isNetworkConnectionRequired &&
                        it.features?.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED) != true
                }
                ?.distinctBy { it.name }
                ?.sortedWith(
                    compareByDescending<Voice> {
                        when (it.locale.country.uppercase(Locale.US)) {
                            "US" -> 3
                            "GB" -> 2
                            "AU", "CA" -> 1
                            else -> 0
                        }
                    }.thenByDescending { it.quality }
                        .thenBy { it.name }
                )
                ?: emptyList()
            availableVoicesState.value = voices
            voices.firstOrNull()?.let { tts?.voice = it }
            ttsReadyState.value = true
        }
    }

    private fun speakOut(text: String, voiceName: String?, speed: Float) {
        if (!ttsReadyState.value || text.isBlank()) return
        tts?.stop()
        if (!voiceName.isNullOrBlank()) {
            availableVoicesState.value.firstOrNull { it.name == voiceName }?.let {
                tts?.voice = it
            }
        }
        tts?.setSpeechRate(speed)
        tts?.speak(text, TextToSpeech.QUEUE_FLUSH, null, "ftw_${System.currentTimeMillis()}")
    }

    override fun onDestroy() {
        tts?.stop()
        tts?.shutdown()
        wordEngine.close()
        super.onDestroy()
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FindThatWordScreen(
    wordEngine: LocalWordEngine,
    availableVoices: List<Voice>,
    onSpeak: (String, String?, Float) -> Unit,
    onStopSpeak: () -> Unit
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val prefs = remember { context.getSharedPreferences("ftw_prefs", Context.MODE_PRIVATE) }

    var stage by remember { mutableStateOf(AppStage.TALK) }
    var isListening by remember { mutableStateOf(false) }
    var voiceLevel by remember { mutableFloatStateOf(0f) }
    var showTypeBox by remember { mutableStateOf(false) }
    var typedClue by remember { mutableStateOf("") }
    var notice by remember { mutableStateOf<String?>(null) }

    var turns by remember { mutableStateOf<List<ConversationTurn>>(emptyList()) }
    var closeWords by remember { mutableStateOf<List<String>>(emptyList()) }
    var rejectedWords by remember { mutableStateOf<List<String>>(emptyList()) }
    var candidates by remember { mutableStateOf<List<WordCandidate>>(emptyList()) }
    var foundWord by remember { mutableStateOf<WordCandidate?>(null) }

    // Settings & one-tap model download state
    var showSettings by remember { mutableStateOf(false) }
    var settingsTab by remember { mutableIntStateOf(0) }
    var selectedVoiceName by remember { mutableStateOf(prefs.getString("voice", "") ?: "") }
    var speechSpeed by remember { mutableFloatStateOf(prefs.getFloat("speed", 0.92f)) }
    var autoSpeak by remember { mutableStateOf(prefs.getBoolean("autoSpeak", true)) }
    var modelInstalled by remember { mutableStateOf(wordEngine.isModelInstalled()) }
    var isDownloading by remember { mutableStateOf(false) }
    var downloadPercent by remember { mutableIntStateOf(0) }
    var downloadStatus by remember { mutableStateOf("") }
    var personalNames by remember { mutableStateOf(loadNames(prefs)) }

    // Automatic GitHub Releases update check for Android
    var availableUpdate by remember { mutableStateOf<AvailableApkUpdate?>(null) }
    var isUpdatingApp by remember { mutableStateOf(false) }
    var updateProgress by remember { mutableIntStateOf(0) }
    var updateCheckMsg by remember { mutableStateOf("") }

    val appVersion = remember { AppUpdater.currentVersionName(context) }
    val lifecycleOwner = LocalLifecycleOwner.current
    var lastUpdateCheckMs by remember { mutableLongStateOf(0L) }

    LaunchedEffect(Unit) {
        lastUpdateCheckMs = System.currentTimeMillis()
        availableUpdate = AppUpdater.checkForUpdate(context)
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                val now = System.currentTimeMillis()
                if (now - lastUpdateCheckMs > 60_000L && !isUpdatingApp) {
                    lastUpdateCheckMs = now
                    scope.launch {
                        availableUpdate = AppUpdater.checkForUpdate(context)
                    }
                }
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    LaunchedEffect(modelInstalled) {
        if (modelInstalled) {
            wordEngine.warmUp()
        }
    }

    fun triggerAppUpdate(upd: AvailableApkUpdate) {
        if (isUpdatingApp) return
        isUpdatingApp = true
        updateProgress = 0
        scope.launch {
            try {
                AppUpdater.downloadAndInstall(context, upd) { pct -> updateProgress = pct }
            } catch (e: Exception) {
                wordEngine.log("APK update failed: ${e.message}")
                notice = e.message ?: "Update failed — check Wi-Fi and try again."
            } finally {
                isUpdatingApp = false
            }
        }
    }

    val accumulatedTranscript = remember { StringBuilder() }
    var latestPartial by remember { mutableStateOf("") }
    var pendingSubmit by remember { mutableStateOf(false) }
    var finalizeJob by remember { mutableStateOf<Job?>(null) }
    var restartJob by remember { mutableStateOf<Job?>(null) }
    var recognizer by remember { mutableStateOf<SpeechRecognizer?>(null) }
    var useFallbackRecognizer by remember { mutableStateOf(false) }

    fun startModelDownload(option: OfflineModelOption) {
        if (isDownloading) return
        isDownloading = true
        downloadPercent = 0
        downloadStatus = "Connecting..."
        notice = null
        scope.launch {
            try {
                wordEngine.downloadModel(option) { pct, status ->
                    downloadPercent = pct
                    downloadStatus = status
                }
                modelInstalled = wordEngine.isModelInstalled()
                downloadStatus = ""
            } catch (e: Exception) {
                wordEngine.log("Download error: ${e.message}")
                notice = e.message ?: "Download failed — check Wi-Fi and try again."
            } finally {
                isDownloading = false
            }
        }
    }

    fun submitClue(text: String) {
        val cleaned = text.trim()
        if (cleaned.isEmpty()) return
        notice = null
        val updatedTurns = turns + ConversationTurn(isUser = true, text = cleaned)
        turns = updatedTurns
        stage = AppStage.LOADING

        scope.launch {
            try {
                val results = wordEngine.findWords(
                    turns = updatedTurns,
                    closeWords = closeWords,
                    rejectedWords = rejectedWords,
                    personalNames = personalNames
                )
                if (results.isEmpty()) {
                    turns = turns.dropLast(1)
                    stage = AppStage.TALK
                    notice = "Couldn't find a match — try another clue."
                } else {
                    candidates = results
                    turns = updatedTurns + ConversationTurn(
                        isUser = false,
                        text = results.joinToString(", ") { it.word }
                    )
                    stage = AppStage.RESULTS
                    if (autoSpeak) {
                        val spoken = when (results.size) {
                            1 -> "${results[0].word}?"
                            2 -> "${results[0].word}, or ${results[1].word}?"
                            else -> "${results[0].word}, ${results[1].word}, or ${results[2].word}?"
                        }
                        onSpeak(spoken, selectedVoiceName, speechSpeed)
                    }
                }
            } catch (e: Exception) {
                wordEngine.log("findWords error: ${e.message}")
                turns = turns.dropLast(1)
                stage = AppStage.TALK
                notice = e.message ?: "Offline AI not ready yet."
            }
        }
    }

    fun destroyRecognizer() {
        restartJob?.cancel()
        restartJob = null
        finalizeJob?.cancel()
        finalizeJob = null
        try {
            recognizer?.cancel()
            recognizer?.destroy()
        } catch (_: Exception) { }
        recognizer = null
    }

    fun finishAndSubmitTranscript() {
        if (!pendingSubmit) return
        pendingSubmit = false
        val leftover = latestPartial.trim()
        if (leftover.isNotEmpty()) {
            if (accumulatedTranscript.isNotEmpty()) accumulatedTranscript.append(' ')
            accumulatedTranscript.append(leftover)
            latestPartial = ""
        }
        val finalText = accumulatedTranscript.toString().trim()
        destroyRecognizer()
        wordEngine.log("Final transcript (${finalText.length} chars): ${finalText.take(80)}")
        if (finalText.isEmpty()) {
            notice = "Didn't catch any words — try again."
        } else {
            submitClue(finalText)
        }
    }

    fun startSpeechCapture() {
        onStopSpeak()
        notice = null
        destroyRecognizer()
        accumulatedTranscript.clear()
        latestPartial = ""
        pendingSubmit = false
        isListening = true

        val useOnDevice = !useFallbackRecognizer &&
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

        val sr = if (useOnDevice) {
            SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
        } else {
            SpeechRecognizer.createSpeechRecognizer(context)
        }
        recognizer = sr
        wordEngine.log("Starting speech capture (onDevice=$useOnDevice)")

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, "en-US")
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 8000L)
            putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 8000L)
        }

        fun scheduleRestart(delayMs: Long = 150L) {
            restartJob?.cancel()
            restartJob = scope.launch {
                delay(delayMs)
                if (isListening && recognizer === sr) {
                    try {
                        sr.startListening(intent)
                    } catch (e: Exception) {
                        wordEngine.log("Speech restart failed: ${e.message}")
                    }
                }
            }
        }

        sr.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {
                voiceLevel = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f)
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onError(error: Int) {
                wordEngine.log("SpeechRecognizer onError code=$error (isListening=$isListening, pendingSubmit=$pendingSubmit)")
                // Commit any partial words silently captured before the pause/error
                val partial = latestPartial.trim()
                if (partial.isNotEmpty()) {
                    if (accumulatedTranscript.isNotEmpty()) accumulatedTranscript.append(' ')
                    accumulatedTranscript.append(partial)
                    latestPartial = ""
                }
                if (pendingSubmit) {
                    finishAndSubmitTranscript()
                    return
                }
                if (!isListening) return
                // If on-device recognizer reports language/model unavailable, fall back cleanly
                if (useOnDevice && (error == 12 || error == 13 || error == SpeechRecognizer.ERROR_CLIENT)) {
                    useFallbackRecognizer = true
                    startSpeechCapture()
                    return
                }
                if (error == SpeechRecognizer.ERROR_NO_MATCH ||
                    error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ||
                    error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                ) {
                    scheduleRestart(if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) 300L else 120L)
                }
            }
            override fun onResults(results: Bundle?) {
                val chunk = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()
                val chosen = if (!chunk.isNullOrBlank()) chunk else latestPartial.trim()
                latestPartial = ""
                if (chosen.isNotEmpty()) {
                    if (accumulatedTranscript.isNotEmpty()) accumulatedTranscript.append(' ')
                    accumulatedTranscript.append(chosen)
                }
                if (pendingSubmit) {
                    finishAndSubmitTranscript()
                } else if (isListening) {
                    scheduleRestart(100L)
                }
            }
            override fun onPartialResults(partialResults: Bundle?) {
                val partial = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.trim()
                if (!partial.isNullOrBlank()) {
                    latestPartial = partial
                }
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        sr.startListening(intent)
    }

    fun stopSpeechCapture(submit: Boolean) {
        isListening = false
        voiceLevel = 0f
        restartJob?.cancel()
        restartJob = null

        if (!submit) {
            pendingSubmit = false
            latestPartial = ""
            accumulatedTranscript.clear()
            destroyRecognizer()
            return
        }

        // Let Android flush its final words after stopListening() instead of killing it immediately!
        pendingSubmit = true
        try {
            recognizer?.stopListening()
        } catch (_: Exception) { }

        finalizeJob?.cancel()
        finalizeJob = scope.launch {
            delay(700L)
            if (pendingSubmit) {
                finishAndSubmitTranscript()
            }
        }
    }

    val micPermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        if (granted) startSpeechCapture() else notice = "Microphone permission needed."
    }

    val modelPickerLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        isDownloading = true
        downloadStatus = "Copying model file..."
        scope.launch {
            withContext(Dispatchers.IO) {
                context.contentResolver.openInputStream(uri)?.use { input ->
                    wordEngine.modelFile.outputStream().use { output -> input.copyTo(output) }
                }
            }
            isDownloading = false
            downloadStatus = ""
            modelInstalled = wordEngine.isModelInstalled()
        }
    }

    fun resetAll() {
        onStopSpeak()
        notice = null
        turns = emptyList()
        closeWords = emptyList()
        rejectedWords = emptyList()
        candidates = emptyList()
        foundWord = null
        typedClue = ""
        showTypeBox = false
        stage = AppStage.TALK
    }

    Surface(modifier = Modifier.fillMaxSize(), color = BgCream) {
        Box(modifier = Modifier.fillMaxSize()) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(horizontal = 20.dp, vertical = 14.dp)
        ) {
            // Minimal top bar — settings icon only
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                Surface(
                    onClick = { showSettings = true },
                    shape = CircleShape,
                    color = SurfaceWhite,
                    border = BorderStroke(1.dp, BorderSoft),
                    modifier = Modifier.size(44.dp)
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Text("⚙️", fontSize = 20.sp)
                    }
                }
            }

            // Quiet 1-tap update banner (shown only when a newer GitHub Release exists)
            availableUpdate?.let { upd ->
                Spacer(Modifier.height(10.dp))
                Surface(
                    onClick = { triggerAppUpdate(upd) },
                    shape = RoundedCornerShape(999.dp),
                    color = Color(0xFFE3F2EF),
                    border = BorderStroke(1.5.dp, SagePrimary),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Text(
                        if (isUpdatingApp) "Downloading update (${updateProgress}%)..."
                        else "Update available (v${upd.version}) — Tap to update",
                        color = SagePrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 14.sp,
                        textAlign = TextAlign.Center,
                        modifier = Modifier.padding(vertical = 9.dp, horizontal = 14.dp)
                    )
                }
            }

            notice?.let { msg ->
                Spacer(Modifier.height(10.dp))
                Surface(
                    onClick = { notice = null },
                    shape = RoundedCornerShape(14.dp),
                    color = AmberBg,
                    border = BorderStroke(1.dp, AmberBorder),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        Text(
                            msg,
                            color = AmberInk,
                            fontSize = 14.sp,
                            maxLines = 4,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        Text("✕", color = AmberInk, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }

            // ONE-TIME AUTOMATIC MODEL SETUP SCREEN (shown only before first download)
            if (!modelInstalled) {
                Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    Surface(
                        shape = RoundedCornerShape(24.dp),
                        color = SurfaceWhite,
                        border = BorderStroke(1.5.dp, BorderSoft),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(16.dp),
                            modifier = Modifier.padding(26.dp)
                        ) {
                            Text("💬", fontSize = 52.sp)
                            Text(
                                "One-Time Setup",
                                fontSize = 24.sp,
                                fontWeight = FontWeight.ExtraBold,
                                color = InkDark
                            )
                            Text(
                                "Download the free offline brain once over Wi-Fi (~1.5 GB). After that, it works 100% privately with no internet needed.",
                                fontSize = 15.sp,
                                color = InkMuted,
                                textAlign = TextAlign.Center
                            )

                            if (isDownloading) {
                                LinearProgressIndicator(
                                    progress = { downloadPercent / 100f },
                                    color = SagePrimary,
                                    trackColor = SoftCream,
                                    modifier = Modifier.fillMaxWidth().height(10.dp).clip(RoundedCornerShape(999.dp))
                                )
                                Text(
                                    downloadStatus.ifBlank { "Downloading... $downloadPercent%" },
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = SagePrimary
                                )
                            } else {
                                Button(
                                    onClick = { startModelDownload(DEFAULT_ANDROID_MODELS[0]) },
                                    shape = RoundedCornerShape(16.dp),
                                    colors = ButtonDefaults.buttonColors(containerColor = SagePrimary),
                                    modifier = Modifier.fillMaxWidth().height(56.dp)
                                ) {
                                    Text("Download Offline Brain", fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)
                                }
                            }
                        }
                    }
                }
            } else {
                // MAIN STAGE
                Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
                    when (stage) {
                        AppStage.TALK -> {
                            val triggerTalkOrDone = {
                                if (isListening) {
                                    stopSpeechCapture(submit = true)
                                } else {
                                    val hasPerm = ContextCompat.checkSelfPermission(
                                        context, Manifest.permission.RECORD_AUDIO
                                    ) == PackageManager.PERMISSION_GRANTED
                                    if (hasPerm) startSpeechCapture()
                                    else micPermLauncher.launch(Manifest.permission.RECORD_AUDIO)
                                }
                            }
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(24.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                // Steady, non-moving Talk / Done button clearly ON TOP
                                Button(
                                    onClick = triggerTalkOrDone,
                                    shape = RoundedCornerShape(22.dp),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = if (isListening) Color(0xFFC4473E) else SagePrimary
                                    ),
                                    modifier = Modifier
                                        .fillMaxWidth(0.82f)
                                        .height(74.dp)
                                ) {
                                    Text(
                                        if (isListening) "✓  Done" else "🎤  Talk",
                                        fontSize = 27.sp,
                                        fontWeight = FontWeight.ExtraBold
                                    )
                                }

                                if (isListening) {
                                    Surface(
                                        shape = RoundedCornerShape(999.dp),
                                        color = Color(0xFFE3F2EF),
                                        border = BorderStroke(1.5.dp, SagePrimary.copy(alpha = 0.4f))
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                                            modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp)
                                        ) {
                                            Box(Modifier.size(11.dp).clip(CircleShape).background(SagePrimary))
                                            Text(
                                                "Listening — start talking",
                                                color = Color(0xFF1F5F56),
                                                fontSize = 18.sp,
                                                fontWeight = FontWeight.ExtraBold,
                                                maxLines = 1,
                                                softWrap = false
                                            )
                                        }
                                    }
                                }

                                // Separate moving Voice Orb underneath
                                val haloScale by animateFloatAsState(
                                    targetValue = if (isListening) 1.06f + voiceLevel * 0.28f else 1f,
                                    label = "halo"
                                )
                                Box(
                                    contentAlignment = Alignment.Center,
                                    modifier = Modifier.clickable { triggerTalkOrDone() }
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(188.dp)
                                            .scale(haloScale)
                                            .clip(CircleShape)
                                            .background(SagePrimary.copy(alpha = if (isListening) 0.24f else 0.08f))
                                    )
                                    Box(
                                        contentAlignment = Alignment.Center,
                                        modifier = Modifier
                                            .size(156.dp)
                                            .clip(CircleShape)
                                            .background(if (isListening) SagePrimary else SoftCream)
                                    ) {
                                        if (isListening) {
                                            Row(
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                modifier = Modifier.height(54.dp)
                                            ) {
                                                listOf(0.65f, 0.9f, 1.0f, 0.88f, 0.6f).forEach { w ->
                                                    val barH by animateDpAsState(
                                                        targetValue = (14 + (voiceLevel * 40f * w)).dp,
                                                        label = "bar"
                                                    )
                                                    Box(
                                                        modifier = Modifier
                                                            .width(9.dp)
                                                            .height(barH)
                                                            .clip(RoundedCornerShape(999.dp))
                                                            .background(Color.White)
                                                    )
                                                }
                                            }
                                        } else {
                                            Text("🎙️", fontSize = 46.sp)
                                        }
                                    }
                                }

                                if (isListening) {
                                    TextButton(onClick = { stopSpeechCapture(submit = false) }) {
                                        Text("Cancel", color = SagePrimary, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                                    }
                                } else {
                                    OutlinedButton(
                                        onClick = { showTypeBox = !showTypeBox },
                                        shape = RoundedCornerShape(999.dp),
                                        border = BorderStroke(1.5.dp, BorderSoft),
                                        colors = ButtonDefaults.outlinedButtonColors(containerColor = SurfaceWhite)
                                    ) {
                                        Text("⌨️ Type", color = InkMuted, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                    }

                                    if (showTypeBox) {
                                        OutlinedTextField(
                                            value = typedClue,
                                            onValueChange = { typedClue = it },
                                            placeholder = { Text("Describe the word...") },
                                            modifier = Modifier.fillMaxWidth(),
                                            shape = RoundedCornerShape(16.dp)
                                        )
                                        Button(
                                            onClick = {
                                                val q = typedClue
                                                typedClue = ""
                                                submitClue(q)
                                            },
                                            shape = RoundedCornerShape(16.dp),
                                            colors = ButtonDefaults.buttonColors(containerColor = SagePrimary),
                                            modifier = Modifier.fillMaxWidth().height(54.dp)
                                        ) {
                                            Text("Find", fontSize = 19.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }

                                    if (turns.isNotEmpty()) {
                                        TextButton(onClick = { resetAll() }) {
                                            Text("Start over", color = InkMuted, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }

                                // Brief Talk / Done reminder below Type
                                Column(
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                    verticalArrangement = Arrangement.spacedBy(6.dp),
                                    modifier = Modifier.fillMaxWidth().padding(top = 2.dp)
                                ) {
                                    Surface(
                                        shape = RoundedCornerShape(12.dp),
                                        color = if (!isListening) SurfaceWhite else Color.Transparent,
                                        border = if (!isListening) BorderStroke(1.dp, BorderSoft) else null
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                                        ) {
                                            Box(Modifier.size(9.dp).clip(CircleShape).background(SagePrimary))
                                            Text(
                                                "Press the green button to start",
                                                fontSize = 14.sp,
                                                fontWeight = if (!isListening) FontWeight.SemiBold else FontWeight.Normal,
                                                color = if (!isListening) InkDark else InkMuted.copy(alpha = 0.7f)
                                            )
                                        }
                                    }
                                    Surface(
                                        shape = RoundedCornerShape(12.dp),
                                        color = if (isListening) Color(0xFFFCECEB) else Color.Transparent,
                                        border = if (isListening) BorderStroke(1.dp, Color(0xFFE8B9B5)) else null
                                    ) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                                        ) {
                                            Box(Modifier.size(9.dp).clip(CircleShape).background(Color(0xFFC4473E)))
                                            Text(
                                                "Press the red \"Done\" button to stop",
                                                fontSize = 14.sp,
                                                fontWeight = if (isListening) FontWeight.Bold else FontWeight.Normal,
                                                color = if (isListening) Color(0xFF8E251F) else InkMuted.copy(alpha = 0.7f)
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        AppStage.LOADING -> {
                            CircularProgressIndicator(color = SagePrimary, strokeWidth = 5.dp, modifier = Modifier.size(56.dp))
                        }

                        AppStage.RESULTS -> {
                            LazyColumn(
                                modifier = Modifier.fillMaxSize(),
                                verticalArrangement = Arrangement.spacedBy(14.dp),
                                contentPadding = PaddingValues(vertical = 8.dp)
                            ) {
                                item {
                                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                                        Surface(
                                            onClick = {
                                                val spoken = candidates.joinToString(", or ") { it.word } + "?"
                                                onSpeak(spoken, selectedVoiceName, speechSpeed)
                                            },
                                            shape = CircleShape,
                                            color = SurfaceWhite,
                                            border = BorderStroke(1.5.dp, BorderSoft),
                                            modifier = Modifier.size(48.dp)
                                        ) {
                                            Box(contentAlignment = Alignment.Center) { Text("🔊", fontSize = 22.sp) }
                                        }
                                    }
                                }

                                items(candidates) { cand ->
                                    Surface(
                                        shape = RoundedCornerShape(24.dp),
                                        color = SurfaceWhite,
                                        border = BorderStroke(2.dp, BorderSoft),
                                        shadowElevation = 2.dp,
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Column(modifier = Modifier.padding(18.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(14.dp),
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .clickable { onSpeak(cand.word, selectedVoiceName, speechSpeed) }
                                            ) {
                                                Box(
                                                    modifier = Modifier
                                                        .size(58.dp)
                                                        .clip(RoundedCornerShape(16.dp))
                                                        .background(SoftCream),
                                                    contentAlignment = Alignment.Center
                                                ) {
                                                    Text(cand.emoji, fontSize = 36.sp)
                                                }
                                                Column(modifier = Modifier.weight(1f)) {
                                                    Text(cand.word, fontSize = 30.sp, fontWeight = FontWeight.ExtraBold, color = InkDark)
                                                    if (cand.shortMeaning.isNotBlank()) {
                                                        Text(cand.shortMeaning, fontSize = 15.sp, color = InkMuted)
                                                    }
                                                }
                                                Box(
                                                    modifier = Modifier
                                                        .size(42.dp)
                                                        .clip(CircleShape)
                                                        .background(SoftCream),
                                                    contentAlignment = Alignment.Center
                                                ) {
                                                    Text("🔊", fontSize = 18.sp)
                                                }
                                            }

                                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                                                OutlinedButton(
                                                    onClick = {
                                                        onStopSpeak()
                                                        rejectedWords = (rejectedWords + candidates.map { it.word }).distinct()
                                                        closeWords = (closeWords + cand.word).distinct()
                                                        submitClue("\"${cand.word}\" is very close. Give me 3 closely related everyday words.")
                                                    },
                                                    shape = RoundedCornerShape(16.dp),
                                                    border = BorderStroke(2.dp, AmberBorder),
                                                    colors = ButtonDefaults.outlinedButtonColors(containerColor = AmberBg),
                                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                                    modifier = Modifier.weight(1f).height(52.dp)
                                                ) {
                                                    Text(
                                                        "Close",
                                                        color = AmberInk,
                                                        fontSize = 17.sp,
                                                        fontWeight = FontWeight.Bold,
                                                        maxLines = 1,
                                                        softWrap = false
                                                    )
                                                }

                                                Button(
                                                    onClick = {
                                                        foundWord = cand
                                                        stage = AppStage.FOUND
                                                        if (autoSpeak) onSpeak(cand.word, selectedVoiceName, speechSpeed)
                                                    },
                                                    shape = RoundedCornerShape(16.dp),
                                                    colors = ButtonDefaults.buttonColors(containerColor = SagePrimary),
                                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                                    modifier = Modifier.weight(1.3f).height(52.dp)
                                                ) {
                                                    Text(
                                                        "✓ That's it",
                                                        fontSize = 17.sp,
                                                        fontWeight = FontWeight.ExtraBold,
                                                        maxLines = 1,
                                                        softWrap = false
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }

                                item {
                                    OutlinedButton(
                                        onClick = {
                                            onStopSpeak()
                                            rejectedWords = (rejectedWords + candidates.map { it.word }).distinct()
                                            stage = AppStage.TALK
                                        },
                                        shape = RoundedCornerShape(16.dp),
                                        border = BorderStroke(2.dp, BorderSoft),
                                        colors = ButtonDefaults.outlinedButtonColors(containerColor = SurfaceWhite),
                                        modifier = Modifier.fillMaxWidth().height(54.dp)
                                    ) {
                                        Text("Add clue", color = InkDark, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                                    }
                                    Spacer(Modifier.height(8.dp))
                                    TextButton(
                                        onClick = { resetAll() },
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Text("Start over", color = InkMuted, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                            }
                        }

                        AppStage.FOUND -> {
                            val picked = foundWord
                            Column(
                                horizontalAlignment = Alignment.CenterHorizontally,
                                verticalArrangement = Arrangement.spacedBy(18.dp),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Surface(
                                    shape = RoundedCornerShape(24.dp),
                                    color = SurfaceWhite,
                                    border = BorderStroke(3.dp, SagePrimary),
                                    modifier = Modifier.fillMaxWidth()
                                ) {
                                    Column(
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                        verticalArrangement = Arrangement.spacedBy(14.dp),
                                        modifier = Modifier.padding(32.dp)
                                    ) {
                                        Text(picked?.emoji ?: "✨", fontSize = 60.sp)
                                        Text(
                                            picked?.word ?: "",
                                            fontSize = 40.sp,
                                            fontWeight = FontWeight.Black,
                                            color = InkDark,
                                            textAlign = TextAlign.Center
                                        )
                                        Button(
                                            onClick = { picked?.let { onSpeak(it.word, selectedVoiceName, speechSpeed) } },
                                            shape = RoundedCornerShape(16.dp),
                                            colors = ButtonDefaults.buttonColors(containerColor = SagePrimary),
                                            modifier = Modifier.fillMaxWidth().height(56.dp)
                                        ) {
                                            Text("🔊 Say it", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
                                        }
                                    }
                                }
                                OutlinedButton(
                                    onClick = { resetAll() },
                                    shape = RoundedCornerShape(16.dp),
                                    border = BorderStroke(2.dp, BorderSoft),
                                    colors = ButtonDefaults.outlinedButtonColors(containerColor = SurfaceWhite),
                                    modifier = Modifier.fillMaxWidth().height(54.dp)
                                ) {
                                    Text("New word", color = InkDark, fontSize = 19.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                }
            }
        }
        Text(
            "v$appVersion",
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            color = InkMuted.copy(alpha = 0.45f),
            modifier = Modifier
                .align(Alignment.BottomEnd)
                .navigationBarsPadding()
                .padding(end = 12.dp, bottom = 6.dp)
        )
        }
    }

    // Simple 3-tab Settings Bottom Sheet
    if (showSettings) {
        val displayVoices = remember(availableVoices) {
            buildFriendlyVoiceList(availableVoices)
        }
        val activeVoiceName = selectedVoiceName.ifBlank { displayVoices.firstOrNull()?.voice?.name ?: "" }

        ModalBottomSheet(onDismissRequest = { showSettings = false }, containerColor = SurfaceWhite) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 20.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp)
            ) {
                Text("Settings", fontSize = 20.sp, fontWeight = FontWeight.Bold, color = InkDark)

                TabRow(selectedTabIndex = settingsTab, containerColor = SurfaceWhite) {
                    listOf("Voice", "Names", "AI").forEachIndexed { idx, label ->
                        Tab(
                            selected = settingsTab == idx,
                            onClick = { settingsTab = idx },
                            text = {
                                Text(
                                    label,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    softWrap = false
                                )
                            }
                        )
                    }
                }

                when (settingsTab) {
                    0 -> {
                        if (displayVoices.isNotEmpty()) {
                            Text("Voice (tap to hear)", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = InkMuted)
                            LazyColumn(
                                modifier = Modifier.heightIn(max = 210.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp)
                            ) {
                                items(displayVoices) { item ->
                                    val isSelected = activeVoiceName == item.voice.name
                                    Surface(
                                        onClick = {
                                            selectedVoiceName = item.voice.name
                                            prefs.edit().putString("voice", item.voice.name).apply()
                                            onSpeak("Globe, Spoon, or Ladle?", item.voice.name, speechSpeed)
                                        },
                                        shape = RoundedCornerShape(14.dp),
                                        color = if (isSelected) Color(0xFFE3F2EF) else BgCream,
                                        border = BorderStroke(1.5.dp, if (isSelected) SagePrimary else BorderSoft),
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(
                                                    item.title,
                                                    fontWeight = FontWeight.Bold,
                                                    fontSize = 15.sp,
                                                    color = InkDark,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                                Text(
                                                    item.subtitle,
                                                    fontSize = 12.sp,
                                                    color = InkMuted,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis
                                                )
                                            }
                                            Spacer(Modifier.width(8.dp))
                                            Text(
                                                if (isSelected) "✓ Active" else "🔊 Test",
                                                color = SagePrimary,
                                                fontWeight = FontWeight.Bold,
                                                fontSize = 14.sp,
                                                maxLines = 1,
                                                softWrap = false
                                            )
                                        }
                                    }
                                }
                            }
                        }

                        Text("Speed", fontSize = 14.sp, fontWeight = FontWeight.Bold, color = InkMuted)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                            listOf("Slow" to 0.80f, "Normal" to 0.92f, "Faster" to 1.05f).forEach { (label, rate) ->
                                val active = kotlin.math.abs(speechSpeed - rate) < 0.05f
                                OutlinedButton(
                                    onClick = {
                                        speechSpeed = rate
                                        prefs.edit().putFloat("speed", rate).apply()
                                        onSpeak("Globe, Spoon, or Ladle?", activeVoiceName, rate)
                                    },
                                    modifier = Modifier.weight(1f).height(46.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    border = BorderStroke(1.5.dp, if (active) SagePrimary else BorderSoft),
                                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
                                    colors = ButtonDefaults.outlinedButtonColors(
                                        containerColor = if (active) Color(0xFFE3F2EF) else BgCream
                                    )
                                ) {
                                    Text(
                                        label,
                                        color = if (active) SagePrimary else InkDark,
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        softWrap = false
                                    )
                                }
                            }
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Text(
                                "Read words aloud automatically",
                                fontSize = 15.sp,
                                color = InkDark,
                                modifier = Modifier.weight(1f)
                            )
                            Spacer(Modifier.width(8.dp))
                            Switch(checked = autoSpeak, onCheckedChange = {
                                autoSpeak = it
                                prefs.edit().putBoolean("autoSpeak", it).apply()
                            })
                        }
                    }

                    1 -> {
                        var newName by remember { mutableStateOf("") }
                        var newClue by remember { mutableStateOf("") }
                        OutlinedTextField(
                            value = newName,
                            onValueChange = { newName = it },
                            placeholder = { Text("Name (e.g. Sarah, Dr. Patel)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        OutlinedTextField(
                            value = newClue,
                            onValueChange = { newClue = it },
                            placeholder = { Text("Short clue (e.g. daughter in Chicago)") },
                            singleLine = true,
                            modifier = Modifier.fillMaxWidth()
                        )
                        Button(
                            onClick = {
                                if (newName.isNotBlank() && newClue.isNotBlank()) {
                                    personalNames = listOf(PersonalName(newName.trim(), newClue.trim())) + personalNames
                                    saveNames(prefs, personalNames)
                                    newName = ""
                                    newClue = ""
                                }
                            },
                            colors = ButtonDefaults.buttonColors(containerColor = SagePrimary),
                            modifier = Modifier.fillMaxWidth().height(48.dp)
                        ) {
                            Text("+ Add Name", fontWeight = FontWeight.Bold, maxLines = 1, softWrap = false)
                        }
                        LazyColumn(modifier = Modifier.heightIn(max = 170.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                            items(personalNames) { item ->
                                Surface(shape = RoundedCornerShape(12.dp), color = BgCream, modifier = Modifier.fillMaxWidth()) {
                                    Row(
                                        modifier = Modifier.padding(10.dp),
                                        horizontalArrangement = Arrangement.SpaceBetween,
                                        verticalAlignment = Alignment.CenterVertically
                                    ) {
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(item.name, fontWeight = FontWeight.Bold, color = InkDark)
                                            Text(item.clues, fontSize = 13.sp, color = InkMuted)
                                        }
                                        TextButton(onClick = {
                                            personalNames = personalNames.filterNot { it == item }
                                            saveNames(prefs, personalNames)
                                        }) {
                                            Text("Remove", color = Color(0xFFB8423B), maxLines = 1, softWrap = false)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    2 -> {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(12.dp)
                        ) {
                            Text(
                                if (modelInstalled) "● Offline AI Ready (100% Private)" else "○ Offline brain not downloaded yet",
                                fontWeight = FontWeight.Bold,
                                color = if (modelInstalled) SagePrimary else AmberInk
                            )

                            if (isDownloading) {
                                LinearProgressIndicator(
                                    progress = { downloadPercent / 100f },
                                    color = SagePrimary,
                                    modifier = Modifier.fillMaxWidth()
                                )
                                Text(downloadStatus, fontSize = 13.sp, color = SagePrimary)
                            } else {
                                DEFAULT_ANDROID_MODELS.forEach { opt ->
                                    Surface(
                                        onClick = { startModelDownload(opt) },
                                        shape = RoundedCornerShape(14.dp),
                                        color = BgCream,
                                        border = BorderStroke(1.dp, BorderSoft),
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Column(modifier = Modifier.weight(1f)) {
                                                Text(opt.label, color = InkDark, fontSize = 14.sp, fontWeight = FontWeight.Bold)
                                                Text("Size: ${opt.sizeText}", color = InkMuted, fontSize = 12.sp)
                                            }
                                            Spacer(Modifier.width(8.dp))
                                            Text("Download", color = SagePrimary, fontWeight = FontWeight.Bold, fontSize = 13.sp, maxLines = 1, softWrap = false)
                                        }
                                    }
                                }
                                TextButton(
                                    onClick = { modelPickerLauncher.launch(arrayOf("*/*")) },
                                    modifier = Modifier.fillMaxWidth()
                                ) {
                                    Text("Or pick a local .task file...", color = InkMuted, maxLines = 1, softWrap = false)
                                }
                            }

                            var copiedMsg by remember { mutableStateOf(false) }
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
                                OutlinedButton(
                                    onClick = {
                                        val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                                        cm.setPrimaryClip(ClipData.newPlainText("Find That Word Logs", wordEngine.getLogsText()))
                                        copiedMsg = true
                                    },
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                    modifier = Modifier.weight(1f).height(46.dp)
                                ) {
                                    Text(if (copiedMsg) "Copied!" else "Copy Logs", color = InkDark, maxLines = 1, softWrap = false)
                                }
                                Button(
                                    onClick = {
                                        val body = Uri.encode("### Android Diagnostics\n```\n${wordEngine.getLogsText().takeLast(2000)}\n```")
                                        val title = Uri.encode("[Android] Error Report")
                                        val url = "https://github.com/jonahpc/find-that-word/issues/new?title=$title&body=$body"
                                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                                    },
                                    colors = ButtonDefaults.buttonColors(containerColor = SagePrimary),
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 10.dp),
                                    modifier = Modifier.weight(1f).height(46.dp)
                                ) {
                                    Text("Send Report", fontWeight = FontWeight.Bold, maxLines = 1, softWrap = false)
                                }
                            }

                            val updNow = availableUpdate
                            if (updNow != null) {
                                Button(
                                    onClick = { triggerAppUpdate(updNow) },
                                    enabled = !isUpdatingApp,
                                    colors = ButtonDefaults.buttonColors(containerColor = SagePrimary),
                                    modifier = Modifier.fillMaxWidth().height(48.dp)
                                ) {
                                    Text(
                                        if (isUpdatingApp) "Downloading v${updNow.version} (${updateProgress}%)..."
                                        else "Install Update v${updNow.version}",
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        softWrap = false
                                    )
                                }
                            } else {
                                TextButton(
                                    onClick = {
                                        updateCheckMsg = "Checking..."
                                        scope.launch {
                                            val found = AppUpdater.checkForUpdate(context)
                                            availableUpdate = found
                                            updateCheckMsg = if (found != null) {
                                                "Update v${found.version} ready!"
                                            } else {
                                                "Up to date (v${AppUpdater.currentVersionName(context)})"
                                            }
                                        }
                                    },
                                    modifier = Modifier.fillMaxWidth()
                                ) {
                                    Text(
                                        updateCheckMsg.ifBlank { "Check for App Updates (v${AppUpdater.currentVersionName(context)})" },
                                        color = SagePrimary,
                                        fontWeight = FontWeight.Bold,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
            }
        }
    }
}

private data class FriendlyVoice(
    val voice: Voice,
    val title: String,
    val subtitle: String
)

private fun buildFriendlyVoiceList(voices: List<Voice>): List<FriendlyVoice> {
    val counters = mutableMapOf<String, Int>()
    val regionNames = mapOf(
        "US" to "American",
        "GB" to "British",
        "AU" to "Australian",
        "CA" to "Canadian",
        "IN" to "Indian",
        "IE" to "Irish"
    )
    // Curate up to 8 distinct offline English voices with clean human labels
    return voices.take(8).map { v ->
        val country = v.locale.country.uppercase(Locale.US)
        val region = regionNames[country] ?: "English"
        val idx = (counters[region] ?: 0) + 1
        counters[region] = idx
        val qualityLabel = when {
            v.quality >= Voice.QUALITY_VERY_HIGH -> "Natural offline voice"
            v.quality >= Voice.QUALITY_HIGH -> "Clear offline voice"
            else -> "Offline voice"
        }
        FriendlyVoice(
            voice = v,
            title = "$region Voice $idx",
            subtitle = qualityLabel
        )
    }
}

private fun loadNames(prefs: android.content.SharedPreferences): List<PersonalName> {
    val raw = prefs.getString("names_json", null) ?: return emptyList()
    return try {
        val arr = JSONArray(raw)
        (0 until arr.length()).mapNotNull { i ->
            val o = arr.optJSONObject(i) ?: return@mapNotNull null
            PersonalName(o.optString("name"), o.optString("clues"))
        }
    } catch (_: Exception) {
        emptyList()
    }
}

private fun saveNames(prefs: android.content.SharedPreferences, list: List<PersonalName>) {
    val arr = JSONArray()
    list.forEach { item ->
        arr.put(JSONObject().put("name", item.name).put("clues", item.clues))
    }
    prefs.edit().putString("names_json", arr.toString()).apply()
}
