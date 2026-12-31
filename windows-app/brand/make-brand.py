"""Make every My Agent icon and image size from the phone app's assets."""
from pathlib import Path
from PIL import Image

here = Path(__file__).resolve().parent
mobile = here.parent.parent / 'mobile' / 'assets'
icon = Image.open(mobile / 'icon.png').convert('RGBA')
adaptive = Image.open(mobile / 'adaptive-icon.png').convert('RGBA')
mono = Image.open(mobile / 'monochrome-icon.png').convert('RGBA')

sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256, 512, 1024]
for size in sizes:
    icon.resize((size, size), Image.LANCZOS).save(here / f'my-agent-{size}.png')

# Windows executable, installer, shortcut and taskbar icon.
icon.save(
    here / 'my-agent.ico',
    format='ICO',
    sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)],
)

# Web app favicon, touch icon and notification logo.
icon.resize((64, 64), Image.LANCZOS).save(here / 'favicon.png')
icon.resize((180, 180), Image.LANCZOS).save(here / 'apple-touch-icon.png')
icon.resize((512, 512), Image.LANCZOS).save(here / 'logo.png')
icon.resize((512, 512), Image.LANCZOS).save(here / 'desktop-icon.png')

# The mark alone, on a transparent background, for inline brand marks.
mark = adaptive.crop(adaptive.getbbox())
side = max(mark.size)
square = Image.new('RGBA', (side, side), (0, 0, 0, 0))
square.paste(mark, ((side - mark.width) // 2, (side - mark.height) // 2))
padding = int(side * 0.08)
padded = Image.new('RGBA', (side + padding * 2, side + padding * 2), (0, 0, 0, 0))
padded.paste(square, (padding, padding))
padded.resize((256, 256), Image.LANCZOS).save(here / 'mark.png')

# Tray icon: the monochrome mark, black with transparency (a template image).
silhouette = Image.new('RGBA', mono.size, (0, 0, 0, 0))
black = Image.new('RGBA', mono.size, (0, 0, 0, 255))
silhouette = Image.composite(black, silhouette, mono.getchannel('A'))
tray = silhouette.crop(silhouette.getbbox())
tray_side = max(tray.size)
tray_square = Image.new('RGBA', (tray_side, tray_side), (0, 0, 0, 0))
tray_square.paste(tray, ((tray_side - tray.width) // 2, (tray_side - tray.height) // 2))
tray_square.resize((16, 16), Image.LANCZOS).save(here / 'trayTemplate.png')
tray_square.resize((32, 32), Image.LANCZOS).save(here / 'trayTemplate@2x.png')

print('Brand images written to', here)
