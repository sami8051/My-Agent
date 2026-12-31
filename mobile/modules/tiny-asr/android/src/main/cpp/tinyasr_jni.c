// Thin JNI layer of the TinyASR Expo module (TASK-19T).
// All calls run on the module's one worker thread, pinned to the big cores.
// JSON event strings are UTF-8: they cross JNI as byte arrays, never through
// the Modified UTF-8 string functions, so Persian text with U+200C arrives unchanged.

#define _GNU_SOURCE
#include <jni.h>
#include <android/log.h>
#include <sched.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "tinyasr.h"
#include "tinylid.h"

#define TAG "TinyAsrJni"
#define LOGD(...) __android_log_print(ANDROID_LOG_DEBUG, TAG, __VA_ARGS__)
#define ERR_LEN 512
// Two seconds of 16 kHz speech for tinylid_detect; those samples are pushed into the session afterwards.
#define LID_SAMPLES 32000
#define SPEECH_CANDIDATES "fa,en"

typedef struct {
  char *dir;
  char *path_fa;
  char *path_enfa;
  char *path_vad;
  char *path_para;
  char *path_lid;
  tinyasr_models *model;
  char model_lang[8];
  TinylidModel *lid;
  int big_cores;
  int pinned;
} Engine;

typedef struct {
  Engine *engine;
  char choice[8];
  char lang[32];
  tinyasr_session *asr;
  int resolved;
  int finished;
  float *pre;
  size_t pre_len;
  size_t pre_cap;
} Session;

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

static int pin_to_big_cores(void) {
  int cap[CPU_SETSIZE], n = 0, max = 0, big = 0;
  for (; n < CPU_SETSIZE; n++) {
    char path[64];
    snprintf(path, sizeof path, "/sys/devices/system/cpu/cpu%d/cpu_capacity", n);
    FILE *f = fopen(path, "r");
    if (f == NULL) break;
    if (fscanf(f, "%d", &cap[n]) != 1) cap[n] = 0;
    fclose(f);
    if (cap[n] > max) max = cap[n];
  }
  cpu_set_t set;
  CPU_ZERO(&set);
  for (int i = 0; i < n; i++) {
    if (max > 0 && cap[i] * 10 >= max * 9) {
      CPU_SET(i, &set);
      big++;
    }
  }
  if (big > 0) {
    if (sched_setaffinity(0, sizeof set, &set) != 0) {
      LOGD("sched_setaffinity failed");
    }
  }
  return big;
}

static char *jbytes_to_c(JNIEnv *env, jbyteArray arr) {
  if (arr == NULL) return NULL;
  jsize len = (*env)->GetArrayLength(env, arr);
  char *s = (char *) malloc((size_t) len + 1);
  if (s == NULL) return NULL;
  if (len > 0) (*env)->GetByteArrayRegion(env, arr, 0, len, (jbyte *) s);
  s[len] = 0;
  return s;
}

static jbyteArray to_jbytes(JNIEnv *env, const char *data, size_t len) {
  if (data == NULL) return NULL;
  jbyteArray arr = (*env)->NewByteArray(env, (jsize) len);
  if (arr == NULL) return NULL;
  if (len > 0) (*env)->SetByteArrayRegion(env, arr, 0, (jsize) len, (const jbyte *) data);
  return arr;
}

static jbyteArray error_bytes(JNIEnv *env, const char *message) {
  if (message == NULL) return NULL;
  return to_jbytes(env, message, strlen(message));
}

static char *dup_path(const char *dir, const char *name) {
  size_t need = strlen(dir) + strlen(name) + 2;
  char *out = (char *) malloc(need);
  if (out == NULL) return NULL;
  snprintf(out, need, "%s/%s", dir, name);
  return out;
}

static uint8_t *read_file_bytes(const char *path, size_t *out_len) {
  FILE *f = fopen(path, "rb");
  if (f == NULL) return NULL;
  if (fseek(f, 0, SEEK_END) != 0) {
    fclose(f);
    return NULL;
  }
  long size = ftell(f);
  if (size <= 0 || fseek(f, 0, SEEK_SET) != 0) {
    fclose(f);
    return NULL;
  }
  uint8_t *buf = (uint8_t *) malloc((size_t) size);
  if (buf == NULL) {
    fclose(f);
    return NULL;
  }
  size_t got = fread(buf, 1, (size_t) size, f);
  fclose(f);
  if (got != (size_t) size) {
    free(buf);
    return NULL;
  }
  *out_len = got;
  return buf;
}

