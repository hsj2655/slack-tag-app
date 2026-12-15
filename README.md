# 슬랙 태그 관리

슬랙에서 나를 태그한 메시지를 모아 보고, 버튼으로 컨펌·읽음·패스·할 일 처리를 하는 앱입니다.
PC와 휴대폰에서 같은 주소를 열고 "홈 화면에 추가" 또는 "앱 설치"를 누르면 앱처럼 쓸 수 있습니다.

## 1. 슬랙 토큰 받기 (처음 한 번)

1. https://api.slack.com/apps → **Create New App** → **From a manifest**
2. 워크스페이스 선택 → YAML에 아래 내용 붙여넣기 → Create

```yaml
display_information:
  name: 태그 관리
oauth_config:
  scopes:
    user:
      - search:read
      - reactions:read
      - reactions:write
      - users:read
      - im:write
      - im:history
      - chat:write
      - usergroups:read
    bot:
      - im:history
      - im:write
      - chat:write
features:
  bot_user:
    display_name: 태그 관리
    always_online: false
  app_home:
    home_tab_enabled: true
    messages_tab_enabled: true
    messages_tab_read_only_enabled: false
settings:
  event_subscriptions:
    bot_events:
      - app_home_opened
  interactivity:
    is_enabled: true
  org_deploy_enabled: false
  socket_mode_enabled: true
  token_rotation_enabled: false
```

3. **OAuth & Permissions** → **Install to Workspace** → 허용 (관리자 승인이 필요하면 승인 후 다시 설치)
4. **User OAuth Token** (`xoxp-…`) 복사. 다른 사람과 공유하지 마세요.

권한이 쓰이는 곳: 멘션 검색(search:read), 리액션 달기·확인(reactions), 이름 표시(users:read),
내가 속한 그룹 찾기(usergroups:read), PC·휴대폰 동기화 데이터를 내 '나에게 보내기' 대화방 메시지 1개에 저장(im:write, im:history, chat:write).

## 2. 기기마다 설정

앱 주소 열기 → 설정 → 토큰과 컨펌 이모지 이름(콜론 없이) 입력 → 저장하고 불러오기

- **PC (Chrome/Edge):** 주소창 오른쪽의 앱 설치 아이콘 클릭
- **아이폰 (Safari):** 공유 버튼 → 홈 화면에 추가
- **안드로이드 (Chrome):** 메뉴 ⋮ → 앱 설치 (또는 홈 화면에 추가)

## 3. 기능

| 탭 | 내용 |
|---|---|
| 프로젝트 (첫 화면) | 직접 만든 프로젝트별로 묶은 메시지 + AI 현황 보고 (진행상황·블로커·내가 할 일) |
| 요청 | 나를 직접 태그한 메시지 |
| 그룹 태그 | 내가 속한 @그룹으로만 태그된 메시지 (그룹은 자동으로 찾음) |
| 참조(cc) | 같은 줄에서 내 태그 앞에 cc, cc., CC., c.c, .cc, cc:, 참조 가 있는 메시지 |
| 할 일 | 📌 할 일 로 옮긴 메시지 |
| 처리 완료 | 컨펌·읽음·패스한 메시지 (처리 취소 가능) |

- ✅ 컨펌: 내 계정으로 설정한 이모지 리액션 / 👀 읽음: :eyes: 리액션
- 패스: 앱에서 삭제 (메시지 내용은 어디에도 남기지 않고, 다시 뜨지 않도록 메시지 번호만 기록). 5초 안에 되돌리기 가능
- 슬랙에서 이미 그 리액션을 단 메시지는 자동으로 처리 완료
- 처리 상태·할 일·프로젝트는 PC와 휴대폰이 자동으로 맞춰짐
- **AI 현황 보고**: 평일 오전·오후 예약 작업이 프로젝트에 묶인 슬랙 스레드를 읽고 '나에게 보내기' 대화방에 `📊 프로젝트 현황 보고`를 올리면, 앱 프로젝트 화면에 프로젝트별로 표시
- **Claude 요청함**: 카드의 🤖 Claude 버튼이나 요청함 탭에서 요청을 쓰면 슬랙 '태그 관리' 앱 대화창으로 보내짐. 슬랙에서 그 대화창에 직접 글로 써도 됨. 평일 9~19시 매시간 Claude가 처리해 스레드로 답함 (다른 사람에게는 보내지 않고 초안만)
- **+ 링크로 추가**: 슬랙 메시지 링크(⋮ → 링크 복사)를 붙여넣어 할 일·요청 목록·프로젝트에 직접 추가
- 처음 한 번 설정한 기간만큼 수집하고, 그 뒤로는 마지막으로 받은 메시지 이후의 새 메시지만 가져옴 (설정 > 전체 다시 불러오기로 처음부터 다시 수집 가능)
- 새 요청 알림: 설정에서 켜면 앱이 열려 있는 동안(PC는 창이 뒤에 있어도) 알림을 띄움. 앱을 완전히 닫으면 알림이 오지 않으니, 그때는 슬랙 자체 알림을 쓰세요.

## 개인정보

- 저장하는 데이터 최소화: 처리 완료 항목은 메시지 내용을 기기에 저장하지 않고, 동기화 기록에는 메시지 내용 없이 번호·상태·프로젝트만 저장합니다. 내용은 볼 때마다 슬랙에서 불러옵니다.

이 저장소에는 토큰, 계정 정보, 메시지 내용이 들어 있지 않습니다. 토큰은 각 기기 브라우저에만 저장되고 slack.com 외에는 어디로도 보내지 않습니다.
