"""Writes scripts/marketing-og-glyphs.json: vector outlines for the 6 family OG cards in EN and ZH.

    python3 scripts/extract-marketing-og-glyphs.py
    node scripts/generate-marketing-og-images.mjs

Uses pycairo with installed system fonts (Noto Sans, Noto Sans CJK SC, JetBrains Mono).
Build and CI consume the committed JSON directly with zero native font dependencies.
"""

import json
import sys
from pathlib import Path

import cairo

# (text, font family, bold, size in px, tracking in em)
FAMILIES = {
    "home": {
        "en": [
            ("Every domain you own,", "Noto Sans", True, 62, -0.035),
            ("run from one desk", "Noto Sans", True, 62, -0.035),
            ("Local-first desktop app for domain investors", "Noto Sans", False, 27, 0),
            ("gooddealer.com", "JetBrains Mono", False, 24, 0),
        ],
        "zh": [
            ("名下全部域名，", "Noto Sans CJK SC", True, 76, 0),
            ("一张工作台管理", "Noto Sans CJK SC", True, 76, 0),
            ("面向域名投资人的本地优先桌面应用", "Noto Sans CJK SC", False, 28, 0),
            ("gooddealer.com/zh/", "JetBrains Mono", False, 24, 0),
        ],
    },
    "products": {
        "en": [
            ("Ledger, sales, DNS", "Noto Sans", True, 62, -0.035),
            ("and durable batches", "Noto Sans", True, 62, -0.035),
            ("Diff preview, approval and read-back verification", "Noto Sans", False, 26, 0),
            ("gooddealer.com/products/portfolio", "JetBrains Mono", False, 22, 0),
        ],
        "zh": [
            ("台账、挂售、解析", "Noto Sans CJK SC", True, 74, 0),
            ("与可续批量引擎", "Noto Sans CJK SC", True, 74, 0),
            ("差异预览、分级确认与回读核实", "Noto Sans CJK SC", False, 28, 0),
            ("gooddealer.com/zh/products/portfolio", "JetBrains Mono", False, 22, 0),
        ],
    },
    "platforms": {
        "en": [
            ("Twelve platforms,", "Noto Sans", True, 62, -0.035),
            ("each status plain", "Noto Sans", True, 62, -0.035),
            ("Registrars, DNS hosts and marketplaces by role", "Noto Sans", False, 26, 0),
            ("gooddealer.com/platforms", "JetBrains Mono", False, 24, 0),
        ],
        "zh": [
            ("十二个首发平台，", "Noto Sans CJK SC", True, 74, 0),
            ("逐项说明真实进度", "Noto Sans CJK SC", True, 74, 0),
            ("注册商、DNS 服务商与交易市场能力对照", "Noto Sans CJK SC", False, 28, 0),
            ("gooddealer.com/zh/platforms", "JetBrains Mono", False, 24, 0),
        ],
    },
    "pricing": {
        "en": [
            ("Same features,", "Noto Sans", True, 62, -0.035),
            ("three simple terms", "Noto Sans", True, 62, -0.035),
            ("Flat rate: $9.80/mo, $98/yr or $498 for 10 years", "Noto Sans", False, 25, 0),
            ("gooddealer.com/pricing", "JetBrains Mono", False, 24, 0),
        ],
        "zh": [
            ("一套全量功能，", "Noto Sans CJK SC", True, 74, 0),
            ("三种透明期限", "Noto Sans CJK SC", True, 74, 0),
            ("固定费率：$9.80/月、$98/年、$498/10年", "Noto Sans CJK SC", False, 28, 0),
            ("gooddealer.com/zh/pricing", "JetBrains Mono", False, 24, 0),
        ],
    },
    "security": {
        "en": [
            ("Local OS custody,", "Noto Sans", True, 62, -0.035),
            ("zero cloud secrets", "Noto Sans", True, 62, -0.035),
            ("SQLCipher vault, signed lease and GDBK v3 backups", "Noto Sans", False, 25, 0),
            ("gooddealer.com/security", "JetBrains Mono", False, 24, 0),
        ],
        "zh": [
            ("密钥存于本地，", "Noto Sans CJK SC", True, 74, 0),
            ("云端零平台凭据", "Noto Sans CJK SC", True, 74, 0),
            ("SQLCipher 数据库、签名租约与 GDBK v3 备份", "Noto Sans CJK SC", False, 27, 0),
            ("gooddealer.com/zh/security", "JetBrains Mono", False, 24, 0),
        ],
    },
    "guides": {
        "en": [
            ("Guides, glossary", "Noto Sans", True, 62, -0.035),
            ("and build log", "Noto Sans", True, 62, -0.035),
            ("Least-privilege keys, batch diffs and recovery", "Noto Sans", False, 26, 0),
            ("gooddealer.com/guides", "JetBrains Mono", False, 24, 0),
        ],
        "zh": [
            ("操作指南、术语表", "Noto Sans CJK SC", True, 74, 0),
            ("与仓库更新日志", "Noto Sans CJK SC", True, 74, 0),
            ("最小权限密钥、批量差异与离线恢复", "Noto Sans CJK SC", False, 28, 0),
            ("gooddealer.com/zh/guides", "JetBrains Mono", False, 24, 0),
        ],
    },
}

COMMANDS = {0: "M", 1: "L", 2: "C", 3: "Z"}

context = cairo.Context(cairo.SVGSurface(None, 4000, 400))
options = cairo.FontOptions()
options.set_hint_metrics(cairo.HINT_METRICS_OFF)
options.set_hint_style(cairo.HINT_STYLE_NONE)
context.set_font_options(options)


def outline(text, family, bold, size, tracking):
    weight = cairo.FONT_WEIGHT_BOLD if bold else cairo.FONT_WEIGHT_NORMAL
    context.select_font_face(family, cairo.FONT_SLANT_NORMAL, weight)
    context.set_font_size(size)
    context.new_path()
    x = 0.0
    for character in text:
        context.move_to(x, 0)
        context.text_path(character)
        x += context.text_extents(character).x_advance + tracking * size
    path = "".join(
        COMMANDS[kind] + " ".join("%g" % round(point, 1) for point in points)
        for kind, points in context.copy_path()
    )
    return {"text": text, "width": round(x - tracking * size, 1), "path": path}


target = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).with_name("marketing-og-glyphs.json")
document = {
    "license": "Glyph outlines from Noto Sans, Noto Sans CJK SC and JetBrains Mono, each under SIL OFL-1.1.",
    "families": {
        family: {locale: [outline(*line) for line in lines] for locale, lines in locales.items()}
        for family, locales in FAMILIES.items()
    },
}
target.write_text(json.dumps(document, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
print(f"Wrote {target} ({target.stat().st_size} bytes)")
