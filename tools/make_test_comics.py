"""Baut Test-Comics (CBR als RAR4 'store', CBZ als ZIP) mit nummerierten Seiten.
Aufruf: python3 tools/make_test_comics.py <zielordner>"""
import os, struct, sys, zlib, zipfile, io, colorsys

SEG = {  # 7-Segment: a b c d e f g
    '0': 'abcdef', '1': 'bc', '2': 'abged', '3': 'abgcd', '4': 'fgbc', '5': 'afgcd',
    '6': 'afgedc', '7': 'abc', '8': 'abcdefg', '9': 'abcfgd'}

def png_bytes(w, h, rows):
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    raw = b''.join(b'\x00' + r for r in rows)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))

def page(n, w=800, h=1200):
    hue = (n * 0.13) % 1
    bg = tuple(int(c * 255) for c in colorsys.hsv_to_rgb(hue, .35, .95))
    fg = (20, 20, 30)
    img = [bytearray(bytes(bg) * w) for _ in range(h)]
    def rect(x0, y0, x1, y1, c):
        for y in range(max(0, y0), min(h, y1)):
            row = img[y]
            row[x0*3:x1*3] = bytes(c) * (x1 - x0)
    # Rahmen und Panels
    m = 30
    rect(m, m, w-m, m+8, fg); rect(m, h-m-8, w-m, h-m, fg); rect(m, m, m+8, h-m, fg); rect(w-m-8, m, w-m, h-m, fg)
    rect(m, h//2, w-m, h//2+8, fg)
    # Seitennummer
    s = str(n); dw, dh, t = w//6, h//5, max(10, w//40)
    x = (w - len(s) * (dw + t*2)) // 2; y = h//4 - dh//2
    for ch in s:
        segs = SEG[ch]
        if 'a' in segs: rect(x, y, x+dw, y+t, fg)
        if 'g' in segs: rect(x, y+dh//2-t//2, x+dw, y+dh//2+t//2, fg)
        if 'd' in segs: rect(x, y+dh-t, x+dw, y+dh, fg)
        if 'f' in segs: rect(x, y, x+t, y+dh//2, fg)
        if 'b' in segs: rect(x+dw-t, y, x+dw, y+dh//2, fg)
        if 'e' in segs: rect(x, y+dh//2, x+t, y+dh, fg)
        if 'c' in segs: rect(x+dw-t, y+dh//2, x+dw, y+dh, fg)
        x += dw + t*2
    # Schachbrett unten, um Zoom-Schärfe zu sehen
    for yy in range(h//2+40, h-m-40, 40):
        for xx in range(m+40, w-m-40, 40):
            if ((xx + yy) // 40) % 2: rect(xx, yy, xx+40, yy+40, fg)
    return png_bytes(w, h, [bytes(r) for r in img])

def pages():
    out = []
    for n in range(1, 13):
        w, h = (1600, 1200) if n == 5 else (800, 1200)   # Seite 5 = Doppelseite
        out.append((f'Testcomic/seite {n}.png', page(n, w, h)))
    out.append(('Testcomic/info.txt', b'kein Bild'))
    return out

def rar4(files):
    def hdr(body_after_crc):
        return struct.pack('<H', zlib.crc32(body_after_crc) & 0xffff) + body_after_crc
    data = b'Rar!\x1a\x07\x00'
    data += hdr(struct.pack('<BHHHI', 0x73, 0, 13, 0, 0))
    for name, content in files:
        nm = name.replace('/', '\\').encode()
        size = len(content)
        body = struct.pack('<BHH', 0x74, 0x8000, 32 + len(nm))
        body += struct.pack('<IIBIIBBHI', size, size, 3, zlib.crc32(content) & 0xffffffff,
                            0x5a210000, 20, 0x30, len(nm), 0o100644)
        body += nm
        data += hdr(body) + content
    data += hdr(struct.pack('<BHH', 0x7b, 0x4000, 7))
    return data

out = sys.argv[1]
os.makedirs(out, exist_ok=True)
fs = pages()
open(os.path.join(out, 'Testcomic.cbr'), 'wb').write(rar4(fs))
with zipfile.ZipFile(os.path.join(out, 'Testcomic ZIP.cbz'), 'w', zipfile.ZIP_DEFLATED) as z:
    for name, content in fs:
        z.writestr(name, content)
print('ok')
