"""Generates the app and tray icons (no dependencies). Run: npm run icons

  build/icon.png            1024px app icon (electron-builder makes .icns/.ico from it)
  assets/icon.png           512px window icon (Linux/Windows)
  assets/tray.png           32px colored tray icon (Windows/Linux)
  assets/trayTemplate.png   16px + @2x 32px monochrome menu-bar icon (macOS)
"""
import math
import os
import struct
import zlib


def write_png(path, size, pixels):
    raw = b"".join(b"\x00" + bytes(pixels[y * size * 4:(y + 1) * size * 4]) for y in range(size))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n")
        f.write(chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)))
        f.write(chunk(b"IDAT", zlib.compress(raw, 9)))
        f.write(chunk(b"IEND", b""))


def round_box(px, py, cx, cy, hw, hh, r):
    qx, qy = abs(px - cx) - hw + r, abs(py - cy) - hh + r
    return math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - r


def segment(px, py, ax, ay, bx, by):
    pax, pay, bax, bay = px - ax, py - ay, bx - ax, by - ay
    h = max(0.0, min(1.0, (pax * bax + pay * bay) / (bax * bax + bay * bay)))
    return math.hypot(pax - bax * h, pay - bay * h)


def coverage(d, aa):
    return max(0.0, min(1.0, 0.5 - d / aa))


def hex_rgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (1, 3, 5))


LIGHT, DARK, WHITE = hex_rgb("#E8975A"), hex_rgb("#B0561F"), (255, 255, 255)


def check(x, y, width):
    return min(segment(x, y, 0.37, 0.60, 0.46, 0.69), segment(x, y, 0.46, 0.69, 0.65, 0.49)) - width


def app_icon(size):
    aa, px = 1.0 / size, []
    for j in range(size):
        for i in range(size):
            x, y = (i + 0.5) / size, (j + 0.5) / size
            r = g = b = a = 0.0

            def paint(color, alpha):
                nonlocal r, g, b, a
                r, g, b = (r * (1 - alpha) + color[0] * alpha, g * (1 - alpha) + color[1] * alpha, b * (1 - alpha) + color[2] * alpha)
                a = a + alpha * (1 - a)

            t = (x + y) / 2
            paint(tuple(LIGHT[k] + (DARK[k] - LIGHT[k]) * t for k in range(3)), coverage(round_box(x, y, 0.5, 0.5, 0.5, 0.5, 0.225), aa))
            card = round_box(x, y, 0.5, 0.555, 0.27, 0.245, 0.06)
            paint(WHITE, coverage(card, aa))
            paint(DARK, coverage(max(card, y - 0.40), aa))  # header band
            for cx in (0.39, 0.61):  # binder rings
                paint(WHITE, coverage(round_box(x, y, cx, 0.30, 0.026, 0.06, 0.026), aa))
            paint(hex_rgb("#C8733A"), coverage(check(x, y, 0.038), aa))
            px += [round(r), round(g), round(b), round(a * 255)]
    return px


def tray_template(size):
    """Black-on-transparent outline for the macOS menu bar (macOS recolors it)."""
    aa, px = 1.0 / size, []
    stroke = 1.3 / size
    for j in range(size):
        for i in range(size):
            x, y = (i + 0.5) / size, (j + 0.5) / size
            card = round_box(x, y, 0.5, 0.55, 0.40, 0.36, 0.09)
            outline = abs(card) - stroke
            header = max(card, y - 0.36)
            tick = min(segment(x, y, 0.32, 0.60, 0.45, 0.73), segment(x, y, 0.45, 0.73, 0.70, 0.47)) - stroke
            alpha = max(coverage(outline, aa), coverage(header, aa), coverage(tick, aa))
            px += [0, 0, 0, round(alpha * 255)]
    return px


if __name__ == "__main__":
    write_png("build/icon.png", 1024, app_icon(1024))
    write_png("assets/icon.png", 512, app_icon(512))
    write_png("assets/tray.png", 32, app_icon(32))
    write_png("assets/trayTemplate.png", 16, tray_template(16))
    write_png("assets/trayTemplate@2x.png", 32, tray_template(32))
    print("icons written")
