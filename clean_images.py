#!/usr/bin/env python3
"""Turn raw clothing photos into clean e-commerce flat-lays for the closet app.

    pip3 install "rembg[cpu]" pillow pillow-heif requests

    python3 clean_images.py --dry-run              what would be sent and what it costs; sends nothing
    python3 clean_images.py --limit 5              regenerate 5 photos, then stop
    python3 clean_images.py                        regenerate everything that isn't done yet
    python3 clean_images.py IMG_9542.heic          only this photo
    python3 clean_images.py --cutout oba-mao-tee   the AI got it wrong: use the plain cutout (free)
    python3 clean_images.py --use-ai oba-mao-tee   undo that (free if it was already regenerated)
    python3 clean_images.py --force oba-mao-tee    ask the AI again (costs again)

Each photo: raw-images/ -> crop -> Replicate -> background cleanup -> white square
-> images/. Then compare original and result in qa/contact-sheet-*.jpg.
Needs REPLICATE_API_TOKEN in a file called .env next to this script.

Optional settings per photo, in photo-settings.json:

    "IMG_9525.HEIC": {
        "name": "woodland-camo-cargos",     output file name
        "rotate": 90,                        degrees counter-clockwise
        "box": [0.1, 0.1, 0.9, 0.9],         garment's left, top, right, bottom (0-1),
                                             measured on the photo before rotating
        "kind": "pair of denim shorts",      what the garment is, if the AI gets it wrong
        "note": "This is the back view.",    extra sentence added to the AI prompt
        "model": "black-forest-labs/flux-kontext-pro",   other model, this photo only
        "use": "cutout",                     skip the AI (--cutout sets this)

        for the plain cutout only:
        "remove": [[0.5, 0.9]],              points that are NOT the garment (0-1, before rotating)
        "keep": [[0.5, 0.2]],                points that ARE the garment
        "outline": [[0.1, 0.1], ...]         trace the garment by hand (0-1, before rotating)
    }
"""

# ---------------------------------------------------------------- settings
# MODEL = "google/nano-banana-pro"
MODEL = "black-forest-labs/flux-kontext-pro"

PROMPT = (
    "Recreate this exact {kind} as a clean e-commerce flat-lay product photo. "
    "Same item, same color, same fabric, same logo/graphic/text exactly as shown. "
    "Same cut, length and proportions, with nothing added. "
    "Perfectly steamed and smooth, laid flat and symmetrical, {limbs} straight and even, "
    "front view, centered on a pure white background, soft even studio lighting, no shadows, "
    "no hanger, no person, no wrinkles, no folds."
)

# {kind} and {limbs} are filled in per item from its name and category in closet.json.
# Naming "sleeves/legs" for everything made the AI draw sleeves on pants.
# First match wins; "kind" in photo-settings.json overrides it.
KINDS = [
    ("swim", "pair of swim shorts"), ("jorts", "pair of denim shorts"), ("shorts", "pair of shorts"),
    ("jeans", "pair of full-length jeans"), ("cargos", "pair of full-length cargo pants"), ("trousers", "pair of full-length trousers"),
    ("polo sweater", "polo sweater"), ("polo", "short-sleeve polo shirt"), ("jersey", "short-sleeve jersey"), ("tee", "short-sleeve t-shirt"),
    ("long sleeve", "long-sleeve t-shirt"), ("raglan", "long-sleeve raglan shirt"), ("cardigan", "cardigan"),
    ("zip hoodie", "zip-up hoodie"), ("zip-up", "zip-up hoodie"), ("hoodie", "hoodie"), ("sweater", "sweater"), ("jacket", "jacket"),
    ("flannel", "flannel shirt"), ("shirt", "shirt"), ("button-up", "button-up shirt"),
]
KIND_BY_CATEGORY = {"bottoms": "pair of pants", "tops": "top", "sweaters": "sweater", "outerwear": "jacket", "shoes": "pair of shoes"}

# Dollars per image, from the model pages on replicate.com on Dec 27, 2026. Update them if they change.
MODELS = {
    "google/nano-banana-pro": {
        "price": 0.15,  # 1K and 2K cost the same; 4K is 0.30
        "image": "image_input", "list": True,
        "input": {"resolution": "2K", "aspect_ratio": "1:1", "output_format": "png"},
    },
    "black-forest-labs/flux-kontext-pro": {
        "price": 0.04,
        "image": "input_image", "list": False,
        "input": {"aspect_ratio": "1:1", "output_format": "png"},
    },
}
AT_ONCE = 4          # photos sent to Replicate at the same time
# -------------------------------------------------------------------------

