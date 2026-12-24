#!/usr/bin/env bash
set -euo pipefail

# Find That Word — 1-line Mac installer (pulls directly from GitHub, downloads LLM locally via Ollama)
# Usage: curl -fsSL https://raw.githubusercontent.com/jonahpc/find-that-word/main/install.sh | bash

REPO_URL="https://github.com/jonahpc/find-that-word.git"
TARBALL_URL="https://github.com/jonahpc/find-that-word/archive/refs/heads/main.tar.gz"
BASE_DIR="$HOME/.find-that-word"
APP_DIR="$BASE_DIR/app"
BIN_DIR="$BASE_DIR/bin"
VENV_DIR="$BASE_DIR/.venv"
ARCH="$(uname -m)"

echo ""
echo "=== Installing Find That Word ==="
echo "Location: $BASE_DIR"
echo ""

mkdir -p "$BASE_DIR" "$BIN_DIR"

# 1. Pull latest source code from GitHub (tiny ~2MB, no large binaries)
if command -v git >/dev/null 2>&1; then
  if [ -d "$APP_DIR/.git" ]; then
    echo "[1/5] Updating code from GitHub..."
    git -C "$APP_DIR" pull --ff-only origin main || true
  else
    echo "[1/5] Cloning Find That Word from GitHub..."
    rm -rf "$APP_DIR"
    git clone --depth 1 "$REPO_URL" "$APP_DIR"
  fi
else
  echo "[1/5] Downloading Find That Word from GitHub..."
  rm -rf "$APP_DIR" "$BASE_DIR/tmp-src"
  mkdir -p "$BASE_DIR/tmp-src"
  curl -fsSL "$TARBALL_URL" | tar -xz -C "$BASE_DIR/tmp-src"
  mv "$BASE_DIR/tmp-src"/find-that-word-* "$APP_DIR"
  rm -rf "$BASE_DIR/tmp-src"
fi

# 2. Ensure Node.js 18+ (downloads local standalone Node if missing)
NODE_BIN="$(command -v node || true)"
if [ -n "$NODE_BIN" ]; then
  NODE_MAJOR="$("$NODE_BIN" -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
  if [ "$NODE_MAJOR" -lt 18 ]; then
    NODE_BIN=""
  fi
fi

if [ -z "$NODE_BIN" ]; then
  NODE_LOCAL="$BASE_DIR/node/bin/node"
  if [ ! -x "$NODE_LOCAL" ]; then
    echo "[2/5] Downloading local Node.js runtime..."
    NODE_ARCH="arm64"
    [ "$ARCH" = "x86_64" ] && NODE_ARCH="x64"
    NODE_VER="v20.19.0"
    NODE_NAME="node-${NODE_VER}-darwin-${NODE_ARCH}"
    rm -rf "$BASE_DIR/node"
    curl -fsSL "https://nodejs.org/dist/${NODE_VER}/${NODE_NAME}.tar.gz" | tar -xz -C "$BASE_DIR"
    mv "$BASE_DIR/${NODE_NAME}" "$BASE_DIR/node"
  fi
  NODE_BIN="$NODE_LOCAL"
else
  echo "[2/5] Found Node.js: $NODE_BIN"
fi

# 3. Ensure uv + standalone Python 3.12 + Whisper/Kokoro (zero system Python issues)
UV_BIN="$BIN_DIR/uv"
if [ ! -x "$UV_BIN" ]; then
  echo "[3/5] Installing uv + standalone Python 3.12 audio engine..."
  UV_ARCH="aarch64"
  [ "$ARCH" = "x86_64" ] && UV_ARCH="x86_64"
  UV_NAME="uv-${UV_ARCH}-apple-darwin"
  curl -fsSL "https://github.com/astral-sh/uv/releases/latest/download/${UV_NAME}.tar.gz" | tar -xz -C "$BIN_DIR"
  mv "$BIN_DIR/${UV_NAME}/uv" "$UV_BIN"
  chmod +x "$UV_BIN"
  rm -rf "$BIN_DIR/${UV_NAME}"
else
  echo "[3/5] Updating Python 3.12 audio engine..."
