package expo.modules.tinyasr

import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import java.io.Closeable

/** Mono 16 kHz float audio in [-1, 1], in real time. */
interface SampleSource : Closeable {
  /** Fills up to buffer.size samples. Returns the count, or -1 when the microphone is lost. */
  fun read(buffer: FloatArray): Int
}

/** The microphone: AudioRecord, mono, 16 kHz, VOICE_RECOGNITION. Nothing is written to a file. */
internal class MicSource : SampleSource {
  private val recorder: AudioRecord
  private val shorts = ShortArray(CHUNK_SAMPLES)

  init {
    val minBytes = AudioRecord.getMinBufferSize(
      SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
    )
    if (minBytes <= 0) throw SpeechException("The microphone could not be started.")
    val bufferBytes = maxOf(minBytes, CHUNK_SAMPLES * 2 * 4)
    recorder = AudioRecord(
      MediaRecorder.AudioSource.VOICE_RECOGNITION,
      SAMPLE_RATE,
      AudioFormat.CHANNEL_IN_MONO,
      AudioFormat.ENCODING_PCM_16BIT,
      bufferBytes,
    )
    if (recorder.state != AudioRecord.STATE_INITIALIZED) {
      recorder.release()
      throw SpeechException("The microphone could not be started.")
    }
    recorder.startRecording()
    if (recorder.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
      recorder.release()
      throw SpeechException("The microphone could not be started.")
    }
  }

  override fun read(buffer: FloatArray): Int {
    if (buffer.size != shorts.size) return -1
    val n = recorder.read(shorts, 0, shorts.size)
    if (n < 0) return -1
    for (i in 0 until n) buffer[i] = shorts[i] / 32768f
    return n
  }

  override fun close() {
    try {
      if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) recorder.stop()
    } catch (_: Throwable) {
    }
    try {
      recorder.release()
    } catch (_: Throwable) {
    }
  }
}

internal const val SAMPLE_RATE = 16000
internal const val CHUNK_SAMPLES = 1600
