#!/usr/bin/env bash
# 视频工具箱 TypeScript 版 —— 跨平台（macOS / Linux）轻量化零环境在线安装脚本
# 全栈自研，无第三方打包器；仅部署程序本身，不附带本地模型。
set -euo pipefail

REPO_URL="${VT_REPO_URL:-https://github.com/09Th90/VideoToolbox}"
GIT_REF="${VT_GIT_REF:-v4.30.5}"
NODE_VERSION="${VT_NODE_VERSION:-v24.22.3}"
INSTALL_DIR="${VT_INSTALL_DIR:-$HOME/Applications/VideoToolbox}"
SKIP_BUILD="${VT_SKIP_BUILD:-0}"
SKIP_RUNTIME="${VT_SKIP_RUNTIME:-0}"
RUNTIME_URL="${VT_RUNTIME_URL:-}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    --ref) GIT_REF="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --skip-build) SKIP_BUILD="1"; shift ;;
    --skip-runtime) SKIP_RUNTIME="1"; shift ;;
    --runtime-url) RUNTIME_URL="$2"; shift 2 ;;
    -h|--help)
      echo "用法: $0 [--dir 安装目录] [--ref GitHub标签/分支] [--repo 仓库地址] [--skip-build] [--skip-runtime] [--runtime-url 运行时归档地址]"
      exit 0 ;;
    *) echo "[错误] 未知参数: $1" >&2; exit 1 ;;
  esac
done

OS_RAW="$(uname -s)"
ARCH_RAW="$(uname -m)"
case "$OS_RAW" in
  Darwin) OS="darwin" ;;
  Linux) OS="linux" ;;
  *) echo "[错误] 不支持的操作系统: $OS_RAW（Windows 请使用 .exe 安装包）" >&2; exit 1 ;;
esac
case "$ARCH_RAW" in
  x86_64|amd64) ARCH="x64" ;;
  arm64|aarch64) ARCH="arm64" ;;
  *) echo "[错误] 不支持的 CPU 架构: $ARCH_RAW" >&2; exit 1 ;;
esac

echo "== 视频工具箱 轻量化在线部署 ($OS/$ARCH) =="
echo "源仓库: $REPO_URL @ $GIT_REF"
echo "安装目录: $INSTALL_DIR"
echo "策略: 仅程序本身，不附带本地模型；零环境自动引导"

download_file() {
  local url="$1" out="$2"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" -o "$out"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO "$out" "$url"
  else
    echo "[错误] 缺少 curl 或 wget，无法从网络拉取文件" >&2
    return 1
  fi
}

mkdir -p "$INSTALL_DIR"
TMP_STAGE="$(mktemp -d)"
trap 'rm -rf "$TMP_STAGE"' EXIT

# 1. 拉取 GitHub 源码（有 git 优先 shallow clone，无 git 自动回退 tarball）
NORM_REPO="${REPO_URL%.git}"
if command -v git >/dev/null 2>&1; then
  echo "[1/3] 检测到 git，使用 shallow clone 拉取源码..."
  if ! git clone --depth 1 --branch "$GIT_REF" "${NORM_REPO}.git" "$TMP_STAGE/repo"; then
    echo "[提示] git clone 失败，回退到 GitHub tar.gz 归档..."
    rm -rf "$TMP_STAGE/repo"
    mkdir -p "$TMP_STAGE/repo"
    ARCHIVE_URL="${NORM_REPO}/archive/refs/tags/${GIT_REF}.tar.gz"
    download_file "$ARCHIVE_URL" "$TMP_STAGE/repo.tar.gz" || download_file "${NORM_REPO}/archive/refs/heads/${GIT_REF}.tar.gz" "$TMP_STAGE/repo.tar.gz"
    tar -xzf "$TMP_STAGE/repo.tar.gz" -C "$TMP_STAGE/repo" --strip-components=1
  fi
else
  echo "[1/3] 未检测到 git（零环境模式），通过 HTTPS 下载源码归档..."
  mkdir -p "$TMP_STAGE/repo"
  ARCHIVE_URL="${NORM_REPO}/archive/refs/tags/${GIT_REF}.tar.gz"
  download_file "$ARCHIVE_URL" "$TMP_STAGE/repo.tar.gz" || download_file "${NORM_REPO}/archive/refs/heads/${GIT_REF}.tar.gz" "$TMP_STAGE/repo.tar.gz"
  tar -xzf "$TMP_STAGE/repo.tar.gz" -C "$TMP_STAGE/repo" --strip-components=1
