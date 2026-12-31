"""Split the clay logo into body and ball for the opening screen (NodGlyph).

Writes opening-mark.json: both pictures as data addresses and their place in
the glyph's 32 x 32 box, so the ball can still bounce and turn by itself.
"""
import base64
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageFilter

HERE = Path(__file__).parent
clay = Image.open(HERE / "clay-source.png").convert("RGBA")
hsv = np.array(clay.convert("RGB").convert("HSV")).astype(int)
alpha = clay.getchannel("A")
green = (hsv[..., 0] > 45) & (hsv[..., 0] < 100) & (hsv[..., 1] > 55) & (hsv[..., 2] > 60) & (np.array(alpha) > 40)
# The ball sits at the upper right; other greenish pixels are reflections in the face.
ax0, ay0, ax1, ay1 = alpha.getbbox()
green[:, : ax0 + (ax1 - ax0) * 6 // 10] = False
green[ay0 + (ay1 - ay0) * 45 // 100 :] = False
mask = Image.fromarray((green * 255).astype("uint8")).filter(ImageFilter.MedianFilter(9))
# The ball is a disc: middle and size from its greenest, solid part, so that single
# pixels beside it do not count and its darker edge does.
solid = np.array(mask.filter(ImageFilter.MinFilter(9)).filter(ImageFilter.MaxFilter(9))) > 0
yy, xx = np.mgrid[0 : clay.height, 0 : clay.width]
mx, my = np.median(xx[solid]), np.median(yy[solid])
r = np.percentile(np.hypot(xx[solid] - mx, yy[solid] - my), 98) + 4
disc = (xx - mx) ** 2 + (yy - my) ** 2 <= r * r
disc = Image.fromarray((disc * 255).astype("uint8")).filter(ImageFilter.GaussianBlur(1))

body, ball = clay.copy(), clay.copy()
body.putalpha(ImageChops.multiply(alpha, ImageChops.invert(disc)))
ball.putalpha(ImageChops.multiply(alpha, disc))
bx0, by0, bx1, by1 = body.getchannel("A").getbbox()
scale = 24 / max(bx1 - bx0, by1 - by0)
cx, cy = (bx0 + bx1) / 2, (by0 + by1) / 2


def part(picture, pixels):
    box = picture.getchannel("A").getbbox()
    crop = picture.crop(box)
    k = pixels / max(crop.size)
    small = crop.resize([max(1, round(v * k)) for v in crop.size], Image.LANCZOS)
    out = io.BytesIO()
    small.save(out, "WEBP", quality=88, method=6)
    return {
        "href": "data:image/webp;base64," + base64.b64encode(out.getvalue()).decode(),
        "x": round(16 + (box[0] - cx) * scale, 2),
        "y": round(16 + (box[1] - cy) * scale, 2),
        "width": round((box[2] - box[0]) * scale, 2),
        "height": round((box[3] - box[1]) * scale, 2),
    }


marks = {"body": part(body, 288), "ball": part(ball, 88)}
(HERE / "opening-mark.json").write_text(json.dumps(marks, indent=2) + "\n", encoding="utf-8")
print({k: ({a: b for a, b in v.items() if a != "href"}, len(v["href"])) for k, v in marks.items()})
