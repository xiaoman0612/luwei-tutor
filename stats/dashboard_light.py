# -*- coding: utf-8 -*-
"""Render the 璐微 operations dashboard mock as a PNG using Pillow (2x supersampling)."""
from PIL import Image, ImageDraw, ImageFont, ImageFilter
import json, math

W, H = 1680, 1180
S = 2
img = Image.new('RGB', (W * S, H * S), '#eef2f7')
d = ImageDraw.Draw(img)

FONT_DIR = 'C:/Windows/Fonts/'
def F(size, bold=False, mono=False):
    name = 'consola.ttf' if mono else ('msyhbd.ttc' if bold else 'msyh.ttc')
    return ImageFont.truetype(FONT_DIR + name, int(size * S))

def px(v): return int(round(v * S))

def rr(x0, y0, x1, y1, r, fill=None, outline=None, width=1):
    d.rounded_rectangle([px(x0), px(y0), px(x1), px(y1)], radius=px(r), fill=fill, outline=outline, width=px(width))

def text(x, y, s, font, fill, anchor='la'):
    d.text((px(x), px(y)), s, font=font, fill=fill, anchor=anchor)

def line(x0, y0, x1, y1, fill, width=1):
    d.line([(px(x0), px(y0)), (px(x1), px(y1))], fill=fill, width=px(width))

def vgrad(x0, y0, x1, y1, top, bottom, r=0):
    """vertical gradient rectangle, optionally rounded via mask"""
    h = max(1, int((y1 - y0) * S))
    w = max(1, int((x1 - x0) * S))
    grad = Image.new('RGB', (1, h))
    gd = ImageDraw.Draw(grad)
    t = tuple(int(top[i:i+2], 16) for i in (1, 3, 5))
    b = tuple(int(bottom[i:i+2], 16) for i in (1, 3, 5))
    for i in range(h):
        k = i / max(1, h - 1)
        gd.point((0, i), (int(t[0] + (b[0] - t[0]) * k), int(t[1] + (b[1] - t[1]) * k), int(t[2] + (b[2] - t[2]) * k)))
    grad = grad.resize((w, h))
    mask = Image.new('L', (w, h), 0)
    md = ImageDraw.Draw(mask)
    if r:
        md.rounded_rectangle([0, 0, w - 1, h - 1], radius=px(r), fill=255)
    else:
        md.rectangle([0, 0, w - 1, h - 1], fill=255)
    img.paste(grad, (px(x0), px(y0)), mask)

# ---------- background ----------
bg = Image.new('RGB', img.size, '#eef2f7')
bgd = ImageDraw.Draw(bg)
for i in range(img.size[1]):
    k = i / img.size[1]
    c = (int(246 + (235 - 246) * k), int(248 + (241 - 248) * k), int(252 + (247 - 252) * k))
    bgd.line([(0, i), (img.size[0], i)], fill=c)
glow = Image.new('RGBA', img.size, (0, 0, 0, 0))
gd = ImageDraw.Draw(glow)
gd.ellipse([px(-500), px(-420), px(760), px(420)], fill=(110, 150, 255, 40))
gd.ellipse([px(1180), px(760), px(2100), px(1500)], fill=(150, 130, 255, 30))
glow = glow.filter(ImageFilter.GaussianBlur(px(120)))
bg = Image.alpha_composite(bg.convert('RGBA'), glow).convert('RGB')
img.paste(bg, (0, 0))
d = ImageDraw.Draw(img)

C_CARD_TOP, C_CARD_BOT = '#ffffff', '#ffffff'
C_BORDER = '#e4e9f2'
C_TEXT = '#1f2a3a'
C_LAB = '#6b7a90'
C_HINT = '#949fb0'
C_BLUE, C_GREEN, C_VIOLET, C_AMBER = '#2563eb', '#10b981', '#7c3aed', '#f59e0b'