import argparse, base64, io, json, os, re, shutil, sys, threading, time, unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from functools import lru_cache
from pathlib import Path

try:
    import numpy as np
    import onnxruntime as ort
    import requests
    from PIL import Image, ImageCms, ImageDraw, ImageFilter, ImageFont, ImageOps
    from rembg.sessions.dis_general_use import DisSession
    from rembg.sessions.sam import SamSession
    from scipy import ndimage
except ImportError as e:
    sys.exit(f'Missing package ({e.name}). Run:  pip3 install "rembg[cpu]" pillow pillow-heif requests')
try:
    import pillow_heif
    pillow_heif.register_heif_opener()
    HEIC = True
except ImportError:
    HEIC = False

HERE = Path(__file__).resolve().parent
RAW, OUT, SETTINGS = HERE / "raw-images", HERE / "images", HERE / "photo-settings.json"
REGEN, CUTOUTS, QA = HERE / "regenerated", HERE / "cutouts", HERE / "qa"   # all git-ignored
BUILT = REGEN / "built.json"      # which version of each item is in images/
API = "https://api.replicate.com/v1"
SIZE = 1000          # output is SIZE x SIZE pixels
PADDING = 0.06       # white margin on every side
MARGIN = 0.06        # extra room kept around "box"
TYPES = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"}


def kebab(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9]+", "-", s).strip("-") or "item"


def load(path):
    im = Image.open(path)
    icc = im.info.get("icc_profile")
    im = ImageOps.exif_transpose(im).convert("RGB")
    im.thumbnail((2400, 2400), Image.LANCZOS)
    if icc:  # iPhone photos are Display P3; browsers expect sRGB
        try:
            im = ImageCms.profileToProfile(im, ImageCms.ImageCmsProfile(io.BytesIO(icc)), ImageCms.createProfile("sRGB"))
        except ImageCms.PyCMSError:
            pass
    return im


class Cutter:
    def __init__(self):
        # keeps memory near 4 GB instead of growing with every photo
        o = ort.SessionOptions()
        o.enable_cpu_mem_arena = False
        o.enable_mem_pattern = False
        enc, dec = SamSession.download_models()
        self.opts, self.finder = o, None
        self.enc = ort.InferenceSession(str(enc), o, providers=["CPUExecutionProvider"])
        self.dec = ort.InferenceSession(str(dec), o, providers=["CPUExecutionProvider"])

    def find(self, im):
        """Rough garment box, for photos without one in photo-settings.json."""
        if self.finder is None:
            self.finder = ort.InferenceSession(str(DisSession.download_models()), self.opts, providers=["CPUExecutionProvider"])
        x = np.asarray(im.resize((1024, 1024), Image.LANCZOS), np.float32)
        x = (x / max(x.max(), 1) - 0.5).transpose(2, 0, 1)[None]
        y = self.finder.run(None, {self.finder.get_inputs()[0].name: x})[0][0, 0]
        m = biggest(ndimage.binary_opening(y > 0.4, iterations=4))
        if m.mean() < 0.03:
            return (0.04, 0.04, 0.96, 0.96)
        ys, xs = np.where(m)
        return (xs.min() / 1024, ys.min() / 1024, (xs.max() + 1) / 1024, (ys.max() + 1) / 1024)

    def outline(self, im, box, keep, remove):
        """SAM. Returns (soft mask the size of im, the model's own confidence)."""
        s = 1024 / max(im.size)
        w, h = round(im.width * s), round(im.height * s)
        x = np.asarray(im.resize((w, h), Image.LANCZOS), np.float32)
        emb = self.enc.run(None, {"input_image": x})[0]
        pts = [(box[0], box[1], 2), (box[2], box[3], 3)] + [(*p, 1) for p in keep] + [(*p, 0) for p in remove]
        feed = {
            "image_embeddings": emb,
            "point_coords": np.array([[(a * w, b * h) for a, b, _ in pts]], np.float32),
            "point_labels": np.array([[l for *_, l in pts]], np.float32),
            "mask_input": np.zeros((1, 1, 256, 256), np.float32),
            "has_mask_input": np.zeros(1, np.float32),
            "orig_im_size": np.array([h, w], np.float32),
        }
        for _ in range(2):  # second pass refines the first
            _, iou, low = self.dec.run(None, feed)
            feed["mask_input"], feed["has_mask_input"] = low, np.ones(1, np.float32)
        low = ndimage.gaussian_filter(np.clip(low[0, 0], -12, 12), 0.6)
        big = np.asarray(Image.fromarray(low).resize((1024, 1024), Image.BICUBIC))[:h, :w]
        return tidy(big), float(iou.max())


