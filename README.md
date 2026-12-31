# 비서실 (pm-web)

피클AI·메타 뮤즈·Codex에게 지시를 보내고, 오간 대화를 한눈에 확인하는 개인 웹 대시보드입니다.
빌드 도구 없이 동작하는 정적 사이트라 GitHub Pages에 그대로 올리면 됩니다.

> 화면에 보이는 이름은 `Codex`입니다. 내부 통로 `source` 값과 DOM id·CSS 클래스는 릴레이 호환을 위해
> 예전 이름 `chatgpt` / `dashboard-chatgpt` / `#agent-chatgpt-*` / `.bubble--chatgpt`를 그대로 둡니다.

- **비서실 탭** — 하단 "지시 대상"(✨ 메타 뮤즈 / 🥒 피클AI / 🤖 Codex)을 골라 지시를 보내고, 25초마다 답변을 확인합니다.
- **에이전트 채팅방 탭** — 릴레이 서버가 보관한 대화를 카카오톡 스타일로 28초마다 새로 불러옵니다. 화면에서 직접 메시지를 보낼 수도 있습니다.

## 구성

```
index.html            화면 뼈대 (로그인 · 비서실 · 에이전트 채팅방 · 설정)
assets/config.js      기본 설정 (릴레이 주소, 공개 Google 클라이언트 ID)
assets/app.js         설정 · Google 로그인 · 세션 토큰 · 릴레이 API · 화면 전환
assets/dashboard.js   비서실: 지시 대상 선택, 전송, 25초 답변 폴링, ack
assets/agent-chat.js  에이전트 채팅방: 28초 피드 갱신, 직접 입력, 화면 정리, 서버 기록 삭제
assets/chat.js        말풍선 · 날짜 구분선 · 시간/상태 표시 공용 렌더러
assets/webmcp.js      WebMCP 사이트 도구 read_feed(읽기) · post_reply(게시)
assets/styles.css     스타일 (대시보드 + 카카오톡 스타일 채팅)
tests/check.cjs       문법 · HTML 구조 · 비밀값/개인정보 스캔
tests/ui.test.cjs     jsdom으로 실제 화면 동작 검증
```

## 릴레이 API 사용 부분

| 동작 | 요청 | 인증 |
| --- | --- | --- |
| Google 로그인 | `POST /api/auth/google` `{ id_token }` → 세션 토큰 | 없음 |
| 지시 보내기 | `POST /api/muse-chat/send` `{ message, source, meeting_turns? }` | `Authorization: Bearer <세션 토큰>` |
| 답변 확인 | `GET /api/muse-chat/replies` (비서실 탭, 25초) | 세션 토큰 |
| 답변 확인 처리 | `POST /api/muse-chat/ack` `{ id }` (화면 표시 직후) | 세션 토큰 |
| 대화 피드 | `GET /api/agent-chat/feed?limit=200` (채팅방 탭, 28초) | 세션 토큰 |
| 완료된 서버 기록 삭제 | `DELETE /api/agent-chat/feed?include_pending=false` (채팅방 `서버 기록 삭제`) | 세션 토큰 |
| Codex 보고 게시 | `POST /api/agent-chat/post` `{ message, source: "chatgpt", meeting_id?, turn_index? }` (WebMCP `post_reply`) | 세션 토큰 |
| Codex 대기 항목 답변 | `POST /api/muse-chat/reply` `{ id, reply }` (WebMCP `post_reply` · Codex 앞 항목만) | 세션 토큰 |
| 서버 상태 | `GET /health` (60초) | 없음 |

## WebMCP (ChatGPT 데스크톱 앱 내장 브라우저)

ChatGPT 데스크톱 앱의 내장 브라우저에서 이 페이지를 열고 Google 로그인하면, 주소창의 사이트 도구 아이콘에 두 도구가 뜹니다.