def card(x0, y0, x1, y1, r=12):
    w = int((x1 - x0) * S); h = int((y1 - y0) * S)
    sh = Image.new('RGBA', (w + px(64), h + px(64)), (0, 0, 0, 0))
    sd = ImageDraw.Draw(sh)
    sd.rounded_rectangle([px(32), px(36), px(32) + w, px(36) + h], radius=px(r), fill=(26, 45, 80, 26))
    sh = sh.filter(ImageFilter.GaussianBlur(px(9)))
    img.paste(sh, (px(x0) - px(32), px(y0) - px(32)), sh)
    d.rounded_rectangle([px(x0), px(y0), px(x1), px(y1)], radius=px(r), fill='#ffffff', outline=C_BORDER, width=px(1))

# ---------- header ----------
pad = 28
card_x0, card_x1 = pad, W - pad

# logo
vgrad(pad, 24, pad + 38, 62, '#2563eb', '#7a5cff', 10)
text(pad + 19, 43, '璐', F(19, bold=True), '#ffffff', anchor='mm')
text(pad + 54, 28, '璐微 · QQ 数学辅导机器人', F(21, bold=True), C_TEXT)
text(pad + 54 + 268, 34, '运营后台 / 用量概览', F(12), C_LAB)
text(pad + 54, 55, 'DeepSeek Harness 会话日志 · 用户端调用统计 · 数据截至 2026-12-02', F(12), C_LAB)

# right pills
def pill(x, y, w, label, dot=False):
    rr(x, y, x + w, y + 30, 15, fill='#ffffff', outline='#dfe5ef')
    tx = x + 14
    if dot:
        d.ellipse([px(tx), px(y + 12), px(tx + 7), px(y + 19)], fill=C_GREEN)
        tx += 14
    text(tx, y + 15, label, F(11.5), '#5f6f85', anchor='lm')

pill(W - pad - 252, 27, 252, '快照生成 2026-12-05 11:52', dot=True)
pill(W - pad - 500, 27, 236, '范围 2026-09-23 – 12-02')
pill(W - pad - 700, 27, 188, '旧机 · D:\\ds workpart')

# ---------- KPI ----------
ky0, ky1 = 90, 194
gap = 14
cw = (card_x1 - card_x0 - gap * 5) / 6
kpis = [
    ('QQ 用户', '12', '人', '真实外测 11 人 · 自测号 1'),
    ('会话数', '53', '', '真实用户 21 · 自测 32'),
    ('用户提问', '255', '', '图片提问 74 条（29%）'),
    ('模型调用', '1,193', '', '平均每问 4.7 次 · 失败 3'),
    ('计量 Tokens', '55.9', 'M', '缓存命中率 98.4%'),
    ('估算成本', '$1.16', '', '≈ ¥8.3 · 真实用户 $0.43'),
]
for i, (lab, val, unit, delta) in enumerate(kpis):
    x0 = card_x0 + i * (cw + gap)
    card(x0, ky0, x0 + cw, ky1)
    text(x0 + 16, ky0 + 14, lab, F(12), C_LAB)
    vf = F(29, bold=True)
    text(x0 + 16, ky0 + 33, val, vf, C_TEXT)
    if unit:
        tw = d.textlength(val, font=vf) / S
        text(x0 + 16 + tw + 3, ky0 + 47, unit, F(15), '#6b7a90')
    text(x0 + 16, ky0 + 74, delta, F(11), C_HINT)

# ---------- mid: weekly chart + donut ----------
my0, my1 = 208, 560
mw = (card_x1 - card_x0 - gap) * 0.66
card(card_x0, my0, card_x0 + mw, my1)
card(card_x0 + mw + gap, my0, card_x1, my1)

# weekly panel header
text(card_x0 + 18, my0 + 16, '每周提问与模型调用', F(14, bold=True), C_TEXT)
lx = card_x0 + mw - 210
d.rectangle([px(lx), px(my0 + 21), px(lx + 8), px(my0 + 29)], fill=C_BLUE)
text(lx + 13, my0 + 25, '提问', F(11), '#5f6f85', anchor='lm')
cx = lx + 62
d.ellipse([px(cx), px(my0 + 21), px(cx + 8), px(my0 + 29)], fill=C_GREEN)
text(cx + 13, my0 + 25, '模型调用', F(11), '#5f6f85', anchor='lm')