def biggest(m):
    lab, n = ndimage.label(m)
    return lab == 1 + np.argmax(ndimage.sum(m, lab, range(1, n + 1))) if n else m


def tidy(logits):
    """One solid garment: no stray specks, no pinholes, soft edge pulled in a hair."""
    m = ndimage.binary_opening(logits > 0, iterations=2)
    lab, n = ndimage.label(m)
    if n:
        area = ndimage.sum(m, lab, range(1, n + 1))
        m = np.isin(lab, 1 + np.where(area >= 0.04 * area.max())[0])
    m = ndimage.binary_closing(np.pad(m, 6), iterations=4)[6:-6, 6:-6] | m
    holes, n = ndimage.label(~m)
    if n:
        area = ndimage.sum(~m, holes, range(1, n + 1))
        m |= np.isin(holes, 1 + np.where(area < 0.006 * m.sum())[0])
    dist = ndimage.gaussian_filter(m.astype(np.float32), 1.6)
    return np.clip((dist - 0.5) / 0.4, 0, 1)


def hand_cut(size, points):
    m = Image.new("L", size)
    ImageDraw.Draw(m).polygon([(x * size[0], y * size[1]) for x, y in points], fill=255)
    m = ndimage.gaussian_filter(np.asarray(m, np.float32) / 255, max(size) / 250)  # rounds the corners
    return np.clip((m - 0.4) / 0.2, 0, 1)


def problems(mask, score, box):
    """Reasons not to trust a cut-out. Empty list = looks fine."""
    a, out = mask > 0.5, []
    ys, xs = np.where(a)
    if a.mean() < 0.04:
        return ["found almost nothing"]
    if a.mean() > 0.93:
        return ["kept the whole photo"]
    if score < 0.8:
        out.append(f"low confidence ({score:.2f})")
    h, w = a.shape
    bw, bh = (box[2] - box[0]) * w, (box[3] - box[1]) * h
    if np.ptp(xs) < 0.7 * bw or np.ptp(ys) < 0.7 * bh:
        out.append("part of the garment may be missing")
    return out


def touches_edge(mask, full, crop):
    """Garment runs out of the original photo (not just out of our crop)."""
    a = mask > 0.5
    sides = [(a[:, :3], crop[0] <= 2), (a[:3], crop[1] <= 2), (a[:, -3:], crop[2] >= full[0] - 2), (a[-3:], crop[3] >= full[1] - 2)]
    return any(edge.any(axis=1 if edge.shape[1] == 3 else 0).mean() > 0.03 for edge, real in sides if real)


def brighten(im, mask):
    """Gently lift photos taken in dim light. Never more than 30%."""
    lum = np.asarray(im.convert("L"))[mask > 0.9]
    gain = float(np.clip(215 / max(np.percentile(lum, 97), 1), 1, 1.3)) if lum.size else 1
    return im.point([min(255, round(255 * (1 - (1 - i / 255) ** gain))) for i in range(256)] * 3)


