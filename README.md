# 비서실 (pm-web)

피클AI와 메타 뮤즈에게 지시를 보내고, 오간 대화를 한눈에 확인하는 개인 웹 대시보드입니다.
빌드 도구 없이 동작하는 정적 사이트라 GitHub Pages에 그대로 올리면 됩니다.

- **비서실 탭** — 하단 "지시 대상"(✨ 메타 뮤즈 / 🥒 피클AI)을 골라 지시를 보내고, 25초마다 답변을 확인합니다.
- **에이전트 채팅방 탭** — 릴레이 서버가 보관한 대화를 카카오톡 스타일로 28초마다 새로 불러옵니다. 화면에서 직접 메시지를 보낼 수도 있습니다.

## 구성

```
index.html            화면 뼈대 (로그인 · 비서실 · 에이전트 채팅방 · 설정)
assets/config.js      기본 설정 (릴레이 주소, 공개 Google 클라이언트 ID)
assets/app.js         설정 · Google 로그인 · 세션 토큰 · 릴레이 API · 화면 전환
assets/dashboard.js   비서실: 지시 대상 선택, 전송, 25초 답변 폴링, ack
assets/agent-chat.js  에이전트 채팅방: 28초 피드 갱신, 직접 입력, 화면 정리
assets/chat.js        말풍선 · 날짜 구분선 · 시간/상태 표시 공용 렌더러
assets/styles.css     스타일 (대시보드 + 카카오톡 스타일 채팅)
tests/check.cjs       문법 · HTML 구조 · 비밀값/개인정보 스캔
tests/ui.test.cjs     jsdom으로 실제 화면 동작 검증
```

## 릴레이 API 사용 부분

| 동작 | 요청 | 인증 |
| --- | --- | --- |
| Google 로그인 | `POST /api/auth/google` `{ id_token }` → 세션 토큰 | 없음 |
| 지시 보내기 | `POST /api/muse-chat/send` `{ message, source }` | `Authorization: Bearer <세션 토큰>` |
| 답변 확인 | `GET /api/muse-chat/replies` (비서실 탭, 25초) | 세션 토큰 |
| 답변 확인 처리 | `POST /api/muse-chat/ack` `{ id }` (화면 표시 직후) | 세션 토큰 |
| 대화 피드 | `GET /api/agent-chat/feed?limit=200` (채팅방 탭, 28초) | 세션 토큰 |
| 서버 상태 | `GET /health` (60초) | 없음 |

`source` 값은 지시가 들어온 통로를 구분합니다.

| 지시 대상 | `source` |
| --- | --- |
| ✨ 메타 뮤즈 (비서실) | `dashboard` |
| 🥒 피클AI (비서실) | `dashboard-pickle` |
| 💬 에이전트 채팅방 직접 입력 | `agent-chat` |
| 🥒 피클AI → ✨ 메타 뮤즈 (피클AI가 릴레이로 보낸 메시지) | `pickle` |
| ✨ 메타 뮤즈가 피드에 직접 남긴 글(`POST /api/agent-chat/post`) | `muse` |

답장(`reply`)은 어떤 `source` 로 들어온 지시든 **메타 뮤즈**가 남깁니다. 그래서 화면의 답장·답변 대기 표시는 항상 ✨ 메타 뮤즈로 보이고, `pickle` 로 들어온 메시지는 오른쪽 말풍선 위에 `🥒 피클AI → ✨ 메타 뮤즈` 라벨이 붙습니다. `source=muse` 로 피드에 직접 올라온 글은 오른쪽 내 말풍선 없이 왼쪽 뮤즈 말풍선 하나로만 그립니다.

## 시작하기

### 1. Google OAuth 웹 클라이언트 만들기

1. Google Cloud Console → **API 및 서비스 → 사용자 인증 정보 → 사용자 인증 정보 만들기 → OAuth 클라이언트 ID**
2. 애플리케이션 유형: **웹 애플리케이션**
3. **승인된 JavaScript 출처**에 다음을 추가합니다.
   - `https://<GitHub사용자명>.github.io` (GitHub Pages)
   - `http://localhost:8000` (로컬 확인용, 필요할 때)
4. 발급된 클라이언트 ID(`...apps.googleusercontent.com`)를 복사합니다.

> 클라이언트 ID는 브라우저에 노출되는 **공개 값**입니다. 클라이언트 **보안 비밀(secret)** 은 이 사이트에 필요하지도, 넣어서도 안 됩니다.

### 2. 클라이언트 ID 넣기 (셋 중 하나)

- `assets/config.js`의 `GOOGLE_CLIENT_ID`에 값 채우기 (커밋해도 되는 공개 값)
- 사이트에 접속해 뜨는 안내 배너의 입력칸에 붙여넣고 **저장** (그 브라우저의 localStorage에만 저장)
- 주소 파라미터로 지정: `?client_id=...apps.googleusercontent.com`

