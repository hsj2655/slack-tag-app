# 슬랙 태그 관리 버튼 서버

나를 태그한 새 메시지를 1분 안에 슬랙 **태그 관리** 앱 대화창으로 보내고,
카드의 버튼(✅ 컨펌 · 👀 읽음 · 패스 · 📌 할 일)을 누르면 내 계정으로 처리합니다.
처리 상태는 웹 앱과 자동으로 맞춰집니다.

슬랙 **태그 관리** 앱의 **홈 탭**에는 이런 것이 보입니다. 휴대폰 슬랙 앱에서도 똑같이 보여서, 휴대폰은 슬랙 하나만 쓰면 됩니다.
- 📁 프로젝트별 AI 현황 보고와 처리 안 한 메시지 (⋯ 메뉴: Claude 요청, 이름 바꾸기, 삭제)
- 🔔 요청 · 📌 할 일 · 👥 그룹 태그 · 📎 cc 목록 (각 줄 ⋯ 메뉴: 컨펌, 읽음, 패스, 할 일, 프로젝트 지정, Claude 요청)
- 위쪽 버튼: 새로고침, + 프로젝트, Claude에게 요청

- 소켓 모드: 서버가 슬랙으로 먼저 연결하므로 공유기 포트 열기·도메인이 필요 없습니다.
- 외부로 나가는 연결은 slack.com 뿐입니다. 토큰은 이 컴퓨터(또는 NAS)의 `.env` 파일에만 저장됩니다.
- 메시지 내용은 저장하지 않습니다. `data/state.json`에는 메시지 번호와 카드 위치만 남습니다.
- 처음 실행한 시점 이후에 온 태그부터 카드로 보냅니다.

## 1. 슬랙 앱 준비 (한 번)

1. [앱 설정](https://api.slack.com/apps) → 이 앱 → **Socket Mode** → Enable Socket Mode 켜기
   → 토큰 이름에 `socket` 입력 → Generate → 나온 `xapp-…` 값을 복사 (`SLACK_APP_TOKEN`)
2. **App Home** → **Home Tab** 켜기
3. **Event Subscriptions** → 켜기 → Subscribe to bot events에 `app_home_opened` 추가 → 저장
4. **Interactivity & Shortcuts** → 켜기 (소켓 모드라 주소는 비워도 됩니다)
5. **OAuth & Permissions** → Bot Token Scopes에 `chat:write`, `im:write`, `im:history` 가 있는지 확인
6. 위쪽 노란 띠의 **reinstall your app** → 허용
7. 같은 화면에서 **Bot User OAuth Token**(`xoxb-…`)과 **User OAuth Token**(`xoxp-…`) 복사

## 2. 맥미니에서 운영 (추천: 메인 서버)

1. https://nodejs.org 에서 **LTS** 버전 설치
2. 이 `server` 폴더를 맥미니의 원하는 곳(예: `~/slack-tag-server`)에 복사
3. `start-mac.command` 더블클릭 → 처음에는 `.env`가 텍스트 편집기로 열립니다. 토큰 3개와 `CONFIRM_EMOJI`를 넣고 저장
   (막히면: 파일 우클릭 → 열기. 또는 터미널에서 `bash start-mac.command`)
4. 다시 `start-mac.command` 실행 → "슬랙에 연결했습니다"가 나오면 성공 → 창을 닫아 끄기
5. `install-mac-autostart.command` 실행 → 맥을 재부팅해도 자동으로 켜지고, 꺼지면 다시 켜집니다. 로그는 `data/server.log`
6. 시스템 설정 → **에너지**: "디스플레이가 꺼져 있을 때 자동으로 잠자기 방지", "정전 후 자동으로 시동" 켜기
7. 시스템 설정 → 사용자 및 그룹 → **자동 로그인** 켜기 (재부팅 후 로그인해야 서버가 켜짐. 파일 볼트를 쓰면 자동 로그인이 안 되니 그때는 재부팅 후 한 번 로그인)
8. 자동 실행 끄기: 터미널에서 `launchctl bootout gui/$(id -u)/com.slacktag.server`

## 3. Windows 데스크탑에서 실행 (테스트용)

1. https://nodejs.org 에서 **LTS** 버전 설치
2. 이 `server` 폴더를 원하는 곳에 두고 `start-windows.bat` 더블클릭
3. 처음에는 메모장으로 `.env`가 열립니다. 토큰 3개와 `CONFIRM_EMOJI`(예: 성진확인)를 넣고 저장
4. `start-windows.bat`를 다시 더블클릭 → "슬랙에 연결했습니다"가 나오면 성공
5. 창을 닫으면 서버가 멈춥니다. 컴퓨터를 끄면 카드도 오지 않습니다.

## 4. UGREEN NAS (DXP4800 Plus)로 옮기기

1. NAS의 App Center에서 **Docker** 설치
2. 파일 관리자에서 `docker/slack-tag-bot` 폴더를 만들고, 이 `server` 폴더의 파일을 모두 복사
   (데스크탑에서 쓰던 `.env`도 함께 복사. `node_modules`, `data`는 빼도 됩니다)
3. Docker 앱 → **프로젝트(Project)** → 만들기 → 경로로 위 폴더 선택 → `docker-compose.yml`이 자동으로 잡히면 **배포**
4. 컨테이너 로그에 "슬랙에 연결했습니다"가 보이면 완료. NAS가 켜져 있는 동안 계속 동작하고, 재부팅해도 자동으로 다시 켜집니다.
5. **데스크탑 서버는 꼭 끄세요.** 두 곳에서 동시에 돌리면 카드가 두 번 옵니다.

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| `[설정 오류]` | `.env`에 토큰 3개와 이모지 이름이 모두 들어갔는지 |
| `invalid_auth` | 토큰을 잘못 복사했거나 앱을 다시 설치한 뒤 바뀐 토큰인지 |
| `missing_scope` | 슬랙 앱 권한 추가 후 재설치를 했는지 |
| 홈 탭이 비어 있음 | App Home에서 Home Tab을 켰는지, `app_home_opened` 이벤트를 추가했는지 |
| 카드가 안 옴 | 처음 실행 이후에 온 태그만 보냅니다. 다른 사람에게 나를 태그해 달라고 해서 확인 |
