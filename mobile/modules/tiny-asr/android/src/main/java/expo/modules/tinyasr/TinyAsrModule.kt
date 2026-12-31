package expo.modules.tinyasr

import android.Manifest
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import androidx.core.content.ContextCompat
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import org.json.JSONArray
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

internal class SpeechException(message: String) : CodedException(message)

class StartOptions : Record {
  @Field val language: String = "auto"
}

private const val MAX_RECORDING_MS = 5 * 60_000L
private const val UNLOAD_DELAY_MS = 5 * 60_000L
private const val WAIT_LIMIT_MS = 60_000L

/**
 * TinyASR speech to text on the phone (TASK-19T 1).
 *
 * One worker thread of its own runs every engine and session call and is
 * pinned to the big cores with the thread count the header describes. Models
 * load when the microphone is first touched, stay for 5 minutes after use and
 * are freed on memory pressure. AudioRecord feeds a session straight from the
 * microphone: sound is never written to a file and never leaves the phone.
 */
class TinyAsrModule : Module() {
  private val context: Context?
    get() = appContext.reactContext?.applicationContext

  private val mainHandler = Handler(Looper.getMainLooper())
  private val nextId = AtomicInteger(0)

  // The one worker thread.
  private val workerLock = java.lang.Object()
  private var workerThread: HandlerThread? = null
  private var workerHandler: Handler? = null

  // Worker-thread state.
  private var engineHandle = 0L
  private var engineDir = ""
  private var sessionHandle = 0L
  private var tracker = SpeechTracker()
  private var source: SampleSource? = null

  // Cross-thread flags.
  @Volatile private var recording = false
  @Volatile private var stopRequested = false
  @Volatile private var cancelRequested = false
  @Volatile private var backgrounded = false
  @Volatile private var destroyed = false
  @Volatile private var unloadWhenIdle = false

  // Final words of the running (or just finished) session.
  private val finishLock = java.lang.Object()
  private var finished = true
  private var lastFinalText = ""

  private class StartGate {
    val lock = java.lang.Object()
    var done = false
    var id = 0
    var error: String? = null
  }

  private val unloadRunnable = Runnable { unloadEngine() }

  private val memoryCallback = object : ComponentCallbacks2 {
    override fun onTrimMemory(level: Int) {
      if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) requestUnload()
    }

    override fun onLowMemory() {
      requestUnload()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {}
  }

  override fun definition() = ModuleDefinition {
    Name("TinyAsr")

    Events("level", "text", "error", "interrupted")

    /** True when the native library is on this device. */
    Function("isAvailable") { TinyAsrNative.available }

    /** Starts one recording; resolves with its id once the microphone (or the test WAV) runs. */
    AsyncFunction("start") { options: StartOptions ->
      startSpeech(options.language)
    }

    /** Stops the microphone and resolves with the final text. */
    AsyncFunction("stop") {
      stopSpeech()
    }

    /** Stops the microphone and forgets the words. */
    AsyncFunction("cancel") {
      cancelSpeech()
    }

    OnCreate {
      try {
        context?.registerComponentCallbacks(memoryCallback)
      } catch (_: Throwable) {
      }
    }

    OnDestroy {
      destroyed = true
      cancelRequested = true
      stopRequested = true
      waitUntilFinished(WAIT_LIMIT_MS)
      try {
        context?.unregisterComponentCallbacks(memoryCallback)
      } catch (_: Throwable) {
      }
      var thread: HandlerThread? = null
      synchronized(workerLock) {
        workerHandler?.removeCallbacksAndMessages(null)
        thread = workerThread
        workerThread = null
        workerHandler = null
      }
      try {
        thread?.quitSafely()
        thread?.join(2000)
      } catch (_: Throwable) {
      }
      // The worker thread has ended; free the engine on this thread.
      if (engineHandle != 0L) {
        try {
          TinyAsrNative.engineFree(engineHandle)
        } catch (_: Throwable) {
        }
        engineHandle = 0L
        engineDir = ""
      }
    }

    // A recording never goes on in the background: free the microphone at once.
    OnActivityEntersBackground {
      backgrounded = true
    }
  }

  // -------------------------------------------------------------------------
  // worker thread
  // -------------------------------------------------------------------------

  private fun worker(): Handler {
    synchronized(workerLock) {
      var thread = workerThread
      if (thread == null || !thread.isAlive) {
        thread = HandlerThread("TinyAsrWorker")
        thread.start()
        workerThread = thread
        workerHandler = Handler(thread.looper)
      }
      return workerHandler!!
    }
  }

  private fun postEvent(name: String, payload: Map<String, Any?>) {
    if (destroyed) return
    mainHandler.post {
      try {
        sendEvent(name, payload)
      } catch (_: Throwable) {
      }
    }
  }

