#!/usr/bin/env python3
"""
Генератор готовой печатной схемы сумки-хобо из 6-лепестковых цветочных мотивов крючком
(SVG + PNG через ImageMagick MVG без внешних библиотек).
"""
import math
import os
import subprocess
import tempfile

W, H = 1600, 1060
PETAL = "#F7F1E5"
CENTER = "#DEC9AF"


def build_elements():
    """Возвращает (svg_lines, mvg_lines)."""
    svg = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
        '<rect width="100%" height="100%" fill="#FAF7F2"/>',
    ]
    mvg = [
        f'viewbox 0 0 {W} {H}',
        'fill #FAF7F2 stroke none',
        f'rectangle 0,0 {W},{H}',
    ]

    def rect(x, y, w, h, rx, fill, stroke="none", sw=1):
        svg.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>')
        mvg.append(f'fill {fill} stroke {stroke} stroke-width {sw}')
        mvg.append(f'roundrectangle {x},{y} {x+w},{y+h} {rx},{rx}')

    def line(x1, y1, x2, y2, stroke, sw=1.5, dash=None):
        dash_attr = f' stroke-dasharray="{dash}"' if dash else ''
        svg.append(f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{stroke}" stroke-width="{sw}"{dash_attr}/>')
        if dash:
            mvg.append(f'fill none stroke {stroke} stroke-width {sw} stroke-dasharray {dash} 0')
        else:
            mvg.append(f'fill none stroke {stroke} stroke-width {sw} stroke-dasharray none')
        mvg.append(f'line {x1:.1f},{y1:.1f} {x2:.1f},{y2:.1f}')

    def circle(cx, cy, r, fill, stroke="none", sw=1):
        svg.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.1f}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>')
        mvg.append(f'fill {fill} stroke {stroke} stroke-width {sw} stroke-dasharray none')
        mvg.append(f'circle {cx:.1f},{cy:.1f} {cx+r:.1f},{cy:.1f}')

    def ellipse(cx, cy, rx, ry, deg, fill, stroke="none", sw=1):
        svg.append(f'<ellipse cx="{cx:.1f}" cy="{cy:.1f}" rx="{rx:.1f}" ry="{ry:.1f}" transform="rotate({deg:.1f} {cx:.1f} {cy:.1f})" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>')
        mvg.append('push graphic-context')
        mvg.append(f'translate {cx:.1f},{cy:.1f} rotate {deg:.1f}')
        mvg.append(f'fill {fill} stroke {stroke} stroke-width {sw} stroke-dasharray none')
        mvg.append(f'ellipse 0,0 {rx:.1f},{ry:.1f} 0,360')
        mvg.append('pop graphic-context')

    def text(x, y, content, size=14, color="#1F242B", bold=False, align="start", mono=False, vcenter=False):
        anchor = {"start": "start", "center": "middle", "end": "end"}[align]
        base = ' dominant-baseline="central"' if vcenter else ''
        fw = "bold" if bold else "normal"
        ff = "DejaVu Sans Mono, monospace" if mono else "DejaVu Sans, Segoe UI, Arial, sans-serif"
        svg.append(f'<text x="{x:.1f}" y="{y:.1f}" text-anchor="{anchor}"{base} font-family="{ff}" font-size="{size}" font-weight="{fw}" fill="{color}">{content}</text>')
        mvg_font = "DejaVu-Sans-Mono-Bold" if (mono and bold) else "DejaVu-Sans-Mono" if mono else "DejaVu-Sans-Bold" if bold else "DejaVu-Sans"
        grav = {"start": "NorthWest", "center": "North", "end": "NorthEast"}[align]
        safe_txt = content.replace("'", "\\'")
        ty = y + (size * 0.35 if vcenter else -size * 0.85)
        mvg.append(f'fill {color} stroke none font {mvg_font} font-size {size}')
        if align == "center":
            mvg.append(f'push graphic-context')
            mvg.append(f'gravity Center text {x - W/2:.1f},{y - H/2 + (0 if vcenter else -size*0.35):.1f} \'{safe_txt}\'')
            mvg.append(f'pop graphic-context')
        else:
            mvg.append(f'text {x:.1f},{ty + size*0.85:.1f} \'{safe_txt}\'')

    # Header
    rect(24, 20, 1552, 84, 14, "#FFFFFF", "#DED5C8", 2)
    text(48, 56, "Схема вязания крючком: Сумка-хобо «Ромашка» из 38 цветочных мотивов", size=25, color="#1F242B", bold=True)
    text(48, 86, "Пряжа: хлопок / полиэфирный шнур 2 мм (≈ 290–320 г) · Крючок 3.5–4.0 мм · Размер готовой сумки: ~40 × 41 см", size=14.5, color="#5A626D")

    # Card 1: Flower Motif Symbol Diagram
    rect(24, 122, 600, 630, 14, "#FFFFFF", "#DED5C8", 2)
    text(48, 158, "1. Графическая схема 1 мотива (крючок)", size=20, color="#1F242B", bold=True)
    text(48, 184, "Кольцо 5 ВП → 12 СБН → 6 кластеров по 4 ССН + арки 3 ВП", size=13.5, color="#666C75")

    cx, cy, R = 324, 435, 198
    for i in range(6):
        deg = i * 60
        rad = math.radians(deg - 90)
        px = cx + math.cos(rad) * (R * 0.60)
        py = cy + math.sin(rad) * (R * 0.60)
        ellipse(px, py, R * 0.21, R * 0.36, deg, PETAL, "#CFC3B4", 1.5)

    circle(cx, cy, R * 0.24, CENTER, "#9B8B7A", 1.5)

    for i in range(5):
        a = i * 2 * math.pi / 5
        ox = cx + math.cos(a) * (R * 0.11)
        oy = cy + math.sin(a) * (R * 0.11)
        ellipse(ox, oy, 5, 2.8, math.degrees(a) + 90, "none", "#1F242B", 1.8)

    for i in range(12):
        a = i * 2 * math.pi / 12 - math.pi / 2
        sx = cx + math.cos(a) * (R * 0.29)
        sy = cy + math.sin(a) * (R * 0.29)
        text(sx, sy, "+", size=18, color="#2D5A7B", bold=True, align="center", mono=True, vcenter=True)

    for i in range(6):
        a = i * 2 * math.pi / 6 - math.pi / 2
        tip_x = cx + math.cos(a) * (R * 0.87)
        tip_y = cy + math.sin(a) * (R * 0.87)
        base_r = R * 0.36

        for da in (-0.17, -0.055, 0.055, 0.17):
            bx = cx + math.cos(a + da) * base_r
            by = cy + math.sin(a + da) * base_r
            line(bx, by, tip_x, tip_y, "#C84B31", 2.2)
            mx, my = (bx + tip_x) * 0.5, (by + tip_y) * 0.5
            nx, ny = -math.sin(a + da) * 6, math.cos(a + da) * 6
            line(mx - nx, my - ny, mx + nx, my + ny, "#C84B31", 2.0)

        circle(tip_x, tip_y, 4.5, "#C84B31")

        next_a = ((i + 1) * 2 * math.pi / 6) - math.pi / 2
        nt_x = cx + math.cos(next_a) * (R * 0.87)
        nt_y = cy + math.sin(next_a) * (R * 0.87)
        mid_a = (a + next_a) * 0.5
        mid_x = cx + math.cos(mid_a) * (R * 0.83)
        mid_y = cy + math.sin(mid_a) * (R * 0.83)

        for idx, t in enumerate((0.25, 0.5, 0.75)):
            px = (1 - t) ** 2 * tip_x + 2 * (1 - t) * t * mid_x + t ** 2 * nt_x
            py = (1 - t) ** 2 * tip_y + 2 * (1 - t) * t * mid_y + t ** 2 * nt_y
            ellipse(px, py, 6, 3.4, math.degrees(mid_a) + 90, "#FFFFFF", "#2D5A7B", 1.8)
            if idx == 1:
                circle(px, py, 3.6, "#2D5A7B")

    text(324, 690, "Синие точки (•) — соединительный столбик (СС) в арку соседа", size=13, color="#2D5A7B", bold=True, align="center")
    text(324, 718, "Овал = ВП · Плюс (+) = СБН · Красный пучок = Кластер 4 ССН", size=12.5, color="#5A626D", align="center")

    # Card 2: Bag Assembly Map (38 motifs)
    rx, ry, rw, rh = 644, 122, 932, 630
    rect(rx, ry, rw, rh, 14, "#FFFFFF", "#DED5C8", 2)
    text(rx + 24, ry + 36, "2. Раскладка сумки-хобо (Перед + Спинка = 38 мотивов)", size=20, color="#1F242B", bold=True)
    text(rx + 24, ry + 62, "Корпус: 3 ряда × 10 мотивов вкруговую (№1–30) · Лямки: 2→1→1 спереди и сзади (№31–38)", size=13.5, color="#666C75")

    cols, body_rows, half = 10, 3, 5
    strap_pattern = [2, 1, 1]
    nodes, seen = [], set()

    def add_node(c, r, zone, side):
        if (c, r) in seen:
            return
        seen.add((c, r))
        nodes.append({"id": len(nodes) + 1, "col": c, "row": r, "zone": zone, "side": side})

    for r in range(body_rows):
        for c in range(cols):
            add_node(c, r, "bottom" if r == 0 else "body", "front" if c < half else "back")

    for s_idx, cnt in enumerate(strap_pattern):
        r = body_rows + s_idx
        parity_shift = 1 if (r % 2 == 0 and cnt == 1) else 0
        start_off = (cnt - 1) // 2
        for i in range(cnt):
            add_node(2 - start_off + i + parity_shift, r, "strap", "front")
            add_node(7 - start_off + i + parity_shift, r, "strap", "back")

    rad = 42.0
    dx = rad * math.sqrt(3)
    dy = rad * 1.52
    ox = rx + 96
    oy = ry + 528

    def pos(n):
        return (ox + n["col"] * dx + (n["row"] % 2) * (dx / 2), oy - n["row"] * dy)

    mid_x = ox + (half - 0.25) * dx
    line(mid_x, ry + 86, mid_x, oy + rad + 14, "#9DB4C4", 2, "7,5")
    text(ox + 2 * dx, ry + 100, "ПЕРЕДНЯЯ ЧАСТЬ (19 шт.)", size=14, color="#2D5A7B", bold=True, align="center")
    text(ox + 7 * dx, ry + 100, "ЗАДНЯЯ ЧАСТЬ (19 шт.)", size=14, color="#2D5A7B", bold=True, align="center")

    pf = pos(next(n for n in nodes if n["row"] == 5 and n["side"] == "front"))
    pb = pos(next(n for n in nodes if n["row"] == 5 and n["side"] == "back"))
    ctrl_x, ctrl_y = (pf[0] + pb[0]) / 2, pf[1] - rad * 1.8
    svg.append(f'<path d="M {pf[0]:.1f} {pf[1]-rad*0.85:.1f} Q {ctrl_x:.1f} {ctrl_y:.1f} {pb[0]:.1f} {pb[1]-rad*0.85:.1f}" fill="none" stroke="#C84B31" stroke-width="2.2" stroke-dasharray="6,4"/>')
    mvg.append('fill none stroke #C84B31 stroke-width 2.2 stroke-dasharray 6,4')
    mvg.append(f'path "M {pf[0]:.1f},{pf[1]-rad*0.85:.1f} Q {ctrl_x:.1f},{ctrl_y:.1f} {pb[0]:.1f},{pb[1]-rad*0.85:.1f}"')
    text(ctrl_x, pf[1] - rad * 1.45, "Соединение лямок на плече", size=13, color="#C84B31", bold=True, align="center")

    line(ox - rad * 0.6, oy + rad + 14, ox + (cols - 0.4) * dx, oy + rad + 14, "#2D5A7B", 2, "6,4")
    text(rx + rw / 2, oy + rad + 36, "↕ Дно: передний нижний ряд (1–5) сшивается с задним (6–10) · Боковой стык по кольцу", size=13, color="#2D5A7B", bold=True, align="center")

    for n in nodes:
        x, y = pos(n)
        stroke = "#C84B31" if n["zone"] == "strap" else "#2D5A7B" if n["zone"] == "bottom" else "#6E6256"
        for p in range(6):
            a = p * 2 * math.pi / 6
            px = x + math.cos(a) * (rad * 0.54)
            py = y + math.sin(a) * (rad * 0.54)
            circle(px, py, rad * 0.34, PETAL, stroke, 1.4)
        circle(x, y, rad * 0.29, CENTER, stroke, 1.4)
        text(x, y, str(n["id"]), size=13, color="#1F242B", bold=True, align="center", mono=True, vcenter=True)

    # Footer Instructions Card
    rect(24, 772, 1552, 264, 14, "#FFFFFF", "#DED5C8", 2)
    text(48, 808, "3. Пошаговая инструкция по вязанию и сборке", size=19, color="#1F242B", bold=True)

    left_lines = [
        "ВЯЗАНИЕ 1 МОТИВА (нужно 38 шт.):",
        "• Начало: набрать 5 ВП и замкнуть в кольцо (или кольцо амигуруми).",
        "• Ряд 1: 1 ВП подъёма, 12 СБН в кольцо, замкнуть СС в 1-й СБН.",
        "• Ряд 2: *кластер из 4 ССН с общей вершиной, 3 ВП, пропуск 1 СБН* × 6 раз.",
        "• Соединение: во 2-м ряду замените среднюю ВП арки на СС в арку соседа."
    ]
    right_lines = [
        "СБОРКА СУМКИ-ХОБО:",
        "1. Корпус: соедините 30 мотивов в кольцо — 3 ряда по 10 мотивов (№1–30).",
        "2. Дно: сложите полотно пополам и соедините нижние лепестки №1–5 с №6–10.",
        "3. Лямки: надвяжите спереди и сзади по центру сужающиеся лямки (2 → 1 → 1).",
        "4. Плечо и край: соедините №37 и №38 на плече; край проймы обвяжите СБН."
    ]

    y = 846
    for idx, ln in enumerate(left_lines):
        text(48, y, ln, size=14, color="#C84B31" if idx == 0 else "#252B33", bold=(idx == 0))
        y += 35

    y = 846
    for idx, ln in enumerate(right_lines):
        text(820, y, ln, size=14, color="#2D5A7B" if idx == 0 else "#252B33", bold=(idx == 0))
        y += 35

    svg.append("</svg>")
    return "\n".join(svg), "\n".join(mvg)


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    ex_dir = os.path.join(root, "examples")
    os.makedirs(ex_dir, exist_ok=True)
    svg_path = os.path.join(ex_dir, "sumka_romashka_shema.svg")
    png_path = os.path.join(ex_dir, "sumka_romashka_shema.png")

    svg_txt, mvg_txt = build_elements()
    with open(svg_path, "w", encoding="utf-8") as f:
        f.write(svg_txt)

    with tempfile.NamedTemporaryFile("w", suffix=".mvg", delete=False, encoding="utf-8") as tf:
        tf.write(mvg_txt)
        mvg_path = tf.name

    try:
        subprocess.run(
            ["convert", "-size", f"{W}x{H}", "xc:#FAF7F2", "-draw", f"@{mvg_path}", png_path],
            check=True,
        )
    finally:
        os.unlink(mvg_path)

    print("Generated:", svg_path, png_path)


if __name__ == "__main__":
    main()
