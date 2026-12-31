"""Make the colourful My Agent program and tray icon from the transparent clay render.

Usage: python make-icon.py <clay.png>
Writes my-agent-color-<size>.png, my-agent.ico and the two tray pictures beside this file.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageFilter

HERE = Path(__file__).parent
SIZE = 1024
SIZES = (16, 20, 24, 32, 40, 48, 64, 128, 256)


def ground():
    """Teal to lime, with warm light from the upper right where the ball sits."""
    y, x = np.mgrid[0:SIZE, 0:SIZE] / (SIZE - 1)
    t = np.clip((x + (1 - y)) / 2, 0, 1)[..., None]
    low, mid, high = (np.array(c, float) for c in ((0, 92, 98), (22, 163, 116), (176, 226, 74)))
    rgb = np.where(t < 0.5, low + (mid - low) * t * 2, mid + (high - mid) * (t - 0.5) * 2)
    glow = np.exp(-(((x - 0.8) ** 2 + (y - 0.16) ** 2) / 0.06))[..., None]
    rgb = rgb + (np.array((255, 236, 140.0)) - rgb) * glow * 0.45
    return Image.fromarray(rgb.clip(0, 255).astype("uint8")).convert("RGBA")


def warm_ball(clay):
    """The green ball becomes sunny orange. The rest of the figure has no strong green."""
    hsv = np.array(clay.convert("RGB").convert("HSV")).astype(int)
    green = (hsv[..., 0] > 45) & (hsv[..., 0] < 100) & (hsv[..., 1] > 55)
    hsv[..., 0] = np.where(green, 20, hsv[..., 0])
    hsv[..., 1] = np.where(green, np.clip(hsv[..., 1] * 1.75, 0, 225), hsv[..., 1])
    hsv[..., 2] = np.where(green, np.clip(hsv[..., 2] * 1.28 + 14, 0, 255), hsv[..., 2])
    out = Image.fromarray(hsv.clip(0, 255).astype("uint8"), "HSV").convert("RGBA")
    out.putalpha(clay.getchannel("A"))
    return out


def icon(clay, size):
    share = 0.90 if size <= 24 else 0.84 if size <= 48 else 0.78
    figure = clay.crop(clay.getchannel("A").getbbox())
    scale = SIZE * share / max(figure.size)
    figure = figure.resize([round(v * scale) for v in figure.size], Image.LANCZOS)
    place = [(SIZE - v) // 2 for v in figure.size]
    out = ground()
    shadow = Image.new("RGBA", out.size, (0, 0, 0, 0))
    shadow.paste((0, 48, 46, 150), (place[0], place[1] + 34), figure.getchannel("A"))
    out.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(30)))
    out.alpha_composite(figure, tuple(place))
    mask = Image.new("L", (SIZE * 2, SIZE * 2), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, SIZE * 2 - 1, SIZE * 2 - 1), 460, fill=255)
    out.putalpha(ImageChops.multiply(out.getchannel("A"), mask.resize(out.size, Image.LANCZOS)))
    small = out.resize((size, size), Image.LANCZOS)
    return small.filter(ImageFilter.UnsharpMask(0.6, 70, 0)) if size <= 48 else small


if __name__ == "__main__":
    source = warm_ball(Image.open(sys.argv[1]).convert("RGBA"))
    icons = {size: icon(source, size) for size in (*SIZES, 512)}
    for size, picture in icons.items():
        picture.save(HERE / f"my-agent-color-{size}.png", optimize=True)
    icons[256].save(HERE / "my-agent.ico", append_images=[icons[s] for s in SIZES[:-1]], sizes=[(s, s) for s in SIZES])
    icons[16].save(HERE / "trayTemplate.png")
    icons[32].save(HERE / "trayTemplate@2x.png")
