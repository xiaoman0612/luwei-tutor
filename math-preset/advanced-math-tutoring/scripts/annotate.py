#!/usr/bin/env python3
"""annotate.py — draw red-pen grading marks on a COPY of a student's photo.

Linux/Pillow port of `annotate.ps1`. Same contract, same mark syntax, so the
skill docs only have to swap the invocation line.

Why a separate script: the agent can already read a picture, but QQ needs a
RASTER image with the marks baked in — an overlay the client composites does not
exist. This script is the renderer.

Contract:
  * NEVER writes to --src — always renders a new file.
  * Coordinates are NORMALIZED 0..1 (fractions of width/height), because the
    model estimates positions from a preview whose pixel size it cannot trust.
  * Prints ONE line of JSON on stdout: {"ok":true,"out":...} / {"ok":false,...}.
    Exit code 0 on success, 1 on failure.

Mark syntax (one --mark per annotation; labels must NOT contain commas):
  box   :x,y,w,h[,label][,color]          红色矩形框 + 可选标注
  circle:x,y,w,h[,label][,color]          椭圆圈
  tick  :x,y[,label][,color]              绿色对勾
  cross :x,y[,label][,color]              红色叉
  arrow :x1,y1,x2,y2[,label][,color]      箭头(可指向错处)
  line  :x1,y1,x2,y2[,label][,color]      直线/下划线
  text  :x,y,label[,color]                纯文字标注

A label may stack into multiple lines with a literal `\\n` (backslash + n), and
should carry the reason, not just a verdict — 用 ①②③ 编号,便于文字批改写"见图中②".

Examples:
  --grid
  --mark "tick:0.78,0.30"
  --mark "box:0.10,0.83,0.55,0.09,① 这里 a 取错"
  --mark "text:0.60,0.54,② 3(1) 结论对 记号乱\\n把 n_k 去掉 用同一个 N"
  --mark "arrow:0.62,0.55,0.40,0.47,漏了 C"
"""
from __future__ import annotations

import argparse
import json
import os
import sys

RED = (229, 57, 53)
GREEN = (46, 125, 50)
BLUE = (21, 101, 192)

# 用于自检标签编号是否连续(① ② ③ …)。模型按约定用这些字符给边注编号。
CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"

# CJK-capable faces, most preferred first. A .ttc bundles several faces; the
# indices below are tried in order because the Simplified-Chinese face is the one
# that renders both 中文 and circled digits ①②③ correctly.
FONT_CANDIDATES = [
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc", (2, 0, 1, 3)),
    ("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", (2, 0, 1, 3)),
    ("/usr/share/fonts/opentype/noto/NotoSansCJKsc-Bold.otf", (0,)),
    ("/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc", (2, 0, 1, 3)),
    ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", (0,)),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", (0,)),
]


def emit_fail(reason: str) -> None:
    print(json.dumps({"ok": False, "reason": reason}, ensure_ascii=False))
    sys.exit(1)


def load_font(size: int):
    """Return (font, path) or (None, None) when nothing usable exists."""
    from PIL import ImageFont

    for path, indices in FONT_CANDIDATES:
        if not os.path.exists(path):
            continue
        for index in indices:
            try:
                if path.lower().endswith(".ttc"):
                    return ImageFont.truetype(path, size, index=index), path
                return ImageFont.truetype(path, size), path
            except Exception:
                continue
    return None, None


def parse_color(raw: str, fallback):
    if not raw:
        return fallback
    h = raw.strip().lstrip("#")
    if len(h) == 6:
        try:
            return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))
        except ValueError:
            return fallback
    return fallback


def to_num(raw: str, fallback: float) -> float:
    try:
        return float(raw)
    except (TypeError, ValueError):
        return fallback


# ── 墨迹吸附 ──────────────────────────────────────────────────────────────────
# 为什么需要:模型是从预览图估坐标的,精度有限,实测会把框画到空白页上。与其反复
# 要求它"估准一点",不如让脚本做一次局部搜索:在给定位置附近找"墨迹最多"的平移量,
# 把框吸到学生真正写字的地方。搜索范围很小(默认 ±5%),所以不会跳到别处去。
SNAP_RANGE = 0.05  # 允许平移的比例(占图宽/高)
SNAP_STEP = 0.01   # 搜索步长
SNAP_MIN_GAIN = 1.15  # 至少要提升这么多倍才采用吸附结果,避免无意义抖动


