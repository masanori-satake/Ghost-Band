#!/usr/bin/env python3
"""Root allowlist check.

The repository root is the Chrome extension root (manifest.json at the
top) so a clone can be loaded as an unpacked extension as-is. The
extension code lives under src/ (background/content/host/participant/
popup/lib, mirroring the Solo Chrome extensions' projects/app/src
layout); only manifest.json and icons/ stay at the top.
"""

import os
import sys

ALLOWED_ROOT_ITEMS = {
    # project files
    ".editorconfig",
    ".git",
    ".github",
    ".gitignore",
    ".pre-commit-config.yaml",
    ".markdownlint.json",
    "AGENTS.md",
    "CHANGELOG.md",
    "LICENSE",
    "README.md",
    "docs",
    "skills",  # エージェント用スキル
    "auth-worker",  # 認証エンドポイント (Cloudflare Workers)
    "package-lock.json",
    "package.json",
    "scripts",
    "tools",
    "node_modules",
    "releases",  # build output (release zip), git-ignored
    ".agents", ".vscode", "dist", "build", "_site",  # local/generated
    # extension files (root = extension root; code under src/)
    "manifest.json",
    "icons",
    "src",
    # git-ignored local files that may exist in a working copy
    "pusher-config.js",
}


def check_root_directory():
    found_unauthorized = False
    for item in os.listdir("."):
        if item not in ALLOWED_ROOT_ITEMS:
            print(f"Error: Unauthorized item found in root directory: {item}")
            found_unauthorized = True
    if found_unauthorized:
        print("\nCleanup is required. Please remove unauthorized files from the root directory.")
        sys.exit(1)
    print("Root directory check passed.")


if __name__ == "__main__":
    check_root_directory()
