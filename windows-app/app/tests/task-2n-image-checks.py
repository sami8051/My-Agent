# Run inside the studio image without network (TASK-2N item A).
# Checks fixed tools, fonts, models and licence texts, then runs every studio
# tool script on small files made here in /job and /tmp.
import hashlib
import importlib.metadata
import json
import os
import shutil
import subprocess
import sys

from PIL import Image, ImageDraw, features

work_root = "/tmp/task2n-check"
job = "/job"
out = {}
failures = []


def check(name, condition, detail=""):
    out[name] = {"ok": bool(condition), "detail": detail}
    if not condition:
        failures.append(f"{name}: {detail}")


def run(*args, **kwargs):
    return subprocess.run(args, capture_output=True, text=True, **kwargs)


def clean_job():
    for part in ("in", "out"):
        folder = os.path.join(job, part)
        shutil.rmtree(folder, ignore_errors=True)
        os.makedirs(folder, exist_ok=True)


def call_tool(name, request):
    shutil.rmtree(os.path.join(job, "out"), ignore_errors=True)
    os.makedirs(os.path.join(job, "out"), exist_ok=True)
    os.makedirs(os.path.join(job, "in"), exist_ok=True)
    with open(os.path.join(job, "request.json"), "w", encoding="utf-8") as handle:
        json.dump(request, handle, ensure_ascii=False)
    result = run(f"/usr/local/bin/{name}", os.path.join(job, "request.json"))
    result_file = os.path.join(job, "out", "result.json")
    try:
        with open(result_file, encoding="utf-8") as handle:
            data = json.load(handle)
    except Exception:
        data = None
    return result, data


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


os.makedirs(work_root, exist_ok=True)
os.makedirs(job, exist_ok=True)

# 1. Fixed versions, tools on the path, fonts and models in the image.
versions = {}
for package in ("pillow", "rembg", "faster-whisper", "scenedetect", "numpy", "onnxruntime"):
    try:
        versions[package] = importlib.metadata.version(package)
    except Exception as error:
        versions[package] = f"missing: {error}"
check("Pillow version is 13.0.0", versions.get("pillow") == "13.0.0", versions.get("pillow", ""))
check("rembg version is 2.0.100", versions.get("rembg") == "2.0.100", versions.get("rembg", ""))
check("faster-whisper version is 1.2.1", versions.get("faster-whisper") == "1.2.1", versions.get("faster-whisper", ""))
check("PySceneDetect version is 0.7.4", versions.get("scenedetect") == "0.7.4", versions.get("scenedetect", ""))
check("Pillow has Raqm right-to-left text", features.check("raqm"), str(features.check("raqm")))

ffmpeg = run("ffmpeg", "-version")
check("ffmpeg is on the path", ffmpeg.returncode == 0, ffmpeg.stdout.splitlines()[0] if ffmpeg.stdout else "")
ffprobe = run("ffprobe", "-version")
check("ffprobe is on the path", ffprobe.returncode == 0, ffprobe.stdout.splitlines()[0] if ffprobe.stdout else "")
ass = run("ffmpeg", "-hide_banner", "-filters")
check("ffmpeg has the libass subtitles filter", ass.returncode == 0 and " subtitles " in ass.stdout, "subtitles" if " subtitles " in ass.stdout else "missing")

for tool in (
    "studio-join", "studio-caption", "studio-text", "studio-cutout",
    "studio-enlarge", "studio-check", "hyperframes-studio",
):
    path = f"/usr/local/bin/{tool}"
    check(f"{tool} is on the path", os.path.isfile(path) and os.access(path, os.X_OK), path)

for font_name, font_path in {
    "Vazirmatn-Bold.ttf": "/usr/local/share/fonts/truetype/myagent/Vazirmatn-Bold.ttf",
    "Vazirmatn-Regular.ttf": "/usr/local/share/fonts/truetype/myagent/Vazirmatn-Regular.ttf",
    "NotoNastaliqUrdu-Bold.ttf": "/usr/local/share/fonts/truetype/myagent/NotoNastaliqUrdu-Bold.ttf",
}.items():
    check(f"font {font_name} is in the image", os.path.isfile(font_path) and os.path.getsize(font_path) > 10000, font_path)
vazir = run("fc-match", "-f", "%{family}", "Vazirmatn")
check("fontconfig finds Vazirmatn", "Vazirmatn" in vazir.stdout, vazir.stdout + vazir.stderr)
nastaliq = run("fc-match", "-f", "%{family}", "Noto Nastaliq Urdu")
check("fontconfig finds Noto Nastaliq Urdu", "Noto Nastaliq" in nastaliq.stdout, nastaliq.stdout + nastaliq.stderr)

