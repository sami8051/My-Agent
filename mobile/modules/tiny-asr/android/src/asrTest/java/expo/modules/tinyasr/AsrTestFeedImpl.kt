package expo.modules.tinyasr

import android.content.Context
import java.io.File
import java.io.RandomAccessFile

/**
 * Test only: a build with EXPO_PUBLIC_ASR_TEST=1 reads `files/asr-test.wav` of
 * the app in real time in place of the microphone. This directory is only put
 * on the source set of such a build (see build.gradle); the normal build
 * has no such class; AsrTestFeed.open() then returns null.
 */
fun open(ctx: Context): SampleSource = WavSource(openTestWav(ctx))

private fun openTestWav(ctx: Context): File {
  val file = File(ctx.filesDir, "files/asr-test.wav")
  if (file.isFile) return file
  try {
    val asset = ctx.assets.open("files/asr-test.wav")
    val copy = File(ctx.cacheDir, "asr-test.wav")
    asset.use { input -> copy.outputStream().use { output -> input.copyTo(output) } }
    return copy
  } catch (_: Throwable) {
    throw SpeechException("The test sound was not found at files/asr-test.wav.")
  }
}

/**
 * Reads a WAV file in real time in place of the microphone; after the end it
 * feeds silence, so the recording stays open until Stop, Done or Cancel.
 * 16 kHz mono 16-bit PCM.
 */
internal class WavSource(file: File) : SampleSource {
  private val raf = RandomAccessFile(file, "r")
  private var dataPos: Long = 0
  private var dataSize: Long = 0
  private var playedSamples: Long = 0
  private val startedNanos = System.nanoTime()

  init {
    try {
      val header = ByteArray(12)
      raf.readFully(header)
      if (ascii(header, 0) != "RIFF" || ascii(header, 8) != "WAVE") {
        throw SpeechException("The test sound is not a WAV file.")
      }
      val chunk = ByteArray(8)
      var format = 0
      var channels = 0
      var rate = 0
      var bits = 0
      while (true) {
        raf.readFully(chunk)
        val id = ascii(chunk, 0)
        val size = (chunk[4].toLong() and 0xFF) or
          ((chunk[5].toLong() and 0xFF) shl 8) or
          ((chunk[6].toLong() and 0xFF) shl 16) or
          ((chunk[7].toLong() and 0xFF) shl 24)
        when (id) {
          "fmt " -> {
            val fmt = ByteArray(size.toInt())
            raf.readFully(fmt)
            format = le16(fmt, 0)
            channels = le16(fmt, 2)
            rate = (fmt[4].toInt() and 0xFF) or ((fmt[5].toInt() and 0xFF) shl 8) or
              ((fmt[6].toInt() and 0xFF) shl 16) or ((fmt[7].toInt() and 0xFF) shl 24)
            bits = le16(fmt, 14)
            if (size % 2L == 1L) raf.seek(raf.filePointer + 1)
          }
          "data" -> {
            dataPos = raf.filePointer
            dataSize = size
            break
          }
          else -> raf.seek(raf.filePointer + size + (size % 2L))
        }
      }
      if (format != 1 || channels != 1 || rate != SAMPLE_RATE || bits != 16) {
        throw SpeechException("The test sound must be 16 kHz mono 16-bit PCM WAV.")
      }
      raf.seek(dataPos)
    } catch (t: Throwable) {
      try {
        raf.close()
      } catch (_: Throwable) {
      }
      throw if (t is SpeechException) t else SpeechException("The test sound could not be read.")
    }
  }

  override fun read(buffer: FloatArray): Int {
    val n = buffer.size
    var filled = 0
    if (dataPos < dataSize) {
      val bytes = minOf(n * 2L, dataSize - dataPos).toInt()
      val raw = ByteArray(bytes)
      raf.seek(dataPos)
      raf.readFully(raw, 0, bytes)
      dataPos += bytes
      filled = bytes / 2
      for (i in 0 until filled) {
        val lo = raw[i * 2].toInt() and 0xFF
        val hi = raw[i * 2 + 1].toInt()
        buffer[i] = (((hi shl 8) or lo).toShort()) / 32768f
      }
    }
    for (i in filled until n) buffer[i] = 0f
    playedSamples += n
    val targetNanos = playedSamples * 1_000_000_000L / SAMPLE_RATE
    val elapsed = System.nanoTime() - startedNanos
    if (targetNanos > elapsed) {
      val waitMs = (targetNanos - elapsed) / 1_000_000L
      if (waitMs > 0) Thread.sleep(waitMs)
    }
    return n
  }

  override fun close() {
    try {
      raf.close()
    } catch (_: Throwable) {
    }
  }

  private fun ascii(bytes: ByteArray, offset: Int): String {
    return String(bytes, offset, 4, Charsets.US_ASCII)
  }

  private fun le16(bytes: ByteArray, offset: Int): Int {
    return (bytes[offset].toInt() and 0xFF) or ((bytes[offset + 1].toInt() and 0xFF) shl 8)
  }
}