def _ink_fraction(gray, x0: float, y0: float, x1: float, y1: float, threshold: int = 140) -> float:
    """返回该矩形内"深色像素"占比。灰度 < threshold 视为墨迹(印刷字+手写都算)。"""
    X0 = max(0, int(round(x0)))
    Y0 = max(0, int(round(y0)))
    X1 = min(gray.width, int(round(x1)))
    Y1 = min(gray.height, int(round(y1)))
    if X1 - X0 < 2 or Y1 - Y0 < 2:
        return 0.0
    hist = gray.crop((X0, Y0, X1, Y1)).histogram()  # 256 桶
    dark = sum(hist[:threshold])
    return dark / float((X1 - X0) * (Y1 - Y0))


def snap_to_ink(gray, x: float, y: float, bw: float, bh: float, w: int, h: int):
    """在 (x,y) 附近搜索墨迹最多的位置。返回 (新x, 新y, 墨迹占比, 原始占比)。"""
    base = _ink_fraction(gray, x, y, x + bw, y + bh)
    rx, ry = w * SNAP_RANGE, h * SNAP_RANGE
    sx, sy = max(1.0, w * SNAP_STEP), max(1.0, h * SNAP_STEP)
    best_frac, best_dx, best_dy = base, 0.0, 0.0
    n = int(SNAP_RANGE / SNAP_STEP)
    for i in range(-n, n + 1):
        for j in range(-n, n + 1):
            dx, dy = i * sx, j * sy
            nx = min(max(x + dx, 0.0), w - bw)
            ny = min(max(y + dy, 0.0), h - bh)
            frac = _ink_fraction(gray, nx, ny, nx + bw, ny + bh)
            if frac > best_frac:
                best_frac, best_dx, best_dy = frac, nx - x, ny - y
    if base > 0 and best_frac < base * SNAP_MIN_GAIN:
        return x, y, base, base
    if base == 0 and best_frac <= 0:
        return x, y, base, base
    return x + best_dx, y + best_dy, best_frac, base


