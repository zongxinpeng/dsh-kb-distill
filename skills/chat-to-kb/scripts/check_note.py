#!/usr/bin/env python3
"""校验整理稿（单一知识文档口径）：结构、占位残留、原文数字覆盖率；如带 frontmatter 则校验必填字段。

用法：
    python check_note.py --source 原文.txt --note 整理稿.md [--require-frontmatter] [--strict]

退出码：0 表示无硬性结构错误（缺失数字默认只告警）；2 表示结构/frontmatter 错误（加 --strict 时缺失数字也算失败）。
整理稿默认不需要写 frontmatter（入库时由 kb_ops.py ingest 或 DSH 插件自动补齐）；若带 frontmatter 则按字段校验。
"""
from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

REQUIRED_FIELDS = ("id", "title", "category", "kind", "status", "confidence", "as_of", "verified_at", "tags")
NUM_RE = re.compile(r"\d+(?:\.\d+)?(?:\s*[~～\-–—至]\s*\d+(?:\.\d+)?)?\s*(?:克|g|mg|mg|天|日|次|周|个月|月|年|小时|分钟|秒|%|％|毫升|ml|剂|分|岁|斤|公斤|kg|cm|度|℃|元|块|万|千|百|倍|粒|片|袋|盒)")
PLACEHOLDER_RE = re.compile(r"TODO|待补充|待填写|<!--\s*SOURCES_TABLE\s*-->|\{\{[^}]+\}\}")


def split_frontmatter(text: str) -> tuple[dict[str, str] | None, str]:
    """返回 (frontmatter dict 或 None, 正文)。没有 frontmatter 时第一项为 None。"""
    src = text.lstrip("\ufeff")
    if not src.startswith("---"):
        return None, src
    parts = src.split("---", 2)
    if len(parts) < 3:
        return None, src
    out: dict[str, str] = {}
    for line in parts[1].splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            out[k.strip()] = v.strip()
    return out, parts[2]


def norm_num_token(tok: str) -> str:
    s = re.sub(r"\s+", "", tok)
    s = s.replace("～", "~").replace("–", "~").replace("—", "~").replace("至", "~").replace("-", "~")
    return s


def extract_numbers(text: str) -> set[str]:
    return {norm_num_token(m.group(0)) for m in NUM_RE.finditer(text)}


RANGE_RE = re.compile(r"^(\d+(?:\.\d+)?)~(\d+(?:\.\d+)?)(.+)$")


def covered_numbers(note_text: str) -> set[str]:
    """原文里单列的 15分钟 这类值，若整理稿写成 15~20分钟 区间，也算覆盖。"""
    toks = extract_numbers(note_text)
    cov = set(toks)
    for tok in list(toks):
        m = RANGE_RE.match(tok)
        if m:
            a, b, unit = m.groups()
            cov.add(a + unit)
            cov.add(b + unit)
    return cov


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True, help="AI 原始回答文本文件")
    ap.add_argument("--note", required=True, help="整理稿 Markdown")
    ap.add_argument("--require-frontmatter", action="store_true", help="要求整理稿自带完整 frontmatter")
    ap.add_argument("--strict", action="store_true", help="缺失数字也返回失败")
    ap.add_argument("--min-ratio", type=float, default=0.35, help="整理稿/原文篇幅比下限（默认 0.35）")
    args = ap.parse_args()

    src = Path(args.source).read_text(encoding="utf-8")
    note_text = Path(args.note).read_text(encoding="utf-8").lstrip("\ufeff")
    errors: list[str] = []
    warnings: list[str] = []

    fm, body = split_frontmatter(note_text)
    if fm is None:
        if args.require_frontmatter:
            errors.append("缺少 YAML frontmatter（或未用 --require-frontmatter 时可由入库流程自动补齐）")
        else:
            warnings.append("整理稿未带 frontmatter：入库时由 kb_ops ingest / 插件自动补齐 id/title/category 等字段")
    else:
        for key in REQUIRED_FIELDS:
            if key not in fm or fm[key] in ("", "[]"):
                errors.append(f"frontmatter 缺少字段：{key}")

    # 只检查正文中的模板占位；来源表占位允许由后续脚本填充。
    for m in PLACEHOLDER_RE.finditer(note_text):
        if "SOURCES_TABLE" in m.group(0):
            continue
        errors.append(f"发现未完成占位：{m.group(0)}")

    headings = re.findall(r"^#{2,4}\s+.+", body, re.M)
    if len(headings) == 0 and len(re.sub(r"\s+", "", body)) > 200:
        errors.append("正文缺少 ## / ### 小节标题，疑似一段式摘要")
    elif len(headings) < 2 and len(src) > 600:
        errors.append(f"小节过少（{len(headings)} 个小节），疑似过度压缩")

    src_chars = len(re.sub(r"\s+", "", src))
    note_chars = len(re.sub(r"\s+", "", body))
    ratio = note_chars / src_chars if src_chars else 1.0
    if src_chars > 300 and ratio < args.min_ratio:
        errors.append(f"整理稿/原文篇幅比过低（{ratio:.0%}），疑似删掉了大量内容")

    src_nums = extract_numbers(src)
    note_cov = covered_numbers(note_text)
    missing = sorted(n for n in src_nums if n not in note_cov)
    if missing:
        msg = f"原文中的 {len(missing)}/{len(src_nums)} 个数字/数值未在整理稿中出现：{', '.join(missing[:25])}"
        (errors if args.strict else warnings).append(msg)

    print(f"原文 {src_chars} 字 → 整理稿正文 {note_chars} 字（{ratio:.0%}），小节标题 {len(headings)} 个")
    print(f"数字/数值覆盖：{len(src_nums) - len(missing)}/{len(src_nums)}")
    for w in warnings:
        print("WARN:", w)
    for e in errors:
        print("ERROR:", e)
    if not errors and not warnings:
        print("OK: 结构与数字覆盖检查通过")
    return 2 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
