#!/usr/bin/env python3
"""Root allowlist check.

The repository root is the Chrome extension root (manifest.json at the
top) so a clone can be loaded as an unpacked extension as-is; the
extension's own files therefore live in the root alongside the usual
project files.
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
    # extension files (root = extension root)
    "manifest.json",
    "icons",
    "agent-protocol.js",
    "archive.js",
    "background.js",
    "content.js",
    "host.css",
    "host-display.js",
    "host.html",
    "host.js",
    "launcher.js",
    "material-icons.js",
    "participant-identity.js",
    "participant.css",
    "participant.html",
    "participant.js",
    "popup.css",
    "popup.html",
    "popup.js",
    "ghost-band-config.js",
    "pusher-signaling.js",
    "screenshot-transport.js",
    "shapes.js",
    "webrtc.js",
    # git-ignored local files that may exist in a working copy
    "pusher-config.js",
    "participant-standalone.html",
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
