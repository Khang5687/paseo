package expo.modules.twowayaudio

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import android.content.Context
import android.util.Log
import java.nio.FloatBuffer
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * "Hey Jarvis" (openWakeWord 0.6.0 hey_jarvis_v0.1) fed from the voice capture, so it hears the
 * same echo-cancelled VOICE_COMMUNICATION audio, and the earbud mic, that voice uses.
 *
 * The pipeline is the one in packages/app/src/voice/wake-word/wake-word-pipeline.ts, ported from
 * msnilsen/openwakeword-android (Apache-2.0) and checked against the openWakeWord reference:
 * every 80 ms frame, melspectrogram(last 480 samples + frame) / 10 + 2 gives 8 rows, the last 76
 * rows give one embedding, the last 16 embeddings give the score. That library opens its own
 * AudioRecord, so only its pipeline is reused here.
 *
 * Scoring runs on its own thread; the capture thread only copies samples in.
 */
class WakeWordDetector(private val context: Context) {
    companion object {
        private const val TAG = "WakeWordDetector"
        private const val FRAME = 1280
        private const val CONTEXT = 480
        private const val MEL_BINS = 32
        private const val MEL_ROWS = 76
        private const val EMBEDDING = 96
        private const val FEATURES = 16
        // Frames waiting beyond this are dropped so a slow phone never answers seconds late.
        private const val MAX_QUEUED_FRAMES = 12
        private const val REFRACTORY_SAMPLES = 32000L // 2 s: one "Hey Jarvis" fires once
        private const val ASSET_DIR = "wakeword"
    }

    data class Hit(val score: Float, val lagMs: Long)

    data class Stats(val frames: Long, val averageMs: Double, val maxMs: Double, val dropped: Long)

    var onHit: ((Hit) -> Unit)? = null

    /**
     * Scoring threw: the detector has turned itself off. Called on the scoring thread, once per
     * start. A JNI abort (a stripped ONNX Runtime class) kills the process before this can run.
     */
    var onError: ((String) -> Unit)? = null

    /** Why the last start or scoring run failed; null until one does. */
    @Volatile var lastError: String? = null
        private set

    @Volatile var threshold = 0.5f
    @Volatile var enabled = false
        private set

    private var env: OrtEnvironment? = null
    private var melSession: OrtSession? = null
    private var embeddingSession: OrtSession? = null
    private var classifierSession: OrtSession? = null
    private var classifierInput = ""
    private var executor: ExecutorService? = null
    private val queued = AtomicInteger(0)

    // Capture thread state.
    private var pending = ShortArray(FRAME)
    private var pendingLength = 0
    @Volatile private var capturedSamples = 0L
    @Volatile private var generation = 0

    // Scoring thread state.
    private val input = FloatArray(CONTEXT + FRAME)
    private val mel = FloatArray(MEL_ROWS * MEL_BINS)
    private val features = FloatArray(FEATURES * EMBEDDING)
    private var realEmbeddings = 0
    private var lastHitAt = Long.MIN_VALUE / 2
    private var frames = 0L
    private var totalNanos = 0L
    private var maxNanos = 0L
    private var dropped = 0L

    /** Loads the models the first time; false when they cannot load (the app hides the wake word). */
    @Synchronized
    fun start(threshold: Float): Boolean {
        this.threshold = threshold
        if (enabled) return true
        try {
            if (melSession == null) loadModels()
        } catch (e: Throwable) {
            // Throwable, not Exception: a missing native library or class is an Error
            // (UnsatisfiedLinkError, NoClassDefFoundError) and would kill the JS thread.
            Log.e(TAG, "Wake word models failed to load", e)
            lastError = describe("load", e)
            release()
            return false
        }
        generation += 1
        pendingLength = 0
        capturedSamples = 0L
        queued.set(0)
        val runGeneration = generation
        executor = Executors.newSingleThreadExecutor { r ->
            Thread(r, "PaseoWakeWord").apply { priority = Thread.NORM_PRIORITY - 1 }
        }
        executor?.execute { resetScoring(runGeneration) }
        enabled = true
        return true
    }

    @Synchronized
    fun stop() {
        if (!enabled) return
        enabled = false
        val cost = stats()
        Log.i(TAG, "Stopped: frames=${cost.frames} avgMs=${"%.2f".format(cost.averageMs)} dropped=${cost.dropped}")
        generation += 1
        executor?.shutdownNow()
        executor = null
    }

    @Synchronized
    fun release() {
        stop()
        try {
            classifierSession?.close()
            embeddingSession?.close()
            melSession?.close()
        } catch (e: Exception) {
            Log.w(TAG, "Error closing wake word sessions", e)
        }
        classifierSession = null
        embeddingSession = null
        melSession = null
    }

    fun stats(): Stats = synchronized(this) {
        Stats(frames, if (frames == 0L) 0.0 else totalNanos / 1e6 / frames, maxNanos / 1e6, dropped)
    }

    /** Called on the capture thread with little-endian PCM16 mono 16 kHz. */
    fun feed(data: ByteArray, length: Int) {
        if (!enabled) return
        val samples = length / 2
        for (i in 0 until samples) {
            val lo = data[i * 2].toInt() and 0xff
            val hi = data[i * 2 + 1].toInt()
            pending[pendingLength] = ((hi shl 8) or lo).toShort()
            pendingLength += 1
            if (pendingLength == FRAME) {
                val frame = pending
                pending = ShortArray(FRAME)
                pendingLength = 0
                capturedSamples += FRAME
                submit(frame, capturedSamples)
            }
        }
    }