def on_square(im, mask):
    ys, xs = np.where(mask > 0.02)
    b = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    alpha = Image.fromarray((mask * 255).astype(np.uint8))
    im, alpha = im.crop(b), alpha.crop(b)
    s = SIZE * (1 - 2 * PADDING) / max(im.size)
    size = (max(1, round(im.width * s)), max(1, round(im.height * s)))
    im, alpha = im.resize(size, Image.LANCZOS), alpha.resize(size, Image.LANCZOS)
    im = im.filter(ImageFilter.UnsharpMask(1, 40, 2))
    sq = Image.new("RGB", (SIZE, SIZE), "white")
    sq.paste(im, ((SIZE - size[0]) // 2, (SIZE - size[1]) // 2), alpha)
    return sq


def frame(path, cfg):
    """The photo cut down to the garment's box. Returns (part, crop, full size, rotation)."""
    im = load(path)
    full, box, crop = im.size, cfg.get("box"), (0, 0, *im.size)
    if box:
        crop = tuple(int(v) for v in (max(0, box[0] - MARGIN) * full[0], max(0, box[1] - MARGIN) * full[1],
                                      min(1, box[2] + MARGIN) * full[0], min(1, box[3] + MARGIN) * full[1]))
    return im.crop(crop), crop, full, int(cfg.get("rotate", 0)) % 360


def upright(path, cfg):
    part, _, _, rot = frame(path, cfg)
    return part.rotate(rot, expand=True, fillcolor="white")


def cutout(path, cfg):
    """Plain cutout of the original photo. Returns (image, list of warnings)."""
    part, crop, full, rot = frame(path, cfg)
    pw, ph = part.size
    rel = lambda p: ((p[0] * full[0] - crop[0]) / pw, (p[1] * full[1] - crop[1]) / ph)
    box = cfg.get("box")
    try:
        if cfg.get("outline"):
            mask, warn = hand_cut(part.size, [rel(p) for p in cfg["outline"]]), []
        else:
            b = (*rel(box[:2]), *rel(box[2:])) if box else models().find(part)
            mask, score = models().outline(part, b, [rel(p) for p in cfg.get("keep", [])], [rel(p) for p in cfg.get("remove", [])])
            warn = problems(mask, score, b)
        cut_off = touches_edge(mask, full, crop)
        mask = np.asarray(Image.fromarray(mask).resize(part.size, Image.BICUBIC)).clip(0, 1)
        if warn:
            raise ValueError("; ".join(warn))
        out = on_square(brighten(part, mask).rotate(rot, expand=True), np.rot90(mask, rot // 90) if rot % 90 == 0 else
                        np.asarray(Image.fromarray(mask).rotate(rot, expand=True)))
        return out, ["the garment is cut off by the edge of the photo"] if cut_off else []
    except Exception as e:
        # keep the item: plain centre-cropped square of the original photo
        return ImageOps.fit(part.rotate(rot, expand=True), (SIZE, SIZE), Image.LANCZOS), ["cutout failed, kept the original photo: " + (str(e) or type(e).__name__)]


def clean_regenerated(path):
    """Background cleanup for the AI picture, which is already on (nearly) white."""
    im = Image.open(path).convert("RGB")
    px = np.asarray(im).min(axis=2)
    solid = px < 200                       # surely garment, not background or a soft shadow
    try:
        b = models().find(im)
        mask, score = models().outline(im, b, [], [])
        if not problems(mask, score, b):
            mask = np.asarray(Image.fromarray(mask).resize(im.size, Image.BICUBIC)).clip(0, 1)
            # dark pixels left out are normally shadow; a lot of them means it clipped the garment
            if (solid & (mask < 0.5)).sum() < 0.03 * (mask > 0.5).sum():
                return on_square(im, mask)
    except Exception:
        pass
    # The outline would have clipped the garment (white on white, say): only whiten the backdrop
    mask = np.clip((250 - px.astype(np.float32)) / 8, 0, 1)
    keep = ndimage.binary_opening(mask > 0.5, iterations=2)
    if not keep.any():
        raise ValueError("the AI returned an empty picture")
    # everything beyond a thin rim around the garment is backdrop, however faintly tinted
    core = ndimage.binary_opening(px < 225, iterations=3)
    if core.sum() > 0.6 * keep.sum():   # not for pale garments, which are too close to white
        near = ndimage.gaussian_filter(ndimage.binary_dilation(ndimage.binary_fill_holes(biggest(core)), iterations=10).astype(np.float32), 3)
        arr = np.asarray(im).astype(np.float32)
        im = Image.fromarray((255 - (255 - arr) * near[..., None]).round().astype(np.uint8))
        keep &= near > 0.5
    ys, xs = np.where(keep)
    b = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    im = im.point([min(255, round(i * 255 / 248)) for i in range(256)] * 3).crop(b)
    im = ImageOps.contain(im, (round(SIZE * (1 - 2 * PADDING)),) * 2, Image.LANCZOS)
    sq = Image.new("RGB", (SIZE, SIZE), "white")
    sq.paste(im, ((SIZE - im.width) // 2, (SIZE - im.height) // 2))
    return sq


@lru_cache(None)
def models():
    return Cutter()


# ---------------------------------------------------------------- Replicate
class Stop(Exception):
    """Pointless to try the other photos."""


def token():
    f = HERE / ".env"
    for line in f.read_text(encoding="utf-8-sig").splitlines() if f.exists() else []:
        k, _, v = line.strip().removeprefix("export ").partition("=")
        if k.strip() == "REPLICATE_API_TOKEN" and v.strip().strip("\"'"):
            return v.strip().strip("\"'")
    if os.environ.get("REPLICATE_API_TOKEN"):
        return os.environ["REPLICATE_API_TOKEN"]
    sys.exit(f"No Replicate token. Open {f} and put it after REPLICATE_API_TOKEN=  (nothing was sent)")


def as_upload(path, cfg):
    """Cropped, upright JPEG under 1 MB as a data URI. Carries no EXIF, so no GPS location."""
    im = upright(path, cfg)
    im.thumbnail((1536, 1536), Image.LANCZOS)
    for q in (92, 85, 75, 60):
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=q)
        if buf.tell() < 700_000:
            break
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()


def prompt_for(cfg, name, entry):
    label, cat = (entry.get("name") or name.replace("-", " ")).lower(), entry.get("category", "")
    kind = cfg.get("kind") or next((k for word, k in KINDS if re.search(rf"\b{word}\b", label)), KIND_BY_CATEGORY.get(cat, "clothing item"))
    legs = cat == "bottoms" or any(w in kind for w in ("short", "pants", "jeans", "trousers")) and "sleeve" not in kind
    limbs = "legs" if legs else "sleeves" if cat in ("tops", "sweaters", "outerwear") else "all parts"
    return f"{PROMPT.format(kind=kind, limbs=limbs)} {cfg.get('note', '')}".strip()


def explain(r):
    try:
        return str(r.json().get("detail") or r.json().get("title") or r.reason)
    except ValueError:
        return r.reason


def regenerate(path, cfg, prompt, model, dest, key, halt):
    """One paid call. The result is saved untouched in regenerated/ before anything else happens."""
    auth, spec = {"Authorization": f"Bearer {key}"}, MODELS[model]
    dest.parent.mkdir(parents=True, exist_ok=True)
    ticket, pred = dest.with_suffix(".pending"), None
    if ticket.exists():  # an earlier run was interrupted: collect that result instead of paying again
        r = requests.get(f"{API}/predictions/{ticket.read_text().strip()}", headers=auth, timeout=60)
        if r.status_code in (401, 403):
            raise Stop("Replicate rejected the token in .env")
        if r.ok and (r.json().get("output") or r.json()["status"] in ("starting", "processing")):
            pred = r.json()
    if pred is None:
        img = as_upload(path, cfg)
        body = {"input": {**spec["input"], "prompt": prompt, spec["image"]: [img] if spec["list"] else img}}
        glitches = 0
        for _ in range(20):
            if halt.is_set():
                raise Stop("stopped")
            # never retried after a timeout or server error: it might have gone through and been charged
            # An SSL error is different: the encrypted upload arrived garbled and was refused, so try again
            try:
                r = requests.post(f"{API}/models/{model}/predictions", json=body, headers={**auth, "Cancel-After": "10m"}, timeout=120)
            except requests.exceptions.SSLError:
                glitches += 1
                if glitches > 4:
                    raise
                time.sleep(3)
                continue
            if r.status_code != 429:
                break
            time.sleep(12)
        if r.status_code in (401, 403):
            raise Stop("Replicate rejected the token in .env")
        if r.status_code == 402:
            raise Stop(f"Replicate says there isn't enough credit: {explain(r)}")
        if not r.ok:
            raise RuntimeError(f"Replicate error {r.status_code}: {explain(r)}")
        pred = r.json()
        ticket.write_text(pred["id"])
    end = time.time() + 15 * 60
    while pred["status"] in ("starting", "processing"):
        if time.time() > end:
            raise RuntimeError("still not finished after 15 minutes; run the script again to collect it")
        time.sleep(3)
        r = requests.get(f"{API}/predictions/{pred['id']}", headers=auth, timeout=60)
        if r.ok:
            pred = r.json()
        elif r.status_code != 429 and r.status_code < 500:
            raise RuntimeError(f"Replicate error {r.status_code}: {explain(r)}")
    out = pred.get("output")
    out = out[0] if isinstance(out, list) and out else out
    if pred["status"] != "succeeded" or not out:
        ticket.unlink(missing_ok=True)
        raise RuntimeError(f"the model returned nothing ({pred.get('error') or pred['status']})")
    r = requests.get(out, headers=auth, timeout=180)
    r.raise_for_status()
    Image.open(io.BytesIO(r.content)).load()  # a broken download raises here
    tmp = dest.with_suffix(".part")
    tmp.write_bytes(r.content)
    tmp.replace(dest)
    ticket.unlink(missing_ok=True)


# ---------------------------------------------------------------- checking
def rgb2lab(rgb):
    c = rgb.astype(np.float64) / 255
    c = np.where(c > 0.04045, ((c + 0.055) / 1.055) ** 2.4, c / 12.92)
    xyz = c @ np.array([[0.4124564, 0.2126729, 0.0193339], [0.3575761, 0.7151522, 0.1191920], [0.1804375, 0.0721750, 0.9503041]])
    f = xyz / np.array([0.95047, 1, 1.08883])
    f = np.where(f > 0.008856, np.cbrt(f), 7.787 * f + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def drift(before, after):
    """Compares the spread of colors in the cutout and the result. Can't read logos or text."""
    def tones(p):
        im = Image.open(p).convert("RGB").resize((250, 250), Image.LANCZOS)
        lab = rgb2lab(np.asarray(im))
        g = lab[np.asarray(im).min(axis=2) < 246]
        return np.percentile(g, range(5, 100, 5), axis=0) if len(g) > 200 else None
    a, b = tones(before), tones(after)
    if a is None or b is None:
        return ""
    light, *hue = np.abs(a - b).mean(axis=0)
    return "color changed" if np.hypot(*hue) > 7 else "much lighter or darker" if light > 18 else ""


RESHAPED = 0.11


def reshaped(before, after):
    """Compares outlines: how wide the garment is, relative to its height, from top to bottom."""
    def widths(p):
        a = np.asarray(Image.open(p).convert("RGB")).min(axis=2) < 235
        a = biggest(ndimage.binary_opening(a, iterations=3))
        ys, xs = np.where(a)
        a = a[ys.min():ys.max() + 1]
        span = [np.ptp(np.where(row)[0]) if row.any() else 0 for row in a]
        return np.interp(np.linspace(0, len(span) - 1, 40), range(len(span)), span) / len(span)
    try:
        return float(np.abs(widths(before) - widths(after)).mean())
    except ValueError:
        return 1.0


def contact_sheets(items):
    """qa/contact-sheet-N.jpg: original on the left, what the app shows on the right."""
    QA.mkdir(exist_ok=True)
    for old in QA.glob("contact-sheet-*.jpg"):
        old.unlink()
    font, small = ImageFont.load_default(26), ImageFont.load_default(20)
    cell, gap, top, per = 620, 30, 78, 6
    pages = [items[i:i + per] for i in range(0, len(items), per)]
    for n, page in enumerate(pages, 1):
        rows = -(-len(page) // 2)
        sh = Image.new("RGB", (gap + 2 * (2 * cell + 2 * gap), gap + rows * (cell + top + gap)), "#e9e9e9")
        d = ImageDraw.Draw(sh)
        for i, it in enumerate(page):
            x, y = gap + i % 2 * (2 * cell + 2 * gap), gap + i // 2 * (cell + top + gap)
            d.text((x, y), it["name"], fill="black", font=font)
            state = "using plain cutout" if it["want"] == "cutout" else f"original | {it['want']}"
            d.text((x, y + 36), state, fill="#555", font=small)
            if it.get("flag"):
                d.text((x + cell, y + 36), f"CHECK: {it['flag']}", fill="#c0122c", font=small)
            for k, im in enumerate((upright(it["path"], it["cfg"]), Image.open(OUT / it["file"]).convert("RGB"))):
                im = ImageOps.contain(im, (cell - 6, cell), Image.LANCZOS)
                bg = Image.new("RGB", (cell - 6, cell), "white")
                bg.paste(im, ((cell - 6 - im.width) // 2, (cell - im.height) // 2))
                sh.paste(bg, (x + k * cell, y + top))
            if it.get("flag"):
                d.rectangle((x + cell - 1, y + top - 1, x + 2 * cell - 6, y + top + cell), outline="#c0122c", width=5)
        sh.save(QA / f"contact-sheet-{n}.jpg", quality=88)
    return len(pages)


# ---------------------------------------------------------------- run
def save_jpg(im, dest):
    im.save(dest, quality=86, optimize=True, progressive=True)


def write_settings(settings):
    rows = ",\n".join(f"  {json.dumps(k, ensure_ascii=False)}: {json.dumps(v, ensure_ascii=False)}" for k, v in settings.items())
    SETTINGS.write_text("{\n" + rows + "\n}\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description="Regenerate raw clothing photos as clean flat-lays.")
    ap.add_argument("photos", nargs="*", help="photo or item names (default: all)")
    ap.add_argument("--dry-run", action="store_true", help="show what would be sent and the cost; sends nothing")
    ap.add_argument("--limit", type=int, metavar="N", help="send at most N photos to Replicate")
    ap.add_argument("--force", action="store_true", help="regenerate again even if done (costs again)")
    way = ap.add_mutually_exclusive_group()
    way.add_argument("--cutout", action="store_true", help="use the plain cutout for these items")
    way.add_argument("--use-ai", action="store_true", help="go back to the AI version for these items")
    a = ap.parse_args()
    if a.limit is not None and a.limit < 1:
        ap.error("--limit must be 1 or more")
    if (a.cutout or a.use_ai) and not a.photos:
        ap.error("name the items, for example:  --cutout oba-mao-tee")
    if a.cutout and a.force:
        ap.error("--force asks the AI again, so it can't be combined with --cutout")

    settings = json.loads(SETTINGS.read_text(encoding="utf-8")) if SETTINGS.exists() else {}
    items, failed, taken = [], [], {}
    for p in sorted(RAW.iterdir()) if RAW.exists() else []:
        if p.suffix.lower() not in TYPES or p.name.startswith("."):
            continue
        name = kebab(settings.get(p.name, {}).get("name") or p.stem)
        if name in taken:
            failed.append((p.name, f"same item name as {taken[name]}; rename one"))
            continue
        taken[name] = p.name
        items.append({"path": p, "name": name, "file": name + ".jpg", "cfg": settings.get(p.name, {})})
    if not items:
        sys.exit("No photos in raw-images/ yet.")
    if not HEIC and any(i["path"].suffix.lower() in {".heic", ".heif"} for i in items):
        sys.exit("HEIC photos need:  pip3 install pillow-heif")

    asked = {x.removesuffix(".jpg") if x.removesuffix(".jpg") in taken else x for x in a.photos}
    unknown = asked - set(taken) - set(taken.values())
    if unknown:
        sys.exit(f"No such photo or item: {', '.join(sorted(unknown))}")
    chosen = [i for i in items if not asked or i["name"] in asked or i["path"].name in asked]
    if a.cutout or a.use_ai:
        for i in chosen:
            i["cfg"] = settings.setdefault(i["path"].name, {})
            i["cfg"].pop("use", None)
            if a.cutout:
                i["cfg"]["use"] = "cutout"
        if not a.dry_run:
            write_settings(settings)

    try:
        closet = {Path(e["image"]).stem: e for e in json.loads((HERE / "closet.json").read_text(encoding="utf-8"))["items"] if e.get("image")}
    except (OSError, ValueError, KeyError):
        closet = {}
    for i in items:
        i["prompt"] = prompt_for(i["cfg"], i["name"], closet.get(i["name"], {}))
        i["model"] = i["cfg"].get("model", MODEL)
        if i["model"] not in MODELS:
            sys.exit(f"Unknown model {i['model']!r}. Add it to MODELS at the top of this script.")
        i["want"] = "cutout" if i["cfg"].get("use") == "cutout" else i["model"].split("/")[1]
        i["ai"] = REGEN / i["want"] / (i["name"] + ".png")
    # Saved per model, so switching MODEL regenerates and switching back is free
    paid = [i for i in chosen if i["want"] != "cutout" and (a.force or not i["ai"].exists())]
    paid.sort(key=lambda i: MODELS[i["model"]]["price"])   # cheaper model first, so --limit does plain pieces before graphics
    send = paid[:a.limit] if a.limit else paid
    cost = lambda l: sum(MODELS[i["model"]]["price"] for i in l)
    if a.dry_run:
        for i in send:
            print(f"  {i['path'].name:16} {i['name']:32} {i['want']:18} ${MODELS[i['model']]['price']:.2f}")
        print(f"\nWould send {len(send)} photo{'s' * (len(send) != 1)} to Replicate. Estimated cost: ${cost(send):.2f}")
        if len(send) < len(paid):
            print(f"Without --limit: {len(paid)} photos, ${cost(paid):.2f}")
        print(f"{len(chosen) - len(paid)} need no AI call (done, or set to plain cutout). Nothing was sent.")
        return

    for d in (OUT, REGEN, CUTOUTS):
        d.mkdir(exist_ok=True)
    key = token() if send else ""
    built = json.loads(BUILT.read_text()) if BUILT.exists() else {}
    notes, done = [], []

    # A plain cutout of every item: the fallback, and what colors are compared with
    for i in chosen:
        cut = CUTOUTS / i["file"]
        if cut.exists():
            continue
        if (OUT / i["file"]).exists() and i["name"] not in built:
            shutil.copy2(OUT / i["file"], cut)  # made by the earlier version of this script
            continue
        try:
            print(f"Cutting out {i['path'].name}", flush=True)
            im, warn = cutout(i["path"], i["cfg"])
            save_jpg(im, cut)
            notes += [(i["name"], w) for w in warn]
            if not (OUT / i["file"]).exists():
                shutil.copy2(cut, OUT / i["file"])
        except Exception as e:
            failed.append((i["name"], str(e) or type(e).__name__))

    def finish(i):
        """Puts the wanted version in images/."""
        if i["want"] == "cutout":
            shutil.copy2(CUTOUTS / i["file"], OUT / i["file"])
        else:
            save_jpg(clean_regenerated(i["ai"]), OUT / i["file"])
        built[i["name"]] = i["want"]
        BUILT.write_text(json.dumps(built, indent=1))
        done.append(i)

    def attempt(i):
        try:
            finish(i)
            return True
        except Exception as e:
            failed.append((i["name"], str(e) or type(e).__name__))

    for i in chosen:  # free: already paid for, or a cutout
        if i not in paid and (CUTOUTS / i["file"]).exists() and (built.get(i["name"]) != i["want"] or not (OUT / i["file"]).exists()):
            if attempt(i):
                print(f"{i['name']}: now using {i['want']}", flush=True)

    ready = [i for i in send if (CUTOUTS / i["file"]).exists()]
    if ready:
        print(f"Sending {len(ready)} photo{'s' * (len(ready) != 1)} to Replicate, about ${cost(ready):.2f}", flush=True)
        halt, stop, spent = threading.Event(), "", 0
        pool = ThreadPoolExecutor(AT_ONCE)
        jobs = {pool.submit(regenerate, i["path"], i["cfg"], i["prompt"], i["model"], i["ai"], key, halt): i for i in ready}
        try:
            for n, job in enumerate(as_completed(jobs), 1):
                i = jobs[job]
                try:
                    job.result()
                    spent += MODELS[i["model"]]["price"]
                    ok = attempt(i)
                    print(f"[{n}/{len(ready)}] {i['path'].name} -> {'images/' + i['file'] if ok else 'FAILED in cleanup'}", flush=True)
                except Stop as e:
                    halt.set()
                    stop = stop or str(e)
                except Exception as e:
                    failed.append((i["name"], f"{e or type(e).__name__} (still using the cutout)"))
                    print(f"[{n}/{len(ready)}] {i['path'].name} FAILED: {e or type(e).__name__}", flush=True)
        except KeyboardInterrupt:
            halt.set()
            pool.shutdown(wait=False, cancel_futures=True)
            print("\nStopped. Run the same command again to continue; photos already sent are collected, not paid for twice.", flush=True)
            os._exit(130)
        if stop:
            print(f"\nStopped: {stop}")
            failed.append(("Replicate", stop))
        print(f"\n{len([i for i in ready if i in done])} regenerated, about ${spent:.2f}")

    show = [i for i in items if built.get(i["name"]) and (OUT / i["file"]).exists()]
    for i in show:
        i["want"] = built[i["name"]]
        i["flag"] = ""
        if i["want"] != "cutout" and (CUTOUTS / i["file"]).exists():
            pair = CUTOUTS / i["file"], OUT / i["file"]
            i["flag"] = "; ".join(x for x in ("shape changed" if reshaped(*pair) > RESHAPED else "", drift(*pair)) if x)
    if show and (done or not list(QA.glob("contact-sheet-*.jpg"))):
        print(f"Contact sheets: {contact_sheets(show)} in qa/")
    if not done and not failed:
        print("Nothing to do.")
    flags = [(i["name"], i["flag"]) for i in show if i["flag"]]
    for title, rows in (("Look at these first:", flags), ("Notes:", notes), ("Failed:", failed)):
        if rows:
            print("\n" + title)
            for n, why in rows:
                print(f"  {n}: {why}")
    if any(i["want"] != "cutout" for i in show):
        print("\nThe checks can't read logos or text, so look through every sheet in qa/.\n"
              "If the AI changed something:  python3 clean_images.py --cutout ITEM-NAME ITEM-NAME")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