u2net_path = "/opt/studio-models/u2net.onnx"
check(
    "U-2-Net model is fixed in the image",
    os.path.isfile(u2net_path)
    and sha256(u2net_path) == "8d10d2f3bb75ae3b6d527c77944fc5e7dcd94b29809d47a739a7a728a912b491",
    u2net_path,
)
whisper_dir = "/opt/studio-models/whisper"
for name, expected in {
    "config.json": "b55496ac7940a7ae47d2c01eab40edfd8701feec1229d9cce3b40014383fb828",
    "model.bin": "3e305921506d8872816023e4c273e75d2419fb89b24da97b4fe7bce14170d671",
}.items():
    path = os.path.join(whisper_dir, name)
    check(
        f"whisper {name} is fixed in the image",
        os.path.isfile(path) and sha256(path) == expected,
        path,
    )

hf_version = run("hyperframes-studio", "--version")
hf_text = (hf_version.stdout + hf_version.stderr).strip()
check("HyperFrames version is 0.10.84", hf_version.returncode == 0 and "0.10.84" in hf_text, hf_text[:200])
check("Chromium is in the image", os.path.isfile("/usr/bin/chromium"), "/usr/bin/chromium")

# 2. Licence texts in the image; BiRefNet is not used.
licence_dir = "/usr/share/doc/myagent-studio"
for name in (
    "STUDIO-NOTES.md", "rembg.txt", "faster-whisper.txt", "whisper.txt",
    "scenedetect.txt", "vazirmatn-OFL.txt", "noto-nastaliq-OFL.txt",
    "u2net-LICENSE", "hyperframes-LICENSE",
):
    path = os.path.join(licence_dir, name)
    check(
        f"licence {name} is in the image",
        os.path.isfile(path) and os.path.getsize(path) > 100,
        path,
    )
check("no BiRefNet licence is in the image", not os.path.exists(os.path.join(licence_dir, "birefnet.txt")), licence_dir)

# 3. Network is off inside the container.
import socket

blocked = False
try:
    probe = socket.create_connection(("1.1.1.1", 80), timeout=1)
    probe.close()
except OSError:
    blocked = True
check("container has no network access", blocked, "socket blocked" if blocked else "connected")

# 4. Make small test clips and pictures.
clip1 = os.path.join(work_root, "clip1.mp4")
clip2 = os.path.join(work_root, "clip2.mp4")
for path, size, color, sound in (
    (clip1, "320x180", "blue", True),
    (clip2, "180x320", "orange", False),
):
    args = [
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
        "-f", "lavfi", "-i", f"color=c={color}:s={size}:r=25:d=1.2",
    ]
    if sound:
        args += ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.2"]
    args += ["-c:v", "libx264", "-pix_fmt", "yuv420p"]
    if sound:
        args += ["-c:a", "aac", "-shortest"]
    args += [path]
    made = run(*args)
    check(f"made test clip {os.path.basename(path)}", made.returncode == 0, made.stderr[-200:])

picture = os.path.join(work_root, "card.png")
img = Image.new("RGB", (420, 300), (245, 240, 230))
draw = ImageDraw.Draw(img)
draw.ellipse((90, 50, 330, 250), fill=(200, 40, 40))
img.save(picture)

mug = os.path.join(work_root, "mug.png")
img = Image.new("RGB", (320, 320), (245, 245, 245))
draw = ImageDraw.Draw(img)
draw.rounded_rectangle((110, 75, 215, 250), radius=18, fill=(190, 30, 30))
draw.ellipse((205, 125, 275, 205), outline=(190, 30, 30), width=16)
img.save(mug)

# 5. studio_join with sound on the first clip and no sound on the second.
clean_job()
shutil.copyfile(clip1, os.path.join(job, "in", "0.mp4"))
shutil.copyfile(clip2, os.path.join(job, "in", "1.mp4"))
result, data = call_tool("studio-join", {
    "inputs": ["/job/in/0.mp4", "/job/in/1.mp4"],
    "outputName": "joined.mp4",
})
joined_path = os.path.join(job, "out", "joined.mp4")
joined_ok = bool(
    result.returncode == 0 and data
    and os.path.isfile(joined_path)
    and data.get("info", {}).get("clips") == 2
    and data.get("info", {}).get("width") == 320
    and data.get("info", {}).get("height") == 180
    and data.get("info", {}).get("hasAudio") is True
    and 2.0 <= float(data.get("info", {}).get("seconds", 0)) <= 3.0
)
check("studio-join joins two clips with sound", joined_ok, result.stderr[-200:] or json.dumps(data or {})[:200])
shutil.copyfile(joined_path, os.path.join(work_root, "joined.mp4")) if os.path.isfile(joined_path) else None

# 6. studio_caption burns Persian captions.
clean_job()
if os.path.isfile(os.path.join(work_root, "joined.mp4")):
    shutil.copyfile(os.path.join(work_root, "joined.mp4"), os.path.join(job, "in", "0.mp4"))
    result, data = call_tool("studio-caption", {
        "input": "/job/in/0.mp4",
        "outputName": "captioned.mp4",
        "style": "vazirmatn",
        "position": "bottom",
        "captions": [{"start": 0, "end": 2.2, "text": "سلام! سال نو مبارک ۱۲۳"}],
    })
    out_path = os.path.join(job, "out", "captioned.mp4")
    good = bool(
        result.returncode == 0 and data
        and os.path.isfile(out_path) and os.path.getsize(out_path) > 1000
        and data.get("info", {}).get("captions") == 1
        and data.get("info", {}).get("font") == "Vazirmatn"
    )
    check("studio-caption burns Persian captions", good, result.stderr[-200:] or json.dumps(data or {})[:200])
    if os.path.isfile(out_path):
        shutil.copyfile(out_path, os.path.join(work_root, "captioned.mp4"))
