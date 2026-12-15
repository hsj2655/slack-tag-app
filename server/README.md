# 슬랙 태그 관리 버튼 서버

나를 태그한 새 메시지를 1분 안에 슬랙 **태그 관리** 앱 대화창으로 보내고,
카드의 버튼(✅ 컨펌 · 👀 읽음 · 패스 · 📌 할 일)을 누르면 내 계정으로 처리합니다.
처리 상태는 웹 앱과 자동으로 맞춰집니다.

슬랙 **태그 관리** 앱의 **홈 탭**에는 이런 것이 보입니다. 휴대폰 슬랙 앱에서도 똑같이 보여서, 휴대폰은 슬랙 하나만 쓰면 됩니다.
- 📁 프로젝트별 AI 현황 보고와 처리 안 한 메시지 (⋯ 메뉴: Claude 요청, 이름 바꾸기, 삭제)
- 🔔 요청 · 📌 할 일 · 👥 그룹 태그 · 📎 cc 목록 (각 줄 ⋯ 메뉴: 컨펌, 읽음, 패스, 할 일, 프로젝트 지정, Claude 요청)
- 위쪽 버튼: 새로고침, + 프로젝트, Claude에게 요청

- 소켓 모드: 서버가 슬랙으로 먼저 연결하므로 공유기 포트 열기·도메인이 필요 없습니다.
- 외부로 나가는 연결은 slack.com 뿐입니다(클라우드플레어 로그인을 켜면 로그인 검증용 공개키를 cloudflareaccess.com 에서 받습니다). 토큰은 이 컴퓨터(또는 NAS)의 `.env` 파일에만 저장됩니다.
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

## 보안 (2단계 확인)

- **슬랙 계정 2단계 인증**: 슬랙 프로필 › 계정 › 2단계 인증을 켜세요. 휴대폰·PC 슬랙 앱 홈 탭의 관문입니다.
- **본인 잠금**: 서버는 토큰 주인(나)과 우리 워크스페이스에서 온 버튼·입력만 처리합니다. 다른 요청은 로그에 남기고 무시합니다.
- **OTP**: Claude 요청과 프로젝트 삭제는 휴대폰 OTP 앱의 6자리 코드를 한 번 더 묻습니다(맞으면 30분간 안 물음, 5번 틀리면 15분 잠금).
  등록: 맥미니 터미널에서 `cd ~/slack-tag-server && node index.js --otp-setup` → 나온 키를 Google OTP 앱의 "설정 키 입력"에 넣기 → 서버 재시작
- **웹 앱 = 맥미니 + Tailscale 사설망 (도메인 없이, 무료)**: 서버가 `http://localhost:8787`에 웹 앱을 띄우고 슬랙 호출을 대신 합니다. 토큰은 브라우저에 남지 않습니다.
  1. 맥미니·휴대폰·PC에 Tailscale 앱 설치 → 같은 구글 계정으로 로그인 (구글 계정 2단계 인증 켜기)
  2. 맥미니 터미널: `tailscale serve --bg 8787` (처음이면 HTTPS 사용을 켜라는 링크가 나옴 → 열어서 허용)
  3. `.env`에 `TAILSCALE_USERS=내 구글 이메일` 넣고 서버 재시작
  4. 휴대폰·PC 브라우저에서 `https://맥미니이름.xxxx.ts.net` 접속 → 홈 화면에 추가
- **(대안) 웹 앱 = 맥미니 + 클라우드플레어 로그인** (내 도메인 필요): 서버가 `http://localhost:8787`에 웹 앱을 띄우고 슬랙 호출을 대신 합니다. 슬랙 토큰은 브라우저에 남지 않습니다.
  1. Cloudflare 대시보드 › Zero Trust › Networks › Tunnels › Create a tunnel(Cloudflared) → 이름 `slack-tag` → macOS 설치 명령을 맥미니 터미널에서 실행
  2. 같은 터널의 Public Hostname: 예) `tag.내도메인` → Service `HTTP` `localhost:8787`
  3. Zero Trust › Access › Applications › Add (Self-hosted) → 도메인 `tag.내도메인` → Policy: Allow, Include **Emails** = 내 이메일 → 로그인 방법은 One-time PIN 또는 Google
  4. 만든 애플리케이션의 **Application Audience (AUD) Tag**를 복사 → `.env`에 `CF_ACCESS_TEAM`(팀 이름), `CF_ACCESS_AUD`, `ALLOWED_EMAILS` 넣고 서버 재시작
  5. PC 브라우저에서 `https://tag.내도메인` 접속 → 클라우드플레어 로그인 → 웹 앱. 예전 GitHub 주소의 웹 앱은 설정에서 토큰을 지우고 그만 쓰세요.
- **업데이트**: `update-mac.command` 더블클릭 → 깃허브 최신 코드로 바꾸고 서버를 다시 시작합니다(.env, data 유지).

## 문제 해결

| 증상 | 확인할 것 |
|---|---|
| `[설정 오류]` | `.env`에 토큰 3개와 이모지 이름이 모두 들어갔는지 |
| `invalid_auth` | 토큰을 잘못 복사했거나 앱을 다시 설치한 뒤 바뀐 토큰인지 |
| `missing_scope` | 슬랙 앱 권한 추가 후 재설치를 했는지 |
| 홈 탭이 비어 있음 | App Home에서 Home Tab을 켰는지, `app_home_opened` 이벤트를 추가했는지 |
| 카드가 안 옴 | 처음 실행 이후에 온 태그만 보냅니다. 다른 사람에게 나를 태그해 달라고 해서 확인 |

## 처리 기록 장기 보관

웹 앱의 처리 기록(동기화 데이터)은 슬랙 메시지 크기 한도 때문에 17일이 지나면 정리됩니다. 서버는 정리하기 전에 모든 처리 기록(컨펌·읽음·패스·이모지·할 일·처리 취소)을 `data/archive/slack-tags-YYYY-MM.jsonl` 에 한 줄씩 쌓고 지우지 않습니다. 보낸 사람, 채널, 메시지 시각, 링크, 프로젝트, 본문이 함께 남습니다. NAS로 옮기려면 `.env` 의 `ARCHIVE_DIR` 에 NAS 폴더 경로를 넣거나 이 폴더를 통째로 복사하면 됩니다.