  // -------------------------------------------------------------------------
  // engine and models
  // -------------------------------------------------------------------------

  private fun ensureEngine(modelsDir: String) {
    if (engineHandle != 0L && engineDir == modelsDir) return
    if (engineHandle != 0L) {
      try {
        TinyAsrNative.engineFree(engineHandle)
      } catch (_: Throwable) {
      }
      engineHandle = 0L
      engineDir = ""
    }
    val handle = TinyAsrNative.engineNew(modelsDir.toByteArray(Charsets.UTF_8))
    if (handle == 0L) throw SpeechException("Speech to text could not be prepared on this phone.")
    engineHandle = handle
    engineDir = modelsDir
  }

  private fun unloadEngine() {
    if (engineHandle != 0L) {
      try {
        TinyAsrNative.engineUnload(engineHandle)
      } catch (_: Throwable) {
      }
    }
  }

  private fun requestUnload() {
    if (destroyed) return
    if (recording) {
      unloadWhenIdle = true
      return
    }
    try {
      val handler = worker()
      handler.removeCallbacks(unloadRunnable)
      handler.post(unloadRunnable)
    } catch (_: Throwable) {
    }
  }

  private fun afterSessionEnded() {
    if (unloadWhenIdle || destroyed) {
      unloadWhenIdle = false
      unloadEngine()
      return
    }
    try {
      val handler = worker()
      handler.removeCallbacks(unloadRunnable)
      handler.postDelayed(unloadRunnable, UNLOAD_DELAY_MS)
    } catch (_: Throwable) {
    }
  }

  private fun freeSession() {
    if (sessionHandle != 0L) {
      try {
        TinyAsrNative.sessionFree(sessionHandle)
      } catch (_: Throwable) {
      }
      sessionHandle = 0L
    }
  }

  private fun releaseSource() {
    val current = source
    source = null
    if (current != null) {
      try {
        current.close()
      } catch (_: Throwable) {
      }
    }
  }

  // -------------------------------------------------------------------------
  // start, stop, cancel
  // -------------------------------------------------------------------------

  private fun hasMicrophonePermission(ctx: Context): Boolean {
    return ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED
  }

  private fun startSpeech(language: String): Int {
    if (!TinyAsrNative.available) throw SpeechException("Speech to text is not available on this device.")
    val ctx = context ?: throw SpeechException("Speech to text is not available on this device.")
    if (!hasMicrophonePermission(ctx)) {
      throw SpeechException("Microphone access is off. Allow it in Android settings to record a voice message.")
    }
    val choice = if (language == "fa" || language == "en") language else "auto"
    // One session at a time: end a previous one before starting a new one.
    cancelSpeech()
    val id = nextId.incrementAndGet()
    val gate = StartGate()
    synchronized(finishLock) {
      finished = false
      lastFinalText = ""
    }
    stopRequested = false
    cancelRequested = false
    backgrounded = false
    worker().post {
      var started = false
      try {
        val modelsDir = ModelStore.ensureModels(ctx)
        ensureEngine(modelsDir)
        val choiceBytes = choice.toByteArray(Charsets.UTF_8)
        val error = TinyAsrNative.enginePrepare(engineHandle, choiceBytes)
        if (error != null) throw SpeechException(String(error, Charsets.UTF_8))
        if (!hasMicrophonePermission(ctx)) {
          throw SpeechException("Microphone access is off. Allow it in Android settings to record a voice message.")
        }
        val session = TinyAsrNative.sessionNew(engineHandle, choiceBytes)
        if (session == 0L) throw SpeechException("Speech to text could not start.")
        sessionHandle = session
        tracker = SpeechTracker()
        worker().removeCallbacks(unloadRunnable)
        recording = true
        // The start promise resolves before the first event goes out.
        synchronized(gate.lock) {
          gate.id = id
          gate.done = true
          gate.lock.notifyAll()
        }
        started = true
        runRecordingLoop(ctx, id, session)
      } catch (t: Throwable) {
        recording = false
        releaseSource()
        freeSession()
        synchronized(finishLock) {
          lastFinalText = ""
          finished = true
          finishLock.notifyAll()
        }
        val message = t.message ?: "Speech to text could not start."
        if (!started) {
          synchronized(gate.lock) {
            if (!gate.done) {
              gate.error = message
              gate.done = true
              gate.lock.notifyAll()
            }
          }
        } else {
          postEvent("error", mapOf("id" to id, "message" to message))
        }
      }
    }
    synchronized(gate.lock) {
      val deadline = SystemClock.elapsedRealtime() + WAIT_LIMIT_MS
      while (!gate.done) {
        val left = deadline - SystemClock.elapsedRealtime()
        if (left <= 0) break
        gate.lock.wait(min(left, 100L))
      }
      val error = gate.error
      if (error != null) throw SpeechException(error)
      return if (gate.id != 0) gate.id else id
    }
  }

