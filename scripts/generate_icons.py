"""
Generate crisp minimalist monochrome PNG icons matching assets/logo.svg
for the browser extension (16, 32, 48, 128 px).
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "browser-extension" / "icons"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def render_icon(size: int) -> Image.Image:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Rounded squircle badge with ~10% outer margin
    m = int(s * 0.10)
    r = int(s * 0.21)
    d.rounded_rectangle(
        [m, m, s - m, s - m],
        radius=r,
        fill=(15, 15, 16, 255),
        outline=(244, 244, 245, 72),
        width=max(1, int(s * 0.025)),
    )

    # Two refocus arcs
    arc_box = [int(s * 0.27), int(s * 0.27), int(s * 0.73), int(s * 0.73)]
    w = max(2, int(s * 0.064))
    fg = (250, 250, 250, 255)
    d.arc(arc_box, start=196, end=330, fill=fg, width=w)
    d.arc(arc_box, start=16, end=150, fill=fg, width=w)

    # Upper-right arrowhead
    d.polygon(
        [
            (int(s * 0.745), int(s * 0.295)),
            (int(s * 0.730), int(s * 0.415)),
            (int(s * 0.625), int(s * 0.390)),
        ],
        fill=fg,
    )
    # Lower-left arrowhead
    d.polygon(
        [
            (int(s * 0.255), int(s * 0.705)),
            (int(s * 0.270), int(s * 0.585)),
            (int(s * 0.375), int(s * 0.610)),
        ],
        fill=fg,
    )

    # Center 4-point focus diamond
    cx, cy = s / 2, s / 2
    outer = s * 0.125
    inner = s * 0.045
    diamond = [
        (cx, cy - outer),
        (cx + inner, cy - inner),
        (cx + outer, cy),
        (cx + inner, cy + inner),
        (cx, cy + outer),
        (cx - inner, cy + inner),
        (cx - outer, cy),
        (cx - inner, cy - inner),
    ]
    d.polygon(diamond, fill=fg)

    return img.resize((size, size), Image.Resampling.LANCZOS)


for px in (16, 32, 48, 128):
    out_path = OUT_DIR / f"icon-{px}.png"
    render_icon(px).save(out_path, "PNG")
    print(f"wrote {out_path}")
