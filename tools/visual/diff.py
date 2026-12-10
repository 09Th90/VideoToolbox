# -*- coding: utf-8 -*-
# @version 4.22.5

"""Round14 视觉差异比较工具（纯 numpy + Pillow，不依赖 skimage）。

用法::

    python diff.py --ref refs/home.png --actual out/home.png --out gaps/home.json
    python diff.py --ref refs/home.png --actual out/home.png --bbox home
    # --bbox home 自动读取 ref/actual 同目录下同名 home.json 控件树；
    # 也可用 --ref-tree / --actual-tree 显式指定。

输出 JSON 可直接并入 ``docs/round14/visual-gaps.json``。

算法说明
--------
* 灰度：RGB 按 0.299/0.587/0.114 转灰度，取值域 [0,255]。
* SSIM：11×11 均匀窗（盒式积分图求均值/方差），常数
  C1=(0.01·255)²，C2=(0.03·255)²；全局 SSIM 为有效像素 SSIM 均值。
* 差异像素：|灰度差| > ``--threshold``（默认 18）。
* 热点：32×32 网格，按格内差异像素占比取 Top10。
* bbox：按 ``text + class`` 匹配两边控件树，计算 dx/dy/dw/dh。
"""
import argparse
import json
import os

import numpy as np
from PIL import Image

WIN = 11
C1 = (0.01 * 255) ** 2
C2 = (0.03 * 255) ** 2
GRID = 32


def load_gray(path):
    img = Image.open(path).convert("RGB")
    arr = np.asarray(img, dtype=np.float64)
    gray = 0.299 * arr[:, :, 0] + 0.587 * arr[:, :, 1] + 0.114 * arr[:, :, 2]
    return img, arr, gray


def box_mean(a, k=WIN):
    """盒式积分图求 k×k 均匀窗均值（边缘 edge 填充）。"""
    k2 = k // 2
    pad = np.pad(a, k2, mode="edge")
    ii = np.zeros((pad.shape[0] + 1, pad.shape[1] + 1))
    ii[1:, 1:] = pad.cumsum(0).cumsum(1)
    H, W = a.shape
    r0 = np.arange(H)
    c0 = np.arange(W)
    r1 = r0 + k
    c1 = c0 + k
    block = ii[r1][:, c1] - ii[r0][:, c1] - ii[r1][:, c0] + ii[r0][:, c0]
    return block / (k * k)


def ssim_gray(x, y):
    mu_x = box_mean(x)
    mu_y = box_mean(y)
    mu_x2, mu_y2, mu_xy = mu_x * mu_x, mu_y * mu_y, mu_x * mu_y
    sigma_x = box_mean(x * x) - mu_x2
    sigma_y = box_mean(y * y) - mu_y2
    sigma_xy = box_mean(x * y) - mu_xy
    sigma_x = np.clip(sigma_x, 0, None)
    sigma_y = np.clip(sigma_y, 0, None)
    num = (2 * mu_xy + C1) * (2 * sigma_xy + C2)
    den = (mu_x2 + mu_y2 + C1) * (sigma_x + sigma_y + C2)
    s = num / den
    return float(np.clip(s.mean(), 0, 1))


def align(actual_img, ref_size):
    """把 actual 对齐到 ref 尺寸；返回 (对齐后 RGB ndarray, 是否缩放)。"""
    rw, rh = ref_size
    if actual_img.size == (rw, rh):
        return np.asarray(actual_img, dtype=np.float64), False
    resized = actual_img.resize((rw, rh), Image.BILINEAR)
    return np.asarray(resized, dtype=np.float64), True


def grid_hotspots(diff_mask, cell=GRID):
    H, W = diff_mask.shape
    rows, cols = (H + cell - 1) // cell, (W + cell - 1) // cell
    out = []
    for r in range(rows):
        for c in range(cols):
            block = diff_mask[r * cell:(r + 1) * cell, c * cell:(c + 1) * cell]
            ratio = float(block.mean()) if block.size else 0.0
            if ratio > 0:
                out.append({
                    "cell": [c, r],
                    "x": c * cell, "y": r * cell,
                    "w": min(cell, W - c * cell), "h": min(cell, H - r * cell),
                    "diffRatio": round(ratio, 4),
                    "diffPixels": int(block.sum()),
                })
    out.sort(key=lambda d: d["diffRatio"], reverse=True)
    return out[:10]


def write_heatmap(ref_rgb, diff_mask, out_path):
    base = (ref_rgb * 0.35).astype(np.uint8)
    heat = base.copy()
    heat[diff_mask] = [255, 64, 64]
    Image.fromarray(heat).save(out_path)


def _controls(tree_path):
    if not tree_path or not os.path.isfile(tree_path):
        return []
    with open(tree_path, encoding="utf-8") as f:
        tree = json.load(f)
    return tree.get("controls", [])


def _ref_visible(c):
    """基线控件树包含三页全部子控件：隐藏页控件 visible=false，或保留占位几何
    (264,121,100,30)。控件级比对前必须剔除，避免把兄弟页控件当成本页缺失。"""
    if c.get("visible") is False:
        return False
    g = c.get("geometry") or {}
    if g.get("x") == 264 and g.get("y") == 121 and g.get("w") == 100 and g.get("h") == 30:
        return False
    if g.get("y") == 121 and c.get("text"):
        return False
    return True


