package expo.modules.tinyasr

import android.content.Context
import android.content.res.AssetManager
import java.io.File

/**
 * Copies the speech models from the app assets into the app's own folder once
 * (checked by size and model version, written to a temporary name and then
 * renamed), because the engine loads from a path (TASK-19T 1).
 */
internal object ModelStore {
  // Version of the model folder: a new TinyASR commit or new model files bump it.
  private const val MODEL_VERSION = 1
  private val FILES = listOf("fa.tzf", "en-fa.tzf", "silero_vad.onnx", "tinypar.tpar", "tinylid.bin")

  @Volatile
  private var readyDir: String? = null

  @Synchronized
  fun ensureModels(context: Context): String {
    readyDir?.let { dir ->
      if (FILES.all { File(dir, it).isFile }) return dir
    }
    val base = File(context.filesDir, "tinyasr/models-v$MODEL_VERSION")
    if (!base.exists() && !base.mkdirs()) {
      throw SpeechException("The speech models could not be prepared.")
    }
    val assets = context.assets
    for (name in FILES) {
      val target = File(base, name)
      val expected = assetSize(assets, name)
      if (target.isFile && expected > 0 && target.length() == expected) continue
      val temp = File(base, "$name.tmp")
      if (temp.exists()) temp.delete()
      try {
        assets.open(name).use { input ->
          temp.outputStream().use { output -> input.copyTo(output, 64 * 1024) }
        }
      } catch (t: Throwable) {
        temp.delete()
        throw SpeechException("The speech model $name is missing from this app.")
      }
      if (expected > 0 && temp.length() != expected) {
        temp.delete()
        throw SpeechException("The speech model $name is incomplete.")
      }
      if (target.exists() && !target.delete()) {
        temp.delete()
        throw SpeechException("The speech model $name could not be replaced.")
      }
      if (!temp.renameTo(target)) {
        temp.delete()
        throw SpeechException("The speech model $name could not be saved.")
      }
    }
    readyDir = base.absolutePath
    return base.absolutePath
  }

  /** Length of an uncompressed asset; -1 when it cannot be read directly. */
  private fun assetSize(assets: AssetManager, name: String): Long {
    return try {
      assets.openFd(name).use { it.length }
    } catch (t: Throwable) {
      -1L
    }
  }
}