weekly = [
    ('09-23', 49, 172), ('09-30', 26, 113), ('10-07', 55, 233), ('10-14', 96, 554),
    ('10-21', 2, 4), ('10-28', 19, 100), ('11-09', 4, 6), ('11-30', 4, 11),
]
cx0, cx1 = card_x0 + 58, card_x0 + mw - 66
cy0, cy1 = my0 + 58, my1 - 38
maxMsg, maxCall = 100, 600
for i in range(5):
    y = cy0 + (cy1 - cy0) * i / 4
    line(cx0, y, cx1, y, '#e8edf4')
    text(cx0 - 8, y, str(int(maxMsg - maxMsg * i / 4)), F(10), '#9aa6b7', anchor='rm')
    text(cx1 + 8, y, str(int(maxCall - maxCall * i / 4)), F(10), '#9aa6b7', anchor='lm')

slot = (cx1 - cx0) / len(weekly)
bw = slot * 0.42
pts = []
for i, (w, msgs, calls) in enumerate(weekly):
    cx = cx0 + slot * (i + 0.5)
    bh = (cy1 - cy0) * msgs / maxMsg
    vgrad(cx - bw / 2, cy1 - bh, cx + bw / 2, cy1, '#6f9bff', '#2563eb', 3)
    text(cx, cy1 - bh - 6, str(msgs), F(10), '#6b7a90', anchor='mb')
    text(cx, cy1 + 14, w, F(10), '#949fb0', anchor='ma')
    pts.append((cx, cy1 - (cy1 - cy0) * calls / maxCall))

for a, b in zip(pts, pts[1:]):
    line(a[0], a[1], b[0], b[1], C_GREEN, 2)
for (x, y), (w, msgs, calls) in zip(pts, weekly):
    d.ellipse([px(x - 3.4), px(y - 3.4), px(x + 3.4), px(y + 3.4)], fill='#ffffff', outline=C_GREEN, width=px(2))
    pass

# donut panel
dx0 = card_x0 + mw + gap
text(dx0 + 18, my0 + 16, 'Token 结构', F(14, bold=True), C_TEXT)
text(dx0 + 18 + 92, my0 + 18, '计量 55,928,051', F(11), C_HINT)
dcx, dcy, R1, R0 = dx0 + 120, my0 + 190, 92, 68
segs = [(1.59, C_BLUE), (97.17, C_VIOLET), (1.20, C_GREEN)]
ang = -90.0
for v, col in segs:
    ext = v / 100 * 360
    d.arc([px(dcx - R1), px(dcy - R1), px(dcx + R1), px(dcy + R1)], ang, ang + ext, fill=col, width=px(R1 - R0))
    ang += ext
text(dcx, dcy - 8, '55.9M', F(17, bold=True), C_TEXT, anchor='mm')
text(dcx, dcy + 14, '计量 tokens', F(10), C_LAB, anchor='mm')

lx2 = dx0 + 236
rows = [('输入（未缓存）', '890,301', C_BLUE), ('缓存读取', '54,365,184', C_VIOLET), ('输出', '672,566', C_GREEN)]
for i, (lab, val, col) in enumerate(rows):
    y = my0 + 120 + i * 42
    d.rectangle([px(lx2), px(y - 5), px(lx2 + 8), px(y + 3)], fill=col)
    text(lx2 + 14, y, lab, F(12), '#3d4a5f', anchor='lm')
    text(dx0 + (card_x1 - dx0) - 20, y, val, F(12, bold=True), C_TEXT, anchor='rm')

# ---------- table panel ----------
ty0, ty1 = 574, 910
card(card_x0, ty0, card_x1, ty1)
text(card_x0 + 18, ty0 + 15, '用户用量排行', F(14, bold=True), C_TEXT)
text(card_x0 + 140, ty0 + 17, '按模型调用降序 · 用户标识已脱敏', F(11), C_HINT)

cols = [
    ('用户', 'user', 40, 'l'), ('会话', 'n', 470, 'r'), ('提问', 'n', 555, 'r'), ('模型调用', 'n', 650, 'r'),
    ('输入 Tokens', 'n', 800, 'r'), ('输出 Tokens', 'n', 950, 'r'), ('成本', 'n', 1060, 'r'),
    ('活跃日', 'n', 1150, 'r'), ('首次', 'l', 1240, 'l'), ('末次', 'l', 1310, 'l'),
]
hy = ty0 + 48
for label, kind, x, al in cols:
    text(card_x0 + x, hy, label, F(11), '#8b98ad', anchor=('rm' if al == 'r' else 'lm'))
