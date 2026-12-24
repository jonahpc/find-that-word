package com.findthatword.app

import android.content.Context
import com.google.mediapipe.tasks.genai.llminference.LlmInference
import com.google.mediapipe.tasks.genai.llminference.LlmInferenceSession
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

data class WordCandidate(
    val word: String,
    val emoji: String = "💬",
    val shortMeaning: String = ""
)

data class PersonalName(
    val name: String,
    val clues: String
)

data class ConversationTurn(
    val isUser: Boolean,
    val text: String
)

data class OfflineModelOption(
    val id: String,
    val label: String,
    val sizeText: String,
    val url: String
)

val DEFAULT_ANDROID_MODELS = listOf(
    OfflineModelOption(
        id = "qwen25-1.5b",
        label = "Qwen 2.5 (Recommended — Fast)",
        sizeText = "~1.5 GB",
        url = "https://huggingface.co/litert-community/Qwen2.5-1.5B-Instruct/resolve/main/Qwen2.5-1.5B-Instruct_multi-prefill-seq_q8_ekv1280.task"
    ),
    OfflineModelOption(
        id = "phi4-mini",
        label = "Phi-4 Mini (Smarter — 12GB+ RAM phones)",
        sizeText = "~3.7 GB",
        url = "https://huggingface.co/litert-community/Phi-4-mini-instruct/resolve/main/Phi-4-mini-instruct_multi-prefill-seq_q8_ekv1280.task"
    )
)

class LocalWordEngine(private val context: Context) {
    private var llm: LlmInference? = null
    private val logs = mutableListOf<String>()

    val modelFile: File
        get() = File(File(context.filesDir, "models").apply { mkdirs() }, "offline_brain.task")

    fun log(msg: String) {
        synchronized(logs) {
            logs.add(msg)
            if (logs.size > 150) logs.removeAt(0)
        }
    }

    fun getLogsText(): String = synchronized(logs) {
        val header = "Model installed: ${isModelInstalled()} (${modelFile.length() / (1024 * 1024)} MB)\n" +
            "Path: ${modelFile.absolutePath}\n" +
            "------------------------------------\n"
        header + logs.joinToString("\n")
    }

    fun isModelInstalled(): Boolean = modelFile.exists() && modelFile.length() > 100_000_000L

    suspend fun downloadModel(
        option: OfflineModelOption,
        onProgress: (percent: Int, statusText: String) -> Unit
    ) = withContext(Dispatchers.IO) {
        close()
        val partFile = File(modelFile.parentFile, "offline_brain.task.part")
        if (partFile.exists()) partFile.delete()

        log("Starting download: ${option.label}")
        val conn = (URL(option.url).openConnection() as HttpURLConnection).apply {
            instanceFollowRedirects = true
            connectTimeout = 20_000
            readTimeout = 30_000
            requestMethod = "GET"
        }

        val code = conn.responseCode
        if (code !in 200..299) {
            conn.disconnect()
            throw IllegalStateException("Download failed (HTTP $code). Check Wi-Fi and try again.")
        }

        val totalBytes = conn.contentLengthLong
        var downloaded = 0L
        var lastPct = -1

        conn.inputStream.use { input ->
            partFile.outputStream().use { output ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    output.write(buf, 0, read)
                    downloaded += read
                    if (totalBytes > 0) {
                        val pct = ((downloaded * 100L) / totalBytes).toInt().coerceIn(0, 100)
                        if (pct != lastPct) {
                            lastPct = pct
                            val mbDone = downloaded / (1024 * 1024)
                            val mbTotal = totalBytes / (1024 * 1024)
                            withContext(Dispatchers.Main) {
                                onProgress(pct, "Downloading offline brain ($mbDone / $mbTotal MB)...")
                            }
                        }
                    }
                }
            }
        }
        conn.disconnect()