def main() -> None:
    ap = argparse.ArgumentParser(add_help=True, description="annotate a copy of a student photo")
    ap.add_argument("--src", required=True)
    ap.add_argument("--out", default="")
    ap.add_argument("--max-width", type=int, default=1600)
    ap.add_argument("--quality", type=int, default=88)
    ap.add_argument("--mark", action="append", default=[])
    ap.add_argument("--grid", action="store_true")
    args = ap.parse_args()

    try:
        from PIL import Image, ImageDraw
    except Exception as exc:  # pragma: no cover - environment guard
        emit_fail(f"Pillow unavailable: {exc} (install: apt install python3-pil)")

    if not os.path.isfile(args.src):
        emit_fail(f"source not found: {args.src}")

    try:
        src_img = Image.open(args.src)
        src_img.load()
        src_img = src_img.convert("RGB")
    except Exception as exc:
        emit_fail(f"cannot read image: {exc}")

    # ── scale to a sane working width ─────────────────────────────────────────
    sw, sh = src_img.size
    scale = 1.0
    if args.max_width > 0 and sw > args.max_width:
        scale = args.max_width / float(sw)
    w = max(1, int(round(sw * scale)))
    h = max(1, int(round(sh * scale)))
    img = src_img.resize((w, h), Image.LANCZOS) if (w, h) != (sw, sh) else src_img

    unit = min(w, h)
    pen_w = max(3, int(round(unit * 0.0065)))
    font_size = max(16, int(round(unit * 0.023)))
    font, font_path = load_font(font_size)
    if font is None:
        emit_fail("no usable font found (install: apt install fonts-noto-cjk)")

    def px(fraction: float, size: int) -> float:
        return min(max(fraction, 0.0), 1.0) * size

    # 干净灰度图:用于墨迹吸附与自检,必须在画任何东西之前取
    gray = img.convert("L")

    # Translucent fills go on an RGBA overlay; strokes and text are drawn on the
    # composited image so they stay crisp and fully opaque.
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    od = ImageDraw.Draw(overlay)
    d = ImageDraw.Draw(img)

    def text_size(line: str):
        box = d.textbbox((0, 0), line, font=font)
        return box[2] - box[0], box[3] - box[1]

    def draw_label(text: str, x: float, y: float, color, stroke: int) -> None:
        if not text or not text.strip():
            return
        lines = [ln for ln in text.replace("\\n", "\n").split("\n") if ln != ""]
        if not lines:
            return
        pad = max(3.0, stroke * 1.4)
        sizes = [text_size(ln) for ln in lines]
        line_h = max(s[1] for s in sizes)
        text_w = max(s[0] for s in sizes)
        bw = text_w + 2 * pad
        bh = line_h * len(lines) + pad
        lx = max(0.0, min(x, w - bw))
        ly = max(0.0, min(y, h - bh))
        d.rectangle(
            [lx, ly, lx + bw, ly + bh],
            fill=(255, 255, 255),
            outline=color,
            width=max(1, int(round(stroke / 2))),
        )
        for i, ln in enumerate(lines):
            d.text((lx + pad, ly + pad / 2 + i * line_h), ln, font=font, fill=color)

    # ── optional coordinate grid (for the model to locate marks) ──────────────
    if args.grid:
        gcolor = (21, 101, 192)
        gpen = max(1, int(round(pen_w / 3)))
        gfont, _ = load_font(max(14, int(round(unit * 0.018))))
        gfont = gfont or font
        for i in range(1, 10):
            gx, gy = w * i / 10.0, h * i / 10.0
            d.line([gx, 0, gx, h], fill=gcolor, width=gpen)
            d.line([0, gy, w, gy], fill=gcolor, width=gpen)
        for i in range(10):
            for j in range(10):
                d.text(
                    (w * (i + 0.02) / 10.0, h * (j + 0.02) / 10.0),
                    f"{i},{j}",
                    font=gfont,
                    fill=gcolor,
                )

    # ── marks ─────────────────────────────────────────────────────────────────
    applied = 0
    ink_notes = []  # (kind, label, 吸附后墨迹占比, 原始占比)
    for raw in args.mark:
        if not raw or not raw.strip():
            continue
        if ":" not in raw:
            emit_fail(f"mark is missing its ':' separator: {raw}")
        kind, _, rest = raw.partition(":")
        kind = kind.strip().lower()
        parts = [kind] + rest.split(",")

        def field(i: int) -> str:
            return parts[i].strip() if i < len(parts) else ""

        try:
            if kind in ("box", "circle"):
                x, y = px(to_num(field(1), 0), w), px(to_num(field(2), 0), h)
                bw = px(to_num(field(3), 0.2), w)
                bh = px(to_num(field(4), 0.05), h)
                color = parse_color(field(6), RED)
                # 吸附到墨迹:估歪的框会被平移回学生真正写字的位置
                x, y, frac, base_frac = snap_to_ink(gray, x, y, bw, bh, w, h)
                ink_notes.append((kind, field(5)[:24], frac, base_frac))
                if kind == "box":
                    od.rectangle([x, y, x + bw, y + bh], fill=color + (34,))
                else:
                    od.ellipse([x, y, x + bw, y + bh], fill=color + (30,))
                d.rectangle([x, y, x + bw, y + bh], outline=color, width=pen_w) if kind == "box" \
                    else d.ellipse([x, y, x + bw, y + bh], outline=color, width=pen_w)
                draw_label(field(5), x, y - font_size * 1.35, color, pen_w)

            elif kind == "tick":
                x, y = px(to_num(field(1), 0), w), px(to_num(field(2), 0), h)
                color = parse_color(field(4), GREEN)
                s = unit * 0.035
                d.line(
                    [(x, y), (x + s * 0.45, y + s * 0.75), (x + s * 1.25, y - s * 0.6)],
                    fill=color,
                    width=int(round(pen_w * 1.3)),
                    joint="curve",
                )
                draw_label(field(3), x + s * 1.4, y - s, color, pen_w)

            elif kind == "cross":
                x, y = px(to_num(field(1), 0), w), px(to_num(field(2), 0), h)
                color = parse_color(field(4), RED)
                s = unit * 0.028
                lw = int(round(pen_w * 1.3))
                d.line([x, y, x + s, y + s], fill=color, width=lw)
                d.line([x + s, y, x, y + s], fill=color, width=lw)
                draw_label(field(3), x + s * 1.4, y, color, pen_w)

            elif kind in ("arrow", "line"):
                x1, y1 = px(to_num(field(1), 0), w), px(to_num(field(2), 0), h)
                x2, y2 = px(to_num(field(3), 0), w), px(to_num(field(4), 0), h)
                color = parse_color(field(6), RED if kind == "arrow" else BLUE)
                d.line([x1, y1, x2, y2], fill=color, width=pen_w)
                if kind == "arrow":
                    import math

                    ang = math.atan2(y2 - y1, x2 - x1)
                    head = max(9.0, font_size * 0.55)
                    d.polygon(
                        [
                            (x2, y2),
                            (x2 - head * math.cos(ang - 0.4), y2 - head * math.sin(ang - 0.4)),
                            (x2 - head * math.cos(ang + 0.4), y2 - head * math.sin(ang + 0.4)),
                        ],
                        fill=color,
                    )
                draw_label(field(5), x1, y1 - font_size * 1.35, color, pen_w)

            elif kind == "text":
                x, y = px(to_num(field(1), 0), w), px(to_num(field(2), 0), h)
                draw_label(field(3), x, y, parse_color(field(4), RED), pen_w)

            else:
                emit_fail(f"unknown mark kind: {kind} (expected box|circle|tick|cross|arrow|line|text)")
        except SystemExit:
            raise
        except Exception as exc:
            emit_fail(f"failed to draw mark '{raw}': {exc}")
        applied += 1

    # ── composite the translucent fills under the strokes ─────────────────────
    img = Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB")

    # ── self-check: numbering continuity + oversized boxes ────────────────────
    # 实测失败模式:模型重画时只带一部分标记,却保留原编号 → 图上出现跳号
    # (① ④ ⑥ ⑦…),学生以为漏批;或者把框画得横跨大半页,框住空白。
    # 这里把问题写进 JSON 的 warnings,模型读得到就必须处理。
    warnings = []
    all_nums = []
    for raw in args.mark:
        for ch in raw:
            if ch in CIRCLED:
                all_nums.append(CIRCLED.index(ch) + 1)
    seen = []
    for n in all_nums:
        if n not in seen:
            seen.append(n)
    if seen:
        top = max(seen)
        missing = [n for n in range(1, top + 1) if n not in seen]
        if missing:
            warnings.append(
                "编号不连续:缺 " + " ".join(CIRCLED[n - 1] for n in missing)
                + " —— 要么补上这些标记,要么把编号重排成连续的 ①②③…"
            )
        # 注意:必须用 all_nums(未去重)才能发现重复编号
        dup = sorted({n for n in all_nums if all_nums.count(n) > 1})
        if dup:
            warnings.append("编号重复:" + " ".join(CIRCLED[n - 1] for n in dup))
    for raw in args.mark:
        kind, _, rest = raw.partition(":")
        kind = kind.strip().lower()
        parts = rest.split(",")
        try:
            if kind in ("box", "circle"):
                bw = to_num(parts[2].strip() if len(parts) > 2 else "", 0.2)
                bh = to_num(parts[3].strip() if len(parts) > 3 else "", 0.05)
                if bw > 0.72 or bh > 0.22:
                    warnings.append(
                        f"框过大({kind} w={bw:.2f} h={bh:.2f}):很可能框住空白;"
                        "收紧到目标那一行的范围再画"
                    )
        except Exception:
            pass

    # 墨迹自检:吸附之后框内仍然几乎没有墨迹 → 位置大概还是错的
    snapped = 0
    for kind, label, frac, base in ink_notes:
        if frac > base + 1e-9:
            snapped += 1
        if frac < 0.02:
            warnings.append(
                f"标记「{label}」框内几乎没有墨迹(占比 {frac:.1%}):位置可能仍不对,"
                "请对着网格图重估坐标再画"
            )

    # ── save ──────────────────────────────────────────────────────────────────
    out = args.out
    if not out or not out.strip():
        d_dir = os.path.dirname(os.path.abspath(args.src))
        base = os.path.splitext(os.path.basename(args.src))[0]
        ext = ".png" if args.grid else ".jpg"
        out = os.path.join(d_dir, f"{base}-annotated{ext}")
    out = os.path.abspath(out)
    out_dir = os.path.dirname(out)
    if out_dir and not os.path.isdir(out_dir):
        os.makedirs(out_dir, exist_ok=True)

    try:
        if out.lower().endswith(".png"):
            img.save(out, format="PNG")
        else:
            img.save(out, format="JPEG", quality=int(args.quality))
    except Exception as exc:
        emit_fail(f"cannot write output: {exc}")

    print(
        json.dumps(
            {
                "ok": True,
                "out": out,
                "width": w,
                "height": h,
                "bytes": os.path.getsize(out),
                "marks": applied,
                "snapped": snapped,
                "font": os.path.basename(font_path or ""),
                **({"warnings": warnings} if warnings else {}),
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
