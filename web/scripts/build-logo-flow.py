"""Makes the motion maps of the morphing logo's "flow" driver: how each logo moves to become the next.

Run from anywhere, with a Python that has numpy and OpenCV (made with numpy 2.5 and cv2 5.0):

    python web/scripts/build-logo-flow.py                     all seven maps
    python web/scripts/build-logo-flow.py --pair 4-5          only the map from logo 4 to logo 5
    python web/scripts/build-logo-flow.py --preview <folder>  also a sheet per pair, t = 0 to 1

Reads  web/site/src/assets/brand/logos/logo-*-1200.webp
Writes web/site/src/assets/brand/logos/flow/flow-<from>-<to>.png (the same input gives the same bytes)

What a map holds. 300 x 400 pixels, 8-bit RGB, one map per pair: two pictures of 300 x 200, one above the other.
The upper one is where things go. Red and green are a movement U, measured at the half-way moment, in units of
the 600 x 400 logo:

    U = (value - 128) / 4      so 128 is "stays", a step is 0.25 and the largest is about 31.75

A part that is at m half way through was at m - U in the first logo and will be at m + U in the second. One map
is therefore both the forward and the backward movement, and the two can never disagree.

The lower one is when the paint changes. Red and green are the t, times 255, at which the first logo's paint begins
to give way to the second's and at which it has gone. Mostly that is the whole of t. Where two shapes have too little
in common to blend (a rose and a sunflower, two different typefaces) the change travels: outward from the heart of
the flower, along the words from left to right. So at any moment most of it is one or the other.
Blue is not used in either.

How it is made, on shape and never on colour:
 1. LINES below names the strokes of each logo (the stem of the R, the ring of the O, the rim of the flower) as a
    few points each, read off the pictures by eye. The same point of the same stroke is the same part.
 2. The words under the picture are cut into letters by their gaps, and each letter goes to the same letter.
 3. Those movements are spread smoothly and die away to nothing far from any stroke: there it just crossfades.
 4. The outlines (dark or strongly coloured areas) are then pulled together the last few pixels.
 5. Anywhere the picture would fold over itself is smoothed until it does not.
"""
import argparse
from pathlib import Path

import cv2
import numpy as np

LOGOS = Path(__file__).resolve().parents[1] / 'site/src/assets/brand/logos'
W, H = 600, 400          # the units everything is measured in
MW, MH = 300, 200        # the size of a map
STEP = 4                 # values per unit
LIMIT = 30               # the largest half movement