fi

"$UV_BIN" venv --python 3.12 --allow-existing "$VENV_DIR"
"$UV_BIN" pip install --python "$VENV_DIR/bin/python" --only-binary :all: -r "$APP_DIR/requirements.txt"

# 4. Ensure Ollama is installed and pull the local LLM (gemma3:4b)
OLLAMA_BIN="$(command -v ollama || true)"
if [ -z "$OLLAMA_BIN" ] && [ -x "/Applications/Ollama.app/Contents/Resources/ollama" ]; then
  OLLAMA_BIN="/Applications/Ollama.app/Contents/Resources/ollama"
fi

if [ -z "$OLLAMA_BIN" ]; then
  echo "[4/5] Installing free local Ollama app..."
  curl -fsSL "https://ollama.com/download/Ollama-darwin.zip" -o "$BASE_DIR/Ollama-darwin.zip"
  unzip -qo "$BASE_DIR/Ollama-darwin.zip" -d /Applications || unzip -qo "$BASE_DIR/Ollama-darwin.zip" -d "$BASE_DIR"
  rm -f "$BASE_DIR/Ollama-darwin.zip"
  if [ -x "/Applications/Ollama.app/Contents/Resources/ollama" ]; then
    OLLAMA_BIN="/Applications/Ollama.app/Contents/Resources/ollama"
    open -a /Applications/Ollama.app || true
  elif [ -x "$BASE_DIR/Ollama.app/Contents/Resources/ollama" ]; then
    OLLAMA_BIN="$BASE_DIR/Ollama.app/Contents/Resources/ollama"
    open -a "$BASE_DIR/Ollama.app" || true
  fi
  sleep 3
fi

if [ -n "$OLLAMA_BIN" ]; then
  echo "[4/5] Starting Ollama and downloading offline word-finding model (gemma3:4b)..."
  if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    nohup "$OLLAMA_BIN" serve >/dev/null 2>&1 &
    sleep 3
  fi
  "$OLLAMA_BIN" pull gemma3:4b
else
  echo "[4/5] Warning: Could not auto-install Ollama. Install from https://ollama.com then run: ollama pull gemma3:4b"
fi

# 5. Create launcher script + Desktop shortcut
echo "[5/5] Creating launcher..."
cat > "$BASE_DIR/start.sh" <<EOF
#!/usr/bin/env bash
set -euo pipefail
BASE_DIR="$BASE_DIR"
APP_DIR="$APP_DIR"
NODE_BIN="$NODE_BIN"
VENV_PY="$VENV_DIR/bin/python"
OLLAMA_BIN="$OLLAMA_BIN"

# Pull latest updates quietly if online (3s max)
if command -v git >/dev/null 2>&1 && [ -d "\$APP_DIR/.git" ]; then
  git -C "\$APP_DIR" -c http.lowSpeedLimit=1000 -c http.lowSpeedTime=3 pull --ff-only origin main >/dev/null 2>&1 || true
fi

# Start Ollama if not already running
if [ -n "\$OLLAMA_BIN" ] && ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  nohup "\$OLLAMA_BIN" serve >/dev/null 2>&1 &
  sleep 2
fi

export APP_DATA_DIR="\$BASE_DIR"
export VERIFIED_PYTHON_BIN="\$VENV_PY"
export PORT="\${PORT:-3000}"

# Open browser shortly after server starts
(sleep 1.5 && open "http://localhost:\$PORT") &

echo "Find That Word is running at http://localhost:\$PORT"
echo "Keep this window open while using the app (press Ctrl+C to stop)."
exec "\$NODE_BIN" "\$APP_DIR/server.js"
EOF
chmod +x "$BASE_DIR/start.sh"

# Double-clickable Desktop launcher
cp "$BASE_DIR/start.sh" "$HOME/Desktop/Find That Word.command"
chmod +x "$HOME/Desktop/Find That Word.command"

echo ""
echo "=== Done! ==="
echo "Double-click 'Find That Word.command' on your Desktop to open it anytime,"
echo "or run: $BASE_DIR/start.sh"
echo ""
