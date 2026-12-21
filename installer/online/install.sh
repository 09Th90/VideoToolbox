#!/usr/bin/env bash
# 视频工具箱 TypeScript 版 —— 跨平台（macOS / Linux）轻量化零环境在线安装脚本
# 全栈自研，无第三方打包器；仅部署程序本身，不附带本地模型。
set -euo pipefail

REPO_URL="${VT_REPO_URL:-https://github.com/09Th90/VideoToolbox}"
GIT_REF="${VT_GIT_REF:-v4.28.1}"
NODE_VERSION="${VT_NODE_VERSION:-v24.22.3}"
INSTALL_DIR="${VT_INSTALL_DIR:-$HOME/Applications/VideoToolbox}"
SKIP_BUILD="${VT_SKIP_BUILD:-0}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dir) INSTALL_DIR="$2"; shift 2 ;;
    --ref) GIT_REF="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --skip-build) SKIP_BUILD="1"; shift ;;
    -h|--help)
      echo "用法: $0 [--dir 安装目录] [--ref GitHub标签/分支] [--repo 仓库地址] [--skip-build]"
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