    private fun submit(frame: ShortArray, endSample: Long) {
        val pool = executor ?: return
        if (queued.get() >= MAX_QUEUED_FRAMES) {
            synchronized(this) { dropped += 1 }
            return
        }
        queued.incrementAndGet()
        val runGeneration = generation
        try {
            pool.execute {
                queued.decrementAndGet()
                if (runGeneration == generation) score(frame, endSample, runGeneration)
            }
        } catch (_: Exception) {
            queued.decrementAndGet()
        }
    }

    private fun describe(step: String, e: Throwable): String =
        "$step: ${e.javaClass.name}: ${e.message ?: "no message"}"

    /** Scoring failed on the scoring thread: turn the detector off and tell the app, once per run. */
    private fun fail(runGeneration: Int, e: Throwable) {
        val message = synchronized(this) {
            if (runGeneration != generation || !enabled) return
            Log.e(TAG, "Wake word scoring failed; turning the wake word off", e)
            describe("score", e).also {
                lastError = it
                stop()
            }
        }
        onError?.invoke(message)
    }

    private fun loadModels() {
        val ortEnv = OrtEnvironment.getEnvironment()
        val options = OrtSession.SessionOptions().apply {
            setIntraOpNumThreads(1)
            setInterOpNumThreads(1)
        }
        env = ortEnv
        melSession = ortEnv.createSession(readAsset("melspectrogram.onnx"), options)
        embeddingSession = ortEnv.createSession(readAsset("embedding_model.onnx"), options)
        classifierSession = ortEnv.createSession(readAsset("hey_jarvis_v0.1.onnx"), options).also {
            classifierInput = it.inputNames.first()
        }
    }

    private fun readAsset(name: String): ByteArray =
        context.assets.open("$ASSET_DIR/$name").use { it.readBytes() }

    private fun resetScoring(runGeneration: Int) {
        if (runGeneration != generation) return
        input.fill(0f)
        mel.fill(1f)
        features.fill(0f)
        realEmbeddings = 0
        lastHitAt = Long.MIN_VALUE / 2
    }

    private fun score(frame: ShortArray, endSample: Long, runGeneration: Int) {
        val ortEnv = env ?: return
        val started = System.nanoTime()
        try {
            System.arraycopy(input, FRAME, input, 0, CONTEXT)
            for (i in 0 until FRAME) input[CONTEXT + i] = frame[i].toFloat()

            val rows = OnnxTensor.createTensor(
                ortEnv, FloatBuffer.wrap(input), longArrayOf(1, (CONTEXT + FRAME).toLong())
            ).use { tensor ->
                melSession!!.run(mapOf("input" to tensor)).use { result ->
                    val buffer = (result[0] as OnnxTensor).floatBuffer
                    FloatArray(buffer.remaining()).also { buffer.get(it) }
                }
            }
            val newRows = minOf(MEL_ROWS, rows.size / MEL_BINS)
            System.arraycopy(mel, newRows * MEL_BINS, mel, 0, (MEL_ROWS - newRows) * MEL_BINS)
            val start = (MEL_ROWS - newRows) * MEL_BINS
            for (i in 0 until newRows * MEL_BINS) mel[start + i] = rows[i] / 10f + 2f

            val embedding = OnnxTensor.createTensor(
                ortEnv, FloatBuffer.wrap(mel), longArrayOf(1, MEL_ROWS.toLong(), MEL_BINS.toLong(), 1)
            ).use { tensor ->
                embeddingSession!!.run(mapOf("input_1" to tensor)).use { result ->
                    val buffer = (result[0] as OnnxTensor).floatBuffer
                    FloatArray(EMBEDDING).also { buffer.get(it) }
                }
            }
            System.arraycopy(features, EMBEDDING, features, 0, (FEATURES - 1) * EMBEDDING)
            System.arraycopy(embedding, 0, features, (FEATURES - 1) * EMBEDDING, EMBEDDING)
            realEmbeddings = minOf(FEATURES, realEmbeddings + 1)
            if (realEmbeddings < FEATURES) return

            val score = OnnxTensor.createTensor(
                ortEnv, FloatBuffer.wrap(features), longArrayOf(1, FEATURES.toLong(), EMBEDDING.toLong())
            ).use { tensor ->
                classifierSession!!.run(mapOf(classifierInput to tensor)).use { result ->
                    (result[0] as OnnxTensor).floatBuffer.get(0)
                }
            }
            if (score >= threshold && endSample - lastHitAt >= REFRACTORY_SAMPLES &&
                runGeneration == generation
            ) {
                lastHitAt = endSample
                val lagMs = (capturedSamples - endSample).coerceAtLeast(0L) / 16
                val cost = stats()
                Log.i(
                    TAG,
                    "Hey Jarvis score=$score lagMs=$lagMs frames=${cost.frames} " +
                        "avgMs=${"%.2f".format(cost.averageMs)} maxMs=${"%.2f".format(cost.maxMs)} " +
                        "dropped=${cost.dropped}"
                )
                onHit?.invoke(Hit(score, lagMs))
            }
        } catch (e: Throwable) {
            fail(runGeneration, e)
        } finally {
            val elapsed = System.nanoTime() - started
            synchronized(this) {
                frames += 1
                totalNanos += elapsed
                if (elapsed > maxNanos) maxNanos = elapsed
            }
        }
    }
}
