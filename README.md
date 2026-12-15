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
settings:
  org_deploy_enabled: false
  socket_mode_enabled: false
  token_rotation_enabled: false
```

3. **OAuth & Permissions** → **Install to Workspace** → 허용 (관리자 승인이 필요하면 승인 후 다시 설치)
4. **User OAuth Token** (`xoxp-…`) 복사. 다른 사람과 공유하지 마세요.

권한이 쓰이는 곳: 멘션 검색(search:read), 리액션 달기·확인(reactions), 이름 표시(users:read),
PC·휴대폰 동기화 데이터를 내 '나에게 보내기' 대화방 메시지 1개에 저장(im:write, im:history, chat:write).

## 2. 기기마다 설정

앱 주소 열기 → 설정 → 토큰과 컨펌 이모지 이름(콜론 없이) 입력 → 저장하고 불러오기

- **PC (Chrome/Edge):** 주소창 오른쪽의 앱 설치 아이콘 클릭
- **아이폰 (Safari):** 공유 버튼 → 홈 화면에 추가
- **안드로이드 (Chrome):** 메뉴 ⋮ → 앱 설치 (또는 홈 화면에 추가)

## 3. 기능

| 탭 | 내용 |
|---|---|
| 요청 | 나를 직접 태그한 메시지 |
| 참조(cc) | 같은 줄에서 내 태그 앞에 cc, cc., CC., c.c, .cc, cc:, 참조 가 있는 메시지 |
| 할 일 | 📌 할 일 로 옮긴 메시지 |
| 프로젝트 | 직접 만든 프로젝트별로 묶은 메시지 |
| 처리 완료 | 컨펌·읽음·패스한 메시지 (처리 취소 가능) |

- ✅ 컨펌: 내 계정으로 설정한 이모지 리액션 / 👀 읽음: :eyes: 리액션
- 패스: 앱에서 삭제 (메시지 내용은 어디에도 남기지 않고, 다시 뜨지 않도록 메시지 번호만 기록). 5초 안에 되돌리기 가능
- 슬랙에서 이미 그 리액션을 단 메시지는 자동으로 처리 완료
- 처리 상태·할 일·프로젝트는 PC와 휴대폰이 자동으로 맞춰짐
- 새 요청 알림: 설정에서 켜면 앱이 열려 있는 동안(PC는 창이 뒤에 있어도) 알림을 띄움. 앱을 완전히 닫으면 알림이 오지 않으니, 그때는 슬랙 자체 알림을 쓰세요.

## 개인정보

- 저장하는 데이터 최소화: 처리 완료 항목은 메시지 내용을 기기에 저장하지 않고, 동기화 기록에는 메시지 내용 없이 번호·상태·프로젝트만 저장합니다. 내용은 볼 때마다 슬랙에서 불러옵니다.

이 저장소에는 토큰, 계정 정보, 메시지 내용이 들어 있지 않습니다. 토큰은 각 기기 브라우저에만 저장되고 slack.com 외에는 어디로도 보내지 않습니다.
