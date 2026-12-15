#!/bin/bash
# 깃허브에서 최신 코드를 받아 이 폴더를 업데이트합니다. (.env 와 data 는 그대로 둡니다)
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
DIR="$(pwd)"; TMP="$(mktemp -d)"
curl -fsSL https://codeload.github.com/hsj2655/slack-tag-app/tar.gz/main -o "$TMP/src.tgz" || { echo "다운로드 실패"; exit 1; }
tar -xzf "$TMP/src.tgz" -C "$TMP" || exit 1
SRC="$TMP/slack-tag-app-main"
# 서버 파일 (.env, data, node_modules 제외)
(cd "$SRC/server" && tar --exclude .env --exclude data --exclude node_modules -cf - .) | tar -xf - -C "$DIR"
# 웹 앱 화면 파일
mkdir -p "$DIR/web"
cp "$SRC/index.html" "$SRC/sw.js" "$SRC/manifest.webmanifest" "$SRC/icon-192.png" "$SRC/icon-512.png" "$DIR/web/"
rm -rf "$TMP"
chmod +x "$DIR"/*.command
npm install --omit=dev --no-audit --no-fund >/dev/null || { echo "npm install 실패"; exit 1; }
node --check index.js || exit 1
if launchctl print "gui/$(id -u)/com.slacktag.server" >/dev/null 2>&1; then
  launchctl kickstart -k "gui/$(id -u)/com.slacktag.server" && echo "서버를 다시 시작했습니다."
fi
echo "업데이트 완료"
