"""Generates the ring mark PNG assets for the app icon, adaptive icon and splash."""
from PIL import Image, ImageDraw
import math
import os

OUT = os.path.join(os.path.dirname(__file__), "..", "assets")
os.makedirs(OUT, exist_ok=True)

INK = (41, 54, 43, 255)          # primary #29362B
INK_DARK = (195, 211, 178, 255)  # dark mode primary #C3D3B2
BG = (247, 246, 241, 255)        # background #F7F6F1


def draw_ring(size, ring_color, background=None, scale=0.58, stroke=0.085, tick=True):
    """Draw the ring mark with 4x supersampling. The ring is a closed arc with a small tick."""
    ss = 4
    s = size * ss
    img = Image.new("RGBA", (s, s), background if background else (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    cx = cy = s / 2
    r = s * scale / 2
    w = max(2, int(s * stroke))
    # Closed ring, with a small gap at the top-right where the tick sits.
    start = -90 + 18
    end = 360 - 90 - 18 + 360
    bbox = [cx - r, cy - r, cx + r, cy + r]
    d.arc(bbox, start=start, end=start + 324, fill=ring_color, width=w)
    # Round caps.
    for angle_deg in (start, start + 324):
        a = math.radians(angle_deg)
        px = cx + (r - w / 2 + 0.5) * math.cos(a)
        py = cy + (r - w / 2 + 0.5) * math.sin(a)
        d.ellipse([px - w / 2 + 0.5, py - w / 2 + 0.5, px + w / 2 - 0.5, py + w / 2 - 0.5], fill=ring_color)
    if tick:
        # Tick in the gap at the top-right.
        a1 = math.radians(-72)
        a2 = math.radians(-58)
        a3 = math.radians(-38)
        p1 = (cx + (r - w * 0.15) * math.cos(a1), cy + (r - w * 0.15) * math.sin(a1))
        p2 = (cx + (r + w * 0.35) * math.cos(a2), cy + (r + w * 0.35) * math.sin(a2))
        p3 = (cx + (r - w * 0.05) * math.cos(a3) + w * 1.1, cy + (r - w * 0.05) * math.sin(a3) - w * 0.1)
        d.line([p1, p2, p3], fill=ring_color, width=w, joint="curve")
        for p in (p1, p2, p3):
            d.ellipse([p[0] - w / 2, p[1] - w / 2, p[0] + w / 2, p[1] + w / 2], fill=ring_color)
    return img.resize((size, size), Image.LANCZOS)


def main():
    # App icon: full-bleed light background with ink ring.
    draw_ring(1024, INK, BG, scale=0.56, stroke=0.065).save(os.path.join(OUT, "icon.png"))
    # Adaptive icon foreground: transparent background, ring centred inside the safe zone.
    draw_ring(1024, INK, None, scale=0.40, stroke=0.045).save(os.path.join(OUT, "adaptive-icon.png"))
    # Monochrome icon: white on transparent.
    draw_ring(1024, (255, 255, 255, 255), None, scale=0.40, stroke=0.045).save(
        os.path.join(OUT, "monochrome-icon.png")
    )
    # Splash icon: transparent background, ink ring.
    draw_ring(512, INK, None, scale=0.55, stroke=0.06).save(os.path.join(OUT, "splash-icon.png"))
    print("icons written to", OUT)


if __name__ == "__main__":
    main()