// Appends the elements of a JSON array string to the output list.
static int append_json(char **out, size_t *len, size_t *cap, const char *json) {
  if (json == NULL) return 1;
  const char *b = strchr(json, '[');
  if (b == NULL) return 1;
  const char *e = strrchr(json, ']');
  if (e == NULL || e <= b + 1) return 1;
  size_t n = (size_t) (e - (b + 1));
  size_t i = 0;
  while (i < n && (b[1 + i] == ' ' || b[1 + i] == '\n' || b[1 + i] == '\t' || b[1 + i] == '\r')) i++;
  if (i >= n) return 1;
  size_t need = *len + n + 2;
  if (need > *cap) {
    size_t nc = *cap > 0 ? *cap * 2 : 256;
    while (nc < need) nc *= 2;
    char *grown = (char *) realloc(*out, nc);
    if (grown == NULL) return 0;
    *out = grown;
    *cap = nc;
  }
  if (*len > 0) (*out)[(*len)++] = ',';
  memcpy(*out + *len, b + 1, n);
  *len += n;
  (*out)[*len] = 0;
  return 1;
}

static jbyteArray events_result(JNIEnv *env, char *buf, size_t len) {
  if (buf == NULL || len == 0) {
    free(buf);
    return NULL;
  }
  char *full = (char *) malloc(len + 3);
  if (full == NULL) {
    free(buf);
    return NULL;
  }
  full[0] = '[';
  memcpy(full + 1, buf, len);
  full[len + 1] = ']';
  full[len + 2] = 0;
  jbyteArray arr = to_jbytes(env, full, len + 2);
  free(full);
  free(buf);
  return arr;
}

// ---------------------------------------------------------------------------
// models
// ---------------------------------------------------------------------------

static int ensure_model(Engine *e, const char *lang, char *err, size_t err_len) {
  if (e->model != NULL && strcmp(e->model_lang, lang) == 0) return 1;
  if (e->model != NULL) {
    tinyasr_free(e->model);
    e->model = NULL;
    e->model_lang[0] = 0;
  }
  const char *path = strcmp(lang, "en") == 0 ? e->path_enfa : e->path_fa;
  char local_err[ERR_LEN];
  local_err[0] = 0;
  tinyasr_models *m = tinyasr_load_file(path, e->path_vad, local_err, sizeof local_err);
  if (m == NULL) {
    snprintf(err, err_len, "%s", local_err[0] != 0 ? local_err : "The speech model could not be loaded.");
    return 0;
  }
  char para_err[ERR_LEN];
  para_err[0] = 0;
  if (tinyasr_set_para_file(m, e->path_para, para_err, sizeof para_err) != 1) {
    // The paragraph model is optional: recognition goes on without line breaks.
    LOGD("tinypar not loaded: %s", para_err[0] != 0 ? para_err : "unknown reason");
  }
  uint32_t threads = e->big_cores > 0 ? (uint32_t) e->big_cores : 1;
  tinyasr_set_threads(m, threads);
  e->model = m;
  snprintf(e->model_lang, sizeof e->model_lang, "%s", lang);
  return 1;
}

static int ensure_lid(Engine *e, char *err, size_t err_len) {
  if (e->lid != NULL) return 1;
  size_t model_len = 0;
  uint8_t *model = read_file_bytes(e->path_lid, &model_len);
  if (model == NULL) {
    snprintf(err, err_len, "The language file is missing.");
    return 0;
  }
  TinylidModel *lid = tinylid_load(model, model_len);
  free(model);
  if (lid == NULL) {
    snprintf(err, err_len, "The language file could not be loaded.");
    return 0;
  }
  size_t vad_len = 0;
  uint8_t *vad = read_file_bytes(e->path_vad, &vad_len);
  if (vad != NULL) {
    if (tinylid_set_vad(lid, vad, vad_len) != 0) LOGD("tinylid_set_vad failed");
    free(vad);
  }
  tinylid_set_threads(lid, e->big_cores > 0 ? (uint32_t) e->big_cores : 1);
  e->lid = lid;
  return 1;
}

static void engine_unload_internal(Engine *e) {
  if (e->model != NULL) {
    tinyasr_free(e->model);
    e->model = NULL;
    e->model_lang[0] = 0;
  }
  if (e->lid != NULL) {
    tinylid_free(e->lid);
    e->lid = NULL;
  }
}

static void engine_destroy(Engine *e) {
  if (e == NULL) return;
  engine_unload_internal(e);
  free(e->dir);
  free(e->path_fa);
  free(e->path_enfa);
  free(e->path_vad);
  free(e->path_para);
  free(e->path_lid);
  free(e);
}

// ---------------------------------------------------------------------------
// sessions
// ---------------------------------------------------------------------------

static int append_pre(Session *s, const float *pcm, size_t n) {
  if (s->pre_len + n > s->pre_cap) {
    size_t nc = s->pre_cap > 0 ? s->pre_cap * 2 : 4096;
    while (nc < s->pre_len + n) nc *= 2;
    float *grown = (float *) realloc(s->pre, nc * sizeof(float));
    if (grown == NULL) return 0;
    s->pre = grown;
    s->pre_cap = nc;
  }
  memcpy(s->pre + s->pre_len, pcm, n * sizeof(float));
  s->pre_len += n;
  return 1;
}