# ---------- 1. The strokes, by eye ----------
# Every version of a stroke has the same number of points, and point k is the same part in each.
SCRIPT_R = {
    'stem': [(109, 122), (99, 160), (88, 200), (70, 266)],
    'side': [(92, 100), (100, 124), (91, 160), (80, 200), (61, 264)],
    'curl': [(60, 178), (50, 165), (48, 150), (56, 125), (80, 104)],
    'bowl': [(100, 98), (125, 97), (150, 102), (168, 118), (173, 140), (165, 165), (145, 183), (120, 194)],
    'loop': [(100, 202), (80, 197), (76, 190), (85, 182), (103, 182)],
    'leg': [(118, 196), (130, 218), (145, 243), (157, 262)],
    'vine': [(180, 281), (205, 286), (235, 281), (262, 265), (290, 243), (320, 216), (345, 202), (370, 192), (395, 190)],
    'leaves': [(193, 70), (165, 95), (39, 208), (64, 236), (262, 281), (306, 304)],
}
SCRIPT_O = {
    'ring': [(253, 110), (275, 125), (280, 150), (275, 185), (258, 225), (235, 250), (213, 255), (195, 240), (187, 205), (195, 165), (215, 128)],
    'slash': [(205, 215), (236, 180), (266, 148)],
}
SCRIPT_S = {
    's': [(360, 146), (370, 138), (370, 120), (350, 110), (325, 117), (317, 138), (325, 160), (345, 187), (360, 210), (360, 235),
          (345, 258), (318, 264), (295, 250), (288, 225), (298, 205), (315, 201)],
}
ROSE = {
    'rim': [(405, 190), (418, 140), (445, 118), (490, 112), (546, 94), (551, 145), (560, 190), (551, 235), (546, 286), (490, 268), (445, 262), (418, 235)],
    'heart': [(532, 190)],
    'sepals': [(395, 132), (395, 248)],
}
SCRIPT = {**SCRIPT_R, **SCRIPT_O, **SCRIPT_S, **ROSE}
LINES = {
    1: SCRIPT,
    2: {**SCRIPT, 'slash': None,
        'ring': [(248, 114), (270, 125), (275, 150), (270, 190), (255, 225), (235, 250), (213, 256), (193, 240), (185, 205), (192, 165), (210, 140)]},
    3: {**SCRIPT,
        'ring': [(242, 130), (258, 140), (265, 165), (258, 195), (243, 222), (225, 235), (208, 225), (200, 200), (202, 175), (212, 150), (225, 135)],
        'slash': [(208, 213), (235, 178), (262, 141)],
        'ends': [(193, 234), (272, 127)],
        's': [(367, 158), (367, 140), (362, 124), (340, 119), (312, 127), (302, 148), (315, 170), (342, 189), (366, 210), (371, 232),
              (352, 255), (330, 260), (308, 250), (297, 237), (295, 222), (295, 215)]},
    4: SCRIPT,
    5: {**SCRIPT,
        'stem': [(82, 118), (82, 158), (82, 200), (82, 262)],
        'side': [(71, 97), (71, 120), (71, 158), (71, 200), (71, 262)],
        'curl': [(65, 178), (63, 165), (62, 150), (62, 125), (64, 101)],
        'bowl': [(90, 105), (119, 105), (143, 112), (155, 128), (157, 147), (150, 170), (136, 181), (118, 186)],
        'loop': [(100, 190), (80, 189), (75, 186), (80, 182), (100, 180)],
        'leg': [(118, 198), (129, 218), (142, 243), (153, 262)],
        'vine': [(182, 280), (207, 283), (235, 278), (262, 263), (290, 240), (318, 216), (345, 202), (370, 192), (395, 189)],
        'leaves': [(193, 71), (164, 101), (39, 208), (69, 238), (262, 279), (306, 304)],
        'ring': [(231, 117), (258, 128), (272, 155), (275, 182), (265, 218), (248, 240), (231, 246), (205, 232), (190, 200), (188, 165), (205, 128)],
        'slash': [(207, 215), (232, 179), (258, 143)],
        'ends': [(185, 246), (278, 117)],
        's': [(364, 146), (363, 135), (355, 123), (337, 117), (317, 124), (307, 143), (315, 163), (338, 182), (360, 203), (367, 222),
              (357, 245), (336, 253), (318, 250), (306, 238), (303, 225), (303, 222)],
        'rim': [(404, 190), (416, 145), (445, 119), (485, 114), (540, 95), (555, 140), (561, 190), (555, 240), (540, 285), (485, 265), (445, 262), (416, 232)]},
    6: {**SCRIPT, 'ends': [(172, 254), (285, 113)]},
    7: {**SCRIPT,
        'rim': [(406, 186), (412, 118), (436, 76), (482, 54), (541, 74), (582, 126), (588, 180), (577, 228), (537, 284), (490, 292), (446, 280), (420, 240)],
        'heart': [(480, 173)],
        'sepals': [(388, 128), (388, 240)]},
}


def strokes(a, b):
    """The same parts in two logos: two lists of points."""
    p, q = [], []
    for name in LINES[a]:
        s, e = LINES[a][name], LINES[b].get(name)
        if not s or not e:
            continue
        s, e = np.array(s, float), np.array(e, float)
        assert len(s) == len(e), f'{name} of {a} and {b} have different numbers of points'
        p.append(s), q.append(e)
        if name in ('leaves', 'ends', 'heart', 'sepals'):
            continue
        for i in range(len(s) - 1):           # points between the points
            for f in (1 / 3, 2 / 3):
                p.append((s[i] + f * (s[i + 1] - s[i]))[None]), q.append((e[i] + f * (e[i + 1] - e[i]))[None])
    return np.concatenate(p), np.concatenate(q)