fi

# 排除本地模型与缓存，保留已有 userData
rm -rf "$TMP_STAGE/repo/engine/tools/asr_model" "$TMP_STAGE/repo/engine/tools/live_model" \
       "$TMP_STAGE/repo/tools/asr_model" "$TMP_STAGE/repo/tools/live_model" || true
if command -v rsync >/dev/null 2>&1; then
  rsync -a --exclude='userData/' --exclude='asr_model/' --exclude='live_model/' "$TMP_STAGE/repo/" "$INSTALL_DIR/"
else
  cp -R "$TMP_STAGE/repo/." "$INSTALL_DIR/"
fi

# 1.5 校准内核运行时：内核源码 vendor/hermes-agent 已随源码内置；.runtime（独立 Python + hermes-venv）体积大不入 git，
# 从发布归档下载并校验 SHA-256 后解压到 <安装目录>/.runtime。暂无对应平台归档时仅校准页不可用，不阻塞应用本体。
if [[ "$SKIP_RUNTIME" == "1" ]]; then
  echo "[1.5/3] 已按选项跳过校准内核运行时（.runtime）；字幕校准页暂不可用。"
else
  RUNTIME_ARCHIVE="hermes-runtime-${OS}-${ARCH}.zip"
  RUNTIME_BASE="${NORM_REPO}/releases/download/${GIT_REF}"
  if [[ -z "$RUNTIME_URL" ]]; then
    RUNTIME_URL="${RUNTIME_BASE}/${RUNTIME_ARCHIVE}"
  fi
  if download_file "$RUNTIME_URL" "$TMP_STAGE/$RUNTIME_ARCHIVE"; then
    EXPECTED_SHA=""
    if [[ -n "${VT_RUNTIME_SHA256:-}" ]]; then
      EXPECTED_SHA="$(printf '%s' "$VT_RUNTIME_SHA256" | tr 'A-F' 'a-f')"
    elif download_file "${RUNTIME_BASE}/SHA256SUMS.txt" "$TMP_STAGE/SHA256SUMS.txt" 2>/dev/null; then
      EXPECTED_SHA="$(awk -v f="$RUNTIME_ARCHIVE" '{ n=$2; sub(/^\*/, "", n); if (n == f) { print tolower($1); exit } }' "$TMP_STAGE/SHA256SUMS.txt")"
    fi
    ACTUAL_SHA=""
    if command -v sha256sum >/dev/null 2>&1; then
      ACTUAL_SHA="$(sha256sum "$TMP_STAGE/$RUNTIME_ARCHIVE" | awk '{print tolower($1)}')"
    elif command -v shasum >/dev/null 2>&1; then
      ACTUAL_SHA="$(shasum -a 256 "$TMP_STAGE/$RUNTIME_ARCHIVE" | awk '{print tolower($1)}')"
    fi
    if [[ -z "$EXPECTED_SHA" || -z "$ACTUAL_SHA" ]]; then
      echo "[警告] 校准内核运行时未下载成功，校准页暂不可用（缺少 SHA-256 校验值，无法校验 $RUNTIME_ARCHIVE）。" >&2
    elif [[ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]]; then
      echo "[警告] 校准内核运行时未下载成功，校准页暂不可用（$RUNTIME_ARCHIVE SHA-256 校验失败）。" >&2
    else
      mkdir -p "$INSTALL_DIR/.runtime"
      if unzip -q -o "$TMP_STAGE/$RUNTIME_ARCHIVE" -d "$INSTALL_DIR/.runtime"; then
        # venv 的 pyvenv.cfg home 在归档里是占位值，解压后改写为本机 <安装目录>/.runtime/python/<基线目录>
        RUNTIME_CFG="$INSTALL_DIR/.runtime/hermes-venv/pyvenv.cfg"
        BASE_PY="$(find "$INSTALL_DIR/.runtime/python" -maxdepth 2 -type f \( -name 'python.exe' -o -name 'python3' \) 2>/dev/null | head -n 1 || true)"
        if [[ -f "$RUNTIME_CFG" && -n "$BASE_PY" ]]; then
          BASE_PY_DIR="$(dirname "$BASE_PY")"
          awk -v h="$BASE_PY_DIR" 'BEGIN{done=0} /^home[[:space:]]*=/{ print "home = " h; done=1; next } { print } END{ if(!done) print "home = " h }' "$RUNTIME_CFG" > "$RUNTIME_CFG.tmp" && mv "$RUNTIME_CFG.tmp" "$RUNTIME_CFG"
        fi
        echo "[1.5/3] 校准内核运行时已就绪：$INSTALL_DIR/.runtime"
      else
        echo "[警告] 校准内核运行时未下载成功，校准页暂不可用（解压 $RUNTIME_ARCHIVE 失败）。" >&2
      fi
    fi
  else
    echo "[警告] 校准内核运行时未下载成功，校准页暂不可用（未找到发布归档 $RUNTIME_URL）。" >&2
  fi
