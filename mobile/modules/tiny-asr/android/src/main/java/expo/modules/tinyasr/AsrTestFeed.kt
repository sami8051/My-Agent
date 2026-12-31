package expo.modules.tinyasr

import android.content.Context

/**
 * Debug-only hook for a build with EXPO_PUBLIC_ASR_TEST=1 (TASK-19T 3).
 *
 * A normal build has no AsrTestFeedImpl class, so open() returns null and the
 * WAV feed does not exist in the APK. When build.gradle sees
 * EXPO_PUBLIC_ASR_TEST=1 it adds `src/asrTest/java` to the source set, where
 * AsrTestFeedImpl.kt provides the real feed that reads a WAV file in place of
 * the microphone. The lookup is by name so the two builds can differ without
 * sharing a source file.
 */
internal object AsrTestFeed {
  fun open(ctx: Context): SampleSource? {
    return try {
      val cls = Class.forName("expo.modules.tinyasr.AsrTestFeedImplKt")
      cls.getMethod("open", Context::class.java).invoke(null, ctx) as? SampleSource
    } catch (_: Throwable) {
      null
    }
  }
}