# ---------- Shapes ----------
def load(n):
    im = cv2.imread(str(next(LOGOS.glob(f'logo-{n}-*-1200.webp')))).astype(np.float32) / 255
    lab = cv2.GaussianBlur(cv2.cvtColor(im, cv2.COLOR_BGR2LAB), (0, 0), 1.6)
    colour = np.hypot(lab[..., 1] - 1, lab[..., 2] - 8)
    ink = (lab[..., 0] < 58) | (colour > (58 if n == 7 else 32))
    return im, ink.astype(np.uint8)


def outline(ink):
    """How far inside (+) or outside (-) a shape each place is, flattening out a few pixels from its edge."""
    m = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
    flower = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31)))
    m[:, 830:] = flower[:, 830:]              # one solid shape, whatever is painted inside it
    count, parts, stats, _ = cv2.connectedComponentsWithStats(m)
    for i in range(1, count):                 # specks are not shapes
        if stats[i, cv2.CC_STAT_AREA] < 900:
            m[parts == i] = 0
    d = cv2.distanceTransform(m, cv2.DIST_L2, 5) - cv2.distanceTransform(1 - m, cv2.DIST_L2, 5)
    return cv2.resize(np.tanh(d / 2 / 5), (MW, MH), interpolation=cv2.INTER_AREA)


# ---------- 2. The words ----------
WORDS = ['Resonant', 'Origins', 'Studio', 'Works']


def letters(ink):
    """The box of every letter of the line of words: x0, y0, x1, y1."""
    band = ink[664:744, 130:1066].copy()
    count, parts, stats, _ = cv2.connectedComponentsWithStats(band)
    for i in range(1, count):
        x, y, w, h, area = stats[i]
        if area < 25 or (h < 14 and y > 50):
            band[parts == i] = 0
    full = np.flatnonzero(band.any(0))
    runs = [r for r in np.split(full, np.flatnonzero(np.diff(full) > 1) + 1)]
    while len(runs) > 26:                     # a letter in two pieces: join the closest
        gaps = [runs[i + 1][0] - runs[i][-1] for i in range(len(runs) - 1)]
        i = int(np.argmin(gaps))
        runs[i:i + 2] = [np.concatenate(runs[i:i + 2])]
    while len(runs) < 26:                     # letters that touch: cut the widest where it is thinnest
        i = int(np.argmax([r[-1] - r[0] for r in runs]))
        a, b = runs[i][0], runs[i][-1]
        q = (b - a) // 4
        cut = a + q + int(np.argmin(band[:, a + q:b - q].sum(0)))
        runs[i:i + 1] = [np.arange(a, cut), np.arange(cut + 1, b + 1)]
    boxes = []
    for r in runs:
        rows = np.flatnonzero(band[:, r[0]:r[-1] + 1].any(1))
        boxes.append(((r[0] + 130) / 2, (rows[0] + 664) / 2, (r[-1] + 131) / 2, (rows[-1] + 665) / 2))
    return boxes


def words(a, b):
    p, q = [], []
    for s, e in zip(a, b):
        for u in (0, .5, 1):
            for v in (0, .5, 1):
                p.append((s[0] + u * (s[2] - s[0]), s[1] + v * (s[3] - s[1])))
                q.append((e[0] + u * (e[2] - e[0]), e[1] + v * (e[3] - e[1])))
    return np.array(p), np.array(q)


# ---------- 3. Spreading a movement ----------
GX, GY = np.meshgrid((np.arange(MW) + .5) * W / MW, (np.arange(MH) + .5) * H / MH)


def spread(p, q, sizes, slack):
    m, u = (p + q) / 2, (q - p) / 2
    near = lambda d2: sum(np.exp(-d2 / (2 * s * s)) for s in sizes) / len(sizes)
    k = near(((m[:, None] - m[None]) ** 2).sum(-1)) + slack * np.eye(len(m))
    w = np.linalg.solve(k, u)
    d2 = (GX[..., None] - m[:, 0]) ** 2 + (GY[..., None] - m[:, 1]) ** 2
    return near(d2) @ w