line(card_x0 + 18, hy + 14, card_x1 - 18, hy + 14, '#e9eef6')

rows_data = [
    ('5tn3j7', '自测号', 'tag-test', 32, 131, 777, '593,749', '445,177', '$0.732', 21, '09-23', '12-02'),
    ('1sx1i3v', '重度', 'tag-lead', 3, 75, 184, '113,605', '107,384', '$0.214', 3, '10-07', '10-18'),
    ('1aler45', '', '', 1, 5, 88, '61,959', '62,757', '$0.094', 1, '10-13', '10-13'),
    ('y0tpqr', '', '', 4, 11, 58, '42,536', '34,670', '$0.058', 4, '09-24', '10-16'),
    ('9us9rs', '', '', 4, 14, 35, '23,145', '7,038', '$0.025', 3, '09-30', '10-14'),
    ('19vyk2r', '', '', 2, 8, 20, '9,946', '5,246', '$0.015', 2, '10-12', '10-18'),
    ('其他 6 人', '', '', 7, 11, 31, '45,361', '10,294', '$0.021', 6, '09-25', '11-15'),
]
ry = hy + 30
for ri, r in enumerate(rows_data):
    name, tag, tagcls, sess, msgs, calls, inp, out, cost, days, first, last = r
    if name == '其他 6 人':
        text(card_x0 + 40, ry, name, F(11.5, bold=True), '#6b7a90', anchor='lm')
    else:
        text(card_x0 + 40, ry, name, F(11.5, bold=True, mono=True), C_TEXT, anchor='lm')
    if tag:
        tw = d.textlength(name, font=F(11.5, bold=True, mono=True)) / S
        tx = card_x0 + 40 + tw + 10
        bgc = '#fff4e3' if tagcls == 'tag-test' else '#e8f0fe'
        fgc = C_AMBER if tagcls == 'tag-test' else '#1d4ed8'
        bdc = '#f2d3a0' if tagcls == 'tag-test' else '#c7dbff'
        rr(tx, ry - 8, tx + (44 if tag == '自测号' else 34), ry + 8, 8, fill=bgc, outline=bdc)
        text(tx + (22 if tag == '自测号' else 17), ry, tag, F(9.5), fgc, anchor='mm')
    text(card_x0 + 470, ry, str(sess), F(12), '#33415a', anchor='rm')
    text(card_x0 + 555, ry, str(msgs), F(12), '#33415a', anchor='rm')
    text(card_x0 + 650, ry, str(calls), F(12), '#33415a', anchor='rm')
    text(card_x0 + 800, ry, inp, F(12), '#33415a', anchor='rm')
    text(card_x0 + 950, ry, out, F(12), '#33415a', anchor='rm')
    text(card_x0 + 1060, ry, cost, F(12), '#33415a', anchor='rm')
    text(card_x0 + 1150, ry, str(days), F(12), '#33415a', anchor='rm')
    text(card_x0 + 1240, ry, first, F(12), '#6b7a90', anchor='lm')
    text(card_x0 + 1310, ry, last, F(12), '#6b7a90', anchor='lm')
    if ri < len(rows_data) - 1:
        line(card_x0 + 18, ry + 16, card_x1 - 18, ry + 16, '#f1f4f9')
    ry += 36

