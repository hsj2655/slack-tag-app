@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js 가 설치되어 있지 않습니다. https://nodejs.org 에서 LTS 버전을 설치한 뒤 다시 실행하세요.
  pause
  exit /b 1
)
if not exist ".env" (
  copy .env.example .env >nul
  echo .env 파일을 만들었습니다. 메모장으로 열어 토큰 3개와 이모지 이름을 넣고 저장한 뒤 다시 실행하세요.
  notepad .env
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo 처음 실행: 필요한 파일을 내려받는 중...
  call npm install --omit=dev
)
echo 슬랙 태그 관리 버튼 서버를 시작합니다. 이 창을 닫으면 서버가 멈춥니다.
node index.js
pause
