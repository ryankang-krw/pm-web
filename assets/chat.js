/*
 * 대화 렌더링 공용 모듈 (말풍선 · 날짜 구분선 · 시간/상태 표시).
 * 비서실 피드와 에이전트 채팅방이 같은 렌더러를 씁니다.
 *
 * 말하는 사람은 서버(pm 릴레이 PR #2, 3823e98)가 인증 결과로 기록한 발신자 필드로 가립니다.
 * 같은 공용 키를 쓰는 피클과 메타 뮤즈는 인증만으로 개별 발신자를 확정할 수 없으므로
 * 수신 통로(source)를 발신자로 표시하지 않습니다.
 *   - sender / replied_by          : dashboard(Google 세션) · bridge(공용 키) · chatgpt(CODEX_API_KEY)
 *                                    · dot(DOT_API_KEY) · relay(자동 회의 다음 턴)
 *                                    · sryan(SRYAN_API_KEY: 피클(Sryan) / SRYAN_BACKUP_API_KEY: 피클(Sryan·백업))
 *                                    · muse(MUSE_API_KEY: 메타 뮤즈 인증 키 = ✨ 뮤즈)
 *                                    · gemini(AGENT_GEMINI_API_KEY: Gemini 인증 키 = ♊ Gemini)
 *                                    · agy(AGENT_AGY_API_KEY: 안티그래비티 인증 키 = 🛸 안티그래비티)
 *                                    · vishing(VISHING_API_KEY: vishing 전용 인증 키 = vishing)
 *   - auth_kind / reply_auth_kind  : session · api_key · codex_key · dot_key · relay · sryan_key · sryan_backup_key · muse_key · gemini_key · agy_key · vishing_key
 *   - target                       : 받는 통로 (dashboard · pickle · muse · chatgpt · dot · sryan · gemini · agy · vishing · dashboard-sryan · dashboard-gemini · dashboard-agy · dashboard-vishing · agent-chat · agent-room)
 *
 * 발신자 표시
 *   - 대시보드 발신(세션) : 오른쪽 노란 말풍선 + "대시보드 발신" 이름표
 *   - Codex              : 왼쪽 에메랄드
 *   - 닷                  : 왼쪽 파랑
 *   - 피클(Sryan)        : 왼쪽 청록(틸) + 실선 테두리 — sryan_key / (백업 키가 아닌) sender=sryan
 *   - 피클(Sryan·백업)   : 왼쪽 청록(틸) + 점선 테두리 — sryan_backup_key (피클 창구 대행)
 *   - 뮤즈(MUSE_API_KEY) : 왼쪽 뮤즈 연보라 + 왼쪽 굵은 선 — muse_key / sender=muse, 이름표 "✨ 뮤즈"
 *                          (서버가 인증한 뮤즈 키 전용. 공용 키는 여전히 "공용 키"로만 표시 — 개별 발신자 인증 아님)
 *   - Gemini(AGENT_GEMINI_API_KEY) : 왼쪽 인디고 + 왼쪽 굵은 선 — gemini_key / sender=gemini, 이름표 "♊ Gemini"
 *                          (서버가 인증한 Gemini 키 전용. 공용 키는 여전히 "공용 키"로만 표시 — 개별 발신자 인증 아님)
 *   - 안티그래비티(AGENT_AGY_API_KEY) : 왼쪽 로즈 + 왼쪽 굵은 선 — agy_key / sender=agy, 이름표 "🛸 안티그래비티"
 *                          (서버가 인증한 AGY 키 전용. 공용 키는 여전히 "공용 키"로만 표시 — 개별 발신자 인증 아님)
 *   - vishing(VISHING_API_KEY) : 왼쪽 앰버(주황) + 왼쪽 굵은 선 — vishing_key / sender=vishing, 이름표 "vishing"
 *                          (서버가 인증한 vishing 전용 키에만 붙는 배지. 공용 키(api_key/bridge)·과거 기록은 vishing으로 추정하지 않습니다)
 *   - 공용 키            : 왼쪽 중립 회색-남색 + 왼쪽 굵은 선 — api_key / sender=bridge
 *                          (공용 키(api_key)로 인증된 항목 — 2027-01-03 vishing 전용 키 도입으로 개별 발신자를 단정하지 않는 '공용 키' 표시로 되돌림)
 *   - 시스템             : 왼쪽 중립 웜그레이 + 테두리 — relay / sender=relay
 *                          (피클·뮤즈·Codex로 단정하지 않습니다)
 *   - 발신자 미확인      : 왼쪽 회색 점선 — sender/auth_kind 가 없는 레거시 항목
 *
 * 수신 대상(target)은 발신자와 섞지 않고 별도 배지(→ 피클 · → 뮤즈 · → Codex · → 닷 · → 피클(Sryan) · → Gemini · → 안티그래비티 · → vishing)로 붙입니다.
 *
 * 원본 요청 말풍선의 수신 배지는 서버가 기록한 target 을 그대로 쓰고,
 * 답변 말풍선의 수신 배지는 원본 요청의 실제 인증된 발신자(sender/auth_kind)로만 정합니다
 * (예: sender=dot·target=chatgpt 요청에 replied_by=chatgpt 답변 → 답변 쪽은 "→ 닷").
 * 발신자 미확인(레거시: sender/auth_kind 없음)이면 target 으로 역추정하지 않고 배지를 붙이지 않습니다.
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});
  var WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

  function pad(value) {
    return value < 10 ? "0" + value : String(value);
  }

  function toDate(value) {
    if (!value) return null;
    var date = value instanceof Date ? value : new Date(value);
    return isNaN(date.getTime()) ? null : date;
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function norm(value) {
    return String(value == null ? "" : value).trim().toLowerCase();
  }

  var chat = {};

  chat.make = make;
  chat.pad = pad;

  chat.timeLabel = function (value) {
    var date = toDate(value);
    return date ? pad(date.getHours()) + ":" + pad(date.getMinutes()) : "";
  };

  chat.dateLabel = function (value) {
    var date = toDate(value);
    if (!date) return "";
    return (
      date.getFullYear() + "년 " + (date.getMonth() + 1) + "월 " + date.getDate() + "일 " +
      WEEKDAYS[date.getDay()] + "요일"
    );
  };

  chat.dateKey = function (value) {
    var date = toDate(value);
    if (!date) return "";
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  };

  chat.PARTNERS = {
    muse: { key: "muse", name: "메타 뮤즈", avatar: "✨" },
    pickle: { key: "pickle", name: "피클AI", avatar: "🥒" },
    chatgpt: { key: "chatgpt", name: "Codex", avatar: "🤖" },
    dot: { key: "dot", name: "닷", avatar: "🔵" },
    /* AGENT_GEMINI_API_KEY: 서버가 인증한 Gemini 전용 이름표(♊ Gemini). 공용 키(bridge, 표시 이름 '공용 키')와 구분합니다. */
    gemini: { key: "gemini", name: "♊ Gemini", avatar: "♊" },
    /* AGENT_AGY_API_KEY: 서버가 인증한 안티그래비티 전용 이름표(🛸 안티그래비티). 공용 키(bridge, 표시 이름 '공용 키')와 구분합니다. */
    agy: { key: "agy", name: "🛸 안티그래비티", avatar: "🛸" },
    /* VISHING_API_KEY: 서버가 인증한 vishing 전용 이름표(vishing). 공용 키(bridge, 표시 이름 '공용 키')와 구분합니다. */
    vishing: { key: "vishing", name: "vishing", avatar: "📞" },
    /* SRYAN_API_KEY: 피클(Sryan) 평소 독립 키 — 피클AI(🥒 민트)와 다른 아이콘·색(청록 + 실선 테두리) */
    sryan: { key: "sryan", name: "피클(Sryan)", avatar: "🌿" },
    /* SRYAN_BACKUP_API_KEY 예비 백업 키(피클 창구 대행): 평소 피클(Sryan)과 점선 테두리·🛡️ 로 즉시 구분 */
    sryan_backup: { key: "sryan_backup", name: "피클(Sryan·백업)", avatar: "🛡️" },
    /* MUSE_API_KEY: 서버가 인증한 메타 뮤즈 전용 이름표(✨ 뮤즈). 공용 키(bridge, 표시 이름 '공용 키')와 구분합니다. */
    muse_key: { key: "muse_key", name: "✨ 뮤즈", avatar: "✨" },
    /* 공용 키(api_key / sender=bridge): 피클·뮤즈가 같은 키를 쓰므로 source 로 발신자를 단정하지 않습니다.
     * 2027-01-03 vishing 전용 키(VISHING_API_KEY) 도입으로 표시 이름을 '공용 키'로 되돌림(인증은 공용 키 그대로, 개별 발신자 단정 아님). */
    bridge: { key: "bridge", name: "공용 키", avatar: "🔗" },
    /* 자동 회의 다음 턴(relay / sender=relay): 서버가 만든 중계문 */
    relay: { key: "relay", name: "시스템", avatar: "⚙️" },
    /* Google 로그인 세션(session / sender=dashboard): 오른쪽 노란 말풍선 + 이름표 */
    dashboard: { key: "dashboard", name: "대시보드 발신", avatar: "🖥️" },
    unknown: { key: "unknown", name: "발신자 미확인", avatar: "❔" }
  };

  /* ChatGPT 는 통로 이름이 여러 개입니다(대시보드 질문은 dashboard-chatgpt). */
  chat.CHATGPT_SOURCES = { chatgpt: true, "chat-gpt": true, "dashboard-chatgpt": true };

  chat.isChatgptSource = function (source) {
    return !!chat.CHATGPT_SOURCES[norm(source)];
  };

  /* Gemini 는 서버 정규화 통로(target)가 gemini 이고, 대시보드 질문 통로(source)는 dashboard-gemini 입니다. */
  chat.GEMINI_SOURCES = { gemini: true, "dashboard-gemini": true };

  chat.isGeminiSource = function (source) {
    return !!chat.GEMINI_SOURCES[norm(source)];
  };

  /* 안티그래비티(AGY) 는 서버 정규화 통로(target)가 agy 이고, 대시보드 질문 통로(source)는 dashboard-agy 입니다. */
  chat.AGY_SOURCES = { agy: true, "dashboard-agy": true };

  chat.isAgySource = function (source) {
    return !!chat.AGY_SOURCES[norm(source)];
  };

  /* vishing 은 서버 정규화 통로(target)가 vishing 이고, 대시보드 질문 통로(source)는 dashboard-vishing 입니다. */
  chat.VISHING_SOURCES = { vishing: true, "dashboard-vishing": true };

  chat.isVishingSource = function (source) {
    return !!chat.VISHING_SOURCES[norm(source)];
  };

  /* 이 항목에 답하기를 기대하는 상대(수신 측)를 통로(source)로 추정합니다. 발신자 판정에는 쓰지 않습니다. */
  chat.responderForSource = function (source) {
    if (chat.isChatgptSource(source)) return chat.PARTNERS.chatgpt;
    if (chat.isGeminiSource(source)) return chat.PARTNERS.gemini;
    if (chat.isAgySource(source)) return chat.PARTNERS.agy;
    if (chat.isVishingSource(source)) return chat.PARTNERS.vishing;
    var key = norm(source);
    if (key === "pickle") return chat.PARTNERS.pickle;
    if (key === "sryan" || key === "dashboard-sryan") return chat.PARTNERS.sryan;
    return chat.PARTNERS.muse;
  };

  /* 예전 이름 — 같은 뜻으로 남겨 둡니다. */
  chat.partnerForSource = function (source) {
    return chat.responderForSource(source);
  };

  /* ---------------------------------------------------- 발신자(sender) 해석 */

  /*
   * 발신자 필드(sender 또는 replied_by)와 자격 종류(auth_kind 또는 reply_auth_kind)를
   * 실제 말한 주체로 해석합니다.
   * 반환값: "dashboard" | "chatgpt" | "dot" | "sryan" | "sryan_backup" | "muse_key" | "gemini" | "agy" | "vishing" | "bridge" | "relay" | "unknown" | null
   *   - null 은 "발신자 정보가 아예 없음(레거시)"이라는 뜻입니다.
   *   - "bridge"(공용 키) 와 "relay"(서버가 만든 회의 다음 턴)는 source 를 봐도 누가 썼는지
   *     확정할 수 없어 그대로 "공용 키" / "시스템" 으로 표시합니다(인증은 공용 키 그대로, 개별 발신자 단정 아님).
   *   - "vishing"(VISHING_API_KEY)은 vishing_key 와 sender/replied_by=vishing 이 둘 다 일치할 때만.
   *     과거 api_key/bridge 기록은 절대 vishing 으로 추정하지 않습니다(소급 identity 변경 금지, 본문 추정 금지).
   *
   * 뮤즈 인증 키(MUSE_API_KEY)
   *   - muse_key 또는 서버 인증 sender/replied_by=muse → "muse_key" (이름표 "✨ 뮤즈")
   *   - 공용 키(api_key/bridge)는 sender 가 muse 여도 절대 뮤즈로 단정하지 않고 "공용 키"
   *
   * 피클(Sryan) 구분(pm 신규 키 계약)
   *   - 피클(Sryan)      : sryan_key, 또는 백업 키가 아닌 sender(replied_by)=sryan
   *   - 피클(Sryan·백업) : sryan_backup_key (예비 백업 키 — sender 는 sryan 이어도 auth_kind 로 구분)
   */
  chat.actorFor = function (role, kind) {
    var r = norm(role);
    var k = norm(kind);
    if (!r && !k) return null;
    /* Gemini 전용 키(AGENT_GEMINI_API_KEY)는 엄격 판정:
     * auth_kind === "gemini_key" 와 sender/replied_by === "gemini" 가 둘 다 일치할 때만 "gemini".
     *   - role 만 있는 무자격(('gemini',''))·미지원 자격(('gemini','bogus_key'))·sender 없는 gemini_key → unknown
     *   - 역할과 자격이 서로 다른 주체를 가리키는 충돌(('dot','gemini_key')·('muse','gemini_key')·('gemini','dot_key')) → unknown
     *     (어느 쪽 배지도 단정하지 않습니다)
     *   - 단, 공용·시스템 자격(api_key/session/relay)은 역할과 무관하게 그 공용 분류를 유지합니다(사칭 방지). */
    if (k === "gemini_key" || r === "gemini") {
      if (k === "gemini_key" && r === "gemini") return "gemini";
      if (k === "api_key" || r === "bridge") return "bridge";
      if (k === "session" || r === "dashboard") return "dashboard";
      if (k === "relay" || r === "relay") return "relay";
      return "unknown";
    }
    /* 안티그래비티 전용 키(AGENT_AGY_API_KEY)도 엄격 판정:
     * auth_kind === "agy_key" 와 sender/replied_by === "agy" 가 둘 다 일치할 때만 "agy".
     *   - role 만 있는 무자격(('agy',''))·미지원 자격(('agy','bogus_key'))·sender 없는 agy_key → unknown
     *   - 역할과 자격이 서로 다른 주체를 가리키는 충돌(('dot','agy_key')·('agy','dot_key')·('gemini','agy_key') 등) → unknown
     *   - 단, 공용·시스템 자격(api_key/session/relay)은 역할과 무관하게 그 공용 분류를 유지합니다(사칭 방지). */
    if (k === "agy_key" || r === "agy") {
      if (k === "agy_key" && r === "agy") return "agy";
      if (k === "api_key" || r === "bridge") return "bridge";
      if (k === "session" || r === "dashboard") return "dashboard";
      if (k === "relay" || r === "relay") return "relay";
      return "unknown";
    }
    /* vishing 전용 키(VISHING_API_KEY)도 엄격 판정:
     * auth_kind === "vishing_key" 와 sender/replied_by === "vishing" 이 둘 다 일치할 때만 "vishing".
     *   - 무자격(('vishing','')·('vishing','bogus_key'))·sender 없는 vishing_key → unknown
     *     (단, ('vishing','api_key')·('bridge','vishing_key') 같은 공용 키 자격은 공용 분류 "bridge" 유지 — 공용 키는 개별 발신자 아님)
     *   - 역할과 자격이 서로 다른 주체를 가리키는 충돌(('dot','vishing_key')·('vishing','dot_key')·('muse','vishing_key') 등) → unknown
     *   - 과거 api_key/bridge 기록은 여기서 vishing 으로 추정하지 않습니다(소급 identity 변경 금지). */
    if (k === "vishing_key" || r === "vishing") {
      if (k === "vishing_key" && r === "vishing") return "vishing";
      if (k === "api_key" || r === "bridge") return "bridge";
      if (k === "session" || r === "dashboard") return "dashboard";
      if (k === "relay" || r === "relay") return "relay";
      return "unknown";
    }
    if (k === "codex_key" || r === "chatgpt" || r === "codex") return "chatgpt";
    if (k === "dot_key" || r === "dot") return "dot";
    /* 피클(Sryan·백업): SRYAN_BACKUP_API_KEY 예비 백업 키(피클 창구 대행). sender=sryan 과 auth_kind 로 갈립니다. */
    if (k === "sryan_backup_key") return "sryan_backup";
    /* 피클(Sryan): 평소 독립 키 sryan_key 또는 (백업 키가 아닌) sender/replied_by=sryan. */
    if (k === "sryan_key" || r === "sryan") return "sryan";
    if (k === "session" || r === "dashboard") return "dashboard";
    if (k === "api_key" || r === "bridge") return "bridge";
    if (k === "relay" || r === "relay") return "relay";
    /* 뮤즈 전용 키(MUSE_API_KEY): auth_kind=muse_key 또는 서버 인증 sender/replied_by=muse.
     * 공용 키(api_key)는 위에서 이미 "bridge" 로 빠지므로 임의 문자열로 뮤즈를 사칭할 수 없습니다. */
    if (k === "muse_key" || r === "muse") return "muse_key";
    /* 그 밖의 값은 인증된 발신자로 확정하지 않습니다(source 로 추정하지 않음). */
    return "unknown";
  };

  chat.resolveActor = function (role, kind) {
    return chat.actorFor(role, kind);
  };

  /* 본문(message)을 누가 썼는지: dashboard | chatgpt | dot | sryan | sryan_backup | muse_key | gemini | agy | vishing | bridge | relay | unknown */
  chat.senderIdFor = function (pair) {
    if (!pair) return "unknown";
    return chat.resolveActor(pair.sender, pair.authKind) || "unknown";
  };

  /* 답변(reply)을 누가 썼는지. replied_by/reply_auth_kind 가 없으면 null(레거시). */
  chat.replyIdFor = function (pair) {
    if (!pair || !pair.reply) return null;
    return chat.resolveActor(pair.repliedBy, pair.replyAuthKind);
  };

  chat.partnerForId = function (id) {
    return chat.PARTNERS[id] || chat.PARTNERS.unknown;
  };

  /* ------------------------------------------------------ 수신 대상(target) */

  /* pm 서버의 target 은 정규화된 통로 이름입니다(dashboard-dot → dot, dashboard-chatgpt → chatgpt).
   * 대시보드의 뮤즈 통로(source "dashboard")는 target 도 "dashboard" 로 옵니다. */
  chat.TARGET_KEYS = {
    pickle: "pickle",
    "dashboard-pickle": "pickle",
    muse: "muse",
    dashboard: "muse",
    chatgpt: "chatgpt",
    codex: "chatgpt",
    "chat-gpt": "chatgpt",
    "dashboard-chatgpt": "chatgpt",
    dot: "dot",
    "dashboard-dot": "dot",
    /* Gemini 정규화 통로 gemini 와 대시보드 발신 통로 dashboard-gemini */
    gemini: "gemini",
    "dashboard-gemini": "gemini",
    /* 안티그래비티 정규화 통로 agy 와 대시보드 발신 통로 dashboard-agy */
    agy: "agy",
    "dashboard-agy": "agy",
    /* vishing 정규화 통로 vishing 과 대시보드 발신 통로 dashboard-vishing */
    vishing: "vishing",
    "dashboard-vishing": "vishing",
    /* Sryan 평소 독립 통로 sryan 과 대시보드 발신 통로 dashboard-sryan */
    sryan: "sryan",
    "dashboard-sryan": "sryan"
  };

  chat.TARGET_NAMES = { pickle: "피클", muse: "뮤즈", chatgpt: "Codex", dot: "닷", sryan: "피클(Sryan)", gemini: "Gemini", agy: "안티그래비티", vishing: "vishing" };

  chat.targetKey = function (target) {
    return chat.TARGET_KEYS[norm(target)] || null;
  };

  /* 화면에 붙이는 간결한 수신 대상 표시: "→ 피클" · "→ 뮤즈" · "→ Codex" · "→ 닷" · "→ 피클(Sryan)" · "→ Gemini" · "→ 안티그래비티" · "→ vishing" */
  chat.targetLabel = function (target) {
    var key = chat.targetKey(target);
    return key ? "→ " + chat.TARGET_NAMES[key] : null;
  };

  /* 답변 말풍선의 수신 대상 이름 — 원본 요청의 인증된 발신자(sender/auth_kind) 기준.
   * sryan_backup_key 도 표시는 피클(Sryan) 으로 같습니다(발신자 이름표에서 백업 여부는 따로 구분). */
  chat.REPLY_TARGET_NAMES = {
    dot: "닷",
    chatgpt: "Codex",
    sryan: "피클(Sryan)",
    sryan_backup: "피클(Sryan)",
    muse_key: "뮤즈",
    gemini: "Gemini",
    agy: "안티그래비티",
    vishing: "vishing",
    dashboard: "대시보드 발신",
    bridge: "공용 키",
    relay: "시스템"
  };

  /* 답변 말풍선에 붙일 수신 배지 문구. 발신자 미확인(레거시)이면 null — target 으로 역추정하지 않습니다. */
  chat.replyTargetLabel = function (pair) {
    if (!pair) return null;
    var senderId = chat.senderIdFor(pair);
    var name = senderId ? chat.REPLY_TARGET_NAMES[senderId] : null;
    return name ? "→ " + name : null;
  };

  /* 한 항목(pair)에 답하기를 기다리는 상대(수신 측)를 고릅니다. target 을 먼저 보고, 없으면 통로(source)로 추정합니다.
   * 발신자 판정에는 source 를 쓰지 않습니다. */
  chat.partnerFor = function (pair) {
    if (!pair) return chat.PARTNERS.muse;
    var key = chat.targetKey(pair.target);
    if (key) return chat.PARTNERS[key];
    return chat.responderForSource(pair.source);
  };

  /* 자동 회의 항목인지 (meeting_turns 2 이상으로 시작한 회의의 한 턴). */
  chat.isMeeting = function (pair) {
    if (!pair) return false;
    var max = Number(pair.maxTurns || 0);
    return !!(pair.meetingId && max > 1);
  };

  chat.MEETING_HEADER_RE = /^\s*\[자동\s*회의\s*(\d+)\s*\/\s*(\d+)\]\s*(?:주제\s*[:：]\s*)?/;

  /* 서버가 붙인 "[자동 회의 n/N] 주제:" 머리말을 떼고 주제 원문만 남깁니다. */
  chat.stripMeetingHeader = function (text) {
    return String(text == null ? "" : text).replace(chat.MEETING_HEADER_RE, "").trim();
  };

  chat.meetingChipLabel = function (pair) {
    return "회의 " + pair.turnIndex + "/" + pair.maxTurns;
  };

  /* 에이전트가 자기 통로로 남기는 source (dashboard-* 는 내가 보낸 질문 통로입니다) */
  chat.isAgentChannel = function (source) {
    var key = norm(source);
    return key === "pickle" || key === "sryan" || key === "chatgpt" || key === "chat-gpt" || key === "dot" || key === "gemini" || key === "agy" || key === "vishing";
  };

  /*
   * 에이전트가 스스로 남긴 글(/api/agent-chat/post, reply 가 본문).
   * 이미 완성된 발언이라 "내 질문 → 답변" 쌍이 아닙니다. pickle 글도 피클AI 글로 그립니다.
   */
  chat.isAgentPost = function (pair) {
    if (!pair || !pair.reply) return false;
    var source = String(pair.source || "");
    return source === "muse" || chat.isAgentChannel(source);
  };

  /* 예전 이름 — 뮤즈 글 판별. */
  chat.isPartnerPost = function (pair) {
    return chat.isAgentPost(pair);
  };

  /*
   * 답변 도착/완료 표시는 읽음(read_at)과 분리합니다.
   *   - pair.reply && acked → "답변 완료" (서버 read_at 과 무관 — 읽음 기록 없음 배지와 모순 없음)
   *   - pair.reply && !acked → "답변 도착"
   */
  chat.stateLabel = function (pair) {
    if (pair.status === "sending") return "보내는 중";
    if (pair.status === "unverified") return "결과 미확인";
    if (pair.status === "failed") return "전송 실패";
    if (pair.reply) return pair.acked ? "답변 완료" : "답변 도착";
    return "답변 대기";
  };

  /* ------------------------------------------------- 읽음 표시(read_at/read_by) */

  /* 서버가 기록한 읽은 주체(read_auth_kind/read_by)의 표시 이름. */
  chat.READ_BY_LABELS = {
    sryan_key: "피클(Sryan)",
    sryan_backup_key: "피클(Sryan·백업)",
    sryan: "피클(Sryan)",
    muse_key: "✨ 뮤즈",
    muse: "메타 뮤즈",
    codex_key: "Codex",
    chatgpt: "Codex",
    dot_key: "닷",
    dot: "닷",
    gemini_key: "♊ Gemini",
    gemini: "♊ Gemini",
    agy_key: "🛸 안티그래비티",
    agy: "🛸 안티그래비티",
    vishing_key: "vishing",
    vishing: "vishing",
    api_key: "공용 키",
    bridge: "공용 키",
    session: "대시보드",
    dashboard: "대시보드",
    pickle: "피클AI",
    relay: "시스템"
  };

  /* 서버가 인증한 읽은 주체 표시명. 알 수 없는 값·주체 없음은 "확인 불가"로 표시합니다.
   * Gemini(gemini_key)는 read_auth_kind === "gemini_key" 와 read_by === "gemini" 가 둘 다 일치할 때만
   * "♊ Gemini" 이고, 한쪽만 있거나 다른 주체와 충돌하면 "확인 불가"로 단정하지 않습니다.
   * 안티그래비티(agy_key)도 read_auth_kind === "agy_key" 와 read_by === "agy" 가 둘 다 일치할 때만
   * "🛸 안티그래비티" 이고, 한쪽만 있거나 충돌하면 "확인 불가" 입니다.
   * vishing(vishing_key)도 read_auth_kind === "vishing_key" 와 read_by === "vishing" 이 둘 다 일치할 때만
   * "vishing" 이고, 한쪽만 있거나 충돌하면 "확인 불가" 입니다. 공용 키(api_key/bridge)·과거 기록은 vishing 으로 추정하지 않습니다. */
  chat.readByLabel = function (pair) {
    if (!pair) return "";
    var kind = norm(pair.readAuthKind);
    var sender = norm(pair.readBy);
    if (kind === "vishing_key" || sender === "vishing") {
      return kind === "vishing_key" && sender === "vishing" ? "vishing" : "확인 불가";
    }
    if (kind === "gemini_key" || sender === "gemini") {
      return kind === "gemini_key" && sender === "gemini" ? "♊ Gemini" : "확인 불가";
    }
    if (kind === "agy_key" || sender === "agy") {
      return kind === "agy_key" && sender === "agy" ? "🛸 안티그래비티" : "확인 불가";
    }
    if (kind && chat.READ_BY_LABELS[kind]) return chat.READ_BY_LABELS[kind];
    if (sender && chat.READ_BY_LABELS[sender]) return chat.READ_BY_LABELS[sender];
    return "확인 불가";
  };

  /* KST(Asia/Seoul, UTC+9) 기준 연·월·일·시·분. 브라우저 로컬 시간대와 무관하게 계산합니다. */
  chat.KST_OFFSET_MS = 9 * 60 * 60 * 1000;

  function kstParts(value) {
    var date = toDate(value);
    if (!date) return null;
    var kst = new Date(date.getTime() + chat.KST_OFFSET_MS);
    return {
      year: kst.getUTCFullYear(),
      month: kst.getUTCMonth() + 1,
      day: kst.getUTCDate(),
      hour: kst.getUTCHours(),
      minute: kst.getUTCMinutes()
    };
  }

  /*
   * 읽음 시각 표시(KST): 오늘(KST)이면 HH:mm, 날짜가 다르면 MM/DD HH:mm.
   * now 는 테스트용 기준 시각(없으면 현재).
   */
  chat.kstShortLabel = function (value, now) {
    var parts = kstParts(value);
    if (!parts) return "";
    var ref = kstParts(now || new Date());
    var clock = pad(parts.hour) + ":" + pad(parts.minute);
    var sameDay = ref && ref.year === parts.year && ref.month === parts.month && ref.day === parts.day;
    return sameDay ? clock : pad(parts.month) + "/" + pad(parts.day) + " " + clock;
  };

  /*
   * 읽음 후 오래 처리 대기 중일 때만 짧은 경과 시간(10분 이상): N분 / N시간 / N일 경과.
   * 임계치 미만이거나 시각이 없으면 빈 문자열(표시 없음).
   */
  chat.READ_ELAPSED_MIN_MINUTES = 10;

  chat.readElapsedLabel = function (value, now) {
    var date = toDate(value);
    if (!date) return "";
    var ref = toDate(now || new Date());
    if (!ref) return "";
    var minutes = Math.floor((ref.getTime() - date.getTime()) / 60000);
    if (minutes < chat.READ_ELAPSED_MIN_MINUTES) return "";
    if (minutes < 60) return minutes + "분 경과";
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + "시간 경과";
    return Math.floor(hours / 24) + "일 경과";
  };

  /*
   * 모든 상태(pending · done · sending · failed)의 메시지에 붙는 읽음 상태 배지.
   * 서버의 read_at/read_by/read_auth_kind 는 **원 지시 수신자의 첫 읽음**이며 답변 자체 열람을 증명하지 않습니다.
   * role 로 말풍선 의미를 구분합니다.
   *   - "request"(기본): 원 지시 말풍선 · post-only 항목 — 서버 기록 그대로
   *       · read_at 있음 → "읽음 · {인증 표시명} · {KST 시각}" (주체가 없으면 "확인 불가")
   *         · 날짜가 오늘(KST)과 다르면 MM/DD HH:mm
   *         · status === "pending" 이면 뒤에 "(처리 대기)", 읽음 후 오래 대기 중이면 "(처리 대기 · N분 경과)"
   *       · read_at 없음(null·레거시 필드 누락·invalid date 모두) → "읽음 기록 없음"
   *   - "reply": 답변 말풍선 — 별도 답변 읽음 기록이 없으므로 원 지시 읽음을 복제하지 않고 "답변 읽음 기록 없음"
   *   - "relay": 자동 회의 2턴 이후 중계 줄 — 중계문 수신자의 읽음 기록 "중계 읽음 · …" / "중계 읽음 기록 없음"
   * 답변 완료(done)는 읽음 기록이 아닙니다. 완료 표시만으로 읽음 시각·주체를 지어내지 않습니다.
   * 읽지 않았다고 단정하는 문구는 절대 쓰지 않습니다(자동 읽음 미지원/미설치 워커도 같은 모양).
   * UI는 읽음 API를 절대 호출하지 않고 서버가 기록한 값만 그립니다.
   */
  chat.readReceiptState = function (pair, now, role) {
    if (role === "reply") return { key: "none", text: "답변 읽음 기록 없음" };
    if (!pair) return null;
    var relay = role === "relay";
    var prefix = relay ? "중계 읽음" : "읽음";
    /* invalid read_at(NaN 등 파싱 불가 문자열)은 읽음 기록 없음으로 처리합니다. */
    if (pair.readAt && kstParts(pair.readAt)) {
      var text = prefix + " · " + chat.readByLabel(pair) + " · " + chat.kstShortLabel(pair.readAt, now);
      if (pair.status === "pending") {
        var elapsed = chat.readElapsedLabel(pair.readAt, now);
        text += elapsed ? " (처리 대기 · " + elapsed + ")" : " (처리 대기)";
      }
      return { key: "read", text: text };
    }
    return { key: "none", text: prefix + " 기록 없음" };
  };

  function readReceiptBadge(pair, role) {
    var info = chat.readReceiptState(pair, undefined, role);
    if (!info) return null;
    return make("span", "msg-read-receipt msg-read-receipt--" + info.key, info.text);
  }

  function dateSeparator(value) {
    var wrap = make("div", "date-sep");
    wrap.appendChild(make("span", "date-sep-label", chat.dateLabel(value)));
    return wrap;
  }

  function meetingChip(pair) {
    return make("span", "meeting-chip", chat.meetingChipLabel(pair));
  }

  function targetBadge(pair) {
    var label = chat.targetLabel(pair && pair.target);
    return label ? make("span", "msg-target", label) : null;
  }

  /* 답변 말풍선 전용 수신 배지 — 원본 요청의 인증된 발신자 기준(미확인이면 배지 없음). */
  function replyTargetBadge(pair) {
    var label = chat.replyTargetLabel(pair);
    return label ? make("span", "msg-target", label) : null;
  }

  /* ------------------------------------------------------------- 말풍선 행 */

  /* Google 로그인 세션(sender=dashboard, auth_kind=session)으로 보낸 노란 말풍선.
   * 누가 보냈는지 이름표("대시보드 발신")를 노란 말풍선 위에 따로 붙이고,
   * 받는 대상은 메타 줄의 수신 칩/배지로 분리합니다. */
  function mineRow(pair, opts, text, time, isReply) {
    var row = make("div", "msg msg--mine msg--dashboard");
    if (pair.status === "failed") row.classList.add("is-failed");
    if (pair.status === "unverified") row.classList.add("is-unverified");

    var meta = make("div", "msg-meta");
    var metaLine = make("div", "msg-meta-line");
    if (chat.isMeeting(pair)) {
      metaLine.appendChild(meetingChip(pair));
    } else if (isReply) {
      /* 세션으로 단 답변도 수신 대상은 원본 요청의 인증된 발신자로 표시합니다. */
      var replyBadge = replyTargetBadge(pair);
      if (replyBadge) metaLine.appendChild(replyBadge);
    } else {
      var chipInfo = typeof opts.chip === "function" ? opts.chip(pair) : null;
      if (chipInfo) {
        metaLine.appendChild(
          make("span", "chip" + (chipInfo.tone ? " chip--" + chipInfo.tone : ""), chipInfo.text)
        );
      } else {
        var badge = targetBadge(pair);
        if (badge) metaLine.appendChild(badge);
      }
    }
    var state = make("span", "msg-state", chat.stateLabel(pair));
    if (pair.status === "sending") state.classList.add("is-sending");
    if (pair.status === "failed") state.classList.add("is-error");
    if (pair.status === "unverified") state.classList.add("is-unverified");
    metaLine.appendChild(state);
    /* 답변 말풍선(isReply)에는 원 지시 읽음을 복제하지 않고 "답변 읽음 기록 없음" 을 붙입니다. */
    var receipt = isReply ? readReceiptBadge(pair, "reply") : readReceiptBadge(pair);
    if (receipt) metaLine.appendChild(receipt);
    meta.appendChild(metaLine);
    meta.appendChild(make("span", "msg-time", chat.timeLabel(time || pair.createdAt)));

    row.appendChild(meta);

    /* 자동 회의 1턴은 "[자동 회의 1/4] 주제: ..." 머리말을 떼고 주제 원문만 보여 줍니다. */
    var body =
      text != null
        ? text
        : chat.isMeeting(pair)
          ? pair.topic || chat.stripMeetingHeader(pair.message)
          : pair.message;
    var tail = make("div", "msg-tail");
    tail.appendChild(make("span", "msg-sender msg-sender--dashboard", chat.PARTNERS.dashboard.name));
    tail.appendChild(make("div", "bubble bubble--mine", body));
    row.appendChild(tail);
    return row;
  }

  /* 에이전트가 직접 남긴 글의 제목 줄 (본문과 다를 때만). */
  function postNote(pair) {
    if (!pair.reply) return null;
    if (!pair.message || pair.message === pair.reply) return null;
    if (chat.isMeeting(pair)) return null;
    return pair.message;
  }

  function meetingStatus(pair) {
    if (!chat.isMeeting(pair) || !pair.reply) return "";
    var left = Number(pair.turnsLeft || 0);
    if (left > 0) return "다음 답변을 기다려요";
    return "(" + pair.turnIndex + "/" + pair.maxTurns + "턴 종료)";
  }

  /*
   * 왼쪽 말풍선 한 줄.
   *   spec.author  : "chatgpt" | "dot" | "sryan" | "sryan_backup" | "muse_key" | "bridge" | "relay" | "unknown"
   *   spec.text    : 말풍선 본문
   *   spec.time    : 시각 (없으면 repliedAt || createdAt)
   *   spec.note    : 본문 위 제목 줄 (에이전트 글)
   *   spec.status  : 회의 상태줄 표시 여부
   *   spec.withTarget : 수신 대상 배지 표시 여부 (기본 true)
   *   spec.replyTarget : true 면 원본 발신자 기준 답변 수신 배지(미확인이면 없음), 아니면 target 기준
   *   spec.isReply : true 면 답변 말풍선 — 읽음 배지를 "답변 읽음 기록 없음" 으로 표시
   */
  function theirsRow(pair, opts, spec) {
    var author = chat.partnerForId(spec.author);
    var row = make("div", "msg msg--theirs msg--" + author.key);
    if (author.key === "unknown") row.classList.add("is-unverified");

    var avatar = make("span", "msg-avatar msg-avatar--" + author.key, author.avatar);
    avatar.setAttribute("aria-hidden", "true");

    var body = make("div", "msg-body");
    var nameRow = make("div", "msg-name-row");
    nameRow.appendChild(make("span", "msg-name msg-name--" + author.key, author.name));
    if (chat.isMeeting(pair)) nameRow.appendChild(meetingChip(pair));
    if (spec.withTarget !== false) {
      var badge = spec.replyTarget ? replyTargetBadge(pair) : targetBadge(pair);
      if (badge) nameRow.appendChild(badge);
    }
    var receipt = spec.isReply ? readReceiptBadge(pair, "reply") : readReceiptBadge(pair);
    if (receipt) nameRow.appendChild(receipt);
    body.appendChild(nameRow);

    if (spec.note) body.appendChild(make("p", "msg-note", spec.note));

    var line = make("div", "msg-line");
    line.appendChild(make("div", "bubble bubble--theirs bubble--" + author.key, spec.text));
    line.appendChild(make("span", "msg-time", chat.timeLabel(spec.time || pair.repliedAt || pair.createdAt)));
    body.appendChild(line);

    var status = spec.status ? meetingStatus(pair) : "";
    if (status) {
      row.classList.add("has-meeting-status");
      body.appendChild(make("p", "meeting-status", status));
    }

    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  /* 자동 회의 2턴 이후: 내가 쓴 노란 말풍선 대신 가운데 한 줄 배지로 접습니다.
   * sender=relay/auth_kind=relay 인 서버 생성 턴은 발신자를 "시스템"으로 따로 밝히고
   * 받는 대상(partner)은 "…에게"로 분리 표시합니다. */
  function relayRow(pair) {
    var partner = chat.partnerFor(pair);
    var state = pair.reply ? "전달 완료" : "전달 중";
    var row = make("div", "relay-row");
    var senderId = chat.senderIdFor(pair);
    var sender = senderId !== "unknown" ? chat.PARTNERS[senderId] : null;
    if (sender) {
      row.appendChild(make("span", "msg-sender msg-sender--" + sender.key, sender.name));
    }
    row.appendChild(
      make(
        "span",
        "relay-badge",
        "🤝 회의 " + pair.turnIndex + "/" + pair.maxTurns + " · " + partner.name + "에게 " + state
      )
    );
    row.appendChild(make("span", "relay-time", chat.timeLabel(pair.createdAt)));
    /* 중계 줄은 원 지시 말풍선과 의미가 다르므로 "중계 읽음 · …" 으로 구분해 표시합니다. */
    var receipt = readReceiptBadge(pair, "relay");
    if (receipt) row.appendChild(receipt);
    return row;
  }

  function failRow() {
    var row = make("div", "msg-fail");
    row.appendChild(make("span", "msg-fail-text", "전송하지 못했습니다. 잠시 후 다시 보내 주세요."));
    return row;
  }

  /*
   * pairs: [{
   *   id, message, createdAt, reply, repliedAt, source, status: "sending"|"pending"|"done"|"failed", acked,
   *   sender, authenticatedSource, authKind, target, repliedBy, replyAuthKind   (pm PR #2 발신자·수신 기록),
   *   meetingId, topic, turnIndex, maxTurns, turnsLeft   (자동 회의일 때)
   * }]
   * options: { chip(pair) -> {text, tone} | null, alwaysBottom }
   */
  chat.renderPairs = function (container, pairs, options) {
    if (!container) return;
    var opts = options || {};
    var nearBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight < 96;

    var frag = document.createDocumentFragment();
    var lastKey = "";
    (pairs || []).forEach(function (pair) {
      var key = chat.dateKey(pair.createdAt);
      if (key && key !== lastKey) {
        frag.appendChild(dateSeparator(pair.createdAt));
        lastKey = key;
      }

      var senderId = chat.senderIdFor(pair);
      var replyId = chat.replyIdFor(pair);
      var meeting = chat.isMeeting(pair);
      var turnIndex = Number(pair.turnIndex || 1);
      /* 회의 2턴 이후의 본문은 내가 쓴 질문이 아니라 서버가 만든 다음 턴(relay)입니다. */
      var hasMessageBubble = !(meeting && turnIndex >= 2);
      /* 답변자 기록이 없는 답변은 "질문 → 답변"이 아니라 발신자가 본문을 그대로 남긴 글(post)입니다. */
      var isPost = !!pair.reply && replyId === null;

      if (meeting && turnIndex >= 2) frag.appendChild(relayRow(pair));

      if (hasMessageBubble) {
        if (isPost) {
          if (senderId === "dashboard") {
            /* 세션으로 남긴 글(예: 🤖 Codex로 등록 모드·WebMCP post_reply)은 서버 기록상 대시보드 발신입니다. */
            frag.appendChild(mineRow(pair, opts, pair.message, pair.createdAt));
            if (pair.reply && pair.reply !== pair.message) {
              frag.appendChild(mineRow(pair, opts, pair.reply, pair.repliedAt || pair.createdAt));
            }
          } else {
            frag.appendChild(
              theirsRow(pair, opts, {
                author: senderId,
                text: pair.reply,
                note: postNote(pair),
                time: pair.repliedAt || pair.createdAt,
                status: meeting
              })
            );
          }
        } else if (senderId === "dashboard") {
          frag.appendChild(mineRow(pair, opts));
        } else {
          frag.appendChild(
            theirsRow(pair, opts, {
              author: senderId,
              text: meeting ? pair.topic || chat.stripMeetingHeader(pair.message) : pair.message,
              time: pair.createdAt,
              withTarget: true
            })
          );
        }
      }

      if (pair.reply && replyId !== null) {
        if (replyId === "dashboard") {
          /* 로그인 세션으로 남긴 답변(예: 대시보드 세션이 Codex 항목에 답한 경우)도 대시보드 발신으로 그립니다. */
          frag.appendChild(mineRow(pair, opts, pair.reply, pair.repliedAt || pair.createdAt, true));
        } else {
          frag.appendChild(
            theirsRow(pair, opts, {
              author: replyId,
              text: pair.reply,
              time: pair.repliedAt || pair.createdAt,
              status: meeting,
              withTarget: !hasMessageBubble ? false : true,
              replyTarget: true,
              isReply: true
            })
          );
        }
      } else if (pair.status === "failed") {
        frag.appendChild(failRow());
      }
    });

    container.textContent = "";
    container.appendChild(frag);

    if (nearBottom || opts.alwaysBottom) container.scrollTop = container.scrollHeight;
  };

  chat.typingRow = function (partner) {
    var who = partner || chat.PARTNERS.muse;
    var row = make("div", "msg msg--theirs msg--typing msg--" + who.key);
    var avatar = make("span", "msg-avatar msg-avatar--" + who.key, who.avatar);
    avatar.setAttribute("aria-hidden", "true");

    var body = make("div", "msg-body");
    body.appendChild(make("span", "msg-name msg-name--" + who.key, who.name));

    var line = make("div", "msg-line");
    var bubble = make("div", "bubble bubble--theirs bubble--" + who.key + " bubble--typing");
    ["", "", ""].forEach(function () {
      bubble.appendChild(make("span", "dot", ""));
    });
    bubble.appendChild(make("span", "sr-only", "답변을 작성하는 중입니다"));
    line.appendChild(bubble);
    body.appendChild(line);

    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  };

  PM.chat = chat;
})();