else:
    check("studio-caption burns Persian captions", False, "joined clip missing")

# 7. studio_text_on_picture sets Persian text in Vazirmatn and Nastaliq.
for font in ("vazirmatn", "nastaliq"):
    clean_job()
    shutil.copyfile(picture, os.path.join(job, "in", "0.png"))
    text = "سال نو مبارک" if font == "nastaliq" else "می‌رود کیک یار ۱۲۳۴۵۶۷۸۹۰"
    result, data = call_tool("studio-text", {
        "input": "/job/in/0.png",
        "outputName": "text.png",
        "text": text,
        "font": font,
        "position": "center" if font == "nastaliq" else "top",
        "color": "#0f3d3e",
    })
    out_path = os.path.join(job, "out", "text.png")
    good = bool(
        result.returncode == 0 and data
        and os.path.isfile(out_path)
        and data.get("info", {}).get("font") == font
        and data.get("info", {}).get("direction") == "rtl"
    )
    if good:
        with Image.open(out_path) as made:
            original = Image.open(picture).convert("RGB")
            changed = made.convert("RGB").tobytes() != original.tobytes()
        good = changed
    check(f"studio-text sets Persian text with {font}", good, result.stderr[-200:] or json.dumps(data or {})[:200])

# 8. studio_cutout with U-2-Net gives a transparent PNG.
clean_job()
shutil.copyfile(mug, os.path.join(job, "in", "0.png"))
result, data = call_tool("studio-cutout", {
    "input": "/job/in/0.png",
    "outputName": "cutout.png",
})
out_path = os.path.join(job, "out", "cutout.png")
good = bool(
    result.returncode == 0 and data
    and os.path.isfile(out_path)
    and data.get("info", {}).get("model") == "u2net"
    and data.get("info", {}).get("alphaRange") == [0, 255]
)
if good:
    with Image.open(out_path) as cut:
        alpha = cut.convert("RGBA").getchannel("A")
        low, high = alpha.getextrema()
        transparent = sum(1 for value in alpha.getdata() if value == 0)
        opaque = sum(1 for value in alpha.getdata() if value > 200)
    good = low == 0 and high == 255 and transparent > 1000 and opaque > 1000
check("studio-cutout cuts out a picture with U-2-Net", good, result.stderr[-200:] or json.dumps(data or {})[:200])

# 9. studio_enlarge doubles the picture.
clean_job()
shutil.copyfile(picture, os.path.join(job, "in", "0.png"))
result, data = call_tool("studio-enlarge", {
    "input": "/job/in/0.png",
    "outputName": "enlarged.png",
    "scale": 2,
})
out_path = os.path.join(job, "out", "enlarged.png")
good = bool(
    result.returncode == 0 and data
    and os.path.isfile(out_path)
    and data.get("info", {}).get("width") == 840
    and data.get("info", {}).get("height") == 600
)
if good:
    with Image.open(out_path) as made:
        good = made.size == (840, 600)
check("studio-enlarge doubles a picture", good, result.stderr[-200:] or json.dumps(data or {})[:200])

# 10. studio_check_video gives frames, cuts and a transcript.
clean_job()
source = os.path.join(work_root, "joined.mp4")
if os.path.isfile(source):
    shutil.copyfile(source, os.path.join(job, "in", "0.mp4"))
    result, data = call_tool("studio-check", {
        "input": "/job/in/0.mp4",
        "outputName": "sheet.png",
        "language": "en",
    })
    out_path = os.path.join(job, "out", "sheet.png")
    info = (data or {}).get("info", {})
    transcript = info.get("transcript") or {}
    good = bool(
        result.returncode == 0 and data
        and os.path.isfile(out_path) and os.path.getsize(out_path) > 100
        and info.get("frameCount", 0) >= 1
        and info.get("sheetFrames", 0) >= 1
        and isinstance(info.get("sceneCuts"), list)
        and info.get("hasAudio") is True
        and isinstance(transcript, dict)
        and transcript.get("language") == "en"
        and isinstance(transcript.get("text"), str)
    )
    check("studio-check-video checks frames, cuts and spoken words", good, result.stderr[-200:] or json.dumps(data or {})[:200])
else:
    check("studio-check-video checks frames, cuts and spoken words", False, "joined clip missing")

shutil.rmtree(work_root, ignore_errors=True)
print(json.dumps({"ok": not failures, "failures": failures, "checks": out}, ensure_ascii=False))
sys.exit(0 if not failures else 1)
