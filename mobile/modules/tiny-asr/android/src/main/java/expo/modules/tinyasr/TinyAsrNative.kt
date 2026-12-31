package expo.modules.tinyasr

/**
 * The JNI side of TinyASR (modules/tiny-asr/android/src/main/cpp/tinyasr_jni.c).
 * Strings and JSON cross as UTF-8 byte arrays, so Persian text with U+200C
 * arrives unchanged. Every call runs on the module's one worker thread.
 */
internal object TinyAsrNative {
  val available: Boolean = try {
    System.loadLibrary("tinyasr_jni")
    true
  } catch (t: Throwable) {
    false
  }

  external fun version(): Int

  external fun engineNew(modelsDir: ByteArray): Long

  /** Null on success, or the UTF-8 error text. */
  external fun enginePrepare(engine: Long, choice: ByteArray): ByteArray?

  external fun engineUnload(engine: Long)

  external fun engineFree(engine: Long)

  external fun sessionNew(engine: Long, choice: ByteArray): Long

  /** UTF-8 JSON bytes of the events array, or null when there are no events. */
  external fun sessionPush(session: Long, pcm: FloatArray, offset: Int, count: Int): ByteArray?

  /** UTF-8 JSON bytes of the finish events, or null. */
  external fun sessionFinish(session: Long): ByteArray?

  external fun sessionFree(session: Long)
}
