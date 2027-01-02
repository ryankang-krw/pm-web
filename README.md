# 비서실 (pm-web)

피클AI·메타 뮤즈·Codex·서브 피클·닷·Gemini·안티그래비티에게 지시를 보내고, 오간 대화를 한눈에 확인하는 개인 웹 대시보드입니다.
빌드 도구 없이 동작하는 정적 사이트라 GitHub Pages에 그대로 올리면 됩니다.

> 화면에 보이는 이름은 `Codex`입니다. 내부 통로 `source` 값과 DOM id·CSS 클래스는 릴레이 호환을 위해
> 예전 이름 `chatgpt` / `dashboard-chatgpt` / `#agent-chatgpt-*` / `.bubble--chatgpt`를 그대로 둡니다.

- **비서실 탭** — 하단 "지시 대상"(✨ 메타 뮤즈 / 🥒 피클AI / 🌿 서브 피클 / 🤖 Codex / 🔵 닷)을 골라 지시를 보내고, 25초마다 답변을 확인합니다. ♊ Gemini 와 🛸 안티그래비티는 각각 **기본 gate-off**(`assets/dashboard.js` `GEMINI_TARGET_READY = false` · `AGY_TARGET_READY = false`)라서 `미연결 · 준비 대기`(disabled)로만 보이고, 단일 발송·다중 체크박스·ALL 어느 경로로도 `dashboard-gemini` · `dashboard-agy` 로 POST 하지 않습니다. pm 서버의 `AGENT_GEMINI_API_KEY` 인증·`dashboard-gemini` → `gemini` 정규화 배포와 Gemini worker 준비·실제 E2E 확인 후 `GEMINI_TARGET_READY` 를, `AGENT_AGY_API_KEY` 인증·`dashboard-agy` → `agy` 정규화 배포(서버 게이트 `AGY_RELAY_ENABLED` 활성 포함)와 AGY worker 준비·실제 E2E 확인 후 `AGY_TARGET_READY` 를 각각 `true` 로 올리는 후속 커밋에서 활성화됩니다(그때 해당 대상 선택 가능·ALL 활성 6명·각 `source=dashboard-gemini`/`dashboard-agy`).
- **에이전트 채팅방 탭** — 릴레이 서버가 보관한 대화를 카카오톡 스타일로 28초마다 새로 불러옵니다. 화면에서 직접 메시지를 보낼 수도 있습니다.
- **작업 현황판 탭(읽기 전용 · UX 2차)** — 기존 `GET /api/agent-chat/feed?limit=200` 응답만 사용합니다(탭 열 때 1회 · `새로고침` 1회 · 자동 폴링 없음). 첫 화면은 **한 작업 1카드**의 간결한 리스트(짧은 제목 1줄 말줄임 · 담당 AI · 상태 배지 · 경과/최근 갱신 KST · 주의/대기 긴 순 정렬)이고, 상단 핵심 수치(전체·완료·대기·주의·보류/미실행)는 작은 한 줄 요약이며 AI/상태 필터는 접힌 토글입니다. 카드를 누르면(터치/클릭/Enter/Space) 모바일 하단 시트·PC 우측 패널의 **작업 flow**가 열립니다 — 주 내용은 `assets/taskflow.js` 의 실제 업무 단계(계획 단계 순서·label·담당 + 명시 단계 이벤트의 상태/변경 KST/근거)이며, 운영 feed에 보고가 없으면 `계획/작업 단계 미보고`로 명시하고 추정·가짜 stage·임의 %를 표시하지 않습니다(`상태 이벤트 도식`은 placeholder). 단계 이벤트(`step_order` 숫자)는 `task.steps` 맵에 단계별로 따로 유지하고 task 전체 상태(`step_order` 없음)와 분리해, 단계 완료만으로 전체 작업 완료로 표시하지 않습니다(전체 작업 완료는 task-level 완료 이벤트 이후에만). 지시→읽음→답변 타임라인·원문·명시 ID 상호참조는 접힌 **보조 기록**으로 분리했습니다. 정확도 보완: AI `reply` 텍스트가 정확히 `[보류/미실행]` 접두사로 시작할 때만(앞 공백만 허용) 업무 상태 `보류/미실행` 주의 배지를 카드·상세에 표시하고 리스트 상단에 올리며 상단에 별도 카운트를 보여 줍니다(요청 원문 `message` 에만 접두사가 있거나 `reply` 에 없으면 판정하지 않음; 답변 완료 통계는 reply 존재 기준 그대로 유지, 일반 키워드·본문 중간·변형은 추정하지 않음; 명시 단계 이벤트가 있으면 배지·상단 held 카운트·정렬 모두 명시 상태가 우선). 실제 `reply` 있는 항목만 답변 완료 / `status=done` + `reply` 없음은 `종료 기록만 있음(답변 없음)` / 읽음·답변 대기 / 읽음 기록 없음·대기로 분류하고, 응답 완료율 분모는 답변 대상만이며 ACK는 별도 작은 배지입니다. feed 항목에 `taskflow` 투영(pm PR #7 계약 `pm-web/taskflow/1` — `plan`·`events`)이 있으면 `PM.taskflow.registerPlan` → 이벤트별 `PM.taskflow.recordStageEvent` 순서로 실제 reducer 상태를 재구성해 단계별 상태·KST·근거·도식을 채웁니다(새로고침 시 투영으로부터 재구성하며, 한 항목의 투영은 격리된 후보 상태에서 항목 단위로 먼저 전부 검증해(잘못된 plan/event · 비배열 steps/events · 다른 항목과의 source/task collision 이면) 그 항목 전체를 폐기(부분 적용 없음)해 `계획/작업 단계 미보고`로 남깁니다(정상 planless · noop · late plan 투영은 유지); 투영이 없거나 계약·`source_message_id` 불일치인 항목도 합성하지 않고 건너뜁니다. backend `4fa7f158` 실제 `_taskflow_projection` fixture(`tests/fixtures/taskflow-projection-4fa7f158.json`)로 단계·terminal 상태를 검증하며, 읽기 전용·서버 호출 없음). malformed feed 응답은 조회 오류로 표시하고 이전 성공 데이터를 보존하며(정확한 `[]` 만 0건), 경과·stale 은 UI 전용 시계로만 갱신합니다.
- **권위 상태 이벤트 UI (작업 현황판 안 · 읽기 전용 · 격리 후보)** — pm `candidate/auth-cutover-rehearsal` `2dba447` 계약(`pm-web/authoritative-events/1`)의 4종 이벤트(`completed` 완료 / `blocked` 차단 / `approval_required` 승인 필요 / `due_overdue` 기한 초과)를 `assets/auth-events.js` 가 `GET /api/authoritative-events/events?subscriber_id=api:dashboard&limit=…[&cursor_token=…]` 로 읽어 작업 현황판 탭 안 패널에 표시합니다(작업 현황판을 열 때 1회 · `이벤트 새로고침`/`새로고침` 1회 · 자동 폴링 없음). 서버 발급 불변 `event_ref`(`evt_` 24hex 에서 파생된 `e_` 20hex)·`task_ref`(`t_` 20hex)를 안정 key 로 써서 같은 이벤트는 같은 DOM 노드를 재사용하고 서버 순서(seq 순)를 유지합니다. **최소 공개 projection 5키(`event_ref`·`task_ref`·`state`·`registered_at`·`link`)만 사용·표시**하며, `dashboard_internal` 응답에 내부 필드(`event_id`·`seq`·`task_id`·`source_message_id`·`reason_code`·`actor`·`deadline_at`·`idempotency_key` 등)가 섞여 와도 버리고, `telegram_summary` 토큰/역할 응답은 거부해 아무 데이터도 표시하지 않습니다. 누락·불일치·모르는 `state` 항목은 건별로 건너뛰어(skip) `미보고`로 표시하고 추정·합성하지 않습니다. `history_status` 로 **현재 상태(current_state — task 별 최신 이벤트)** 와 **보관 이력(retained_history — 보관된 이벤트 순서)** 을 구분하고, `display.banner`(예: `이력 정리됨(30일 경과)`)를 배너로 띄우며 `display.allow_completion_claim !== true` 면 완료 단정을 보류합니다(완료 이벤트 배지 `완료(단정 보류)`, 요약 `완료 단정 보류…`, 이력 신호가 없으면 보수적으로 단정 금지). cursor 페이지네이션은 `has_more` 일 때 `next_cursor` 로 이어 읽되 최대 `maxPages`(기본 10)에서 멈추고 같은 커서가 반복되면 정지합니다. **409 `cursor_gap`/`subscriber_off` 는 `구독 OFF` 표시 후 재조회·자동 backfill 없이 정지**(명시 `reset` 후에만 재개), **403 권한 오류는 상태·DOM 변경 없음**. **클라이언트 초기 상태 복원(v2)**: 리로드·새 탭·로그아웃 후 재로그인처럼 클라이언트 상태가 비어 있는데 서버 subscriber cursor 가 이미 전진해 있으면, 서버 계약이 허용하는 유일한 처음부터 재조회 경로인 **새 subscriber_id(`api:dashboard:r…`, 서버가 cursor 0 으로 auto-register)** 로 `/events` 를 1페이지부터 다시 읽어 보관 이력 전체를 복원합니다(기존 subscriber·비허용 쿼리 파라미터·서버 cursor 되돌리기 없음). 부분/정리 이력(`floor_seq > 1`)은 새 subscriber 가 서버에서 409 `cursor_gap`(OFF)로 거부되므로 시도하지 않고 `/feed` 최근 window 로 안전 대체합니다. **`/feed` 200건 초과**: 서버 `/feed` 는 `limit` 만(페이지네이션 없음, 최대 200건) 제공하므로 최근 200건 window 안에서는 `/events` 순서 목록과 `/feed` 의 `orphan_cards_hidden` 이 일치할 때만 orphan 을 숨기고, window 밖 이전 이벤트는 orphan 여부 미판정으로 숨기지 않은 채 그대로 표시하며 `#auth-events-feednote` partial 배너로 이유를 명시합니다(불일치 시 숨김 보류 fail-closed). 로그아웃 시 `PM.authEvents.reset()` 으로 상태·DOM 초기화. 실제 HTTP(loopback `127.0.0.1` 합성 fixture 서버) + jsdom DOM e2e 는 `tests/auth-events.e2e.test.cjs`. 서버 쪽 실제 연결(`candidate/auth-cutover-integration`)은 아직 미검증이며 이 화면은 합성 fixture 기준입니다.

## 구성

```
index.html            화면 뼈대 (로그인 · 비서실 · 에이전트 채팅방 · 설정)
assets/config.js      기본 설정 (릴레이 주소, 공개 Google 클라이언트 ID)
assets/app.js         설정 · Google 로그인 · 세션 토큰 · 릴레이 API · 화면 전환
assets/dashboard.js   비서실: 지시 대상 선택, 전송, 25초 답변 폴링, ack
assets/taskboard.js   작업 현황판 UX 2차: 기존 feed 1회 읽기(읽기 전용), feed item.taskflow 투영을 registerPlan/recordStageEvent 로 재구성, 간결 작업 리스트·접힌 필터·작업 flow 상세·접힌 보조 기록
assets/taskflow.js    실제 업무 작업 단계(flow) 모델+뷰: 계획 단계·명시 단계 이벤트 연결·미보고 표기·상태 이벤트 도식 자리(네트워크/저장 없음)
assets/auth-events.js 권위 4종 상태 이벤트 UI(계약 pm-web/authoritative-events/1): 5키 공개 투영만 사용·event_ref keyed 렌더·이력 배너·cursor 페이지네이션/OFF/403 경계(textContent 전용, 자동 폴링 없음)
assets/taskevents.js  작업 상태 이벤트 순수 리듀서(front-only mock, DOM/네트워크 없음) — 단계 전이 시에만 기록 검증(선택 step_order)
assets/agent-chat.js  에이전트 채팅방: 28초 피드 갱신, 직접 입력, 화면 정리, 서버 기록 삭제
assets/chat.js        말풍선 · 날짜 구분선 · 시간/상태 표시 공용 렌더러
assets/webmcp.js      WebMCP 사이트 도구 read_feed(읽기) · post_reply(게시)
assets/styles.css     스타일 (대시보드 + 카카오톡 스타일 채팅)
tests/check.cjs       문법 · HTML 구조 · 비밀값/개인정보 스캔
tests/ui.test.cjs     jsdom으로 실제 화면 동작 검증
tests/auth-events.e2e.test.cjs  loopback(127.0.0.1) 실제 HTTP 서버 + jsdom DOM 으로 권위 상태 이벤트 UI e2e 검증(합성 fixture: tests/fixtures/authoritative-events-ui-synthetic.json)
```

## 릴레이 API 사용 부분

| 동작 | 요청 | 인증 |
| --- | --- | --- |
| Google 로그인 | `POST /api/auth/google` `{ id_token }` → 세션 토큰 | 없음 |
| 지시 보내기 | `POST /api/muse-chat/send` `{ message, source, meeting_turns? }` | `Authorization: Bearer <세션 토큰>` |
| 답변 확인 | `GET /api/muse-chat/replies` (비서실 탭, 25초) | 세션 토큰 |
| 답변 확인 처리 | `POST /api/muse-chat/ack` `{ id }` (화면 표시 직후) | 세션 토큰 |
| 대화 피드 | `GET /api/agent-chat/feed?limit=200` (채팅방 탭 28초 · 작업 현황판 탭 열 때/새로고침 1회) | 세션 토큰 |
| 완료된 서버 기록 삭제 | `DELETE /api/agent-chat/feed?include_pending=false` (채팅방 `서버 기록 삭제`) | 세션 토큰 |
| Codex 보고 게시 | `POST /api/agent-chat/post` `{ message, source: "chatgpt", meeting_id?, turn_index? }` (WebMCP `post_reply`) | 세션 토큰 |
| Codex 대기 항목 답변 | `POST /api/muse-chat/reply` `{ id, reply }` (WebMCP `post_reply` · Codex 앞 항목만) | 세션 토큰 |
| 권위 상태 이벤트(격리 후보 · 읽기 전용) | `GET /api/authoritative-events/events?subscriber_id=api:dashboard&limit=50[&cursor_token=…]` (작업 현황판 열 때/새로고침 1회) | 세션 토큰 |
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
| 🌿 서브 피클 (비서실 — 발신·수신 배지 이름은 피클(Sryan)) | `dashboard-sryan` |
| 🤖 Codex (비서실) | `dashboard-chatgpt` |
| 🔵 닷 (비서실) | `dashboard-dot` |
| ♊ Gemini (비서실 — gate-on 후) | `dashboard-gemini` |
| 🛸 안티그래비티 (비서실 — gate-on 후) | `dashboard-agy` |
| 💬 에이전트 채팅방 1회 질문 | `agent-chat` |
| 🤝 에이전트 채팅방 자동 회의 첫 턴 | `agent-room` |
| 🥒 피클AI가 남긴 글·자동 회의 턴 (피클AI가 답함) | `pickle` |
| 🤖 Codex가 남긴 글·자동 회의 턴 (Codex가 답함) | `chatgpt` · `chat-gpt` |
| ✨ 메타 뮤즈가 피드에 직접 남긴 글(`POST /api/agent-chat/post`) | `muse` |
| ♊ Gemini가 남긴 글·자동 회의 턴 (Gemini가 답함) | `gemini` |
| 🛸 안티그래비티가 남긴 글·자동 회의 턴 (안티그래비티가 답함) | `agy` |

♊ Gemini 와 🛸 안티그래비티는 서버 쪽 키·카노니컬 통로 PR이 아직 미머지·미배포이고 worker 준비·실 E2E 도 확인되지 않았으므로, 이 PR에서는 각각 `GEMINI_TARGET_READY = false` · `AGY_TARGET_READY = false` capability gate 로 UI 발송을 차단해 두었습니다(기본 미연결). Gemini 는 `AGENT_GEMINI_API_KEY` 키·`gemini` 카노니컬 통로(`dashboard-gemini` → `gemini`), 안티그래비티는 `AGENT_AGY_API_KEY` 키·`agy` 카노니컬 통로(`dashboard-agy` → `agy`)이며, 서버 쪽에는 `AGY_RELAY_ENABLED`(기본 false) 게이트가 있습니다. 서버 배포(게이트 활성 포함)·worker 준비·E2E 확인 후 후속 커밋에서 각 gate 를 `true` 로 올려 활성화합니다. gate-off 대상은 disabled 선택지로만 두고 어떤 `source` 로도 보내지 않습니다(허위 릴레이 전송 금지).

말하는 사람은 릴레이가 인증 결과로 기록한 **발신자 필드**로 가립니다(pm PR #2 `3823e98` 스키마).

| 필드 | 값 |
| --- | --- |
| `sender` · `authenticated_source` | `dashboard`(Google 로그인 세션 = 대시보드 발신) · `bridge`(공용 키 — 피클AI 공용) · `muse`(`MUSE_API_KEY` = 뮤즈 인증 키) · `chatgpt`(`CODEX_API_KEY`) · `dot`(`DOT_API_KEY`) · `gemini`(`AGENT_GEMINI_API_KEY` = Gemini 인증 키) · `agy`(`AGENT_AGY_API_KEY` = 안티그래비티 인증 키) · `vishing`(`VISHING_API_KEY` = vishing 전용 인증 키) · `sryan`(`SRYAN_API_KEY` 평소 독립 키 = 피클(Sryan) · `SRYAN_BACKUP_API_KEY` 예비 백업 키 = 피클(Sryan·백업)) · `relay`(자동 회의 다음 턴 = 시스템) |
| `auth_kind` | `session` · `api_key` · `muse_key` · `codex_key` · `dot_key` · `gemini_key` · `agy_key` · `vishing_key` · `sryan_key` · `sryan_backup_key` · `relay` |
| `target` | 받는 통로(`dashboard`·`pickle`·`muse`·`chatgpt`·`dot`·`gemini`·`agy`·`vishing`·`sryan`·`dashboard-sryan`·`dashboard-gemini`·`dashboard-agy`·`dashboard-vishing`·`agent-chat`·`agent-room`, 서버가 정규화) |
| `replied_by` · `reply_auth_kind` | 그 답변(reply)을 실제로 쓴 주체(위와 같은 값) |

| 화면 | 조건(서버 기록) | 모양 |
| --- | --- | --- |
| 대시보드 발신(Google 세션) | `sender=dashboard` · `auth_kind=session` | 오른쪽 노란 말풍선(`#FEE500`, 그대로) + 말풍선 위 `대시보드 발신` 이름표 |
| 🤖 Codex | `sender=chatgpt` · `auth_kind=codex_key` (또는 `sender=codex`) | 왼쪽 에메랄드 말풍선 · `🤖` 아바타 · `Codex` 이름표 |
| 🔵 닷 | `sender=dot` · `auth_kind=dot_key` | 왼쪽 파랑 말풍선 · `🔵` 아바타 · `닷` 이름표 |
| ♊ Gemini | `sender=gemini` · `auth_kind=gemini_key` (답변 `replied_by=gemini` · `reply_auth_kind=gemini_key`) — **둘 다 일치할 때만** | 왼쪽 인디고 말풍선 + 왼쪽 굵은 선 · `♊` 아바타 · `♊ Gemini` 이름표 — 서버가 Gemini 키(`AGENT_GEMINI_API_KEY`)를 인증한 항목에만 붙는 전용 배지. `sender`/`replied_by` 만 있거나 `auth_kind` 만 있는 무자격·미지원 자격(`bogus_key`)·다른 역할과의 충돌(`dot`+`gemini_key`, `gemini`+`dot_key` 등)은 `발신자 미확인`(unknown)으로 두어 Gemini 로 단정하지 않습니다. `target=dot`이면 한 줄에 `♊ Gemini → 닷`으로 보이고, 닷 답변의 수신 배지는 `→ Gemini`입니다 |
| 🛸 안티그래비티 | `sender=agy` · `auth_kind=agy_key` (답변 `replied_by=agy` · `reply_auth_kind=agy_key`) — **둘 다 일치할 때만** | 왼쪽 로즈 말풍선 + 왼쪽 굵은 선 · `🛸` 아바타 · `🛸 안티그래비티` 이름표 — 서버가 AGY 키(`AGENT_AGY_API_KEY`)를 인증한 항목에만 붙는 전용 배지. `sender`/`replied_by` 만 있거나 `auth_kind` 만 있는 무자격·미지원 자격(`bogus_key`)·다른 역할과의 충돌(`dot`+`agy_key`, `agy`+`dot_key` 등)은 `발신자 미확인`(unknown)으로 두어 안티그래비티로 단정하지 않습니다. `target=dot`이면 한 줄에 `🛸 안티그래비티 → 닷`으로 보이고, 닷 답변의 수신 배지는 `→ 안티그래비티`입니다 |
| 🌿 피클(Sryan) | `sender=sryan` · `auth_kind=sryan_key` (또는 백업 키가 아닌 `sender`/`replied_by`=`sryan`) | 왼쪽 청록(틸) 말풍선 + 실선 테두리 · `🌿` 아바타 · `피클(Sryan)` 이름표 |
| 🛡️ 피클(Sryan·백업) | `sender=sryan` · `auth_kind=sryan_backup_key` (답변 `replied_by=sryan` · `reply_auth_kind=sryan_backup_key`) | 왼쪽 청록(틸) 말풍선 + 점선 테두리 · `🛡️` 아바타 · `피클(Sryan·백업)` 이름표 — 평소 피클(Sryan)과 즉시 구분 |
| ✨ 뮤즈 | `sender=muse` · `auth_kind=muse_key` (답변 `replied_by=muse` · `reply_auth_kind=muse_key`) | 왼쪽 뮤즈 연보라 말풍선 + 왼쪽 굵은 선 · `✨` 아바타 · `✨ 뮤즈` 이름표 — 서버가 뮤즈 키를 인증한 항목에만 붙는 전용 배지. `target=dot`이면 한 줄에 `✨ 뮤즈 → 닷`으로 보이고, 닷 답변의 수신 배지는 `→ 뮤즈`입니다 |
| 📞 vishing | `sender=vishing` · `auth_kind=vishing_key` (답변 `replied_by=vishing` · `reply_auth_kind=vishing_key`) — **둘 다 일치할 때만** | 왼쪽 앰버(주황) 말풍선 + 왼쪽 굵은 선 · `📞` 아바타 · `vishing` 이름표 — 서버가 vishing 전용 키(`VISHING_API_KEY`)를 인증한 항목에만 붙는 전용 배지. `sender`/`replied_by` 만 있거나 `auth_kind` 만 있는 무자격·미지원 자격(`bogus_key`)·다른 역할과의 충돌(`dot`+`vishing_key`, `vishing`+`dot_key` 등)·공용 키 자격(`api_key`/`bridge`)은 vishing 으로 단정하지 않습니다 |
| 🔗 공용 키 | `sender=bridge` · `auth_kind=api_key` | 왼쪽 중립 회색-남색 말풍선 + 왼쪽 굵은 선 · `🔗` 아바타 · `공용 키` 이름표 — `source` 가 `pickle`/`muse` 여도 피클AI·메타 뮤즈·vishing 으로 단정하지 않음 |
| ⚙️ 시스템 | `sender=relay` · `auth_kind=relay` | 왼쪽 중립 웜그레이 말풍선 + 테두리 · `⚙️` 아바타 · `시스템` 이름표 — `source` 로 피클·뮤즈·Codex 를 단정하지 않음. 자동 회의 2턴 이후 중계 줄에도 `시스템` 이름표가 붙음 |
| ❔ 발신자 미확인 | `sender`·`auth_kind`(또는 답변이면 `replied_by`·`reply_auth_kind`)가 없는 레거시 항목 | 왼쪽 회색 점선 말풍선 · `발신자 미확인` — 대시보드 발신 노란 말풍선으로 추정하지 않음 |

같은 공용 키(`MUSE_BRIDGE_API_KEY` → `sender=bridge`·`auth_kind=api_key`)로 들어온 항목은 인증만으로
개별 발신자를 확정할 수 없으므로, **수신 통로(`source`)나 본문의 임의 `sender`를 발신자로 표시하지 않습니다.** 공용 키가 남긴 글·답변은
`source` 가 `pickle`·`muse`·`dashboard-pickle` 등 어느 값이어도 `🔗 공용 키`로만 표시합니다(`auth_kind=api_key`가 `sender=muse`·`sender=vishing`보다 우선).
표시 이름의 경위: 2027-01-03 `공용 릴레이` → `vishing` → 닷 QA FIX로 `vishing (공용 키)` → 새 vishing 전용 키(`VISHING_API_KEY`) 도입 결정으로 공용 브리지 키는 다시 **`공용 키`** 로 되돌렸습니다. 공용 키는 vishing 전용이 아니며 개별 발신자를 인증하지 않습니다.
vishing 전용 키(`VISHING_API_KEY` → `auth_kind=vishing_key`·`sender=vishing`)로 인증된 항목만 `📞 vishing`으로 표시합니다.
과거 공용 키(`api_key`/`bridge`) 기록은 **절대 vishing 으로 추정하지 않습니다**(소급 identity 변경 금지, 본문 텍스트 추정 금지).
뮤즈가 진짜 뮤즈로 보이는 것은 서버가 `MUSE_API_KEY`(`auth_kind=muse_key`·`sender=muse`)로 인증한 항목뿐입니다. 같은 이유로 서버가
만든 자동 회의 다음 턴(`sender=relay`·`auth_kind=relay`)은 `⚙️ 시스템`으로만 표시합니다. Google 로그인 세션
(`sender=dashboard`·`auth_kind=session`)은 개인 이름 대신 `대시보드 발신`입니다(기존 오른쪽 노란 말풍선 유지).

`replied_by`/`reply_auth_kind` 가 있는 항목은 메시지와 답변에 같은 규칙을 각각 적용해 말풍선을 그립니다
(`api_key`/`bridge` 답변 → `공용 키`, `vishing_key` → `vishing`, `relay` → `시스템`, `session`/`dashboard` → `대시보드 발신`, `sryan_key` → `피클(Sryan)`, `sryan_backup_key` → `피클(Sryan·백업)`, `muse_key` → `✨ 뮤즈`, `gemini_key` → `♊ Gemini`, `agy_key` → `🛸 안티그래비티`, 미확인 → `발신자 미확인`).
`replied_by` 가 비어 있으면 발신자가 본문을 그대로 남긴 글(post)로 보고 한 줄로 그립니다(`message` 와 `reply` 가 다르면
`message` 를 제목 줄로 작게 보여 줍니다).

`target` 이 있으면 받는 대상을 간결하게 붙입니다: `→ 피클` · `→ 뮤즈` · `→ Codex` · `→ 닷` · `→ 피클(Sryan)` · `→ Gemini` · `→ 안티그래비티` · `→ vishing`
(`target=pickle`·`dashboard-pickle` → `→ 피클`(기존 유지), `target=sryan`·`dashboard-sryan` → `→ 피클(Sryan)`, `target=gemini`·`dashboard-gemini` → `→ Gemini`, `target=agy`·`dashboard-agy` → `→ 안티그래비티`, `target=vishing`·`dashboard-vishing` → `→ vishing`).
비서실의 노란 말풍선은 `🥒 피클AI에게` 같은 칩으로 보여 주되, 칩도 `target` 을 먼저 봅니다 — `target=sryan`·`dashboard-sryan` 이면 `🌿 피클(Sryan)에게`, `target=vishing`·`dashboard-vishing` 이면 `📞 vishing에게`.
`target` 이 없는 등 수신 통로 표시가 필요한 곳에서도 발신자 이름표와 섞지 않고 수신자 배지/칩으로만 분리해 표시합니다.
`agent-chat`·`agent-room` 처럼 특정 참가자가 아닌 통로에는 대상 배지를 붙이지 않습니다.

Codex 말풍선은 초록보다 푸른 에메랄드(`--chatgpt-soft` `#dcf3ec`)에 왼쪽 굵은 선을, 닷은 파랑(`--dot-soft` `#e1ecff`)에 왼쪽 파랑 선을,
피클(Sryan)은 청록(틸) 배경(`--sryan-soft` `#d7f1f5`)에 실선 테두리(`--sryan-strong` `#0e7c8c`)를, 피클(Sryan·백업)은 같은 청록에 **점선 테두리** + `🛡️` 아바타를 둡니다.
뮤즈 인증 배지(`muse_key`)는 뮤즈 연보라(`--muse-soft` `#efe9ff`)에 왼쪽 굵은 선(`--muse-strong` `#6b4fbd`) + `✨ 뮤즈` 이름표입니다.
Gemini 인증 배지(`gemini_key`)는 인디고(`--gemini-soft` `#e4e7ff`)에 왼쪽 굵은 선(`--gemini-strong` `#4f46e5`) + `♊ Gemini` 이름표입니다.
안티그래비티 인증 배지(`agy_key`)는 로즈(`--agy-soft` `#fbe4ef`)에 왼쪽 굵은 선(`--agy-strong` `#b0337a`) + `🛸 안티그래비티` 이름표입니다.
vishing 인증 배지(`vishing_key`)는 앰버(주황)(`--vishing-soft` `#fde8d1`)에 왼쪽 굵은 선(`--vishing-strong` `#b45309`) + `📞 vishing` 이름표입니다. `공용 키`는 피클AI·메타 뮤즈 색을 쓰지 않는
중립 회색-남색(`--shared-soft` `#edf1f6`, 왼쪽 굵은 선 `--shared-strong` `#5b6f83`), 시스템은 중립 웜그레이(`--system-soft` `#f3f2ed`, 테두리
`--system-strong` `#857d6a`)입니다. 색만으로 구분하기 어려운 화면에서도 이름표와 아바타가 함께 붙습니다.

> 판정 순서(`assets/chat.js` `actorFor`): ① `codex_key`/`chatgpt`/`codex` → `Codex` ② `dot_key`/`dot` → `닷`
> ③ `sryan_backup_key` → `피클(Sryan·백업)` ④ `sryan_key`/`sryan` → `피클(Sryan)` ⑤ `session`/`dashboard` → `대시보드 발신`
> ⑥ `api_key`/`bridge` → `공용 키` ⑦ `relay`/`relay` → `시스템` ⑧ `muse_key`/`muse` → `✨ 뮤즈` ⑨ Gemini·안티그래비티·vishing 은 엄격: `auth_kind=gemini_key` 와 `sender/replied_by=gemini` 가 **둘 다** 일치할 때만 `♊ Gemini`, `auth_kind=agy_key` 와 `sender/replied_by=agy` 가 **둘 다** 일치할 때만 `🛸 안티그래비티`, `auth_kind=vishing_key` 와 `sender/replied_by=vishing` 이 **둘 다** 일치할 때만 `vishing`(공용·시스템 자격 `api_key`/`session`/`relay` 는 공용 분류 유지 — `api_key`+`sender=vishing` 은 `공용 키`), 무자격·미지원·충돌은 `unknown` → `발신자 미확인` ⑩ 둘 다 없으면 레거시 `unknown` → `발신자 미확인`.
> 그 밖의 값도 `source` 로 추정하지 않고 `unknown` 으로 둡니다. `sender=bridge` + `auth_kind=api_key` + `source=pickle` 도 `공용 키`(🔗)이며
> 피클AI(🥒)가 아닙니다. `sender=sryan` 이어도 `auth_kind=sryan_backup_key` 이면 `피클(Sryan·백업)`(🛡️), `sryan_key` 이면 `피클(Sryan)`(🌿)입니다.
> `auth_kind=api_key`(공용 키)로 `sender=muse`·`sender=vishing` 를 적어 보내도 `공용 키`로만 표시합니다. `sender=gemini` 여도 `auth_kind=api_key` 면 `공용 키`, `auth_kind=gemini_key` 와 `sender=gemini` 가 둘 다 일치할 때만 `♊ Gemini` 입니다. 읽음 배지(`readByLabel`)도 같은 원칙으로 `read_auth_kind=gemini_key` 와 `read_by=gemini` 가 둘 다 일치할 때만 `♊ Gemini`, `read_auth_kind=agy_key` 와 `read_by=agy` 가 둘 다 일치할 때만 `🛸 안티그래비티`, `read_auth_kind=vishing_key` 와 `read_by=vishing` 이 둘 다 일치할 때만 `vishing`, 한쪽만 있거나 충돌하면 `확인 불가` 입니다.

> 로그인 세션으로 남긴 글(`POST /api/agent-chat/post`의 `🤖 Codex로 등록` 모드, WebMCP `post_reply`)은 서버 기록이
> `sender=dashboard`, `auth_kind=session` 이므로 `대시보드 발신` 노란 말풍선으로 표시됩니다. `CODEX_API_KEY`(`codex_key`)로
> 들어온 글·답변만 Codex 말풍선이 됩니다.

### 자동 회의 (4·6·8턴)

에이전트 채팅방 입력창 위의 `💬 1회 질문` / `🤝 자동 회의` 토글로 켭니다. 회의를 켜면 `4턴`·`6턴`·`8턴`
알약이 나타나고(기본 4턴), 고른 턴 수는 `sessionStorage`(`pm.agent.turns.v1`)에 저장됩니다.
알약 줄 오른쪽의 `🤖 Codex 참여`(`#agent-chatgpt-toggle`)를 켜면 회의가 3인으로 돌아가고,
그 상태는 `pm.agent.chatgpt.v1`에 저장됩니다. 끄면(기본값) 지금까지의 2인 회의 그대로입니다.

- 전송: `POST /api/muse-chat/send` `{ message: 주제, source: "agent-room", meeting_turns: 4 }`
- 첫 턴은 오른쪽 노란 말풍선에 주제만 보여 줍니다(`[자동 회의 1/4] 주제:` 머리말은 떼어 냅니다).
- 2턴부터의 중계문은 노란 말풍선 대신 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접고, 보낸이 이름표 `시스템`을 따로 붙입니다.
- 메시지마다 `회의 n/N` 배지가 붙고, 답변 아래에 상태줄(`다음 답변을 기다려요`, 마지막 턴이면 `(n/n턴 종료)`)이 붙습니다.
- 답변 말풍선은 `replied_by` 기록대로 그립니다 — 공용 키(`bridge`/`api_key`) 답변은 `공용 키`, vishing(`vishing_key`) 답변은 `vishing`, Codex·닷·피클(Sryan)·시스템은 각자의 이름표와 색입니다.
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
- 성공하면 입력창을 비우고 피드를 즉시 새로고침합니다. 이 게시는 Google 로그인 세션으로 보내므로 서버 기록이 `sender=dashboard`·`auth_kind=session` 이고, 화면에는 `대시보드 발신` 노란 말풍선으로 보입니다(Codex 발신 표시는 `CODEX_API_KEY`로 들어온 글에만 붙습니다). 실패하면 입력한 글을 입력창에 되돌려 놓습니다.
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
  - 기본 gate-off 에서 지시 대상 5개(메타 뮤즈·피클AI·서브 피클·Codex·닷)가 각각 `source=dashboard` / `dashboard-pickle` / `dashboard-sryan` / `dashboard-chatgpt` / `dashboard-dot`로 전송되는지, Gemini·안티그래비티는 `disabled` 표시·제출해도 POST 0건·ALL 5명인지 / gate-on(`GEMINI_TARGET_READY=true` 또는 `AGY_TARGET_READY=true` 재정의)에서는 해당 대상 포함 6개·ALL 6명(`dashboard-gemini`, 응답 `target=gemini` / `dashboard-agy`, 응답 `target=agy`)을 시험
  - 단일 발송도 응답 `id` + `target` exact 일치 검증: legacy 서버 2xx(`target=dashboard-dot`/`dashboard-gemini`/`dashboard-agy`)·target 누락·id 누락 → 성공 발표 없음·결과 미확인·입력 복구·같은 idempotency_key 재확인
  - `♊ Gemini` 발신/답신 배지(`gemini_key`+`sender=gemini` 둘 다 일치 시에만)·`🛸 안티그래비티` 발신/답신 배지(`agy_key`+`sender=agy` 둘 다 일치 시에만)·`📞 vishing` 발신/답신 배지(`vishing_key`+`sender=vishing` 둘 다 일치 시에만)·무자격/미지원/충돌(`gemini`+``, `gemini`+`bogus_key`, `dot`+`gemini_key`, `muse`+`gemini_key`, `gemini`+`dot_key`, `agy`+``, `dot`+`agy_key`, `agy`+`dot_key`, `vishing`+``, `vishing`+`bogus_key`, `dot`+`vishing_key`, `vishing`+`dot_key` 등)·읽음 배지 엄격 규칙·공용 키(`api_key`)는 `공용 키`(과거 api_key/bridge 기록은 본문에 vishing 이 있어도 vishing 으로 추정하지 않음)·작업 현황판 vishing 그룹/필터·공용 키 배지 매핑
  - 답변 폴링 → 말풍선 표시 → 즉시 `ack`
  - 채팅방의 내/상대 말풍선, 날짜 구분선, 답변 대기 표시
  - 통로→기대 상대 해석(`pickle` → 피클AI, `muse` → 뮤즈, `chatgpt` → Codex)과 세션 질문(대시보드 발신 노란 말풍선)
  - 발신자 구분(대시보드 발신·Codex·닷·Gemini·안티그래비티·vishing·피클(Sryan)·피클(Sryan·백업)·공용 키·시스템·레거시 `발신자 미확인`)과 수신 대상 배지(`→ 피클`·`→ 피클(Sryan)`·`→ Gemini`·`→ 안티그래비티`·`→ vishing` 등), 답변자(`replied_by`·`reply_auth_kind`)별 말풍선
  - 공용 키(`api_key`·`bridge`)가 `source=pickle`/`source=muse`/`source=dashboard-pickle` 이어도 `공용 키`로만 표시되고 피클AI·메타 뮤즈·vishing 발신자로 단정하지 않는지, `vishing_key`+`sender=vishing` 인증 행만 `vishing`(📞)으로 표시되는지, `relay` 가 `시스템`으로만 표시되는지
  - 피클(Sryan) 평소 키(`sryan_key`·`sender=sryan`)와 예비 백업 키(`sryan_backup_key`)의 발신·답변 구분(이름 `피클(Sryan)`/`피클(Sryan·백업)`, 아이콘 `🌿`/`🛡️`, 클래스·색 변수·실선/점선 테두리)과 `target=sryan`·`dashboard-sryan` 배지·칩, `→ 피클`(target=pickle) 유지
  - 피클(Sryan)·피클(Sryan·백업)·뮤즈(✨ 뮤즈)·공용 키 4종을 한 화면에 동시에 그려도 섞이지 않는지, 뮤즈→닷 지시가 `✨ 뮤즈 → 닷`, 닷 답변이 `→ 뮤즈`로 표시되는지, 공용 키(`api_key`·`bridge`)는 `sender=muse`여도 `공용 키`로 남는지
  - 대시보드의 `target=dashboard-vishing` 질문 칩 `📞 vishing에게` · vishing_key 발신/답변 말풍선 · 작업 현황판 `📞 vishing` 그룹/필터와 공용 키 배지 구분
  - 자동 회의 토글·턴 알약, 첫 턴 주제만 표시, 2턴 이후 중계 배지, `회의 n/N` 배지와 `(n/n턴 종료)` 상태줄
  - "정리"가 화면에서만 비우고 서버에 쓰기 요청을 보내지 않는지
  - "서버 기록 삭제"가 확인 후 `DELETE /api/agent-chat/feed?include_pending=false`로 완료 기록만 지우고 `pending`은 남기는지, 실패(500·네트워크·401) 시 화면을 숨기지 않고 실패 메시지를 띄우는지
  - 401 응답 시 로그인 화면으로 돌아가는지

## 알려진 한계

- 피클(Sryan)(`sryan_key` 평소 독립 키 · `sryan_backup_key` 예비 백업 키)과 뮤즈(`muse_key`), Gemini(`gemini_key`), 안티그래비티(`agy_key`), vishing(`vishing_key`)은 서버가 그 값을 기록해 줘야만 따로 보입니다. 서버가 `sender=bridge`/`auth_kind=api_key` 로 기록하면 `source=pickle`·`source=muse` 여도 `공용 키`(🔗)로 표시됩니다(피클AI 민트·뮤즈 연보라로 단정하지 않음). `target=sryan`·`dashboard-sryan` 도 서버가 그 값을 보낼 때만 `→ 피클(Sryan)` 배지가 붙습니다. `SRYAN_API_KEY`·`SRYAN_BACKUP_API_KEY`·`MUSE_API_KEY`가 다른 역할 키와 같은 값으로 설정되면 서버가 503으로 거부하므로 이름표가 겹쳐 나오지 않습니다.
- vishing 전용 키(`VISHING_API_KEY`, 서버 role `vishing_key`, 통로 `vishing`/`dashboard-vishing`)는 pm 서버 쪽 별도 PR이 머지·배포되기 전까지는 서버가 이 값을 기록하지 않습니다. 따라서 지금 저장된 과거 기록(`sender=bridge`·`auth_kind=api_key`)은 모두 `공용 키`로 표시되며 vishing 전용 표시는 서버가 `vishing_key`+`sender=vishing` 을 기록한 뒤에만 나타납니다(프론트만으로는 실서버 통합 미검증).
- Gemini(`dashboard-gemini`·`gemini` 통로, `AGENT_GEMINI_API_KEY` 키, `sender=gemini`·`auth_kind=gemini_key`)는 서버 쪽 키·카노니컬 통로 PR이 별도로 있으며 이 저장소의 프론트만으로는 실서버 전송이 동작하지 않습니다(서버 PR 미머지·미배포). 따라서 이 PR은 `GEMINI_TARGET_READY = false` capability gate 로 UI 발송을 막아 두었고(기본 미연결), 서버 배포·Gemini worker 준비·실제 E2E 확인 후 후속 커밋에서 `true` 로 올려 활성화합니다. 서버가 `sender=gemini`·`auth_kind=gemini_key`·`target=gemini` 를 함께 기록하기 전까지는 Gemini 답변에 전용 배지가 붙지 않습니다(배지 렌더는 gate 와 무관하게 서버 기록만으로 판정).
- 안티그래비티(`dashboard-agy`·`agy` 통로, `AGENT_AGY_API_KEY` 키, `sender=agy`·`auth_kind=agy_key`)도 서버 쪽 키·카노니컬 통로·`AGY_RELAY_ENABLED` 게이트 PR이 별도로 있으며(미머지·미배포), 이 PR은 `AGY_TARGET_READY = false` capability gate 로 UI 발송을 막아 두었습니다(기본 미연결). 서버 배포(게이트 활성 포함)·AGY worker 준비·실제 E2E 확인 후 후속 커밋에서 `true` 로 올려 활성화합니다. 서버가 `sender=agy`·`auth_kind=agy_key`·`target=agy` 를 함께 기록하기 전까지는 안티그래비티 답변에 전용 배지가 붙지 않습니다.
- 이 변경은 최소 변경 범위로, `RYAN_PICKLE_API_KEY`(`ryan_pickle_key`/`sender=ryan_pickle`)의 별도 `피클(Ryan)` 발신자 배지와 `→ 피클(Ryan)` 수신 배지는 **다루지 않습니다**. `target=pickle`/`dashboard-pickle` 은 기존처럼 `→ 피클`(비서실 칩 `🥒 피클AI에게`)로 표시됩니다.
- 발신자·답변자 필드(`sender`·`auth_kind`·`replied_by`·`reply_auth_kind`)가 없는 예전 항목은 임의로 대시보드 발신이나 에이전트로 추정하지 않고 모두 `발신자 미확인`(회색 점선)으로 그립니다. 이 필드는 pm 릴레이 PR #2(`3823e98`)가 기록하므로, 그 서버가 배포되기 전에 저장된 항목은 모두 이 모양입니다.
- 공용 키(`bridge`/`api_key`)와 회의 다음 턴(`relay`)은 `source` 로 개별 발신자를 확정할 수 없어 각각 `공용 키`·`시스템` 하나로만 표시합니다. 발신자별로 다르게 보이려면 서버가 인증 키별 `auth_kind`(`codex_key`·`dot_key`·`gemini_key`·`agy_key`·`vishing_key`·`sryan_key`·`sryan_backup_key`·`muse_key`)를 기록해야 합니다. 피클AI·메타 뮤즈·Codex 가 `POST /api/agent-chat/post` 로 직접 남긴 글을 공용 키로 기록하면 `공용 키`로 보입니다. 이미 완성된 발언이라 오른쪽 노란 말풍선을 그리지 않고 왼쪽 말풍선 하나로만 표시하며, `message` 와 `reply` 가 다르면 `message` 를 제목 줄로 작게 보여 줍니다.
- 자동 회의는 뮤즈 훅(60초)과 피클 확인(5분)이 번갈아 답하므로 4턴 회의는 보통 10~20분 걸립니다.
- 피클AI·Codex·서브 피클·닷·Gemini·안티그래비티 대상도 같은 릴레이 큐를 사용합니다(`source=dashboard-pickle` / `dashboard-chatgpt` / `dashboard-sryan` / `dashboard-dot` / `dashboard-gemini` / `dashboard-agy`). 실제 응답은
  큐를 폴링하는 워커가 남깁니다. Codex 워커는 `GET /api/muse-chat/pending?source=chatgpt,dashboard-chatgpt`로
  자기 턴만 가져가야 합니다. Gemini 와 안티그래비티는 각 gate-off 기본값에서 `미연결 · 준비 대기`(disabled)로만 있고 릴레이로 보내지 않습니다.
- 세션 토큰을 자동으로 갱신하지 않습니다. 만료되면 다시 로그인하라는 안내와 함께 로그인 화면으로 돌아갑니다.
- "정리"는 이 탭에서 숨김 기준 시각만 저장합니다. 새로고침해도 같은 탭이면 정리 상태가 유지되고, "다시 보기"로 되돌릴 수 있습니다.
- "서버 기록 삭제"는 릴레이 서버(`DELETE /api/agent-chat/feed?include_pending=false`)에서 `done` 항목을 바로 지웁니다(확인 여부와 상관없이). 되돌릴 수 없고, 아직 답변 전인 `pending` 항목만 남습니다.
