package expo.modules.tinyasr

import org.json.JSONArray
import org.json.JSONObject

/**
 * Joins and tracks the words of the tinyasr.h text events:
 * commit (appended), replace (full-context words that supersede committed),
 * partial (open and tail words, not final yet) and eou (end of turn).
 * The same rules as src/lib/local-speech.ts; U+200C is kept unchanged.
 */
internal class SpeechTracker {
  var committed: String = ""
    private set
  var replaced: String = ""
    private set
  var open: String = ""
    private set

  /** The final words: settled (replaced or committed) plus open. */
  val fullText: String
    get() = joinParts(replaced.ifEmpty { committed }, open).trim()

  /** Applies one event and returns its payload for the JS text event. */
  fun apply(event: JSONObject): MutableMap<String, Any?> {
    val kind = event.optString("type")
    val payload = mutableMapOf<String, Any?>("kind" to kind)
    when (kind) {
      "commit" -> {
        val text = wordsText(event.optJSONArray("words"))
        committed = joinParts(replaced.ifEmpty { committed }, text)
        replaced = ""
        open = ""
        payload["text"] = text
      }
      "replace" -> {
        val text = wordsText(event.optJSONArray("words")).trim()
        replaced = text
        open = ""
        payload["text"] = text
      }
      "partial" -> {
        val openWords = wordsText(event.optJSONArray("open"))
        val tailWords = wordsText(event.optJSONArray("tail"))
        open = joinParts(openWords, tailWords)
        payload["open"] = openWords
        payload["tail"] = tailWords
      }
      "eou" -> {
        payload["at"] = event.optDouble("at", 0.0)
        payload["p"] = event.optDouble("p", 0.0)
      }
    }
    return payload
  }

  companion object {
    // Persian and common closing marks stay on the word before them.
    private val NO_SPACE_BEFORE = Regex("^[،؛؟!.,:;)\\]»…]")

    fun joinParts(vararg parts: String?): String {
      var out = ""
      for (raw in parts) {
        val part = raw?.trim().orEmpty()
        if (part.isEmpty()) continue
        if (out.isEmpty()) {
          out = part
          continue
        }
        out = if (NO_SPACE_BEFORE.containsMatchIn(part)) out + part else "$out $part"
      }
      return out
    }

    /** Words of a tinyasr.h word array ([{"text":"Hello,","start":..,"end":..}]) as one text. */
    fun wordsText(words: JSONArray?): String {
      if (words == null) return ""
      val parts = ArrayList<String>(words.length())
      for (i in 0 until words.length()) {
        val word = words.optJSONObject(i) ?: continue
        val text = word.optString("text", "")
        if (text.isNotEmpty()) parts.add(text)
      }
      return joinParts(*parts.toTypedArray())
    }
  }
}