static int session_resolve(Session *s, char *err, size_t err_len) {
  Engine *e = s->engine;
  const char *lang = NULL;
  if (strcmp(s->choice, "fa") == 0) {
    lang = "fa";
  } else if (strcmp(s->choice, "en") == 0) {
    lang = "en";
  } else {
    // Automatic: tinylid picks Persian or English from the first two seconds of speech.
    if (!ensure_lid(e, err, err_len)) return 0;
    char detected[32];
    detected[0] = 0;
    float p = 0.0f;
    int32_t r = -1;
    if (s->pre_len > 0) {
      r = tinylid_detect(e->lid, s->pre, s->pre_len, SPEECH_CANDIDATES, detected, sizeof detected, &p);
    }
    if (r == 1 && strncmp(detected, "en", 2) == 0) {
      lang = "en";
    } else {
      lang = "fa";
    }
    LOGD("tinylid r=%d detected=%s p=%.2f lang=%s", (int) r, detected, p, lang);
  }
  if (!ensure_model(e, lang, err, err_len)) return 0;
  char serr[ERR_LEN];
  serr[0] = 0;
  tinyasr_session *asr = tinyasr_session_new(e->model, lang, NULL, 0, 0, serr, sizeof serr);
  if (asr == NULL) {
    snprintf(err, err_len, "%s", serr[0] != 0 ? serr : "Speech to text could not start.");
    return 0;
  }
  s->asr = asr;
  s->resolved = 1;
  snprintf(s->lang, sizeof s->lang, "%s", lang);
  return 1;
}

// ---------------------------------------------------------------------------
// JNI functions (class expo.modules.tinyasr.TinyAsrNative)
// ---------------------------------------------------------------------------

JNIEXPORT jint JNICALL Java_expo_modules_tinyasr_TinyAsrNative_version(JNIEnv *env, jobject thiz) {
  (void) env;
  (void) thiz;
  return (jint) tinyasr_version();
}

JNIEXPORT jlong JNICALL Java_expo_modules_tinyasr_TinyAsrNative_engineNew(JNIEnv *env, jobject thiz, jbyteArray dirBytes) {
  (void) thiz;
  char *dir = jbytes_to_c(env, dirBytes);
  if (dir == NULL || dir[0] == 0) {
    free(dir);
    return 0;
  }
  Engine *e = (Engine *) calloc(1, sizeof(Engine));
  if (e == NULL) {
    free(dir);
    return 0;
  }
  e->dir = dir;
  e->path_fa = dup_path(dir, "fa.tzf");
  e->path_enfa = dup_path(dir, "en-fa.tzf");
  e->path_vad = dup_path(dir, "silero_vad.onnx");
  e->path_para = dup_path(dir, "tinypar.tpar");
  e->path_lid = dup_path(dir, "tinylid.bin");
  if (e->path_fa == NULL || e->path_enfa == NULL || e->path_vad == NULL || e->path_para == NULL || e->path_lid == NULL) {
    engine_destroy(e);
    return 0;
  }
  return (jlong) (intptr_t) e;
}

JNIEXPORT jbyteArray JNICALL Java_expo_modules_tinyasr_TinyAsrNative_enginePrepare(JNIEnv *env, jobject thiz, jlong handle, jbyteArray choiceBytes) {
  (void) thiz;
  Engine *e = (Engine *) (intptr_t) handle;
  if (e == NULL) return error_bytes(env, "Speech to text is not ready.");
  if (!e->pinned) {
    e->big_cores = pin_to_big_cores();
    e->pinned = 1;
  }
  char *choice = jbytes_to_c(env, choiceBytes);
  if (choice == NULL) return error_bytes(env, "Unknown speech language.");
  char err[ERR_LEN];
  err[0] = 0;
  int ok;
  if (strcmp(choice, "auto") == 0) {
    ok = ensure_lid(e, err, sizeof err);
  } else if (strcmp(choice, "fa") == 0) {
    ok = ensure_model(e, "fa", err, sizeof err);
  } else if (strcmp(choice, "en") == 0) {
    ok = ensure_model(e, "en", err, sizeof err);
  } else {
    snprintf(err, sizeof err, "Unknown speech language.");
    ok = 0;
  }
  free(choice);
  if (!ok) return error_bytes(env, err[0] != 0 ? err : "The speech model could not be loaded.");
  return NULL;
}

JNIEXPORT void JNICALL Java_expo_modules_tinyasr_TinyAsrNative_engineUnload(JNIEnv *env, jobject thiz, jlong handle) {
  (void) env;
  (void) thiz;
  Engine *e = (Engine *) (intptr_t) handle;
  if (e == NULL) return;
  engine_unload_internal(e);
}

