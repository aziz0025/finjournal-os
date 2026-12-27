"""Builds src/lib/pdf-font-fa.js from the Vazirmatn font the app uses.

Persian needs its letters joined, which a PDF does not do by itself.
The font holds the joined shapes as Unicode presentation forms, so the
PDF writer only has to pick the right one (src/lib/pdf-persian.js).

  pip install fonttools brotli
  python3 scripts/build-pdf-font.py
"""
import base64, glob, io, json, zlib
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

SRC = glob.glob('node_modules/@fontsource-variable/vazirmatn/files/*-arabic-wght-normal.woff2')[0]
CHARS = [*range(0x600, 0x700), *range(0xFB50, 0xFC00), *range(0xFE70, 0xFEFD)]
out = {}
for key, weight in (('F3', 400), ('F4', 700)):
    font = instantiateVariableFont(TTFont(SRC), {'wght': weight})
    options = Options(); options.layout_features = []; options.hinting = False
    options.name_IDs = []; options.notdef_outline = True
    sub = Subsetter(options); sub.populate(unicodes=CHARS); sub.subset(font)
    font.flavor = None
    buffer = io.BytesIO(); font.save(buffer); raw = buffer.getvalue()
    scale = 1000 / font['head'].unitsPerEm
    glyphs = {chr(c): [font.getGlyphID(n), round(font['hmtx'][n][0] * scale)]
              for c, n in sorted(font.getBestCmap().items())}
    head, hhea = font['head'], font['hhea']
    out[key] = {
        'name': 'Vazirmatn-' + ('Regular' if weight == 400 else 'Bold'),
        'bbox': [round(v * scale) for v in (head.xMin, head.yMin, head.xMax, head.yMax)],
        'ascent': round(hhea.ascent * scale), 'descent': round(hhea.descent * scale),
        'length': len(raw), 'glyphs': glyphs,
        'file': base64.b64encode(zlib.compress(raw, 9)).decode(),
    }
    print(key, len(raw), len(out[key]['file']), len(glyphs))
with open('src/lib/pdf-font-fa.js', 'w') as f:
    f.write('/* Vazirmatn (SIL Open Font License 1.1, the Vazirmatn Project Authors),\n'
            '   Persian/Arabic part, for the PDF. Made by scripts/build-pdf-font.py. */\n')
    f.write('export default ' + json.dumps(out, ensure_ascii=True, separators=(',', ':')) + ';\n')
