#!/bin/zsh
set -eu

STUDIO_ROOT="/Users/xieyingjun/Documents/画室"
HERMES_NODE_BIN="/Users/xieyingjun/.hermes/node/bin"
if [ -x "$HERMES_NODE_BIN/node" ]; then
  NODE="$HERMES_NODE_BIN/node"
  export PATH="$HERMES_NODE_BIN:$PATH"
else
  NODE="$STUDIO_ROOT/runtime/node"
fi
NEXT="$STUDIO_ROOT/node_modules/next/dist/bin/next"
LOG_DIR="$STUDIO_ROOT/运行日志"
LAUNCHD_LABEL="com.cherryin.dialogue-studio"
LAUNCHD_TARGET="gui/$(id -u)/$LAUNCHD_LABEL"
STUDIO_URL="http://localhost:3100"

mkdir -p "$LOG_DIR"

is_studio_healthy() {
  [ -f "$STUDIO_ROOT/.next/BUILD_ID" ] || return 1
  local html asset_path asset_code
  html="$(/usr/bin/curl -fsS "$STUDIO_URL/" 2>/dev/null)" || return 1
  asset_path="$(printf '%s' "$html" | /usr/bin/grep -oE '/_next/static/[^"]+\.(css|js)' | /usr/bin/head -n 1 || true)"
  if [ -n "$asset_path" ]; then
    asset_code="$(/usr/bin/curl -s -o /dev/null -w '%{http_code}' "$STUDIO_URL$asset_path" 2>/dev/null || echo 000)"
    [ "$asset_code" = "200" ] || return 1
  fi
  return 0
}

rebuild_if_needed() {
  if [ ! -f "$STUDIO_ROOT/.next/BUILD_ID" ] || [ ! -d "$STUDIO_ROOT/.next/static" ]; then
    cd "$STUDIO_ROOT"
    "$NODE" "$STUDIO_ROOT/scripts/copy-ocr-assets.mjs" >>"$LOG_DIR/画室.log" 2>>"$LOG_DIR/画室错误.log"
    "$NODE" "$NEXT" build >>"$LOG_DIR/画室.log" 2>>"$LOG_DIR/画室错误.log"
  fi
}

start_or_restart_service() {
  if /bin/launchctl print "$LAUNCHD_TARGET" >/dev/null 2>&1; then
    /bin/launchctl kickstart -k "$LAUNCHD_TARGET" >>"$LOG_DIR/画室.log" 2>>"$LOG_DIR/画室错误.log"
  else
    cd "$STUDIO_ROOT"
    /usr/bin/nohup "$NODE" "$NEXT" start -p 3100 \
      >>"$LOG_DIR/画室.log" 2>>"$LOG_DIR/画室错误.log" </dev/null &
    echo $! > "$LOG_DIR/画室.pid"
  fi
}

if ! is_studio_healthy; then
  rebuild_if_needed
  start_or_restart_service
fi

for attempt in {1..60}; do
  if is_studio_healthy; then
    /usr/bin/open "$STUDIO_URL/"
    exit 0
  fi
  /bin/sleep 0.25
done

/usr/bin/osascript -e 'display alert "画室启动失败" message "请查看画室文件夹中的“运行日志”文件夹。" as critical'
exit 1