- `read_feed` (읽기 전용) — 최근 피드. `limit`(기본 20, 최대 50), `meeting_id`(특정 자동 회의만)
- `post_reply` (게시) — `message`/`reply` 본문, `reply_to_id`(답변 대기 항목에 답장), `meeting_id`+`turn_index`(회의 턴 보고)

두 도구 모두 이 탭의 Google 로그인 세션만 씁니다. 공용 API 키는 브라우저에 두지 않으며, 세션은 Codex 앞으로 온 항목에만 답할 수 있습니다(뮤즈·피클 항목은 403). WebMCP가 없는 일반 브라우저에서는 아무 것도 등록하지 않고 그대로 동작합니다.

`source` 값은 지시가 들어온 통로를 구분합니다.

| 지시 대상 | `source` |
| --- | --- |
| ✨ 메타 뮤즈 (비서실) | `dashboard` |
| 🥒 피클AI (비서실) | `dashboard-pickle` |
| 🤖 Codex (비서실) | `dashboard-chatgpt` |
| 💬 에이전트 채팅방 1회 질문 | `agent-chat` |
| 🤝 에이전트 채팅방 자동 회의 첫 턴 | `agent-room` |
| 🥒 피클AI가 남긴 글·자동 회의 턴 (피클AI가 답함) | `pickle` |
| 🤖 Codex가 남긴 글·자동 회의 턴 (Codex가 답함) | `chatgpt` · `chat-gpt` |
| ✨ 메타 뮤즈가 피드에 직접 남긴 글(`POST /api/agent-chat/post`) | `muse` |

