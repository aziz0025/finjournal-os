#!/usr/bin/env python3
"""Generate every FinJournal OS logo/icon asset (v13.17.4).

Sources (kept verbatim in assets/):
  assets/finjournal-os-logo-transparent.png  1102x1102 RGBA
  assets/finjournal-os-logo.jpg              1600x1600 black badge

Outputs:
  public/logo.png                  512 transparent (dark UI: sidebar,
                                   sign-in/register, Home)
  public/logo-report.png           256 on black (print/email report
                                   header badge)
  public/favicon-16/32/48.png, public/favicon.ico (16+32+48),
  public/favicon.svg               embedded 64px raster, black ground
  public/apple-touch-icon.png      180 on black
  public/icon-192/384/512.png      PWA "any", black ground
  public/icon-maskable-192/512.png PWA "maskable": logo inside the
                                   safe zone, black ground
  src/lib/report-logo.js           192px JPEG (base64) embedded in
                                   the generated report PDF header
  src/lib/logo-data.js             inline base64 data URIs (UTF-8 JS)
                                   for in-app/header/login/Home/print/
                                   email logo, so text-only deploys need
                                   no binary logo push

The white book in the logo needs a dark ground, so every icon/PWA/
report asset is composited on pure black (#000000, the app
background); only the in-app logo keeps transparency.
Requires Pillow:  python3 scripts/build-logo-assets.py
"""
import base64
import io
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
SRC = Image.open(ROOT / "assets/finjournal-os-logo-transparent.png").convert("RGBA")

# Trim the transparent margin, keep a small even pad, square it.
bbox = SRC.getchannel("A").getbbox()
pad = 24
box = (max(0, bbox[0] - pad), max(0, bbox[1] - pad),
       min(SRC.width, bbox[2] + pad), min(SRC.height, bbox[3] + pad))
trimmed = SRC.crop(box)
side = max(trimmed.size)
logo = Image.new("RGBA", (side, side), (0, 0, 0, 0))
logo.alpha_composite(trimmed, ((side - trimmed.width) // 2,
                               (side - trimmed.height) // 2))


def on_black(size: int, fraction: float) -> Image.Image:
    """Logo centred on pure black, occupying `fraction` of the canvas."""
    canvas = Image.new("RGB", (size, size), (0, 0, 0))
    inner = max(1, round(size * fraction))
    mark = logo.resize((inner, inner), Image.LANCZOS)
    canvas.paste(mark, ((size - inner) // 2, (size - inner) // 2), mark)
    return canvas


def save(img: Image.Image, name: str) -> None:
    img.save(PUBLIC / name, optimize=True)
    print("wrote", PUBLIC / name, img.size)


PUBLIC.mkdir(exist_ok=True)
# Flat-colour mark: palette quantisation keeps alpha and cuts the
# in-app logo from ~107 KB to ~20 KB with no visible banding.
save(logo.resize((512, 512), Image.LANCZOS)
     .quantize(colors=256, method=Image.FASTOCTREE), "logo.png")
save(on_black(256, 0.82), "logo-report.png")
for size in (16, 32, 48):
    save(on_black(size, 0.92), f"favicon-{size}.png")
on_black(48, 0.92).save(PUBLIC / "favicon.ico",
                        sizes=[(16, 16), (32, 32), (48, 48)])
print("wrote", PUBLIC / "favicon.ico", "(16, 32, 48)")
save(on_black(180, 0.80), "apple-touch-icon.png")
for size in (192, 384, 512):
    save(on_black(size, 0.80), f"icon-{size}.png")
for size in (192, 512):
    # Maskable safe zone is the centred circle of diameter 80%;
    # 64% keeps the wide book clear of every mask shape.
    save(on_black(size, 0.64), f"icon-maskable-{size}.png")

# favicon.svg: same mark as an embedded raster so the long-standing
# ./favicon.svg path (notifications, bookmarks) shows the new logo.
buf = io.BytesIO()
on_black(64, 0.92).save(buf, format="PNG", optimize=True)
b64 = base64.b64encode(buf.getvalue()).decode()
(PUBLIC / "favicon.svg").write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'
    f'<image width="64" height="64" href="data:image/png;base64,{b64}"/>'
    "</svg>\n")
print("wrote", PUBLIC / "favicon.svg", len(b64), "base64 chars")

# Report PDF header badge: JPEG bytes for the PDF writer's DCTDecode
# image XObject (same mechanism as appendix photos).
buf = io.BytesIO()
on_black(192, 0.82).save(buf, format="JPEG", quality=88)
b64 = base64.b64encode(buf.getvalue()).decode()
lines = "\n".join(f"  '{b64[i:i + 76]}'" for i in range(0, len(b64), 76))
(ROOT / "src/lib/report-logo.js").write_text(
    "/* FinJournal OS v13.17.4 — report header logo (generated).\n"
    " * 192x192 JPEG of the chosen logo on black, embedded by\n"
    " * scripts/build-logo-assets.py from\n"
    " * assets/finjournal-os-logo-transparent.png so the generated\n"
    " * report PDF carries the logo with no network fetch. Do not\n"
    " * edit by hand; regenerate instead. */\n"
    "export const REPORT_LOGO_WIDTH = 192;\n"
    "export const REPORT_LOGO_HEIGHT = 192;\n"
    "export const REPORT_LOGO_JPEG_BASE64 =\n"
    + lines.replace("\n", " +\n") + ";\n")
print("wrote", ROOT / "src/lib/report-logo.js", len(buf.getvalue()), "jpeg bytes")

# Inline logo data URIs: the deployed JS bundle is UTF-8 text, so the
# logo reaches header/login/Home/report print+email even when the
# binary public/*.png files cannot be pushed. Binary PWA icons above
# are still generated for the full package / later upload.
def _data_uri(img, fmt="PNG", **kw):
    b = io.BytesIO(); img.save(b, format=fmt, **kw)
    mime = "image/png" if fmt == "PNG" else "image/jpeg"
    return f"data:{mime};base64," + base64.b64encode(b.getvalue()).decode()

def _js_const(name, value):
    lines = [value[i:i + 76] for i in range(0, len(value), 76)]
    return f"export const {name} =\n" + " +\n".join(
        f"  '{x}'" for x in lines) + ";\n"

_logo_uri = _data_uri(
    logo.resize((256, 256), Image.LANCZOS)
        .quantize(colors=256, method=Image.FASTOCTREE), optimize=True)
_report_uri = _data_uri(on_black(256, 0.82).quantize(colors=256, method=Image.FASTOCTREE), optimize=True)
(ROOT / "src/lib/logo-data.js").write_text(
    "/* FinJournal OS v13.17.4 — inline logo (generated).\n"
    " * Base64 data URIs in UTF-8 JS: transparent mark for the dark\n"
    " * UI (header/login/Home) and black badge for report print/\n"
    " * email. Generated by scripts/build-logo-assets.py; do not\n"
    " * edit by hand. Binary PWA icons remain in public/ for the\n"
    " * full package. */\n"
    + _js_const("LOGO_DATA_URI", _logo_uri)
    + _js_const("LOGO_REPORT_DATA_URI", _report_uri))
print("wrote", ROOT / "src/lib/logo-data.js", len(_logo_uri), len(_report_uri))