fi

# 2. 零环境引导 Node.js（无系统 Node.js 时自动下载官方便携版到 .tools/node-portable）
PORTABLE_NODE_DIR="$INSTALL_DIR/.tools/node-portable"
if [[ "$SKIP_BUILD" != "1" ]]; then
  if [[ -x "$PORTABLE_NODE_DIR/bin/node" ]]; then
    export PATH="$PORTABLE_NODE_DIR/bin:$PATH"
  fi
  if ! command -v node >/dev/null 2>&1; then
    echo "[2/3] 未检测到 Node.js（零环境模式），自动下载便携版 Node.js $NODE_VERSION ($OS-$ARCH)..."
    NODE_ARCHIVE="node-${NODE_VERSION}-${OS}-${ARCH}.tar.gz"
    NODE_URL="https://nodejs.org/dist/${NODE_VERSION}/${NODE_ARCHIVE}"
    mkdir -p "$PORTABLE_NODE_DIR"
    download_file "$NODE_URL" "$TMP_STAGE/$NODE_ARCHIVE"
    tar -xzf "$TMP_STAGE/$NODE_ARCHIVE" -C "$PORTABLE_NODE_DIR" --strip-components=1
    export PATH="$PORTABLE_NODE_DIR/bin:$PATH"
  else
    echo "[2/3] 使用现有 Node.js: $(node -v)"
  fi

  cd "$INSTALL_DIR"
  echo "正在安装 npm 依赖（不含本地模型）..."
  npm install --no-audit --no-fund
  echo "正在构建桌面客户端..."
  npm run build
else
  echo "[2/3] 已按选项跳过依赖安装与构建。"
fi

# 3. 生成启动脚本（macOS 双击 .command / Linux .desktop）
LAUNCHER="$INSTALL_DIR/start-video-toolbox.sh"
cat > "$LAUNCHER" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -x ".tools/node-portable/bin/node" ]]; then
  export PATH="$PWD/.tools/node-portable/bin:$PATH"
fi
if [[ ! -d "node_modules/electron-vite" ]]; then
  npm install --no-audit --no-fund
fi
if [[ ! -f "apps/desktop/out/main/index.js" ]]; then
  npm run build
fi
exec npm run start
EOF
chmod +x "$LAUNCHER"

if [[ "$OS" == "darwin" ]]; then
  cp "$LAUNCHER" "$INSTALL_DIR/启动视频工具箱.command"
  chmod +x "$INSTALL_DIR/启动视频工具箱.command"
elif [[ "$OS" == "linux" ]]; then
  DESKTOP_DIR="$HOME/.local/share/applications"
  mkdir -p "$DESKTOP_DIR"
  cat > "$DESKTOP_DIR/video-toolbox.desktop" <<EOF
[Desktop Entry]
Name=视频工具箱
Comment=字幕 · 媒体 · 编辑 · 直播工作台
Exec="$LAUNCHER"
Path=$INSTALL_DIR
Terminal=false
Type=Application
Categories=AudioVideo;Utility;
EOF
fi

echo "[3/3] 部署完成！"
echo "启动方式: $LAUNCHER"