        if (modelFile.exists()) modelFile.delete()
        if (!partFile.renameTo(modelFile)) {
            throw IllegalStateException("Could not save downloaded model file.")
        }
        log("Download complete: ${modelFile.length() / (1024 * 1024)} MB")
    }

    @Synchronized
    private fun ensureLoaded(): LlmInference {
        llm?.let { return it }
        require(isModelInstalled()) {
            "Offline AI brain not downloaded yet."
        }
        log("Loading MediaPipe LlmInference from ${modelFile.name}...")
        val backends = listOf(LlmInference.Backend.CPU, LlmInference.Backend.GPU)
        var lastError: Throwable? = null
        for (backend in backends) {
            try {
                log("Trying MediaPipe backend: $backend")
                val options = LlmInference.LlmInferenceOptions.builder()
                    .setModelPath(modelFile.absolutePath)
                    .setMaxTokens(1024)
                    .setPreferredBackend(backend)
                    .build()
                return LlmInference.createFromOptions(context, options).also {
                    llm = it
                    log("Offline AI brain loaded OK on $backend.")
                }
            } catch (t: Throwable) {
                log("Backend $backend failed: ${t.message}")
                lastError = t
            }
        }
        throw IllegalStateException(lastError?.message ?: "Could not load offline AI model.", lastError)
    }

    suspend fun warmUp() = withContext(Dispatchers.IO) {
        if (!isModelInstalled() || llm != null) return@withContext
        try {
            ensureLoaded()
        } catch (t: Throwable) {
            log("Background warmup failed: ${t.message}")
        }
    }

    private fun runSessionQuery(engine: LlmInference, prompt: String): String {
        val sessionOptions = LlmInferenceSession.LlmInferenceSessionOptions.builder()
            .setTemperature(0.15f)
            .setTopK(20)
            .setTopP(0.85f)
            .build()
        return LlmInferenceSession.createFromOptions(engine, sessionOptions).use { session ->
            session.addQueryChunk(prompt)
            session.generateResponse()
        }
    }

    suspend fun findWords(
        turns: List<ConversationTurn>,
        closeWords: List<String>,
        rejectedWords: List<String>,
        personalNames: List<PersonalName>
    ): List<WordCandidate> = withContext(Dispatchers.IO) {
        val engine = ensureLoaded()

        val namesBlock = if (personalNames.isEmpty()) "" else {
            "Personal names they know: " + personalNames.joinToString("; ") { "${it.name} (${it.clues})" } + "\n"
        }

        val userClues = turns.filter { it.isUser }.joinToString(". ") { it.text }
        val closeLine = if (closeWords.isNotEmpty()) {
            "Words that are very close (suggest 3 closely related everyday words): ${closeWords.joinToString(", ")}\n"
        } else ""
        val avoidLine = if (rejectedWords.isNotEmpty()) {
            "Do NOT repeat any of these words: ${rejectedWords.joinToString(", ")}\n"
        } else ""

        val prompt = buildString {
            appendLine("You help someone with aphasia find a common everyday English word from their clue. Ignore filler words like um, uh, well, you know.")
            appendLine("Suggest EXACTLY 3 real, common everyday English words. Never invent fake words.")
            appendLine("Reply with ONLY 3 numbered lines in this exact format and nothing else:")
            appendLine("1. Word | emoji | short meaning")
            appendLine("2. Word | emoji | short meaning")
            appendLine("3. Word | emoji | short meaning")
            appendLine()
            appendLine("Example:")
            appendLine("Clue: something you drink hot coffee out of")
            appendLine("1. Mug | ☕ | Cup with a handle")
            appendLine("2. Cup | 🥤 | Small drinking container")
            appendLine("3. Thermos | 🫖 | Keeps hot drinks warm")
            appendLine()
            if (namesBlock.isNotEmpty()) append(namesBlock)
            if (closeLine.isNotEmpty()) append(closeLine)
            if (avoidLine.isNotEmpty()) append(avoidLine)
            append("Clue: $userClues")
        }

        log("Querying offline brain (clue=${userClues.take(80)})...")
        val raw = runSessionQuery(engine, prompt)
        log("Raw response: ${raw.take(260).replace('\n', ' ')}")
        var results = parseCandidates(raw, rejectedWords)

        // If fewer than 3 valid words were returned, ask once more cleanly
        if (results.size < 3) {
            val already = (rejectedWords + results.map { it.word }).distinct()
            val needed = 3 - results.size
            val retryPrompt = buildString {
                appendLine("Give $needed more real, common everyday English words for this clue. Do NOT repeat: ${already.joinToString(", ")}.")
                appendLine("Reply ONLY with numbered lines: 1. Word | emoji | short meaning")
                append("Clue: $userClues")
            }
            val retryRaw = runSessionQuery(engine, retryPrompt)
            log("Retry response: ${retryRaw.take(200).replace('\n', ' ')}")
            val extra = parseCandidates(retryRaw, already)
            results = (results + extra).distinctBy { it.word.lowercase() }.take(3)
        }
        results
    }

    private fun parseCandidates(raw: String, rejected: List<String>): List<WordCandidate> {
        val rejectedSet = rejected.map { it.lowercase().trim() }.toSet()
        val result = mutableListOf<WordCandidate>()
        val seen = mutableSetOf<String>()

        fun addCandidate(rawWord: String, emoji: String, meaning: String) {
            val cleaned = rawWord
                .replace(Regex("\\*+"), "")
                .replace(Regex("^[\"'`\\s]+|[\"'`\\s.,:;!?-]+$"), "")
                .replace(Regex("\\{[^}]*\\}"), "")
                .replace(Regex("\\([^)]*\\)"), "")
                .trim()
            if (cleaned.isEmpty() || cleaned.length > 32) return
            val key = cleaned.lowercase()
            if (key in rejectedSet || key in seen) return
            if (key in setOf("word", "clue", "example", "none", "null", "n/a")) return
            seen.add(key)
            val word = cleaned.replaceFirstChar { it.uppercase() }
            val cleanEmoji = emoji.trim().ifBlank { "💬" }
            val cleanMeaning = meaning.replace(Regex("\\*+"), "").trim().take(60)
            result.add(WordCandidate(word = word, emoji = cleanEmoji, shortMeaning = cleanMeaning))
        }

        // 1. Primary: parse numbered/pipe lines ("1. Globe | 🌍 | Round map of Earth")
        val lines = raw.lines()
        for (rawLine in lines) {
            val line = rawLine.trim()
            if (line.isEmpty()) continue
            val stripped = line.replace(Regex("^\\s*(?:\\d+[.)]|[-•*])\\s*"), "").trim()
            if (stripped.isEmpty()) continue
            if (stripped.contains('|')) {
                val parts = stripped.split('|').map { it.trim() }
                val w = parts.getOrElse(0) { "" }
                val e = parts.getOrElse(1) { "💬" }
                val m = parts.getOrElse(2) { "" }
                addCandidate(w, e, m)
            } else if (Regex("^\\s*\\d+[.)]\\s+").containsMatchIn(line)) {
                // Fallback for "1. Globe - Round map of Earth" or "1. Globe: Round map"
                val splitDash = stripped.split(Regex("\\s+[-–—:]\\s+"), limit = 2)
                val w = splitDash[0].trim()
                val m = splitDash.getOrElse(1) { "" }.trim()
                addCandidate(w, "💬", m)
            }
            if (result.size >= 3) return result
        }

        // 2. Fallback: parse JSON array if model answered in JSON
        val start = raw.indexOf('[')
        val end = raw.lastIndexOf(']')
        if (start != -1 && end > start) {
            try {
                val arr = JSONArray(raw.substring(start, end + 1))
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    addCandidate(
                        obj.optString("word", ""),
                        obj.optString("emoji", "💬"),
                        obj.optString("shortMeaning", "")
                    )
                    if (result.size >= 3) break
                }
            } catch (e: Exception) {
                log("JSON fallback parse failed: ${e.message}")
            }
        }
        return result
    }

    @Synchronized
    fun close() {
        llm?.close()
        llm = null
    }
}