def at(field, x, y):
    return cv2.remap(field.astype(np.float32), (x * MW / W - .5).astype(np.float32), (y * MH / H - .5).astype(np.float32),
                     cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def blur(f, s):
    return cv2.GaussianBlur(f, (0, 0), s, borderType=cv2.BORDER_REPLICATE)


# ---------- 4. Outlines together ----------
def pull(u, a, b, where, most, rounds=160):
    start = u.copy()
    for _ in range(rounds):
        fa, fb = at(a, GX - u[..., 0], GY - u[..., 1]), at(b, GX + u[..., 0], GY + u[..., 1])
        diff = fa - fb
        g = np.stack(np.gradient((fa + fb) / 2)[::-1], -1)
        push = diff[..., None] * g / ((g ** 2).sum(-1) + diff ** 2 * .25 + 1e-3)[..., None]
        extra = u - start + blur(np.clip(push, -1, 1) * where[..., None], 2.5)
        size = np.hypot(extra[..., 0], extra[..., 1])[..., None]
        extra *= np.minimum(1, most / np.maximum(size, 1e-6))      # a refinement, not a new match
        u = start + blur(extra, 1.2)
    return u


# ---------- 5. No folds ----------
def room(u):
    """The least area any place keeps, in either logo. Zero or less is a fold."""
    dx = np.gradient(u, axis=1) * MW / W
    dy = np.gradient(u, axis=0) * MH / H
    det = lambda s: (1 + s * dx[..., 0]) * (1 + s * dy[..., 1]) - s * s * dx[..., 1] * dy[..., 0]
    return np.minimum(det(1), det(-1))


def unfold(u, least=.12):
    for n in range(400):
        bad = room(u) < least
        if not bad.any():
            return u, n
        w = np.clip(blur(cv2.dilate(bad.astype(np.float32), np.ones((5, 5))), 2), 0, 1)[..., None]
        u = u * (1 - w) + blur(u, 2) * w
    raise SystemExit('a fold would not come out')


def ramp(v, a, b):
    s = np.clip((v - a) / (b - a), 0, 1)
    return s * s * (3 - 2 * s)


def build(a, b, art):
    (_, ink_a), (_, ink_b) = art[a], art[b]
    low = ramp(GY, 314, 328)[..., None]       # 0 in the picture, 1 in the words
    u = spread(*strokes(a, b), sizes=(9, 24), slack=.03)
    shape = 1 - ramp(GY, 306, 316)
    most = np.full((MH, MW), 3.0)
    if 5 in (a, b):                           # block letters need more, but not the stem, which has no curl to match
        most = 2 + 4 * ramp(GX, 105, 135)
    else:                                     # the letters only: the roses match already, and the sunflower never will
        shape = shape * (1 - ramp(GX, 385, 400))
    u = pull(u, outline(ink_a), outline(ink_b), shape, most[..., None])
    u = u * (1 - low)
    if a in (5, 6) or b in (5, 6):            # the others all have the very same words, in the same place
        box = {n: letters(art[n][1] if n in (5, 6) else art['words']) for n in (a, b)}
        u = u + spread(*words(box[a], box[b]), sizes=(4, 9), slack=.05) * low
    edge = ramp(np.minimum(np.minimum(GX, W - GX), np.minimum(GY, H - GY)), 0, 14)[..., None]
    u = np.clip(u * edge, -LIMIT, LIMIT)
    return unfold(u)


# ---------- When the paint changes ----------
def timing(a, b, art, u):
    """Only the shapes themselves travel. The paper behind them changes evenly, or its edge would show."""
    begin, end = np.zeros((MH, MW)), np.ones((MH, MW))

    def travel(place, where, length, last):   # place: 0 changes first, 1 last
        nonlocal begin, end
        first = np.clip(place, 0, 1) * (last - length)
        begin = begin * (1 - where) + first * where
        end = end * (1 - where) + (first + length) * where

    def half_way(n, grow):                    # where a logo's ink is at the half-way moment
        ink = cv2.morphologyEx(art[n][1], cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (grow, grow)))
        side = -1 if n == a else 1
        return at(cv2.resize(ink.astype(np.float32), (MW, MH), interpolation=cv2.INTER_AREA), GX + side * u[..., 0], GY + side * u[..., 1])

    if 7 in (a, b):                           # half way, the heart is between the two places it has
        x, y = (np.array(LINES[a]['heart'][0]) + LINES[b]['heart'][0]) / 2
        far = np.hypot(GX - x, GY - y)
        rose = half_way(a if b == 7 else b, 41) * ramp(GX, 396, 408) * (GY < 316)
        travel((far - 10) / 95, np.clip(blur(rose, 1.5), 0, 1), .45, .92)
    if a in (5, 6) or b in (5, 6):
        ink = np.maximum(half_way(a, 3), half_way(b, 3)) * (GY > 328) * (GY < 374) * (GX > 66) * (GX < 534)
        travel((GX - 70) / 460, np.clip(blur(cv2.dilate(ink, np.ones((3, 3))), .8) * 1.3, 0, 1), .3, 1)
    return np.stack([begin, end], -1)