def _ref_filtered(controls):
    """按 depth 栈做父级感知过滤：隐藏页根节点（visible=false，或占位几何
    264,121,100,30）的整棵子树都属于兄弟页；即使后代携带真实坐标也剔除。"""
    hidden_depth = None
    out = []
    for c in controls:
        depth = c.get("depth", 0)
        g = c.get("geometry") or {}
        if hidden_depth is not None and depth > hidden_depth:
            continue
        hidden_depth = None
        is_hidden_root = c.get("visible") is False
        is_stale_root = (
            not (c.get("text") or "")
            and g.get("x") == 264 and g.get("y") == 121
            and g.get("w") == 100 and g.get("h") == 30
        )
        if is_hidden_root or is_stale_root:
            hidden_depth = depth
            continue
        out.append(c)
    return out


def _key(c):
    return (c.get("text", ""), c.get("class", ""))


def bbox_diff(ref_tree, actual_tree):
    ref_ctrl = {_key(c): c for c in _ref_filtered(_controls(ref_tree)) if c.get("text")}
    act_ctrl = {_key(c): c for c in _controls(actual_tree) if c.get("text")}
    matched, missing_actual, missing_ref = [], [], []
    for key, rc in ref_ctrl.items():
        ac = act_ctrl.get(key)
        if ac is None:
            missing_actual.append({"text": key[0], "class": key[1]})
            continue
        rg, ag = rc.get("geometry") or {}, ac.get("geometry") or {}
        matched.append({
            "text": key[0], "class": key[1],
            "ref": rg, "actual": ag,
            "dx": (ag.get("x") - rg.get("x")) if rg and ag else None,
            "dy": (ag.get("y") - rg.get("y")) if rg and ag else None,
            "dw": (ag.get("w") - rg.get("w")) if rg and ag else None,
            "dh": (ag.get("h") - rg.get("h")) if rg and ag else None,
        })
    for key in act_ctrl:
        if key not in ref_ctrl:
            missing_ref.append({"text": key[0], "class": key[1]})
    return {"matched": matched, "missingInActual": missing_actual,
            "missingInRef": missing_ref, "matchedCount": len(matched)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    ap.add_argument("--actual", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--ref-tree", default="")
    ap.add_argument("--actual-tree", default="")
    ap.add_argument("--bbox", default="", help="屏幕 id（仅写入结果标记）")
    ap.add_argument("--threshold", type=int, default=18)
    ap.add_argument("--heatmap", default="")
    args = ap.parse_args()

    ref_img, _, ref_gray = load_gray(args.ref)
    actual_img, _, _ = load_gray(args.actual)
    ref_w, ref_h = ref_img.size
    act_rgb, resized = align(actual_img, (ref_w, ref_h))
    act_gray = 0.299 * act_rgb[:, :, 0] + 0.587 * act_rgb[:, :, 1] + 0.114 * act_rgb[:, :, 2]

    diff = np.abs(ref_gray - act_gray)
    mask = diff > args.threshold
    total = int(mask.size)
    pixel_ratio = float(mask.mean())

    result = {
        "id": args.bbox,
        "ref": os.path.relpath(args.ref),
        "actual": os.path.relpath(args.actual),
        "refSize": {"w": ref_w, "h": ref_h},
        "actualSize": {"w": actual_img.size[0], "h": actual_img.size[1]},
        "sizeDiff": {
            "width": actual_img.size[0] - ref_w,
            "height": actual_img.size[1] - ref_h,
            "match": actual_img.size == (ref_w, ref_h),
            "alignedByResize": resized,
        },
        "ssim": {
            "value": round(ssim_gray(ref_gray, act_gray), 4),
            "algorithm": "grayscale 0.299/0.587/0.114; 11x11 uniform box window; "
                         "C1=(0.01*255)^2 C2=(0.03*255)^2; mean over valid pixels",
            "window": WIN,
        },
        "pixelDiff": {
            "threshold": args.threshold,
            "count": int(mask.sum()),
            "total": total,
            "ratio": round(pixel_ratio, 4),
        },
        "gridHotspots": grid_hotspots(mask),
    }

    heat_path = args.heatmap or os.path.join(
        os.path.dirname(args.out), os.path.splitext(os.path.basename(args.out))[0] + "-diff.png")
    write_heatmap(np.asarray(ref_img, dtype=np.float64), mask, heat_path)
    result["diffHeatmap"] = os.path.relpath(heat_path)

    ref_tree = args.ref_tree
    actual_tree = args.actual_tree
    if args.bbox and not ref_tree:
        ref_tree = os.path.splitext(args.ref)[0] + ".json"
    if args.bbox and not actual_tree:
        actual_tree = os.path.splitext(args.actual)[0] + ".json"
    if ref_tree or actual_tree:
        result["bbox"] = bbox_diff(ref_tree, actual_tree)

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    print(f"ssim={result['ssim']['value']} pixelRatio={result['pixelDiff']['ratio']} "
          f"sizeMatch={result['sizeDiff']['match']} -> {args.out}")


if __name__ == "__main__":
    main()