  private fun waitUntilFinished(limitMs: Long) {
    synchronized(finishLock) {
      val deadline = SystemClock.elapsedRealtime() + limitMs
      while (!finished) {
        val left = deadline - SystemClock.elapsedRealtime()
        if (left <= 0) break
        finishLock.wait(min(left, 100L))
      }
    }
  }

  private fun stopSpeech(): String {
    stopRequested = true
    synchronized(finishLock) {
      val deadline = SystemClock.elapsedRealtime() + WAIT_LIMIT_MS
      while (!finished) {
        val left = deadline - SystemClock.elapsedRealtime()
        if (left <= 0) break
        finishLock.wait(min(left, 100L))
      }
      return lastFinalText
    }
  }

  private fun cancelSpeech() {
    cancelRequested = true
    stopRequested = true
    synchronized(finishLock) {
      val deadline = SystemClock.elapsedRealtime() + WAIT_LIMIT_MS
      while (!finished) {
        val left = deadline - SystemClock.elapsedRealtime()
        if (left <= 0) break
        finishLock.wait(min(left, 100L))
      }
      lastFinalText = ""
    }
  }

  // -------------------------------------------------------------------------
  // recording loop on the worker thread
  // -------------------------------------------------------------------------

  private fun openSource(ctx: Context): SampleSource {
    // Debug only: EXPO_PUBLIC_ASR_TEST=1 builds read a WAV file in place of the
    // microphone. The normal build has no feed class, so AsrTestFeed.open()
    // returns null and the WAV feed is not in the APK.
    if (BuildConfig.ASR_TEST) {
      val feed = AsrTestFeed.open(ctx)
      if (feed != null) return feed
    }
    return MicSource()
  }

  private fun runRecordingLoop(ctx: Context, id: Int, session: Long) {
    val pcm = FloatArray(CHUNK_SAMPLES)
    var totalSamples = 0L
    var lastLevelAt = 0L
    var lostMic = false
    try {
      val opened = openSource(ctx)
      source = opened
      opened.use { src ->
        while (!stopRequested && !cancelRequested && !backgrounded && !destroyed) {
          val count = src.read(pcm)
          if (count < 0) {
            lostMic = true
            break
          }
          if (count == 0) continue
          totalSamples += count
          val durationMs = totalSamples / 16
          if (durationMs >= MAX_RECORDING_MS) {
            stopRequested = true
            break
          }
          val events = TinyAsrNative.sessionPush(session, pcm, 0, count)
          if (events != null) emitTextEvents(id, String(events, Charsets.UTF_8))
          val now = SystemClock.elapsedRealtime()
          if (now - lastLevelAt >= 100) {
            lastLevelAt = now
            postEvent(
              "level",
              mapOf("id" to id, "level" to rmsDbfs(pcm, count), "durationMs" to durationMs),
            )
          }
          // Permission taken away ends the recording at once.
          if (!hasMicrophonePermission(ctx)) {
            lostMic = true
            break
          }
        }
      }
    } catch (t: Throwable) {
      lostMic = true
      if (!cancelRequested) {
        postEvent("error", mapOf("id" to id, "message" to (t.message ?: "Speech to text stopped.")))
      }
    } finally {
      releaseSource()
      recording = false
      if (cancelRequested) {
        freeSession()
        synchronized(finishLock) {
          lastFinalText = ""
          finished = true
          finishLock.notifyAll()
        }
      } else {
        // Finish the session: the last words (eou, replace, ...) come here.
        try {
          val events = TinyAsrNative.sessionFinish(session)
          if (events != null) emitTextEvents(id, String(events, Charsets.UTF_8))
        } catch (_: Throwable) {
        }
        val text = tracker.fullText
        freeSession()
        synchronized(finishLock) {
          lastFinalText = text
          finished = true
          finishLock.notifyAll()
        }
        if (lostMic) {
          postEvent("interrupted", mapOf("id" to id, "durationMs" to (totalSamples / 16)))
        }
      }
      afterSessionEnded()
    }
  }

  private fun emitTextEvents(id: Int, eventsJson: String) {
    try {
      val array = JSONArray(eventsJson)
      for (i in 0 until array.length()) {
        val event = array.optJSONObject(i) ?: continue
        val payload = tracker.apply(event)
        payload["id"] = id
        postEvent("text", payload)
      }
    } catch (_: Throwable) {
    }
  }

  private fun rmsDbfs(pcm: FloatArray, count: Int): Double {
    var sum = 0.0
    for (i in 0 until count) {
      val value = pcm[i].toDouble()
      sum += value * value
    }
    val rms = sqrt(if (count > 0) sum / count else 0.0)
    if (rms <= 1e-6) return -60.0
    val db = 20.0 * log10(rms)
    return max(-60.0, min(0.0, db))
  }
}
