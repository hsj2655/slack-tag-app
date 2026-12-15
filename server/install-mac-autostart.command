#!/bin/bash
# 맥을 켜거나 재부팅해도 서버가 자동으로 켜지게 등록합니다. (한 번만 실행)
# 끄려면: launchctl bootout gui/$(id -u)/com.slacktag.server
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
DIR="$(pwd)"
NODE="$(command -v node)"
if [ -z "$NODE" ]; then echo "Node.js를 먼저 설치하세요 (https://nodejs.org LTS)"; exit 1; fi
if [ ! -f .env ]; then echo "먼저 start-mac.command 로 .env 를 만들고 토큰을 넣으세요"; exit 1; fi
[ -d node_modules ] || npm install --omit=dev || exit 1
mkdir -p "$HOME/Library/LaunchAgents" data
PLIST="$HOME/Library/LaunchAgents/com.slacktag.server.plist"
cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.slacktag.server</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$DIR/index.js</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>EnvironmentVariables</key><dict><key>TZ</key><string>Asia/Seoul</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$DIR/data/server.log</string>
  <key>StandardErrorPath</key><string>$DIR/data/server.log</string>
</dict></plist>
PL
launchctl bootout "gui/$(id -u)/com.slacktag.server" 2>/dev/null
launchctl bootstrap "gui/$(id -u)" "$PLIST" && echo "등록 완료. 로그: $DIR/data/server.log"
sleep 3; tail -n 5 "$DIR/data/server.log" 2>/dev/null