# ---------- What the driver will draw ----------
def moment(im_a, im_b, u, when, t):
    h, w = im_a.shape[:2]
    y, x = np.indices((h, w), np.float32)
    x, y = (x + .5) * W / w, (y + .5) * H / h
    mx, my = x, y
    for _ in range(8):
        d = at(u, mx, my)
        mx, my = x - (2 * t - 1) * d[..., 0], y - (2 * t - 1) * d[..., 1]
    d = at(u, mx, my)
    pick = lambda im, s: cv2.remap(im, ((x + s * d[..., 0]) * w / W - .5).astype(np.float32),
                                   ((y + s * d[..., 1]) * h / H - .5).astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    turn = at(when, mx, my)
    k = ramp(t, turn[..., 0], turn[..., 1])[..., None]
    return pick(im_a, -2 * t) * (1 - k) + pick(im_b, 2 * (1 - t)) * k


def main():
    ask = argparse.ArgumentParser(description='Makes the motion maps of the morphing logo.')
    ask.add_argument('--pair', help='only this one, as 4-5')
    ask.add_argument('--preview', type=Path, help='a folder for sheets to look at')
    opt = ask.parse_args()
    pairs = [(n, n % 7 + 1) for n in range(1, 8)]
    if opt.pair:
        pairs = [p for p in pairs if f'{p[0]}-{p[1]}' == opt.pair]
        if not pairs:
            raise SystemExit('--pair is one of 1-2, 2-3, 3-4, 4-5, 5-6, 6-7, 7-1')
    art = {n: load(n) for n in sorted({n for p in pairs for n in p})}
    art['words'] = load(3)[1]                 # where those words come apart most cleanly
    out = LOGOS / 'flow'
    out.mkdir(exist_ok=True)
    for a, b in pairs:
        u, smoothed = build(a, b, art)
        value = np.clip(np.rint(u * STEP) + 128, 1, 255).astype(np.uint8)
        when = np.rint(timing(a, b, art, u) * 255).astype(np.uint8)
        rgb = np.dstack([np.vstack([value, when]), np.zeros((2 * MH, MW), np.uint8)])
        path = out / f'flow-{a}-{b}.png'
        cv2.imwrite(str(path), rgb[..., ::-1], [cv2.IMWRITE_PNG_COMPRESSION, 9])
        back = (value.astype(np.float32) - 128) / STEP
        print(f'{path.name}: {path.stat().st_size} bytes, longest way {2 * np.hypot(*np.moveaxis(back, -1, 0)).max():.1f}, '
              f'least room {room(back).min():.2f}, smoothed {smoothed} times')
        if opt.preview:
            opt.preview.mkdir(parents=True, exist_ok=True)
            rows = [moment(art[a][0], art[b][0], back, when.astype(np.float32) / 255, t) for t in (0, .25, .5, .75, 1)]
            rows.append((art[a][0] + art[b][0]) / 2)      # a plain crossfade, to compare
            small = [cv2.resize(r, (900, 600), interpolation=cv2.INTER_AREA) for r in rows]
            sheet = np.vstack([np.hstack(small[:2]), np.hstack(small[2:4]), np.hstack(small[4:])])
            cv2.imwrite(str(opt.preview / f'preview-{a}-{b}.png'), np.rint(np.clip(sheet, 0, 1) * 255).astype(np.uint8))


if __name__ == '__main__':
    main()
