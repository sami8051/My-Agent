"""Make the colourful My Agent program and tray icon from the transparent clay render.

Usage: python make-icon.py clay-source.png
Writes my-agent-color-<size>.png, my-agent.ico and the two tray pictures beside this file.
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

HERE = Path(__file__).parent
SIZE = 1024
SIZES = (16, 20, 24, 32, 40, 48, 64, 128, 256)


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
    """Only the figure on a transparent ground: no tile and no shadow around it."""
    figure = clay.crop(clay.getchannel("A").getbbox())
    scale = SIZE * 0.98 / max(figure.size)
    figure = figure.resize([round(v * scale) for v in figure.size], Image.LANCZOS)
    out = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    out.alpha_composite(figure, tuple((SIZE - v) // 2 for v in figure.size))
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
