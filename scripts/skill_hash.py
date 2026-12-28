#!/usr/bin/env python3
"""SKILL.md の版ハッシュを計算・検査・更新する。

版ハッシュは、frontmatter の skill-hash 行の値を空に正規化した
本文全体の SHA-256。配布された保存コピーが配布元と違うことに
気づけるようにするためのもので、「新しい」ではなく「違う」こと
だけを示す（ロールバックでも気づける）。
使い方: skill_hash.py [--update]
"""
import hashlib
import re
import sys
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent / "skills/ghost-band-agent/SKILL.md"
LINE = re.compile(r"^([ \t]*skill-hash:[ \t]*).*$", re.M)


def normalized(text: str) -> str:
    return LINE.sub(r"\g<1>", text, count=1)


def digest(text: str) -> str:
    return hashlib.sha256(normalized(text).encode()).hexdigest()


def main() -> int:
    text = SKILL.read_text(encoding="utf-8")
    m = LINE.search(text)
    if not m:
        print("SKILL.md に skill-hash 行がありません")
        return 1
    current = m.group(0).split(":", 1)[1].strip()
    expected = "sha256:" + digest(text)
    if "--update" in sys.argv:
        SKILL.write_text(LINE.sub(r"\g<1>" + expected, text, count=1),
                         encoding="utf-8")
        print("skill-hash を更新しました:", expected)
        return 0
    if current != expected:
        print(f"skill-hash が本文と合いません: {current} != {expected}")
        print("python3 scripts/skill_hash.py --update で更新してください")
        return 1
    print("skill-hash は本文と合っています:", expected)
    return 0


if __name__ == "__main__":
    sys.exit(main())