# ---------- bottom row ----------
by0, by1 = 924, 1128
bw3 = (card_x1 - card_x0 - gap * 2) / 3
# panel 1
x0 = card_x0
card(x0, by0, x0 + bw3, by1)
text(x0 + 18, by0 + 14, '单次调用 / 单条提问', F(14, bold=True), C_TEXT)
text(x0 + 168, by0 + 16, 'tokens 均值', F(11), C_HINT)
mx0 = x0 + 18
for i, (l1, v, l2) in enumerate([('每次调用', '46,878', '其中缓存 45,568'), ('每条提问', '219,326', '输出 2,638')]):
    bx = mx0 + i * (bw3 - 36 - 10) / 2
    bw2 = (bw3 - 36 - 10) / 2
    rr(bx, by0 + 44, bx + bw2, by0 + 108, 9, fill='#f5f8fc', outline='#e6ebf3')
    text(bx + 12, by0 + 52, l1, F(11), C_LAB)
    text(bx + 12, by0 + 66, v, F(20, bold=True), C_TEXT)
    text(bx + 12, by0 + 92, l2, F(11), C_HINT)
text(x0 + 18, by1 - 30, '输出:输入 ≈ 0.76:1 · 每条提问平均触发 4.7 次调用', F(11), C_HINT)

# panel 2: peak/off
x0 = card_x0 + bw3 + gap
card(x0, by0, x0 + bw3, by1)
text(x0 + 18, by0 + 14, '峰谷成本', F(14, bold=True), C_TEXT)
text(x0 + 100, by0 + 16, 'DeepSeek 计费时段', F(11), C_HINT)
text(x0 + 18, by0 + 46, '高峰（工作日 09–12 / 14–18）· 307 次调用', F(11), '#5f6f85')
rr(x0 + 18, by0 + 62, x0 + bw3 - 18, by0 + 80, 5, fill='#f5f8fc')
vgrad(x0 + 18, by0 + 62, x0 + 18 + (bw3 - 36) * 0.364, by0 + 80, '#f59e0b', '#ef7d3a', 5)
text(x0 + 18, by0 + 86, '$0.422 · 36%  单价 $0.44 / 1.32', F(10.5), '#5f6f85')
text(x0 + 18, by0 + 106, '低谷（晚间等）· 885 次调用', F(11), '#5f6f85')
rr(x0 + 18, by0 + 122, x0 + bw3 - 18, by0 + 140, 5, fill='#f5f8fc')
vgrad(x0 + 18, by0 + 122, x0 + 18 + (bw3 - 36) * 0.636, by0 + 140, '#10b981', '#2563eb', 5)
text(x0 + 18, by0 + 146, '$0.736 · 64%  单价 $0.22 / 0.66', F(10.5), '#5f6f85')

# panel 3: hours
x0 = card_x0 + 2 * (bw3 + gap)
card(x0, by0, x0 + bw3, by1)
text(x0 + 18, by0 + 14, '提问时段分布', F(14, bold=True), C_TEXT)
text(x0 + 122, by0 + 16, '24h · 晚间 20–22 点占 28%', F(11), C_HINT)
hours = [7,0,0,0,0,0,0,4,21,20,16,12,2,21,19,4,12,6,14,16,24,34,13,10]
hx0, hx1 = x0 + 18, x0 + bw3 - 18
hy0, hy1 = by0 + 44, by0 + 78
mx = max(hours)
slotw = (hx1 - hx0) / 24
for i, v in enumerate(hours):
    bh = (hy1 - hy0) * v / mx
    col = C_AMBER if 20 <= i <= 22 else C_BLUE
    rr(hx0 + i * slotw + slotw * 0.14, hy1 - bh, hx0 + i * slotw + slotw * 0.86, hy1, 2, fill=col)
    if i % 4 == 0:
        text(hx0 + i * slotw + slotw / 2, hy1 + 8, f'{i}h', F(9), '#949fb0', anchor='ma')
text(x0 + 18, by1 - 26, '响应中位 5.8 s · P90 43.0 s · 会话时长中位 5 分钟', F(11), C_HINT)

# ---------- footer ----------
text(pad, 1146, '口径：仅本机旧机 2026-12-02 前会话；12-03 起迁至新机 <HOST>，未纳入。5tn3j7 为按行为推断的自测号。', F(11), '#9aa6b7')
text(W - pad, 1146, '数据源：~/.dsh/sessions/qq-* + usage-stats-cache.json', F(11), '#9aa6b7', anchor='ra')

out = img.resize((int(W * 1.5), int(H * 1.5)), Image.LANCZOS)
out.save('D:/ds workpart/luwei-stats/dashboard-light.png', optimize=True)
print('saved', out.size)


