"""Make every icon and opening picture of the phone app from the clay logo.

Usage: python dev/make-icons.py   (needs ../windows-app/brand)
Writes assets/*.png and the Android resources that are kept in the project.
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BRAND = ROOT.parent / "windows-app" / "brand"
RES = ROOT / "android/app/src/main/res"
sys.path.insert(0, str(BRAND))
make_icon = __import__("make-icon")

GROUND = (22, 23, 19, 255)  # the app's own dark ground, #161713
source = Image.open(BRAND / "clay-source.png").convert("RGBA")
box = source.getchannel("A").getbbox()
figure = source.crop(box)  # keep the green orb everywhere
opening = source.crop(box)  # the opening picture turns into the logo in the app, with its green ball


def place(size, share, ground=(0, 0, 0, 0), picture=figure):
    big = size * 4 if size < 256 else size
    scale = big * share / max(picture.size)
    small = picture.resize([round(v * scale) for v in picture.size], Image.LANCZOS)
    out = Image.new("RGBA", (big, big), ground)
    out.alpha_composite(small, tuple((big - v) // 2 for v in small.size))
    return out.resize((size, size), Image.LANCZOS)


def flat():
    """One colour for Android's themed icons: body and ball, the face stays open, eyes stand."""
    k = 1024 / 100
    out = Image.new("L", (1024, 1024), 0)
    d = ImageDraw.Draw(out)

    def drop(m, r, corner, fill):
        a, b = m * k, (100 - m) * k
        d.ellipse((a, a, b, b), fill=fill)
        d.rounded_rectangle((a, 50 * k, 50 * k, b), corner * k, fill=fill)
        d.rectangle((a, 50 * k, 50 * k, (100 - m - corner) * k), fill=fill)
        d.rectangle(((m + corner) * k, 50 * k, 50 * k, b), fill=fill)

    def ball(r, fill):
        d.ellipse(((71.92 - r) * k, (28.08 - r) * k, (71.92 + r) * k, (28.08 + r) * k), fill=fill)

    drop(11.5, 38.5, 9, 255)
    drop(26.5, 23.5, 1.5, 0)
    ball(16.5, 0)
    ball(10, 255)
    for x in (42, 57):
        d.ellipse(((x - 3.6) * k, 46 * k, (x + 3.6) * k, 55 * k), fill=255)
    white = Image.new("RGBA", out.size, (255, 255, 255, 255))
    white.putalpha(out)
    return white.crop(out.getbbox())


mono = flat()
FRONT = 0.54  # inside the circle that every launcher keeps visible
place(1024, 0.80, GROUND).save(ROOT / "assets/icon.png", optimize=True)
place(1024, FRONT).save(ROOT / "assets/adaptive-icon.png", optimize=True)
place(1024, FRONT - 0.04, picture=mono).save(ROOT / "assets/monochrome-icon.png", optimize=True)
for name in ("splash-icon", "splash-icon-dark"):
    place(1024, 0.66, picture=opening).save(ROOT / f"assets/{name}.png", optimize=True)

for name, times in {"mdpi": 1, "hdpi": 1.5, "xhdpi": 2, "xxhdpi": 3, "xxxhdpi": 4}.items():
    folder = RES / f"mipmap-{name}"
    front, old = round(108 * times), round(48 * times)
    place(front, FRONT).save(folder / "ic_launcher_foreground.webp", quality=95, method=6)
    place(front, FRONT - 0.04, picture=mono).save(folder / "ic_launcher_monochrome.webp", lossless=True)
    for file, corner in (("ic_launcher", 0.22), ("ic_launcher_round", 0.5)):
        picture = place(old * 4, 0.74, GROUND)
        mask = Image.new("L", picture.size, 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, old * 4 - 1, old * 4 - 1), old * 4 * corner, fill=255)
        picture.putalpha(mask)
        picture.resize((old, old), Image.LANCZOS).save(folder / f"{file}.webp", quality=95, method=6)
    for night in ("", "night-"):
        file = RES / f"drawable-{night}{name}" / "splashscreen_logo.png"
        size = Image.open(file).width
        place(size, 0.28, picture=opening).save(file, optimize=True)
