# -*- coding: utf-8 -*-
# @version 4.22.5

"""P7-2 四角特写裁剪（测试 sidecar，非生产；不进 build/tsconfig）。

从顶层窗 ``capturePage`` 落盘的整窗 PNG 上，按 host CSS 矩形裁切视频区
四角各 ``--box`` 个 CSS 像素，按 ``--dpr`` 换算物理像素后放大 ``--zoom`` 倍，
落 ``p7_corner_{tl,tr,bl,br}.png``，并回传字节数 / 裁切坐标 / 颜色数，
供「非纯色、可见 1px 内框 + 圆角补片过渡」取证。

用法::

    python corner_crop.py --image <png> --x 240 --y 112.5 --w 648 --h 181.4 \
        --dpr 2 --out-dir <dir> [--box 8] [--zoom 20] --out <json>
"""
from __future__ import annotations

import argparse
import json
import os
import sys

try:
    from PIL import Image
except Exception as exc:  # pragma: no cover
    print(json.dumps({"ok": False, "error": f"PIL 不可用: {exc}"}))
    sys.exit(1)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--image", required=True)
    parser.add_argument("--x", type=float, required=True)
    parser.add_argument("--y", type=float, required=True)
    parser.add_argument("--w", type=float, required=True)
    parser.add_argument("--h", type=float, required=True)
    parser.add_argument("--dpr", type=float, default=1.0)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--prefix", default="p7_corner")
    parser.add_argument("--box", type=float, default=8.0)
    parser.add_argument("--zoom", type=int, default=20)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()

    if not os.path.exists(args.image):
        print(json.dumps({"ok": False, "error": f"图片不存在: {args.image}"}))
        return 1

    img = Image.open(args.image).convert("RGB")
    dpr = args.dpr or 1.0
    box = args.box
    corners = {
        "tl": (args.x, args.y, args.x + box, args.y + box),
        "tr": (args.x + args.w - box, args.y, args.x + args.w, args.y + box),
        "bl": (args.x, args.y + args.h - box, args.x + box, args.y + args.h),
        "br": (args.x + args.w - box, args.y + args.h - box, args.x + args.w, args.y + args.h),
    }

    os.makedirs(args.out_dir, exist_ok=True)
    result = {"ok": True, "image": args.image, "imageSize": list(img.size), "corners": {}}

    for name, (x0, y0, x1, y1) in corners.items():
        px0, py0, px1, py1 = (round(v * dpr) for v in (x0, y0, x1, y1))
        px0 = max(0, px0)
        py0 = max(0, py0)
        px1 = min(img.width, px1)
        py1 = min(img.height, py1)
        crop = img.crop((px0, py0, px1, py1))
        up = crop.resize((crop.width * args.zoom, crop.height * args.zoom), Image.NEAREST)
        out_path = os.path.join(args.out_dir, f"{args.prefix}_{name}.png")
        up.save(out_path)
        bytes_count = os.path.getsize(out_path)
        colors = len(crop.getcolors(maxcolors=1 << 20) or [])
        result["corners"][name] = {
            "path": os.path.relpath(out_path, args.out_dir),
            "cssRect": [round(x0, 3), round(y0, 3), round(x1, 3), round(y1, 3)],
            "physRect": [px0, py0, px1, py1],
            "cropSize": list(crop.size),
            "upSize": list(up.size),
            "bytes": bytes_count,
            "colors": colors,
            "solid": colors <= 1,
        }

    with open(args.out, "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=2)
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