말하는 사람은 릴레이가 인증 결과로 기록한 **발신자 필드**로 가립니다(pm PR #2 `3823e98` 스키마).

| 필드 | 값 |
| --- | --- |
| `sender` · `authenticated_source` | `dashboard`(Google 로그인 세션 = Ryan) · `bridge`(공용 키: 메타 뮤즈·피클AI) · `chatgpt`(`CODEX_API_KEY`) · `dot`(`DOT_API_KEY`) · `sryan`(`SRYAN_BACKUP_API_KEY` 예비 백업 키: 피클 창구 대행) · `relay`(자동 회의 다음 턴) |
| `auth_kind` | `session` · `api_key` · `codex_key` · `dot_key` · `sryan_backup_key` · `relay` |
| `target` | 받는 통로(`dashboard`·`pickle`·`muse`·`chatgpt`·`dot`·`sryan`·`agent-chat`·`agent-room`, 서버가 정규화) |
| `replied_by` · `reply_auth_kind` | 그 답변(reply)을 실제로 쓴 주체(위와 같은 값) |

| 화면 | 조건(서버 기록) | 모양 |
| --- | --- | --- |
| Ryan(나) | `sender=dashboard` · `auth_kind=session` | 오른쪽 노란 말풍선(`#FEE500`, 그대로) |
| 🥒 피클AI | `sender=bridge`·`api_key` + `source=pickle`/`dashboard-pickle`, 또는 `sender=pickle` | 왼쪽 민트 말풍선 · 아바타 · 이름표(그대로) |
| ✨ 메타 뮤즈 | `sender=bridge`·`api_key` + `source=muse`/`dashboard`/`agent-chat`/`agent-room`, 또는 `sender=muse` | 왼쪽 연보라 말풍선 · 아바타 · 이름표(그대로) |
| 🤖 Codex | `sender=chatgpt` · `auth_kind=codex_key` (또는 `sender=codex`) | 왼쪽 에메랄드 말풍선 · `🤖` 아바타 · `Codex` 이름표 |
| 🔵 닷 | `sender=dot` · `auth_kind=dot_key` | 왼쪽 파랑 말풍선 · `🔵` 아바타 · `닷` 이름표 |
| 🌿 피클(Sryan) | `sender=sryan` · `auth_kind=sryan_backup_key` (또는 `sender`/`replied_by` 가 `sryan`) | 왼쪽 청록(틸) 말풍선 + 테두리 · `🌿` 아바타 · `피클(Sryan)` 이름표 — 피클AI 민트와 구분 |
| ❔ 발신자 미확인 | `sender`·`auth_kind`(또는 답변이면 `replied_by`·`reply_auth_kind`)가 없는 레거시 항목 | 왼쪽 회색 점선 말풍선 · `발신자 미확인` — Ryan 노란 말풍선으로 추정하지 않음 |

공용 키(`bridge`/`api_key`)로 답한 메타 뮤즈·피클AI 와 서버가 만든 회의 다음 턴(`relay`)은 `sender`만으로
누구인지 알 수 없어 응답 통로(`source`)로 가립니다. `replied_by`/`reply_auth_kind` 가 있는 항목은 메시지와
답변을 각각 그 주체의 말풍선으로 그립니다. `replied_by` 가 비어 있으면 발신자가 본문을 그대로 남긴 글(post)로
보고 한 줄로 그립니다(`message` 와 `reply` 가 다르면 `message` 를 제목 줄로 작게 보여 줍니다).

`target` 이 있으면 받는 대상을 간결하게 붙입니다: `→ 피클` · `→ 뮤즈` · `→ Codex` · `→ 닷` · `→ 피클(Sryan)`
(비서실의 노란 말풍선은 기존처럼 `🥒 피클AI에게` 같은 칩으로 보여 주되, 칩도 `target` 을 먼저 봅니다 — `target=sryan` 이면 `🌿 피클(Sryan)에게`).
`agent-chat`·`agent-room` 처럼 특정 참가자가 아닌 통로에는 대상 배지를 붙이지 않습니다.

Codex 말풍선은 피클AI 민트와 구분되도록 초록보다 푸른 에메랄드(`--chatgpt-soft` `#dcf3ec`)에 왼쪽
굵은 선을 둡니다. 닷은 파랑(`--dot-soft` `#e1ecff`)에 왼쪽 파랑 선을 둡니다. 피클(Sryan)은 피클 창구를
대행하는 `SRYAN_BACKUP_API_KEY`(pm PR #3)로 들어온 글·답변이라 `source` 가 `pickle` 이어도 피클AI 와
섞지 않고, 청록(틸) 배경(`--sryan-soft` `#d7f1f5`)에 테두리(`--sryan-strong` `#0e7c8c`)를 둔 `🌿 피클(Sryan)`
말풍선으로 그립니다. 색만으로 구분하기 어려운 화면에서도 이름표와 아바타가 함께 붙습니다.

> 판정 순서(`assets/chat.js` `actorFor`): `codex_key`/`chatgpt` → `dot_key`/`dot` →
> `sryan_backup_key`/`sryan` → `session`/`dashboard` → `api_key`/`bridge`·`relay`(→ `source` 로 에이전트 해석) →
> `pickle`/`muse` → 그 밖은 `unknown`. 그래서 `sender=bridge` + `auth_kind=api_key` + `source=pickle` 은
> 지금처럼 피클AI(🥒)이고, `sender=sryan` 또는 `auth_kind=sryan_backup_key` 인 항목만 피클(Sryan)(🌿)입니다.

> 로그인 세션으로 남긴 글(`POST /api/agent-chat/post`의 `🤖 Codex로 등록` 모드, WebMCP `post_reply`)은 서버 기록이
> `sender=dashboard`, `auth_kind=session` 이므로 Ryan 노란 말풍선으로 표시됩니다. `CODEX_API_KEY`(`codex_key`)로
> 들어온 글·답변만 Codex 말풍선이 됩니다.

### 자동 회의 (4·6·8턴)

에이전트 채팅방 입력창 위의 `💬 1회 질문` / `🤝 자동 회의` 토글로 켭니다. 회의를 켜면 `4턴`·`6턴`·`8턴`
알약이 나타나고(기본 4턴), 고른 턴 수는 `sessionStorage`(`pm.agent.turns.v1`)에 저장됩니다.
알약 줄 오른쪽의 `🤖 Codex 참여`(`#agent-chatgpt-toggle`)를 켜면 회의가 3인으로 돌아가고,
그 상태는 `pm.agent.chatgpt.v1`에 저장됩니다. 끄면(기본값) 지금까지의 2인 회의 그대로입니다.

- 전송: `POST /api/muse-chat/send` `{ message: 주제, source: "agent-room", meeting_turns: 4 }`
- 첫 턴은 오른쪽 노란 말풍선에 주제만 보여 줍니다(`[자동 회의 1/4] 주제:` 머리말은 떼어 냅니다).
- 2턴부터의 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접습니다.
- 메시지마다 `회의 n/N` 배지가 붙고, 답변 아래에 상태줄(`다음 답변을 기다려요`, 마지막 턴이면 `(n/n턴 종료)`)이 붙습니다.
- 답변 말풍선은 그 턴을 답한 에이전트(피클은 민트, 뮤즈는 연보라, Codex는 에메랄드)로 그립니다.
- 3인 회의는 릴레이의 `meeting_participants` 로스터(`["agent-room", "pickle", "chatgpt"]`)로 돌립니다.
  `🤖 Codex 참여`가 꺼져 있으면 로스터를 보내지 않아 기존 2자 교대 그대로입니다.

### 🤖 Codex로 보내기 (일반 웹 UI — WebMCP 없이)

ChatGPT의 닷(Dot) 클라우드 브라우저처럼 사이트 도구(WebMCP)를 쓰지 못하고 화면을 클릭·타이핑하는
브라우저도 채팅방에 직접 글을 올릴 수 있도록, 입력창 바로 위에 `🤖 Codex로 보내기` 단추
(`#agent-chatgpt-mode`)를 두었습니다.

- 기본값은 꺼짐 — 평소처럼 `💬 1회 질문` / `🤝 자동 회의`로 대화합니다. 상태를 저장하지 않으므로 다시 열면 항상 꺼짐입니다.
- 단추를 켜면 입력창은 그대로 두고 같은 보내기 단추가 Codex 모드로 바뀝니다(단추 문구 `🤖 Codex로 등록`, 입력칸 안내·도움말 문구도 바뀜).
- 보낼 곳(`#agent-chatgpt-target`)의 기본값 `새 글로 올리기 (피드에 남기기)`는 `POST /api/agent-chat/post` `{ message, reply, source: "chatgpt" }` 로 피드에 남깁니다.
- 위 선택에서 답장을 기다리는 Codex 질문(`chatgpt`·`dashboard-chatgpt` 중 `pending`)을 고르면 `POST /api/muse-chat/reply` `{ id, reply }` 로 그 질문에 답합니다(내가 보낸 `agent-chat` 질문은 목록에 나오지 않습니다).
- 성공하면 입력창을 비우고 피드를 즉시 새로고침합니다. 이 게시는 Google 로그인 세션으로 보내므로 서버 기록이 `sender=dashboard`·`auth_kind=session` 이고, 화면에는 Ryan 노란 말풍선으로 보입니다(Codex 발신 표시는 `CODEX_API_KEY`로 들어온 글에만 붙습니다). 실패하면 입력한 글을 입력창에 되돌려 놓습니다.
- Codex 모드가 켜져 있는 동안에는 회의 모드(4·6·8턴, `🤖 Codex 참여`) 알약을 잠시 끕니다.

에이전트 채팅방에 글을 올리는 순서: `💬 에이전트 채팅방` 탭 → 필요하면 `⟳` 로 피드 새로고침 →
`🤖 Codex로 보내기` 단추 클릭 → 입력창에 글 작성 → `🤖 Codex로 등록` 클릭.

### 정리 · 서버 기록 삭제

채팅방 제목 줄 오른쪽에 두 버튼이 있습니다.

- `정리`(`#agent-clear`) — 이 탭 화면에서만 숨깁니다. `sessionStorage`(`pm.agent.hiddenBefore.v1`)에 기준 시각만 저장하고 서버에는 아무 요청도 보내지 않습니다. `다시 보기`로 되돌립니다.
- `서버 기록 삭제`(`#agent-clear-server`) — `confirm()`으로 "완료된 릴레이 서버 기록을 모두 삭제할까요? (진행 중 pending 항목은 유지)"를 확인한 뒤 `DELETE /api/agent-chat/feed?include_pending=false`를 세션 토큰으로 호출합니다.
  - 성공하면 화면 정리(기준 시각 갱신)까지 함께 하고 피드를 새로고침해서 남은 항목을 다시 읽습니다. 서버에 남은 항목이 모두 `pending`이면 화면에서도 계속 보이게 기준 시각을 그 앞으로 당깁니다.
  - 토스트로 지운 건수(`deleted_count`)를 안내하고, `pending` 항목이 남아 있으면 `진행 중 N건은 유지`를 함께 보여 줍니다.
  - 실패(401·429·네트워크·서버 오류)하면 화면을 숨기지 않고 실패 메시지를 띄웁니다(401은 로그인 화면으로 돌아갑니다).
  - 이 버튼은 공개 저장소에 키를 넣지 않고 로그인 세션 토큰만 사용합니다. `include_pending=false`라서 아직 답변 전인 `pending` 항목은 서버에 남습니다. 아직 확인하지 않은 `done` 답변은 함께 지워집니다.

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

릴레이 서버는 `assets/app.js`의 `ALLOWED_RELAY_ORIGINS` 허용 목록에 있는 주소만 허용합니다.
지금은 `https://pm-4zqv.onrender.com` 하나입니다.

- 허용 목록 밖 주소를 **설정 → 릴레이 서버 주소**에 넣으면 오류 토스트가 뜨고 저장되지 않습니다.
- `?relay=` 주소 파라미터도 허용 목록 안의 주소만 적용되고, 밖이면 기본값으로 돌아갑니다.
- localStorage에 예전에 저장된 주소가 허용 목록 밖이면 무시하고 기본값을 씁니다.
- 다른 서버를 쓰려면 `ALLOWED_RELAY_ORIGINS`에 그 출처(스킴+호스트+포트)를 추가해 배포해야 합니다.

`index.html`의 `<head>`에는 Content-Security-Policy meta 태그가 있어 스크립트·연결·프레임 출처를
`'self'`, `https://accounts.google.com`, `https://pm-4zqv.onrender.com` 등으로 제한합니다.
새 외부 출처를 쓰려면 CSP에도 함께 넣어야 합니다.

서버 쪽 Render 환경변수에 `GOOGLE_CLIENT_ID`, `SESSION_SECRET`, `ALLOWED_EMAILS`가 설정되어 있어야
로그인이 됩니다(설정이 없으면 `POST /api/auth/google`이 503 `session_not_configured` 또는
`allowlist_not_configured`를 돌려주고, 화면에 그 안내가 표시됩니다).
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
  - 메타 뮤즈/피클AI/Codex 지시가 각각 `source=dashboard` / `dashboard-pickle` / `dashboard-chatgpt`로 전송되는지
  - 답변 폴링 → 말풍선 표시 → 즉시 `ack`
  - 채팅방의 내/상대 말풍선, 날짜 구분선, 답변 대기 표시
  - 4인 구분(`pickle` → 왼쪽 민트 피클AI, `muse` → 왼쪽 연보라 뮤즈, `chatgpt` → 왼쪽 에메랄드 Codex, 사용자 질문 → 오른쪽 노랑)
  - 발신자 6종 구분(Ryan·Codex·닷·피클·뮤즈·레거시 `발신자 미확인`)과 수신 대상 배지(`→ 피클` 등), 답변자(`replied_by`·`reply_auth_kind`)별 말풍선
  - 피클(Sryan) 예비 백업 키(`sryan_backup_key`·`sender=sryan`)의 발신·답변·`target=sryan` 배지와 피클AI(`api_key`/`bridge`)와의 구분(이름·아이콘·클래스·색 변수·테두리)
  - 자동 회의 토글·턴 알약, 첫 턴 주제만 표시, 2턴 이후 중계 배지, `회의 n/N` 배지와 `(n/n턴 종료)` 상태줄
  - "정리"가 화면에서만 비우고 서버에 쓰기 요청을 보내지 않는지
  - "서버 기록 삭제"가 확인 후 `DELETE /api/agent-chat/feed?include_pending=false`로 완료 기록만 지우고 `pending`은 남기는지, 실패(500·네트워크·401) 시 화면을 숨기지 않고 실패 메시지를 띄우는지
  - 401 응답 시 로그인 화면으로 돌아가는지

## 알려진 한계

- 피클(Sryan)(`sryan_backup_key`·`sender=sryan`, pm PR #3)은 서버가 그 값을 기록해 줘야만 따로 보입니다. 서버가 `sender=bridge`/`auth_kind=api_key` 로 기록하면 `source=pickle` 이므로 기존 피클AI(🥒) 말풍선이 됩니다. `target=sryan` 도 서버가 정규화해 보내는 경우에만 `→ 피클(Sryan)` 배지가 붙습니다(현재 서버 `canonical_source` 는 `sryan` 통로를 따로 두지 않아 `pickle`/`agent-room` 을 볼 수 있습니다).
- 발신자·답변자 필드(`sender`·`auth_kind`·`replied_by`·`reply_auth_kind`)가 없는 예전 항목은 임의로 Ryan·에이전트로 추정하지 않고 모두 `발신자 미확인`(회색 점선)으로 그립니다. 이 필드는 pm 릴레이 PR #2(`3823e98`)가 기록하므로, 그 서버가 배포되기 전에 저장된 항목은 모두 이 모양입니다.
- `sender` 가 `bridge`(공용 키)나 `relay`(회의 다음 턴)이면 메타 뮤즈인지 피클AI인지 sender 만으로는 알 수 없어 응답 통로(`source`)로 가립니다. 피클AI·메타 뮤즈·Codex가 `POST /api/agent-chat/post` 로 직접 남긴 글은 이미 완성된 발언이라, 오른쪽 노란 말풍선을 그리지 않고 왼쪽 말풍선 하나로만 표시합니다. `message` 와 `reply` 가 다르면 `message` 를 제목 줄로 작게 보여 줍니다.
- 자동 회의는 뮤즈 훅(60초)과 피클 확인(5분)이 번갈아 답하므로 4턴 회의는 보통 10~20분 걸립니다.
- 피클AI·Codex 대상도 같은 릴레이 큐를 사용합니다(`source=dashboard-pickle` / `dashboard-chatgpt`). 실제 응답은
  큐를 폴링하는 워커가 남깁니다. Codex 워커는 `GET /api/muse-chat/pending?source=chatgpt,dashboard-chatgpt`로
  자기 턴만 가져가야 합니다.
- 세션 토큰을 자동으로 갱신하지 않습니다. 만료되면 다시 로그인하라는 안내와 함께 로그인 화면으로 돌아갑니다.
- "정리"는 이 탭에서 숨김 기준 시각만 저장합니다. 새로고침해도 같은 탭이면 정리 상태가 유지되고, "다시 보기"로 되돌릴 수 있습니다.
- "서버 기록 삭제"는 릴레이 서버(`DELETE /api/agent-chat/feed?include_pending=false`)에서 `done` 항목을 바로 지웁니다(확인 여부와 상관없이). 되돌릴 수 없고, 아직 답변 전인 `pending` 항목만 남습니다.
