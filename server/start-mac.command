#!/bin/bash
# 슬랙 태그 관리 서버 - 맥에서 실행 (더블클릭)
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/node/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js가 없습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요."
  read -r -p "엔터를 누르면 닫힙니다"; exit 1
fi
if [ ! -f .env ]; then
  cp .env.example .env
  echo ".env 파일을 만들었습니다. 텍스트 편집기에서 토큰과 이모지 이름을 넣고 저장한 뒤 다시 실행하세요."
  open -e .env; exit 0
fi
[ -d node_modules ] || npm install --omit=dev || exit 1
node index.js