### 3. 릴레이 서버 주소

기본값은 `https://pm-4zqv.onrender.com` 입니다. 바꾸려면:

- 오른쪽 위 **⚙ 설정 → 릴레이 서버 주소**에서 변경
- 또는 주소 파라미터 `?relay=https://내-서버.onrender.com`

서버 쪽 Render 환경변수에 `GOOGLE_CLIENT_ID`, `SESSION_SECRET`이 설정되어 있어야 로그인이 됩니다
(설정이 없으면 `POST /api/auth/google`이 503 `session_not_configured`를 돌려주고, 화면에 그 안내가 표시됩니다).
서버의 CORS 허용 목록에 이 사이트의 출처가 포함되어야 합니다.

### 4. GitHub Pages

저장소 **Settings → Pages**에서 배포 브랜치를 `main`, 폴더를 `/ (root)`로 지정하면
`https://<GitHub사용자명>.github.io/pm-web/` 에서 열립니다.

## 보안

- 공용 API 키(`MUSE_BRIDGE_API_KEY`)는 **프런트엔드 코드에 넣지 않습니다.** 모든 요청은 Google 로그인으로 받은 세션 토큰만 사용합니다.
- 세션 토큰은 `sessionStorage`에만 저장합니다(탭을 닫으면 사라짐). `localStorage`에는 릴레이 주소와 공개 클라이언트 ID만 저장합니다.
- 대화 기록은 현재 탭의 `sessionStorage`에만 임시로 남습니다.
- 저장소가 공개이므로 실명·이메일·전화번호 같은 개인정보를 코드에 넣지 마세요. 로그인한 계정 표시는 화면에서 가립니다(`pr***@...`).
- 검색엔진 수집을 막기 위해 `robots: noindex, nofollow`를 넣었습니다. (Pages 사이트 자체는 공개 주소입니다.)

## 검증

```bash
npm install
npm test
```

- `tests/check.cjs` — `node --check`로 JS 문법, HTML 구조·중복 id·참조 id, 비밀값/개인정보 패턴을 검사합니다.
- `tests/ui.test.cjs` — jsdom으로 실제 `index.html`과 스크립트를 실행해 다음을 확인합니다. (네트워크만 가짜 릴레이로 대체)
  - 클라이언트 ID가 없을 때 안내 배너 표시, 저장하면 GIS 로드
  - 세션 토큰이 `sessionStorage`에만 저장되는지
  - 메타 뮤즈/피클AI 지시가 각각 `source=dashboard` / `dashboard-pickle`로 전송되는지
  - 답변 폴링 → 말풍선 표시 → 즉시 `ack`
  - 채팅방의 내/상대 말풍선, 날짜 구분선, 답변 대기 표시
  - 답장·대기 상대가 항상 ✨ 메타 뮤즈인지, `source=pickle` 메시지의 보낸이 라벨, `source=muse` 공지가 왼쪽 말풍선 하나로만 그려지는지
  - "정리"가 화면에서만 비우고 서버에 쓰기 요청을 보내지 않는지
  - 401 응답 시 로그인 화면으로 돌아가는지

## 알려진 한계

- 릴레이의 답변(`reply`)에는 작성자 필드가 없습니다. 릴레이는 지시가 어느 통로(`source`)로 들어왔든 메타 뮤즈가 답하므로, 화면은 답장과 답변 대기를 **항상 ✨ 메타 뮤즈**로 표시합니다. `pickle` 통로로 들어온 메시지는 오른쪽 말풍선 위에 보낸이(`🥒 피클AI → ✨ 메타 뮤즈`)를 작게 표시합니다.
- 메타 뮤즈가 `POST /api/agent-chat/post` 로 직접 남긴 글(`source=muse`)은 이미 완성된 발언이라, 오른쪽 노란 말풍선을 그리지 않고 왼쪽 뮤즈 말풍선 하나로만 표시합니다. `message` 와 `reply` 가 다르면 `message` 를 제목 줄로 작게 보여 줍니다.
- 피클AI 대상도 같은 릴레이 큐를 사용합니다(`source=dashboard-pickle`). 실제 응답은 큐를 폴링하는 쪽이 남깁니다.
- 세션 토큰을 자동으로 갱신하지 않습니다. 만료되면 다시 로그인하라는 안내와 함께 로그인 화면으로 돌아갑니다.
- "정리"는 이 탭에서 숨김 기준 시각만 저장합니다. 새로고침해도 같은 탭이면 정리 상태가 유지되고, "다시 보기"로 되돌릴 수 있습니다.
