"""Erzeugt die App-Icons (PNG) ohne externe Abhängigkeiten."""
import math, struct, zlib, sys, os

def png(path, w, h, px):
    raw = b''.join(b'\x00' + bytes(px[y*w*4:(y+1)*w*4]) for y in range(h))
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
                           + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

BG = (18, 18, 24); BUB = (255, 210, 63); INK = (26, 20, 0)

def inside_tri(x, y, a, b, c):
    def s(p, q, r): return (p[0]-r[0])*(q[1]-r[1]) - (q[0]-r[0])*(p[1]-r[1])
    d1, d2, d3 = s((x, y), a, b), s((x, y), b, c), s((x, y), c, a)
    return not ((d1 < 0 or d2 < 0 or d3 < 0) and (d1 > 0 or d2 > 0 or d3 > 0))

def color(u, v, rounded, k):
    # u,v in 0..1; k = Inhaltsskalierung (Safe-Zone für maskable)
    if rounded:
        r = 0.22; cx = min(max(u, r), 1-r); cy = min(max(v, r), 1-r)
        if (u-cx)**2 + (v-cy)**2 > r*r: return None
    x = (u - .5) / k + .5; y = (v - .5) / k + .5
    ex, ey, rx, ry = .5, .45, .36, .27
    in_ell = ((x-ex)/rx)**2 + ((y-ey)/ry)**2 <= 1
    in_tail = inside_tri(x, y, (.30, .62), (.46, .68), (.22, .86))
    if in_ell or in_tail:
        # Ausrufezeichen
        if abs(x - .5) < .045 and .27 < y < .52: return INK
        if (x-.5)**2 + (y-.60)**2 < .045**2: return INK
        return BUB
    return BG

def render(size, rounded, k, ss=3):
    px = bytearray(size*size*4)
    for j in range(size):
        for i in range(size):
            acc = [0, 0, 0, 0]
            for a in range(ss):
                for b in range(ss):
                    c = color((i + (a+.5)/ss)/size, (j + (b+.5)/ss)/size, rounded, k)
                    if c: acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; acc[3] += 255
            n = ss*ss; o = (j*size + i)*4
            al = acc[3]
            if al:
                px[o:o+4] = bytes((round(acc[0]*255/al), round(acc[1]*255/al), round(acc[2]*255/al), round(al/n)))
    return px

out = sys.argv[1]
png(os.path.join(out, 'icon-192.png'), 192, 192, render(192, True, 1.0))
png(os.path.join(out, 'icon-512.png'), 512, 512, render(512, True, 1.0))
png(os.path.join(out, 'maskable-512.png'), 512, 512, render(512, False, 0.78))
