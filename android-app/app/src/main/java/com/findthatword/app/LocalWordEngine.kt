package com.findthatword.app

import android.content.Context
import com.google.mediapipe.tasks.genai.llminference.LlmInference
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

    suspend fun findWords(
        turns: List<ConversationTurn>,
        closeWords: List<String>,
        rejectedWords: List<String>,
        personalNames: List<PersonalName>
    ): List<WordCandidate> = withContext(Dispatchers.IO) {
        val engine = ensureLoaded()

        val namesBlock = if (personalNames.isEmpty()) "(None)" else {
            personalNames.joinToString("\n") { "- ${it.name}: ${it.clues}" }
        }

        val historyBlock = turns.joinToString("\n") { t ->
            if (t.isUser) "User: ${t.text}" else "Previously shown: ${t.text}"
        }

        val prompt = buildString {
            appendLine("You are a warm word-finding assistant helping someone recall a common everyday English word or personal name.")
            appendLine("The speaker often pauses or says 'um', 'uh', 'well', 'you know'. Ignore filler words and focus only on the meaning.")
            appendLine("RULES:")
            appendLine("1. Reply ONLY with a JSON array of 3 objects: [{\"word\":\"Globe\",\"emoji\":\"🌍\",\"shortMeaning\":\"Round model of the Earth\"}]")
            appendLine("2. ONLY suggest real, common everyday English words (or names from Personal Names). Never invent words.")
            appendLine("3. Put ONLY the clean capitalized word in \"word\".")
            if (closeWords.isNotEmpty()) {
                appendLine("4. VERY CLOSE words (stay right in this neighborhood): ${closeWords.joinToString(", ")}")
            }
            if (rejectedWords.isNotEmpty()) {
                appendLine("5. DO NOT repeat these already-shown words: ${rejectedWords.joinToString(", ")}")
            }
            appendLine("EXAMPLE: User: um like a map but spherical -> [{\"word\":\"Globe\",\"emoji\":\"🌍\",\"shortMeaning\":\"Round map of the Earth\"},{\"word\":\"Atlas\",\"emoji\":\"🗺️\",\"shortMeaning\":\"Book of maps\"},{\"word\":\"World\",\"emoji\":\"🌎\",\"shortMeaning\":\"Planet Earth\"}]")
            appendLine()
            appendLine("PERSONAL NAMES:")
            appendLine(namesBlock)
            appendLine()
            appendLine("CONVERSATION:")
            appendLine(historyBlock)
            appendLine()
            append("JSON array:")
        }

        log("Querying offline brain...")
        val raw = engine.generateResponse(prompt)
        log("Raw response length: ${raw.length}")
        parseCandidates(raw, rejectedWords)
    }

    private fun parseCandidates(raw: String, rejected: List<String>): List<WordCandidate> {
        val rejectedSet = rejected.map { it.lowercase().trim() }.toSet()
        val start = raw.indexOf('[')
        val end = raw.lastIndexOf(']')
        if (start == -1 || end <= start) {
            log("Could not find JSON array in model reply: ${raw.take(120)}")
            return emptyList()
        }
        val slice = raw.substring(start, end + 1)
        val arr = try {
            JSONArray(slice)
        } catch (e: Exception) {
            log("JSON parse failed: ${e.message} | raw=${raw.take(160)}")
            return emptyList()
        }
        val result = mutableListOf<WordCandidate>()
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val rawWord = obj.optString("word", "")
                .replace(Regex("\\{[^}]*\\}"), "")
                .replace(Regex("\\([^)]*\\)"), "")
                .trim()
            if (rawWord.isEmpty()) continue
            if (rawWord.lowercase() in rejectedSet) continue
            val word = rawWord.replaceFirstChar { it.uppercase() }
            result.add(
                WordCandidate(
                    word = word,
                    emoji = obj.optString("emoji", "💬").ifBlank { "💬" },
                    shortMeaning = obj.optString("shortMeaning", "").trim()
                )
            )
            if (result.size >= 3) break
        }
        return result
    }

    fun close() {
        llm?.close()
        llm = null
    }
}
