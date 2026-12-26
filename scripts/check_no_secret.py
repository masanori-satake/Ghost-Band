#!/usr/bin/env python3
"""Guard against committing a real Pusher secret (or similar).

Scans tracked files (git ls-files; falls back to a tree walk outside a
git checkout) for secret-like assignments whose value is not an obvious
placeholder or test dummy. Values themselves are never printed.
"""

from __future__ import annotations

import os
import re
import subprocess
import sys

ASSIGN = re.compile(
    r"""(?i)["']?(secret|api[_-]?key|access[_-]?token|password)["']?"""
    r"""\s*[:=]\s*["']([^"']+)["']"""
)
TOKENS = [
    ("aws-access-key", re.compile(r"AKIA[0-9A-Z]{16}")),
    ("github-token", re.compile(r"gh[pousr]_[A-Za-z0-9]{20,}")),
    ("private-key", re.compile(r"BEGIN [A-Z ]*PRIVATE KEY")),
]
PLACEHOLDER_MARKERS = ("REPLACE", "placeholder", "example", "dummy", "test", "fake")
# Known test dummies in tools/archive-test.js (values that literally
# say "secret" are dummies; a real Pusher secret is a hex string).
ALLOWED_VALUES = {"real-secret", "host-secret", "s3cr3t-value"}


def tracked_files() -> list[str]:
    try:
        out = subprocess.run(
            ["git", "ls-files"], capture_output=True, text=True, check=True
        ).stdout
        files = [line for line in out.splitlines() if line]
        if files:
            return files
    except Exception:
        pass
    files = []
    for dirpath, dirnames, filenames in os.walk("."):
        dirnames[:] = [d for d in dirnames if d not in {".git", "node_modules"}]
        for name in filenames:
            files.append(os.path.join(dirpath, name))
    return files


def main() -> int:
    problems = []
    for path in tracked_files():
        if path in {
            "pusher-config.js",
            "src/participant/participant-standalone.html",
            "auth-worker/.dev.vars",
        }:
            problems.append(f"{path}: must stay git-ignored, never tracked")
            continue
        try:
            text = open(path, encoding="utf-8").read()
        except (OSError, UnicodeDecodeError):
            continue
        for lineno, line in enumerate(text.splitlines(), 1):
            for match in ASSIGN.finditer(line):
                value = match.group(2)
                if value in ALLOWED_VALUES:
                    continue
                if any(marker in value for marker in PLACEHOLDER_MARKERS):
                    continue
                if len(value) < 8:
                    continue
                problems.append(
                    f"{path}:{lineno}: {match.group(1)} assignment with a "
                    f"non-placeholder value (len={len(value)})"
                )
            for name, pattern in TOKENS:
                if pattern.search(line):
                    problems.append(f"{path}:{lineno}: {name} pattern")
    if problems:
        print("Secret check failed:")
        for problem in problems:
            print(f"  {problem}")
        return 1
    print("Secret check passed: no non-placeholder secret in tracked files.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
