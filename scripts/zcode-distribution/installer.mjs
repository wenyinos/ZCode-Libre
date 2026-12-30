const packageDirName = "zcode";

export function installScriptSource(baseUrl) {
  return `#!/usr/bin/env sh
set -eu

BASE_URL="\${ZCODE_DIST_BASE_URL:-${baseUrl}}"
INSTALL_DIR="\${ZCODE_DIST_HOME:-$HOME/.zcode/runtime}"
BIN_DIR="\${ZCODE_DIST_BIN_DIR:-$HOME/.local/bin}"
LOCAL_TARBALL=""

usage() {
  cat <<'USAGE'
用法：
  sh install.sh --tarball <安装包路径>   用已下载的安装包安装（离线，推荐）
  sh install.sh                        在线安装（从本仓库 Release 下载）
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --tarball)
      [ -n "\${2:-}" ] || { echo "--tarball 需要一个文件路径" >&2; exit 1; }
      LOCAL_TARBALL="$2"
      shift 2
      ;;
    --tarball=*)
      LOCAL_TARBALL="\${1#--tarball=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数：$1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

need_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "zcode install requires $1" >&2
    exit 1
  fi
}

need_cmd node
need_cmd tar

# 命令行版只发行 macOS arm64 与 Linux x64/arm64，包内原生件也只覆盖这三个平台；
# 在其他平台上装完同样起不来，早失败好过装完才发现。
case "$(uname -s)/$(uname -m)" in
  Darwin/arm64) ;;
  Linux/x86_64|Linux/aarch64|Linux/arm64) ;;
  *)
    echo "zcode 命令行版只支持 macOS arm64 与 Linux x64/arm64；当前是 $(uname -s)/$(uname -m)。" >&2
    echo "其他平台请使用桌面版：https://github.com/wenyinos/ZCode-Libre/releases" >&2
    exit 1
    ;;
esac

# 原生模块（node-pty 等）按构建时的 Node ABI 匹配，版本不一致时 TUI 可能起不来。
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" != "24" ]; then
  echo "警告：发行包按 Node 24 构建，当前 Node $NODE_MAJOR 可能无法启动 TUI（Web 模式通常不受影响）。" >&2
fi

# 解压与下载都在安装目录内完成：不落 /tmp，也不受 tmpfs 容量限制。
STAGING="$INSTALL_DIR/releases/.staging.$$"
cleanup() {
  rm -rf "$STAGING"
}
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
trap cleanup EXIT
mkdir -p "$STAGING" "$BIN_DIR"

validate_safe_segment() {
  case "$1" in
    ""|"."|".."|*/*) return 1 ;;
  esac
  printf '%s' "$1" | grep -Eq '^[A-Za-z0-9._+-]+$'
}

if [ -n "$LOCAL_TARBALL" ]; then
  # 离线安装：直接用本地安装包，全程不联网。
  [ -f "$LOCAL_TARBALL" ] || { echo "找不到安装包：$LOCAL_TARBALL" >&2; exit 1; }
  ARCHIVE="$LOCAL_TARBALL"
else
  # 在线安装：latest.json 给出版本、包名与 sha256；tarballUrl 存在时优先用完整地址
  # （GitHub Release 的资产是扁平地址，与自建 CDN 的 releases/<version>/ 布局不同）。
  need_cmd curl
  LATEST_JSON="$(curl -fsSL "\${BASE_URL%/}/latest.json")"
  TARBALL="$(printf '%s' "$LATEST_JSON" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write(String(JSON.parse(d).tarball||'')))")"
  TARBALL_URL="$(printf '%s' "$LATEST_JSON" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write(String(JSON.parse(d).tarballUrl||'')))")"
  EXPECTED_SHA256="$(printf '%s' "$LATEST_JSON" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write(String(JSON.parse(d).sha256||'').toLowerCase()))")"
  if ! validate_safe_segment "$TARBALL"; then
    echo "latest.json 中的 tarball 文件名不合法：$TARBALL" >&2
    exit 1
  fi
  if ! printf '%s' "$EXPECTED_SHA256" | grep -Eq '^[0-9a-f]{64}$'; then
    echo "latest.json 缺少有效的 sha256 校验值" >&2
    exit 1
  fi
  ARCHIVE="$STAGING/$TARBALL"
  if [ -n "$TARBALL_URL" ]; then
    curl -fsSL "$TARBALL_URL" -o "$ARCHIVE"
  else
    MANIFEST_VERSION="$(printf '%s' "$LATEST_JSON" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>process.stdout.write(String(JSON.parse(d).version||'')))")"
    if ! validate_safe_segment "$MANIFEST_VERSION"; then
      echo "latest.json 中的 version 不合法：$MANIFEST_VERSION" >&2
      exit 1
    fi
    curl -fsSL "\${BASE_URL%/}/releases/$MANIFEST_VERSION/$TARBALL" -o "$ARCHIVE"
  fi
  ACTUAL_SHA256="$(node -e "const fs=require('node:fs'),c=require('node:crypto');const h=c.createHash('sha256');h.update(fs.readFileSync(process.argv[1]));process.stdout.write(h.digest('hex'));" "$ARCHIVE")"
  if [ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]; then
    echo "安装包 SHA256 校验失败：期望 $EXPECTED_SHA256，实际 $ACTUAL_SHA256" >&2
    exit 1
  fi
fi

tar -xzf "$ARCHIVE" -C "$STAGING"
PACKAGE_DIR="$STAGING/${packageDirName}"
if [ ! -f "$PACKAGE_DIR/package.json" ]; then
  echo "安装包结构不正确：$ARCHIVE 里没有 ${packageDirName}/package.json" >&2
  exit 1
fi
# 版本以包内 package.json 为准：参数传入避免路径引号注入，并校验不含路径穿越字符。
VERSION="$(node -e "process.stdout.write(String(require(process.argv[1]).version||''))" "$PACKAGE_DIR/package.json")"
if ! validate_safe_segment "$VERSION"; then
  echo "安装包内 version 不合法：$VERSION" >&2
  exit 1
fi

mkdir -p "$INSTALL_DIR/releases"
TARGET="$INSTALL_DIR/releases/$VERSION"
rm -rf "$TARGET"
mv "$PACKAGE_DIR" "$TARGET"
ln -sfn "$TARGET" "$INSTALL_DIR/current"

ESCAPED_INSTALL_DIR="$(printf '%s' "$INSTALL_DIR" | sed "s/'/'\\\\''/g")"
{
  printf '#!/usr/bin/env sh\n'
  printf "exec node '%s/current/bin/zcode.mjs' \"\\\$@\"\n" "$ESCAPED_INSTALL_DIR"
} > "$BIN_DIR/zcode"
chmod +x "$BIN_DIR/zcode"

echo "ZCode-Libre $VERSION installed."
echo "Run: zcode (TUI) or zcode --web (Web)"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) echo "Note: $BIN_DIR is not in PATH." ;;
esac
`;
}
