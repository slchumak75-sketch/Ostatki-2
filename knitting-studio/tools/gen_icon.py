#!/usr/bin/env python3
"""
Генератор иконки приложения «Вязальный Конструктор» (Knitting Studio).
Создаёт multi-size Windows .ico (16, 32, 48, 256 px) и favicon.png
без внешних зависимостей (только стандартная библиотека Python).
"""
import math
import os
import struct
import zlib


def encode_png(width, height, rgba):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = bytearray()
    stride = width * 4
    for y in range(height):
        raw.append(0)
        raw.extend(rgba[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), 9)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def blend(dst, src_r, src_g, src_b, src_a):
    if src_a <= 0.0:
        return dst
    if src_a >= 1.0:
        return (src_r, src_g, src_b, 255.0)
    dr, dg, db, da = dst
    da_n = da / 255.0
    out_a = src_a + da_n * (1.0 - src_a)
    if out_a <= 1e-6:
        return (0.0, 0.0, 0.0, 0.0)
    out_r = (src_r * src_a + dr * da_n * (1.0 - src_a)) / out_a
    out_g = (src_g * src_a + dg * da_n * (1.0 - src_a)) / out_a
    out_b = (src_b * src_a + db * da_n * (1.0 - src_a)) / out_a
    return (out_r, out_g, out_b, out_a * 255.0)


def dist_segment(px, py, x1, y1, x2, y2):
    dx, dy = x2 - x1, y2 - y1
    l2 = dx * dx + dy * dy
    if l2 == 0:
        return math.hypot(px - x1, py - y1)
    t = max(0.0, min(1.0, ((px - x1) * dx + (py - y1) * dy) / l2))
    return math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))


def rounded_rect_sdf(px, py, cx, cy, hw, hh, r):
    qx = abs(px - cx) - (hw - r)
    qy = abs(py - cy) - (hh - r)
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r


def render_icon(size):
    buf = bytearray(size * size * 4)
    aa = 1.5 / size

    for y in range(size):
        ny = (y + 0.5) / size
        for x in range(size):
            nx = (x + 0.5) / size
            px = (0.0, 0.0, 0.0, 0.0)

            # Rounded warm cream badge background
            d_bg = rounded_rect_sdf(nx, ny, 0.5, 0.5, 0.45, 0.45, 0.18)
            a_bg = max(0.0, min(1.0, 0.5 - d_bg / aa))
            if a_bg > 0:
                grad = 1.0 - 0.12 * ny
                px = blend(px, 250 * grad, 244 * grad, 234 * grad, a_bg)

                # Subtle border
                d_border = abs(d_bg) - 0.015
                a_border = max(0.0, min(1.0, 0.5 - d_border / aa))
                px = blend(px, 214, 186, 162, a_border * 0.7)

            # Two crossed knitting needles behind/across yarn ball
            # Needle 1: bottom-left to top-right
            d_n1 = dist_segment(nx, ny, 0.18, 0.80, 0.83, 0.17) - 0.022
            a_n1 = max(0.0, min(1.0, 0.5 - d_n1 / aa))
            if a_n1 > 0:
                px = blend(px, 95, 112, 130, a_n1)
            # Needle 1 knob
            d_k1 = math.hypot(nx - 0.18, ny - 0.80) - 0.044
            a_k1 = max(0.0, min(1.0, 0.5 - d_k1 / aa))
            if a_k1 > 0:
                px = blend(px, 224, 159, 62, a_k1)

            # Needle 2: top-left to bottom-right
            d_n2 = dist_segment(nx, ny, 0.17, 0.17, 0.82, 0.80) - 0.022
            a_n2 = max(0.0, min(1.0, 0.5 - d_n2 / aa))
            if a_n2 > 0:
                px = blend(px, 78, 94, 112, a_n2)
            # Needle 2 knob
            d_k2 = math.hypot(nx - 0.82, ny - 0.80) - 0.044
            a_k2 = max(0.0, min(1.0, 0.5 - d_k2 / aa))
            if a_k2 > 0:
                px = blend(px, 224, 159, 62, a_k2)

            # Trailing yarn thread
            thread_y = 0.78 + 0.045 * math.sin((nx - 0.5) * 18.0)
            if 0.45 <= nx <= 0.85:
                d_thr = abs(ny - thread_y) - 0.014
                a_thr = max(0.0, min(1.0, 0.5 - d_thr / aa))
                if a_thr > 0:
                    px = blend(px, 200, 75, 58, a_thr)

            # Yarn ball body
            cx, cy, rad = 0.50, 0.51, 0.27
            dx, dy = nx - cx, ny - cy
            d_ball = math.hypot(dx, dy) - rad
            a_ball = max(0.0, min(1.0, 0.5 - d_ball / aa))
            if a_ball > 0:
                # 3D spherical shading
                light = max(0.45, 1.0 - 0.55 * math.hypot(nx - 0.41, ny - 0.41) / rad)
                base_r, base_g, base_b = 217 * light, 79 * light, 61 * light

                # Yarn wrap stripes inside ball
                u1 = (dx * 0.8 + dy * 0.6)
                u2 = (-dx * 0.6 + dy * 0.8)
                stripe1 = abs(math.sin(u1 * 26.0))
                stripe2 = abs(math.sin(u2 * 22.0 + 0.7))
                if stripe1 < 0.18 or stripe2 < 0.16:
                    base_r *= 0.76
                    base_g *= 0.74
                    base_b *= 0.74
                px = blend(px, min(255, base_r), min(255, base_g), min(255, base_b), a_ball)

                # Crisp highlight arc
                if math.hypot(nx - 0.40, ny - 0.39) < 0.075:
                    a_hi = max(0.0, 1.0 - math.hypot(nx - 0.40, ny - 0.39) / 0.075) * 0.35
                    px = blend(px, 255, 240, 230, a_hi * a_ball)

            idx = (y * size + x) * 4
            buf[idx] = int(max(0, min(255, round(px[0]))))
            buf[idx + 1] = int(max(0, min(255, round(px[1]))))
            buf[idx + 2] = int(max(0, min(255, round(px[2]))))
            buf[idx + 3] = int(max(0, min(255, round(px[3]))))

    return encode_png(size, size, buf)


def build_ico(sizes):
    images = [(s, render_icon(s)) for s in sizes]
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries = bytearray()
    payload = bytearray()
    for s, png in images:
        dim = 0 if s >= 256 else s
        entries.extend(struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png), offset))
        payload.extend(png)
        offset += len(png)
    return header + bytes(entries) + bytes(payload)


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ico_path = os.path.join(root, "cmd", "knitting-studio", "winres", "icon.ico")
    fav_path = os.path.join(root, "internal", "server", "web", "favicon.png")
    with open(ico_path, "wb") as f:
        f.write(build_ico([16, 32, 48, 256]))
    with open(fav_path, "wb") as f:
        f.write(render_icon(64))
    print("Generated:", ico_path, fav_path)


if __name__ == "__main__":
    main()
