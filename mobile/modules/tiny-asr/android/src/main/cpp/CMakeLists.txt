cmake_minimum_required(VERSION 3.22.1)
project(tinyasr_jni C)

if(NOT DEFINED TINYASR_DIR)
  message(FATAL_ERROR "TINYASR_DIR is not set")
endif()

set(TINYASR_LIB "${TINYASR_DIR}/lib/${ANDROID_ABI}/libtinyasr.a")
if(NOT EXISTS "${TINYASR_LIB}")
  message(FATAL_ERROR "TinyASR static library not found: ${TINYASR_LIB}")
endif()
if(NOT EXISTS "${TINYASR_DIR}/include/tinyasr.h")
  message(FATAL_ERROR "TinyASR headers not found in ${TINYASR_DIR}/include")
endif()

add_library(tinyasr STATIC IMPORTED)
set_target_properties(tinyasr PROPERTIES IMPORTED_LOCATION "${TINYASR_LIB}")

add_library(tinyasr_jni SHARED tinyasr_jni.c)
target_include_directories(tinyasr_jni PRIVATE "${TINYASR_DIR}/include")
target_compile_options(tinyasr_jni PRIVATE -O2 -Wall)
target_link_libraries(tinyasr_jni tinyasr log m dl)
target_link_options(tinyasr_jni PRIVATE "-Wl,-z,max-page-size=16384")
