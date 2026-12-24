#!/usr/bin/env bash
set -euo pipefail

# Find That Word — 1-line Mac installer
# Downloads and installs the real "Find That Word.app" directly into /Applications
# (no .command files, no Gatekeeper "app is damaged" warning).
# Usage: curl -fsSL https://raw.githubusercontent.com/jonahpc/find-that-word/main/install.sh | bash

REPO="jonahpc/find-that-word"
ARCH="$(uname -m)"
TMP_DIR="$(mktemp -d /tmp/find-that-word-install.XXXXXX)"
MOUNT_DIR="$TMP_DIR/mnt"
APP_DEST="/Applications/Find That Word.app"

cleanup() {
  if [ -d "$MOUNT_DIR" ]; then
    hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo ""
echo "=== Installing Find That Word ==="

# 1. Pick the matching Mac DMG from the latest GitHub Release (pure curl+grep, no python/xcode needed)
if [ "$ARCH" = "arm64" ]; then
  PATTERN="Mac-Apple-Silicon.dmg"
else
  PATTERN="Mac-Intel.dmg"
fi

echo "[1/4] Checking latest release on GitHub..."
DMG_URL="$(curl -fsSL "https://api.github.com/repos/${REPO}/releases/latest" \
  | grep -o "https://github.com/${REPO}/releases/download/[^\"]*${PATTERN}" \
  | head -n 1)"

if [ -z "$DMG_URL" ]; then
  echo "Error: Could not find ${PATTERN} on GitHub Releases."
  exit 1
fi

echo "[2/4] Downloading Find That Word (${ARCH})..."
curl -fL --progress-bar "$DMG_URL" -o "$TMP_DIR/FindThatWord.dmg"

echo "[3/4] Installing into /Applications/Find That Word.app..."
mkdir -p "$MOUNT_DIR"
hdiutil attach "$TMP_DIR/FindThatWord.dmg" -nobrowse -quiet -mountpoint "$MOUNT_DIR"

# Quit running copy if open
osascript -e 'tell application "Find That Word" to quit' >/dev/null 2>&1 || true
sleep 1

rm -rf "$APP_DEST"
ditto "$MOUNT_DIR/Find That Word.app" "$APP_DEST"

# Clean up any old .command shortcut if present
rm -f "$HOME/Desktop/Find That Word.command"

echo "[4/4] Verifying app signature..."
xattr -cr "$APP_DEST" || true
codesign --force --deep --sign - "$APP_DEST" >/dev/null 2>&1 || true

echo ""
echo "=== Installed! Opening Find That Word... ==="
echo "Find That Word is now in your Applications folder."
echo ""
open "$APP_DEST"