JNIEXPORT void JNICALL Java_expo_modules_tinyasr_TinyAsrNative_engineFree(JNIEnv *env, jobject thiz, jlong handle) {
  (void) env;
  (void) thiz;
  engine_destroy((Engine *) (intptr_t) handle);
}

JNIEXPORT jlong JNICALL Java_expo_modules_tinyasr_TinyAsrNative_sessionNew(JNIEnv *env, jobject thiz, jlong engineHandle, jbyteArray choiceBytes) {
  (void) thiz;
  Engine *e = (Engine *) (intptr_t) engineHandle;
  if (e == NULL) return 0;
  char *choice = jbytes_to_c(env, choiceBytes);
  if (choice == NULL) return 0;
  if (strcmp(choice, "auto") != 0 && strcmp(choice, "fa") != 0 && strcmp(choice, "en") != 0) {
    free(choice);
    return 0;
  }
  Session *s = (Session *) calloc(1, sizeof(Session));
  if (s == NULL) {
    free(choice);
    return 0;
  }
  s->engine = e;
  snprintf(s->choice, sizeof s->choice, "%s", choice);
  free(choice);
  return (jlong) (intptr_t) s;
}

JNIEXPORT jbyteArray JNICALL Java_expo_modules_tinyasr_TinyAsrNative_sessionPush(JNIEnv *env, jobject thiz, jlong sessionHandle, jfloatArray pcm, jint offset, jint count) {
  (void) thiz;
  Session *s = (Session *) (intptr_t) sessionHandle;
  if (s == NULL || pcm == NULL || count <= 0 || offset < 0) return NULL;
  jsize total = (*env)->GetArrayLength(env, pcm);
  if (offset + count > total) return NULL;
  float *buf = (float *) malloc(sizeof(float) * (size_t) count);
  if (buf == NULL) return NULL;
  (*env)->GetFloatArrayRegion(env, pcm, offset, count, buf);

  char *out = NULL;
  size_t len = 0, cap = 0;
  char err[ERR_LEN];
  err[0] = 0;
  int ok = 1;

  if (!s->resolved && strcmp(s->choice, "auto") == 0) {
    // Hold the first samples for tinylid; they are pushed into the session, never lost.
    if (!append_pre(s, buf, (size_t) count)) {
      ok = 0;
    } else if (s->pre_len >= LID_SAMPLES) {
      if (!session_resolve(s, err, sizeof err)) {
        ok = 0;
      } else {
        const char *events = tinyasr_session_push(s->asr, s->pre, s->pre_len);
        append_json(&out, &len, &cap, events);
        s->pre_len = 0;
      }
    }
  } else {
    if (!s->resolved && !s->finished) {
      if (!session_resolve(s, err, sizeof err)) ok = 0;
    }
    if (ok && s->asr != NULL && !s->finished) {
      const char *events = tinyasr_session_push(s->asr, buf, (size_t) count);
      append_json(&out, &len, &cap, events);
    }
  }
  free(buf);
  if (!ok) {
    free(out);
    LOGD("session push failed: %s", err[0] != 0 ? err : "unknown");
    return NULL;
  }
  return events_result(env, out, len);
}

JNIEXPORT jbyteArray JNICALL Java_expo_modules_tinyasr_TinyAsrNative_sessionFinish(JNIEnv *env, jobject thiz, jlong sessionHandle) {
  (void) thiz;
  Session *s = (Session *) (intptr_t) sessionHandle;
  if (s == NULL) return NULL;
  char *out = NULL;
  size_t len = 0, cap = 0;
  char err[ERR_LEN];
  err[0] = 0;
  if (!s->resolved) {
    if (!session_resolve(s, err, sizeof err)) {
      LOGD("session finish resolve failed: %s", err[0] != 0 ? err : "unknown");
      free(out);
      return NULL;
    }
    if (s->pre_len > 0) {
      const char *events = tinyasr_session_push(s->asr, s->pre, s->pre_len);
      append_json(&out, &len, &cap, events);
      s->pre_len = 0;
    }
  }
  if (s->asr != NULL && !s->finished) {
    s->finished = 1;
    const char *events = tinyasr_session_finish(s->asr);
    append_json(&out, &len, &cap, events);
  }
  return events_result(env, out, len);
}

JNIEXPORT void JNICALL Java_expo_modules_tinyasr_TinyAsrNative_sessionFree(JNIEnv *env, jobject thiz, jlong sessionHandle) {
  (void) env;
  (void) thiz;
  Session *s = (Session *) (intptr_t) sessionHandle;
  if (s == NULL) return;
  if (s->asr != NULL) tinyasr_session_free(s->asr);
  free(s->pre);
  free(s);
}
