/*
 * 비서실 작업 현황판 (읽기 전용) — UX 2차: 간결한 작업 리스트 + 카드 탭 → 작업 flow.
 *
 * Ryan 직접 지시(현황판 UX 2차, 정정 포함):
 *  - 첫 화면: 어떤 작업이 있는지 간결한 리스트(한 작업 1카드 · 짧은 제목 1줄 말줄임 · 담당 AI · 상태 ·
 *    경과/최근 갱신 KST · 대기 우선/주의 우선). 상단 핵심 수치는 작게 한 줄, AI/상태 필터는 접기(토글).
 *  - 카드 탭(터치/클릭/Enter/Space) → 작업 flow 뷰(모바일 하단 시트 / PC 우측 패널).
 *    · 주 내용은 '실제 업무 단계'(assets/taskflow.js): 계획 단계(순서 · label · 담당)와 각 단계의
 *      실제 상태/변경 시간(KST)/근거. 현재 운영 feed에는 계획·단계 보고가 없으므로
 *      '계획/작업 단계 미보고'로 명시하고, 추정·가짜 stage·임의 %를 표시하지 않습니다.
 *    · 향후 상태 이벤트 도식(stage diagram) 자리는 placeholder 이며, 실제 단계 이벤트가 있으면 채웁니다.
 *    · 지시→읽음→답변 타임라인은 접힌(collapsible) 보조 기록으로 분리합니다(원문·관련 ID·답변).
 *  - 데이터: GET /api/agent-chat/feed?limit=200 한 번의 읽기 응답만 사용. 탭을 열 때 1회,
 *    '새로고침' 버튼으로 1회. 자동 데이터 폴링 없음(경과·stale 표시용 UI 전용 시계만).
 *    새 API · 서버/Render/키/기록 변경 · 모델 호출 없음.
 *  - feed 항목의 `taskflow` 투영(pm PR #7 계약 `pm-web/taskflow/1`)을 실제 reducer 로 소비:
 *    `PM.taskflow.registerPlan` → 각 이벤트 `PM.taskflow.recordStageEvent` 순서로 재구성한 상태로
 *    작업 flow 를 렌더합니다. 투영이 없거나 깨진 항목은 합성하지 않고 '미보고'로 남깁니다.
 *  - 표시 원칙(서버 feed에 실제로 기록된 필드만): '답변 완료'는 실제 reply(공백 아닌 문자열)가 있는 항목만,
 *    status=done 이지만 reply 가 없는 항목은 '종료 기록만 있음(답변 없음)'. 읽음은 read_at 유무로만 구분.
 *    ACK 는 별도 작은 배지. 응답 완료율은 답변 대상만 분모로 하고 조회 전체는 별도 표기.
 *    malformed feed 응답은 조회 오류로 표시하고 이전 성공 데이터를 보존합니다(정확한 [] 만 0건).
 *    공용 키(api_key/bridge) 발신은 표시 이름 '공용 키'로 표시합니다(2027-01-03 vishing 전용 키 도입으로
 *    공용 키는 개별 발신자를 단정하지 않는 '공용 키' 표시로 되돌림). vishing 전용 표시(📞 vishing)는
 *    vishing_key 인증과 sender/발신자 vishing 이 일치하는 항목에만 붙습니다. 민감 내용은 목록에서 짧은 발췌(48자,
 *    URL은 '(링크)')로 최소 표시하고 원문은 보조 기록에서만 보여 줍니다.
 *    모든 텍스트 삽입은 textContent 로만 합니다(HTML 안전 이스케이프).
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});

  var FEED_LIMIT = 200;
  var ATTENTION_MS = 30 * 60 * 1000;
  var STALE_DEFAULT_MS = 2 * 60 * 1000;
  var CLOCK_DEFAULT_MS = 30 * 1000;
  var EXCERPT_MAX = 48;
  /* 정확도 보완(msg_620867cf43f84b5abdd3): 정확한 접두사 '[보류/미실행]' 로 시작할 때만 업무 상태 주의 배지. */
  var HELD_PREFIX = "[보류/미실행]";
  var HELD_LABEL = "보류/미실행";

  var ACTIVE_TARGETS = [
    { key: "muse", icon: "✨", label: "메타 뮤즈" },
    { key: "pickle", icon: "🥒", label: "피클AI" },
    { key: "sryan", icon: "🌿", label: "서브 피클" },
    { key: "chatgpt", icon: "🤖", label: "Codex" },
    { key: "dot", icon: "🔵", label: "닷" },
    /* Gemini 그룹은 작업 현황판의 표시·필터 전용(읽기 전용, 발송 없음).
     * 대시보드 발송 gate(dashboard.js GEMINI_TARGET_READY)와 무관하게 서버 feed 에 target=gemini 항목이
     * 있으면 그룹/필터로 표시할 수 있도록 항상 포함합니다. */
    { key: "gemini", icon: "♊", label: "Gemini" },
    /* 안티그래비티(AGY) 그룹도 작업 현황판의 표시·필터 전용(읽기 전용, 발송 없음).
     * 대시보드 발송 gate(dashboard.js AGY_TARGET_READY)와 무관하게 서버 feed 에 target=agy 항목이
     * 있으면 그룹/필터로 표시할 수 있도록 항상 포함합니다. */
    { key: "agy", icon: "🛸", label: "안티그래비티" },
    /* vishing 그룹도 표시·필터 전용(읽기 전용, 발송 없음). 서버 feed 에 target=vishing/dashboard-vishing
     * 항목이 있으면 그룹/필터로 표시합니다(과거 api_key/bridge 기록은 vishing 으로 추정하지 않음). */
    { key: "vishing", icon: "📞", label: "vishing" }
  ];

  var EXTRA_TARGET_LABELS = {
    "agent-room": { icon: "🤝", label: "에이전트 회의" },
    "agent-chat": { icon: "💬", label: "에이전트 채팅" },
    "__none__": { icon: "❔", label: "대상 미기록" }
  };

  var STATUS_FILTERS = ["all", "pending", "pending-read", "pending-unread", "done", "done-no-reply", "acked"];
  var STATUS_FILTER_LABELS = {
    all: "전체 작업",
    pending: "대기 전체",
    done: "답변 완료",
    "done-no-reply": "종료 기록만 있음(답변 없음)",
    "pending-read": "읽음 · 답변 대기",
    "pending-unread": "읽음 기록 없음 · 대기",
    acked: "ACK 확인"
  };

  var board = {};
  var els = {};
  var ctx = null;
  var mounted = false;
  var keyListenerAttached = false;

  var items = [];
  var lastFetchedAt = null; /* ms */
  var serverGeneratedAt = null;
  var loading = false;
  var loadError = null;
  var statusFilter = "all";
  var targetFilter = "all";
  var selectedId = null;
  var requestSeq = 0;
  var filterOpen = false;
  var recordOpen = false;
  var lastTrigger = null;
  var flowState = null;

  /* UI 전용 시계 — 네트워크·AI 호출 없이 경과/stale 표시만 다시 그립니다. 테스트에서 소스 주입 가능. */
  var shown = false;
  var clockRunning = false;
  var clockTimerId = null;
  var visibilityListenerAttached = false;
  var clockSource = {
    now: function () { return Date.now(); },
    setInterval: function (fn, ms) { return window.setInterval(fn, ms); },
    clearInterval: function (id) { return window.clearInterval(id); }
  };

  function nowMs() {
    return clockSource.now();
  }

  function pageHidden() {
    return typeof document !== "undefined" && document.hidden === true;
  }

  function clockIntervalMs() {
    var value = Number(board.CLOCK_MS);
    return isFinite(value) && value > 0 ? value : CLOCK_DEFAULT_MS;
  }

  function stopClock() {
    if (clockTimerId !== null) {
      clockSource.clearInterval(clockTimerId);
      clockTimerId = null;
    }
    clockRunning = false;
  }

  function tickClock() {
    if (!mounted) return;
    renderUpdated();
    renderScope();
    renderState();
  }

  function startClock() {
    if (!mounted || !shown || pageHidden()) return;
    if (clockRunning) return;
    clockRunning = true;
    clockTimerId = clockSource.setInterval(function () {
      if (!mounted || !shown || pageHidden()) {
        stopClock();
        return;
      }
      tickClock();
    }, clockIntervalMs());
  }

  function onVisibilityChange() {
    if (!shown) return;
    if (pageHidden()) {
      stopClock();
      return;
    }
    /* 재진입 시 즉시 1회 UI 갱신 후 시계 재개 (feed 추가 호출 없음). */
    tickClock();
    startClock();
  }

  function staleMs() {
    var value = Number(board.STALE_MS);
    return isFinite(value) ? value : STALE_DEFAULT_MS;
  }

  function attentionMs() {
    var value = Number(board.ATTENTION_MS);
    return isFinite(value) ? value : ATTENTION_MS;
  }

  function ensureFlowState() {
    if (!flowState && PM.taskflow) flowState = PM.taskflow.createFlowState();
    return flowState;
  }

  var TASKFLOW_CONTRACT = "pm-web/taskflow/1";
  var lastFlowIngest = null;

  function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  /*
   * feed 항목의 `taskflow` 투영(pm PR #7 계약 contract="pm-web/taskflow/1")을 실제
   * PM.taskflow.registerPlan → PM.taskflow.recordStageEvent 경로로 재구성합니다.
   *  - 서버 호출 없음 · synthetic/가짜 stage 합성 없음 · 지시/답변 본문 추정 없음.
   *  - 항목 자신의 id 와 source_message_id 가 일치하는 투영만 소비합니다(다른 작업 상태 오염 방지).
   *  - 항목 단위 atomic 검증: 한 항목의 투영은 격리된 후보 상태에서 계획과 모든 이벤트를 먼저 검증·적용해
   *    보고, 하나라도 잘못된 plan/event · 비배열 steps/events 이면 그 항목 전체를 폐기(미적용)해
   *    '계획/작업 단계 미보고'로 남깁니다. 부분 적용은 없습니다(정상 항목의 상태만 커밋).
   *  - 시작 전 pre-scan: 유효한 모양의 identity 를 가진 항목들의 task_id / source_message_id 등장 횟수를
   *    세어 2건 이상인 충돌 key 를 찾고, 충돌에 연루된 '모든' 항목의 투영을 폐기(미보고)합니다.
   *    선착순으로 첫 카드만 남기지 않습니다.
   *  - 정상 planless(계획 없는 task-level 이벤트) · noop(리듀서가 무시하는 중복/같은 단계/역전 이벤트) ·
   *    late plan(계획이 뒤늦게 포함된 투영 — 계획을 먼저 등록하고 이벤트를 기록 순서대로 재생)은 그대로 유지합니다.
   */
  function hasOwnKey(map, key) {
    return !!map && Object.prototype.hasOwnProperty.call(map, key);
  }

  /*
   * 항목의 투영 identity 가 유효한 모양(계약 일치 · 비어있지 않은 문자열 task_id/item.id ·
   * source_message_id === item.id)인지 검사해 identity 를 돌려줍니다. 아니면 null.
   */
  function projectionIdentity(item) {
    if (!isPlainObject(item)) return null;
    var projection = item.taskflow;
    if (projection === undefined || projection === null) return null;
    if (!isPlainObject(projection)) return null;
    if (projection.contract !== TASKFLOW_CONTRACT) return null;
    if (typeof projection.task_id !== "string" || !projection.task_id) return null;
    if (typeof item.id !== "string" || !item.id) return null;
    if (projection.source_message_id !== item.id) return null;
    return { taskId: projection.task_id, messageId: item.id };
  }

  /*
   * buildFlowStateFromFeed 시작 전 pre-scan: 유효한 모양의 identity 를 가진 항목들의
   * task_id / source_message_id 등장 횟수를 세어, 2건 이상(count > 1)인 충돌 key 집합을 만듭니다.
   * 충돌에 연루된 항목은 선착순으로 첫 카드만 적용하지 않고 '모두' 미보고 처리합니다.
   */
  function collectProjectionCollisions(rawItems) {
    var taskCounts = Object.create(null);
    var sourceCounts = Object.create(null);
    rawItems.forEach(function (item) {
      var identity = projectionIdentity(item);
      if (!identity) return;
      var tKey = "#" + identity.taskId;
      var sKey = "#" + identity.messageId;
      taskCounts[tKey] = (taskCounts[tKey] || 0) + 1;
      sourceCounts[sKey] = (sourceCounts[sKey] || 0) + 1;
    });
    var collisions = { taskIds: Object.create(null), messageIds: Object.create(null) };
    Object.keys(taskCounts).forEach(function (key) {
      if (taskCounts[key] > 1) collisions.taskIds[key.slice(1)] = true;
    });
    Object.keys(sourceCounts).forEach(function (key) {
      if (sourceCounts[key] > 1) collisions.messageIds[key.slice(1)] = true;
    });
    return collisions;
  }

  /* 이미 커밋된 다른 항목의 task_id / source_message_id 와 충돌(중복)하는지 검사 */
  function projectionCollides(state, taskId, messageId) {
    if (!state) return false;
    if (hasOwnKey(state.plans, taskId)) return true;
    var tasks = state.events && state.events.tasks ? state.events.tasks : null;
    if (tasks && hasOwnKey(tasks, taskId)) return true;
    var planKeys = state.plans ? Object.keys(state.plans) : [];
    for (var p = 0; p < planKeys.length; p += 1) {
      var plan = state.plans[planKeys[p]];
      if (plan && plan.source_message_id === messageId) return true;
    }
    var taskKeys = tasks ? Object.keys(tasks) : [];
    for (var t = 0; t < taskKeys.length; t += 1) {
      var task = tasks[taskKeys[t]];
      if (task && task.source_message_id === messageId) return true;
    }
    return false;
  }

  /*
   * 한 항목의 투영을 후보 상태(state)에 전부 적용해 보고, 전부 유효할 때만 결과를 반환합니다.
   * 하나라도 거부/충돌/비배열이면 { ok: false } — 호출자가 이 항목을 통째로 폐기(미적용)합니다.
   */
  function applyProjectionItem(baseState, projection, taskId, messageId, stats) {
    var state = baseState;
    var itemPlans = 0;
    var itemEvents = 0;
    /* 다중 source/task collision(다른 항목이 이미 쓴 task_id · source_message_id) → 항목 전체 폐기 */
    if (projectionCollides(state, taskId, messageId)) return { ok: false };
    /* 투영의 steps 요약 맵은 plain object(또는 생략)여야 합니다 — 비객체/배열이면 깨진 투영으로 폐기 */
    if (
      projection.steps !== undefined &&
      projection.steps !== null &&
      !isPlainObject(projection.steps)
    ) {
      return { ok: false };
    }
    if (projection.plan !== undefined && projection.plan !== null) {
      var plan = projection.plan;
      if (
        !isPlainObject(plan) ||
        !Array.isArray(plan.steps) ||
        plan.task_id !== taskId ||
        plan.source_message_id !== messageId
      ) {
        stats.rejectedPlans += 1;
        return { ok: false };
      }
      var planResult = PM.taskflow.registerPlan(state, plan);
      if (!planResult || !planResult.applied || !planResult.state) {
        stats.rejectedPlans += 1;
        return { ok: false };
      }
      state = planResult.state;
      itemPlans = 1;
    }
    /* events 는 배열이어야 합니다 — 누락·비배열이면 그 항목 전체를 폐기합니다. */
    var events = projection.events;
    if (!Array.isArray(events)) {
      stats.rejectedEvents += 1;
      return { ok: false };
    }
    for (var i = 0; i < events.length; i += 1) {
      var ev = events[i];
      /* 다른 task/source 의 이벤트·비객체는 그 항목 전체를 폐기합니다(부분 적용 금지). */
      if (
        !isPlainObject(ev) ||
        ev.task_id !== taskId ||
        ev.source_message_id !== messageId
      ) {
        stats.rejectedEvents += 1;
        return { ok: false };
      }
      var evResult = PM.taskflow.recordStageEvent(state, ev);
      if (!evResult || evResult.ok === false || evResult.action === "rejected") {
        stats.rejectedEvents += 1;
        return { ok: false };
      }
      if (evResult.state) state = evResult.state;
      if (evResult.applied) itemEvents += 1;
    }
    return { ok: true, state: state, plans: itemPlans, events: itemEvents };
  }

  function buildFlowStateFromFeed(rawItems) {
    var stats = {
      items: 0,
      plans: 0,
      events: 0,
      skippedItems: 0,
      rejectedPlans: 0,
      rejectedEvents: 0
    };
    if (!PM.taskflow || typeof PM.taskflow.createFlowState !== "function") {
      return { state: null, stats: stats };
    }
    var state = PM.taskflow.createFlowState();
    if (!Array.isArray(rawItems)) return { state: state, stats: stats };
    /* 선착순 적용 방지: 충돌(task_id 또는 source_message_id 중복)에 연루된 항목은 전부 미보고. */
    var collisions = collectProjectionCollisions(rawItems);
    rawItems.forEach(function (item) {
      if (!isPlainObject(item)) return;
      var projection = item.taskflow;
      if (projection === undefined || projection === null) return;
      stats.items += 1;
      if (!projectionIdentity(item)) {
        stats.skippedItems += 1;
        return;
      }
      var taskId = projection.task_id;
      var messageId = item.id;
      if (hasOwnKey(collisions.taskIds, taskId) || hasOwnKey(collisions.messageIds, messageId)) {
        stats.skippedItems += 1;
        return;
      }
      try {
        var applied = applyProjectionItem(state, projection, taskId, messageId, stats);
        if (!applied || !applied.ok) {
          stats.skippedItems += 1;
          return;
        }
        state = applied.state;
        stats.plans += applied.plans;
        stats.events += applied.events;
      } catch (ignored) {
        stats.skippedItems += 1;
      }
    });
    return { state: state, stats: stats };
  }

  /* ------------------------------------------------------------ 데이터 정규화 */

  function parseTime(value) {
    if (!value) return null;
    var date = value instanceof Date ? value : new Date(value);
    var ms = date.getTime();
    return isFinite(ms) ? ms : null;
  }

  function normalize(raw) {
    /* 실제 답변은 공백 아닌 reply 문자열이 있을 때만 존재합니다. */
    var reply = typeof raw.reply === "string" && raw.reply.trim() ? raw.reply : null;
    /* status 는 서버가 준 값 그대로(답변 유무로 upgrading 하지 않음) — done+reply 없음은 별도 분류. */
    var status = raw.status === "done" ? "done" : "pending";
    var turnIndex = Number(raw.turn_index || raw.turnIndex || 1);
    if (!isFinite(turnIndex) || turnIndex < 1) turnIndex = 1;
    var maxTurns = Number(raw.max_turns || raw.maxTurns || 1);
    if (!isFinite(maxTurns) || maxTurns < 1) maxTurns = 1;
    return {
      id: String(raw.id || ""),
      message: String(raw.message == null ? "" : raw.message),
      reply: reply,
      source: String(raw.source || ""),
      sender: raw.sender || null,
      authKind: raw.auth_kind || raw.authKind || null,
      target: raw.target || null,
      repliedBy: raw.replied_by || raw.repliedBy || null,
      replyAuthKind: raw.reply_auth_kind || raw.replyAuthKind || null,
      readAt: raw.read_at || raw.readAt || null,
      readBy: raw.read_by || raw.readBy || null,
      readAuthKind: raw.read_auth_kind || raw.readAuthKind || null,
      createdAt: raw.created_at || raw.createdAt || null,
      repliedAt: raw.replied_at || raw.repliedAt || null,
      acked: raw.acked === true,
      ackedAt: raw.acked_at || raw.ackedAt || null,
      status: status,
      meetingId: raw.meeting_id || raw.meetingId || null,
      topic: typeof raw.topic === "string" && raw.topic ? raw.topic : null,
      turnIndex: turnIndex,
      maxTurns: maxTurns,
      taskflow: raw.taskflow === undefined ? null : raw.taskflow
    };
  }

  function isValidRaw(raw) {
    return (
      !!raw &&
      typeof raw === "object" &&
      !Array.isArray(raw) &&
      typeof raw.id === "string" &&
      raw.id.trim().length > 0
    );
  }

  /* ------------------------------------------------------------ 상태 분류 */

  /* '답변 완료' = 실제 reply 존재만. status=done 만으로는 답변 완료가 아닙니다. */
  function isDone(item) {
    return !!item && typeof item.reply === "string" && item.reply.trim().length > 0;
  }

  /* status=done 이지만 reply 가 없는 종료 기록(feed-only 게시 등, 답변 없음). */
  function isDoneNoReply(item) {
    return !!item && !isDone(item) && item.status === "done";
  }

  /* 답변 대상 여부(응답 완료율 분모): target 이 있는 지시만 명확한 답변 대상으로 봅니다. */
  function isAnswerTarget(item) {
    return !!item && typeof item.target === "string" && item.target.trim().length > 0;
  }

  /* 답변 완료 또는 답변 없는 종료 기록 — 더 이상 대기 항목이 아닙니다. */
  function isClosed(item) {
    return isDone(item) || isDoneNoReply(item);
  }

  function hasRead(item) {
    return !!item && parseTime(item.readAt) !== null;
  }

  /* "done" | "done-no-reply" | "pending-read" | "pending-unread" — 서버 필드만으로 분류 */
  function classify(item) {
    if (isDone(item)) return "done";
    if (isDoneNoReply(item)) return "done-no-reply";
    if (hasRead(item)) return "pending-read";
    return "pending-unread";
  }

  function waitMs(item, now) {
    if (!item || isClosed(item)) return 0;
    var created = parseTime(item.createdAt);
    if (created === null) return 0;
    return Math.max(0, (now === undefined ? nowMs() : now) - created);
  }

  /* 주의 필요: 답변 전 + (읽음 기록 없음 또는 기준(30분) 이상 대기) */
  function needsAttention(item, now) {
    if (!item || isClosed(item)) return false;
    if (classify(item) === "pending-unread") return true;
    return waitMs(item, now) >= attentionMs();
  }

  /* 최근 갱신 시각: 답변 완료는 답변 시각, 답변 전은 읽음(또는 지시) 시각. 서버 필드만 사용. */
  function lastUpdatedAt(item) {
    if (!item) return null;
    if (isDone(item) && parseTime(item.repliedAt) !== null) return item.repliedAt;
    if (isDoneNoReply(item)) {
      if (parseTime(item.ackedAt) !== null) return item.ackedAt;
      return item.createdAt;
    }
    if (parseTime(item.readAt) !== null) return item.readAt;
    return item.createdAt;
  }

  function elapsedText(ms) {
    var value = Number(ms);
    if (!isFinite(value) || value < 0) return "";
    var minutes = Math.floor(value / 60000);
    if (minutes < 1) return "방금 전";
    if (minutes < 60) return minutes + "분 경과";
    var hours = Math.floor(minutes / 60);
    if (hours < 24) return hours + "시간 경과";
    return Math.floor(hours / 24) + "일 경과";
  }

  function stateInfo(item) {
    var key = classify(item);
    if (key === "done") return { key: "done", label: "답변 완료", tone: "done" };
    if (key === "done-no-reply") {
      return {
        key: "done-no-reply",
        label: "종료 기록만 있음(답변 없음)",
        tone: "closed"
      };
    }
    if (key === "pending-read") {
      return { key: "pending-read", label: "읽음 · 답변 대기", tone: "waiting" };
    }
    return { key: "pending-unread", label: "읽음 기록 없음 · 대기", tone: "attention" };
  }

  /* ACK 는 별도 작은 배지 — 완료 추정에 쓰지 않습니다. */
  function ackInfo(item) {
    if (!item || !isDone(item)) return null;
    return item.acked
      ? { key: "acked", text: "ACK 확인" }
      : { key: "unacked", text: "ACK 대기" };
  }

  /*
   * '보류/미실행' 업무 상태 주의 배지 (정확도 보완 · reply 접두사 한정).
   *  - AI reply 텍스트가 정확히 '[보류/미실행]' 접두사로 시작할 때만 참입니다(앞 공백만 허용).
   *  - 요청 원문(message)은 보지 않습니다 — 지시 원문에만 '[보류/미실행]' 이 있어도 reply 에 없으면 판정하지 않음.
   *  - 앞 공백은 허용하지만, 부분 문자열·일반 키워드(보류/미실행/실패 등)·전각 괄호·기타 변형은 추정하지 않습니다.
   *  - 답변 완료 통계(classify)는 바꾸지 않습니다 — reply 가 있으면 답변 완료로 그대로 집계합니다.
   *  - 작업 단계(stage)가 아니므로 가짜 stage·진행률로 매핑하지 않습니다.
   */
  function hasExactHeldPrefix(text) {
    if (typeof text !== "string") return false;
    var trimmed = text.replace(/^\s+/, "");
    return trimmed.indexOf(HELD_PREFIX) === 0;
  }

  function isHeldNotRun(item) {
    if (!item) return false;
    return hasExactHeldPrefix(item.reply);
  }

  /* 업무 상태 배지: 명시 단계 이벤트가 있으면 그것이 우선(PM.taskflow.resolveWorkState), 없으면 접두사 배지. */
  function workStateInfo(item, flowView) {
    var fallback = isHeldNotRun(item)
      ? { key: "held", text: HELD_LABEL, source: "prefix" }
      : null;
    if (PM.taskflow && typeof PM.taskflow.resolveWorkState === "function") {
      return PM.taskflow.resolveWorkState(flowView, fallback);
    }
    return fallback;
  }

  /* 항목의 명시 flow 뷰(계획·단계 이벤트) — taskflow 모듈이 없으면 null. */
  function flowViewFor(item, now) {
    if (!PM.taskflow || typeof PM.taskflow.buildTaskFlowView !== "function") return null;
    return PM.taskflow.buildTaskFlowView(
      ensureFlowState(),
      item,
      now === undefined ? nowMs() : now
    );
  }

  /* 카드 배지·상세 배지·상단 held count·정렬이 모두 같은 기준을 쓰도록 한 곳에서 계산합니다. */
  function workStateFor(item, now) {
    return workStateInfo(item, flowViewFor(item, now));
  }

  /* 표시 업무 상태가 '보류/미실행' 주의 배지(reply 접두사 fallback)일 때만 참.
   * 명시 상태 이벤트가 있으면 그 상태가 우선하므로 held 로 세지 않습니다. */
  function isHeldWorkState(item, now) {
    var state = workStateFor(item, now);
    return !!(state && state.source === "fallback" && state.key === "held");
  }

  function workStateBadge(state) {
    if (!state) return null;
    if (state.source === "explicit") return badge("board-badge--work-explicit", "업무 상태 · " + state.text);
    var node = badge("board-badge--held", state.text);
    node.setAttribute("data-work-state", state.key);
    return node;
  }

  function isSharedKey(item) {
    if (!item) return false;
    var kind = String(item.authKind || "").trim().toLowerCase();
    var sender = String(item.sender || "").trim().toLowerCase();
    return kind === "api_key" || sender === "bridge";
  }

  function partnerLabel(partner) {
    /* 이름에 이미 아이콘이 들어 있는 경우(예: "✨ 뮤즈") 아이콘을 두 번 붙이지 않습니다. */
    var name = String(partner.name || "");
    var avatar = String(partner.avatar || "");
    if (avatar && name.indexOf(avatar) === 0) return name;
    return avatar ? avatar + " " + name : name;
  }

  function actorInfo(role, kind) {
    var actor = PM.chat.actorFor(role, kind);
    var key = actor || "unknown";
    var partner = PM.chat.partnerForId(key);
    return { key: key, avatar: partner.avatar, name: partner.name, label: partnerLabel(partner) };
  }

  function replyActorInfo(item) {
    if (!item || !item.reply) return null;
    var id = PM.chat.replyIdFor(item);
    var key = id || "unknown";
    var partner = PM.chat.partnerForId(key);
    return { key: key, avatar: partner.avatar, name: partner.name, label: partnerLabel(partner) };
  }

  function readReceiptText(item, now) {
    var info = PM.chat.readReceiptState(item, now);
    return info ? info.text : "읽음 기록 없음";
  }

  function kstLabel(value, now) {
    var label = PM.chat.kstShortLabel(value, now);
    return label || "—";
  }

  /* 응답 완료율: 분모는 답변 대상(target 있는 지시)만. 조회 전체 건수는 별도 표기. */
  function rateInfo(answerTargets, answered, total) {
    var n = Number(answerTargets) || 0;
    var m = Number(answered) || 0;
    var k = Number(total) || 0;
    var label =
      "응답 완료율(답변 대상 " + n + "건 중 " + m + "건, 조회 전체 " + k + "건)";
    var foot =
      "답변 완료(reply 존재) ÷ 답변 대상(target 있는 지시) · 조회 전체 " + k +
      "건 별도 · 작업 진행률이 아닙니다";
    if (n <= 0) {
      return {
        label: label,
        percent: null,
        text: "— (답변 대상 0건 · 조회 전체 " + k + "건)",
        foot: foot
      };
    }
    var percent = Math.round((m / n) * 100);
    return {
      label: label,
      percent: percent,
      text: percent + "% (" + m + "/" + n + ")",
      foot: foot
    };
  }

  /* ------------------------------------------------------------ 제목/발췌 */

  /* 민감 내용 최소 표시: 머리말 [..] 제거 · 연속 공백 정리 · URL 은 '(링크)' · 최대 48자 + … */
  function excerpt(message, max) {
    var limit = Number(max) > 0 ? Number(max) : EXCERPT_MAX;
    var text = String(message == null ? "" : message);
    var stripped = text
      .replace(/^(\s*\[[^\]\n]{1,80}\]\s*)+/, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!stripped) stripped = text.replace(/\s+/g, " ").trim();
    stripped = stripped.replace(/https?:\/\/\S+/g, "(링크)");
    if (stripped.length > limit) stripped = stripped.slice(0, limit - 1) + "…";
    return stripped || "(내용 없음)";
  }

  /* 본문에 정확히 적힌 메시지 ID 만 상호참조 후보로 뽑습니다(임의 연관 없음). */
  function extractRefIds(item) {
    if (!item) return [];
    var text = String(item.message || "") + "\n" + String(item.reply || "");
    var pattern = /msg_[0-9a-z]{8,40}/gi;
    var seen = {};
    var out = [];
    var match;
    var selfId = String(item.id || "").toLowerCase();
    while ((match = pattern.exec(text)) !== null) {
      var id = match[0].toLowerCase();
      if (id === selfId || seen[id]) continue;
      seen[id] = true;
      out.push(id);
    }
    return out;
  }

  /* ------------------------------------------------------------ target 그룹 */

  function isActiveKey(key) {
    for (var i = 0; i < ACTIVE_TARGETS.length; i += 1) {
      if (ACTIVE_TARGETS[i].key === key) return true;
    }
    return false;
  }

  /* 서버 target 기준(chat.js targetKey). target 이 없으면 '__none__', 그 밖은 'other:<raw>'. */
  function groupKeyFor(item) {
    var key = PM.chat.targetKey(item && item.target);
    if (key) return key;
    var raw = String(item && item.target != null ? item.target : "").trim().toLowerCase();
    if (!raw) return "__none__";
    return "other:" + raw;
  }

  function groupInfo(groupKey) {
    for (var i = 0; i < ACTIVE_TARGETS.length; i += 1) {
      if (ACTIVE_TARGETS[i].key === groupKey) return ACTIVE_TARGETS[i];
    }
    if (groupKey.indexOf("other:") === 0) {
      var raw = groupKey.slice(6);
      var known = EXTRA_TARGET_LABELS[raw];
      if (known) return { key: groupKey, icon: known.icon, label: known.label };
      return { key: groupKey, icon: "🗂", label: raw || "기타" };
    }
    var extra = EXTRA_TARGET_LABELS[groupKey];
    if (extra) return { key: groupKey, icon: extra.icon, label: extra.label };
    return { key: groupKey, icon: "🗂", label: "기타" };
  }

  /* ------------------------------------------------------------ 정렬/필터 */

  function listRank(item) {
    if (isDone(item)) return 1;
    if (isDoneNoReply(item)) return 2;
    return 0;
  }

  /* 주의 필요 먼저 → 대기 긴 순(지시가 오래된 순) → 답변 없는 종료 → 최근 답변 순.
   * '보류/미실행' 업무 상태 주의 항목(reply 접두사, 명시 상태가 덮지 않는 항목만)은 리스트 상단으로 올립니다. */
  function compareListItems(a, b, now) {
    var ah = isHeldWorkState(a, now) ? 0 : 1;
    var bh = isHeldWorkState(b, now) ? 0 : 1;
    if (ah !== bh) return ah - bh;
    var aa = needsAttention(a, now) ? 0 : 1;
    var ba = needsAttention(b, now) ? 0 : 1;
    if (aa !== ba) return aa - ba;
    var ar = listRank(a);
    var br = listRank(b);
    if (ar !== br) return ar - br;
    if (ar === 0) {
      var ac = parseTime(a.createdAt);
      var bc = parseTime(b.createdAt);
      return (ac === null ? Infinity : ac) - (bc === null ? Infinity : bc);
    }
    if (ar === 1) {
      var ap = parseTime(a.repliedAt);
      var bp = parseTime(b.repliedAt);
      return (bp === null ? -1 : bp) - (ap === null ? -1 : ap);
    }
    var an = parseTime(a.createdAt);
    var bn = parseTime(b.createdAt);
    return (bn === null ? -1 : bn) - (an === null ? -1 : an);
  }

  function filterItems(list, status, target, now) {
    return (list || [])
      .filter(function (item) {
        if (target && target !== "all" && groupKeyFor(item) !== target) return false;
        if (!status || status === "all") return true;
        var cls = classify(item);
        if (status === "pending") return cls === "pending-read" || cls === "pending-unread";
        if (status === "acked") return cls === "done" && item.acked;
        return cls === status;
      })
      .sort(function (a, b) {
        return compareListItems(a, b, now);
      });
  }

  /* ------------------------------------------------------------ DOM helpers */

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function badge(className, text) {
    return make("span", "board-badge " + className, text);
  }

  function findItem(id) {
    for (var i = 0; i < items.length; i += 1) {
      if (items[i].id === id) return items[i];
    }
    return null;
  }

  /* ------------------------------------------------------------ 상태 배너 */

  function isStale() {
    if (!lastFetchedAt) return false;
    return nowMs() - lastFetchedAt >= staleMs();
  }

  function stateBanner() {
    var now = nowMs();
    if (loadError) {
      if (!lastFetchedAt || !items.length) {
        return {
          tone: "error",
          text: "조회 오류 — " + loadError + " · 새로고침으로 다시 시도하세요."
        };
      }
      return {
        tone: "error",
        text:
          "조회 오류 — 최신 feed를 받지 못했습니다: " + loadError +
          " · 아래는 마지막 성공 데이터(" + kstLabel(lastFetchedAt, now) + ") 기준이며 최신이 아닐 수 있습니다."
      };
    }
    if (loading && !lastFetchedAt) {
      return { tone: "loading", text: "불러오는 중…" };
    }
    if (lastFetchedAt && items.length === 0) {
      if (isStale()) {
        return {
          tone: "stale",
          text:
            "조회 0건 · 데이터 stale — 마지막 갱신 " + kstLabel(lastFetchedAt, now) +
            " (" + elapsedText(now - lastFetchedAt) + "). 새로고침을 눌러 최신 feed를 받아오세요."
        };
      }
      return {
        tone: "empty",
        text: "조회 0건 — 조회 범위(GET /api/agent-chat/feed?limit=" + board.FEED_LIMIT + ")에서 받은 지시가 없습니다."
      };
    }
    if (isStale()) {
      return {
        tone: "stale",
        text:
          "데이터 stale — 마지막 갱신 " + kstLabel(lastFetchedAt, now) +
          " (" + elapsedText(now - lastFetchedAt) + "). 새로고침을 눌러 최신 feed를 받아오세요."
      };
    }
    return null;
  }

  function renderUpdated() {
    if (!els.updated) return;
    if (!lastFetchedAt) {
      els.updated.textContent = "—";
      return;
    }
    var now = nowMs();
    var elapsed = elapsedText(now - lastFetchedAt);
    els.updated.textContent =
      "갱신 " + kstLabel(lastFetchedAt, now) + (elapsed ? " · " + elapsed : "") +
      (isStale() ? " · stale" : "");
  }

  function renderScope() {
    if (!els.scope) return;
    var now = nowMs();
    var parts = ["조회 범위: GET /api/agent-chat/feed?limit=" + board.FEED_LIMIT];
    if (lastFetchedAt) {
      parts.push("이번 조회 " + items.length + "건");
      if (serverGeneratedAt) parts.push("서버 생성 시각 " + kstLabel(serverGeneratedAt, now));
      parts.push("마지막 갱신 " + kstLabel(lastFetchedAt, now));
    } else {
      parts.push("아직 불러오지 않음");
    }
    parts.push("공용 키(api_key) 발신은 '공용 키'로 표시 · vishing_key 인증 발신만 'vishing'으로 표시 · 작업 진행률(%) 없음 · 읽기 전용");
    els.scope.textContent = parts.join(" · ");
  }

  function renderState() {
    if (!els.state || !els.stateText) return;
    var banner = stateBanner();
    if (!banner) {
      els.state.hidden = true;
      els.state.className = "board-state";
      els.stateText.textContent = "";
      els.state.removeAttribute("data-tone");
      return;
    }
    els.state.hidden = false;
    els.state.className = "board-state board-state--" + banner.tone;
    els.state.setAttribute("data-tone", banner.tone);
    els.stateText.textContent = banner.text;
  }

  /* ------------------------------------------------------------ 요약 (작게 한 줄) */

  function renderSummary() {
    var now = nowMs();
    var total = items.length;
    var done = 0;
    var doneNoReply = 0;
    var pendingRead = 0;
    var pendingUnread = 0;
    var acked = 0;
    var attention = 0;
    var held = 0;
    var answerTargets = 0;
    var answeredTargets = 0;
    items.forEach(function (item) {
      var cls = classify(item);
      if (cls === "done") {
        done += 1;
        if (item.acked) acked += 1;
      } else if (cls === "done-no-reply") {
        doneNoReply += 1;
      } else if (cls === "pending-read") {
        pendingRead += 1;
      } else {
        pendingUnread += 1;
      }
      if (needsAttention(item, now)) attention += 1;
      if (isHeldWorkState(item, now)) held += 1;
      if (isAnswerTarget(item)) {
        answerTargets += 1;
        if (cls === "done") answeredTargets += 1;
      }
    });
    if (els.countTotal) els.countTotal.textContent = String(total);
    if (els.countDone) els.countDone.textContent = String(done);
    if (els.countDoneNoReply) els.countDoneNoReply.textContent = String(doneNoReply);
    if (els.countPendingRead) els.countPendingRead.textContent = String(pendingRead);
    if (els.countPendingUnread) els.countPendingUnread.textContent = String(pendingUnread);
    if (els.countPending) els.countPending.textContent = String(pendingRead + pendingUnread);
    if (els.countAttention) els.countAttention.textContent = String(attention);
    if (els.countAcked) els.countAcked.textContent = String(acked);
    if (els.countHeld) els.countHeld.textContent = String(held);
    if (els.heldSummary) els.heldSummary.classList.toggle("is-active", held > 0);
    var rate = rateInfo(answerTargets, answeredTargets, total);
    if (els.rateLabel) els.rateLabel.textContent = rate.label;
    if (els.rateValue) els.rateValue.textContent = rate.text;
    if (els.rateFoot) els.rateFoot.textContent = rate.foot;
  }

  /* ------------------------------------------------------------ 필터 (접기) */

  function filterSummaryText() {
    var parts = [STATUS_FILTER_LABELS[statusFilter] || "전체 작업"];
    if (targetFilter && targetFilter !== "all") {
      var group = groupInfo(targetFilter);
      parts.push(group.icon + " " + group.label);
    } else {
      parts.push("전체 AI");
    }
    return parts.join(" · ");
  }

  function renderFilter() {
    if (els.filterToggle) {
      els.filterToggle.setAttribute("aria-expanded", filterOpen ? "true" : "false");
      els.filterToggle.textContent =
        "필터 · " + filterSummaryText() + (filterOpen ? " ▴" : " ▾");
    }
    if (els.filterPanel) els.filterPanel.hidden = !filterOpen;
    if (els.filterSummary) els.filterSummary.textContent = filterSummaryText();
    if (els.filterReset) {
      var active = statusFilter !== "all" || (targetFilter && targetFilter !== "all");
      els.filterReset.hidden = !active;
    }
    if (els.statusSelect && els.statusSelect.value !== statusFilter) {
      els.statusSelect.value = statusFilter;
    }
  }

  function syncTargetOptions() {
    if (!els.targetSelect) return;
    var wanted = {};
    items.forEach(function (item) {
      var key = groupKeyFor(item);
      if (!wanted[key]) wanted[key] = groupInfo(key).label;
    });
    /* 기타 대상 option 은 데이터에 있을 때만 동적으로 붙입니다. */
    Array.prototype.slice.call(els.targetSelect.options || []).forEach(function (option) {
      var value = option.value;
      if (value === "all" || isActiveKey(value)) return;
      if (!wanted[value]) {
        if (option.parentNode) option.parentNode.removeChild(option);
        if (targetFilter === value) targetFilter = "all";
      }
    });
    Object.keys(wanted).forEach(function (key) {
      if (isActiveKey(key)) return;
      if (els.targetSelect.querySelector('option[value="' + key.replace(/"/g, '\\"') + '"]')) return;
      var option = document.createElement("option");
      option.value = key;
      option.textContent = groupInfo(key).icon + " " + wanted[key];
      els.targetSelect.appendChild(option);
    });
    var keep = targetFilter;
    var exists = Array.prototype.some.call(els.targetSelect.options || [], function (option) {
      return option.value === keep;
    });
    els.targetSelect.value = exists ? keep : "all";
  }

  /* ------------------------------------------------------------ 간결 작업 리스트 */

  function taskTimeText(item, now) {
    if (isDone(item)) {
      return "답변 " + kstLabel(item.repliedAt || item.createdAt, now) + " KST";
    }
    if (isDoneNoReply(item)) {
      return "종료 " + kstLabel(lastUpdatedAt(item), now) + " KST · 답변 없음";
    }
    return (
      "대기 " + elapsedText(waitMs(item, now)) + " · 최근 갱신 " +
      kstLabel(lastUpdatedAt(item), now) + " KST"
    );
  }

  function taskCardNode(item, now) {
    var li = document.createElement("li");
    li.className = "task-list-item";
    li.setAttribute("role", "listitem");

    var button = document.createElement("button");
    button.type = "button";
    button.className = "task-card";
    var flowView = flowViewFor(item, now);
    var workState = workStateInfo(item, flowView);
    if (needsAttention(item, now) || workState) button.classList.add("is-attention");
    button.setAttribute("data-id", item.id);
    button.setAttribute("data-state", classify(item));
    button.setAttribute("data-target-key", groupKeyFor(item));
    if (workState) button.setAttribute("data-work-state", workState.key);

    var group = groupInfo(groupKeyFor(item));
    var info = stateInfo(item);

    button.appendChild(make("span", "task-card-title", excerpt(item.message)));

    var meta = make("span", "task-card-meta");
    meta.appendChild(make("span", "task-card-ai", group.icon + " " + group.label));
    meta.appendChild(badge("board-badge--" + info.key, info.label));
    var workBadge = workStateBadge(workState);
    if (workBadge) meta.appendChild(workBadge);
    var ack = ackInfo(item);
    if (ack) meta.appendChild(badge("board-badge--ack-" + ack.key, ack.text));
    if (needsAttention(item, now)) meta.appendChild(badge("board-badge--attention", "주의"));
    if (isSharedKey(item)) meta.appendChild(badge("board-badge--shared", "공용 키"));
    button.appendChild(meta);

    var foot = make("span", "task-card-foot");
    foot.appendChild(make("span", "task-card-read", readReceiptText(item, now)));
    foot.appendChild(make("span", "task-card-time", taskTimeText(item, now)));
    button.appendChild(foot);

    button.addEventListener("click", function () {
      openDetail(item.id, button);
    });
    li.appendChild(button);
    return li;
  }

  function renderList() {
    if (!els.list) return;
    var now = nowMs();
    var rows = filterItems(items, statusFilter, targetFilter, now);
    els.list.textContent = "";
    rows.forEach(function (item) {
      els.list.appendChild(taskCardNode(item, now));
    });
    if (els.empty) {
      els.empty.hidden = rows.length > 0;
      if (!rows.length) {
        if (loadError && !items.length) {
          els.empty.textContent = "조회 오류로 표시할 작업이 없습니다.";
        } else if (lastFetchedAt && !items.length) {
          els.empty.textContent = "조회 0건 — 표시할 작업이 없습니다.";
        } else {
          els.empty.textContent = "선택한 필터에 맞는 작업이 없습니다.";
        }
      }
    }
  }

  /* ------------------------------------------------------------ 작업 flow 상세 */

  function addMeta(dl, label, value) {
    dl.appendChild(make("dt", "board-detail-meta-label", label));
    dl.appendChild(make("dd", "board-detail-meta-value", value));
  }

  function detailSection(title) {
    var section = document.createElement("section");
    section.className = "board-detail-section";
    section.appendChild(make("h3", "board-detail-section-title", title));
    return section;
  }

  function renderDetail() {
    if (!els.detail || !els.detailBody) return;
    var item = selectedId ? findItem(selectedId) : null;
    if (!item) {
      els.detail.hidden = true;
      els.detail.removeAttribute("data-id");
      els.detailBody.textContent = "";
      return;
    }
    var now = nowMs();
    els.detail.hidden = false;
    els.detail.setAttribute("data-id", item.id);
    els.detailBody.textContent = "";

    var info = stateInfo(item);
    var actor = actorInfo(item.sender, item.authKind);
    var group = groupInfo(groupKeyFor(item));
    var replyActor = replyActorInfo(item);
    var flowView = flowViewFor(item, now);
    var workState = workStateInfo(item, flowView);

    els.detailBody.appendChild(make("p", "board-detail-task-title", excerpt(item.message, 80)));

    var badges = make("div", "board-detail-badges");
    badges.appendChild(badge("board-badge--" + info.key, info.label));
    var workBadge = workStateBadge(workState);
    if (workBadge) badges.appendChild(workBadge);
    var ack = ackInfo(item);
    if (ack) badges.appendChild(badge("board-badge--ack-" + ack.key, ack.text));
    if (needsAttention(item, now)) badges.appendChild(badge("board-badge--attention", "주의"));
    if (isSharedKey(item)) badges.appendChild(badge("board-badge--shared", "공용 키"));
    els.detailBody.appendChild(badges);

    if (workState && workState.source === "fallback") {
      var heldNote = make(
        "p",
        "board-detail-limit board-held-note",
        "업무 상태 보류/미실행 — 답변은 기록됐지만 실제 업무 상태는 보류/미실행으로 보고됐습니다. 답변 완료 통계에는 그대로 집계되며 작업 단계로 추정하지 않습니다."
      );
      heldNote.setAttribute("data-work-state-note", "held");
      els.detailBody.appendChild(heldNote);
    }

    var meta = document.createElement("dl");
    meta.className = "board-detail-meta";
    addMeta(meta, "메시지 ID", item.id);
    addMeta(meta, "담당 AI", group.icon + " " + group.label);
    addMeta(
      meta,
      "발신자",
      actor.label + (item.authKind ? " (" + item.authKind + ")" : "")
    );
    addMeta(meta, "지시 시각", kstLabel(item.createdAt, now) + " KST");
    addMeta(meta, "최근 갱신", taskTimeText(item, now));
    addMeta(meta, "읽음", readReceiptText(item, now));
    addMeta(
      meta,
      "답변",
      isDone(item)
        ? kstLabel(item.repliedAt, now) + " KST · " +
          (replyActor ? replyActor.label : "답변 주체 미기록")
        : isDoneNoReply(item)
          ? "답변 기록 없음(종료 기록만 있음)"
          : "답변 대기"
    );
    if (item.acked) {
      addMeta(
        meta,
        "ACK",
        "ACK 확인" + (item.ackedAt ? " · " + kstLabel(item.ackedAt, now) + " KST" : "")
      );
    }
    els.detailBody.appendChild(meta);
    if (isSharedKey(item)) {
      els.detailBody.appendChild(
        make(
          "p",
          "board-detail-note",
          "공용 키(api_key)로 인증된 항목입니다 — 개별 발신자를 단정하지 않고 표시 이름 '공용 키'로 표시합니다(공용 키로 인증됐다는 사실만 드러내며, 2027-01-03 vishing 전용 키 도입으로 공용 키 표시로 되돌림)."
        )
      );
    }

    /* 주 내용: 실제 업무 단계(flow) — 계획 단계 · 실제 상태/변경 KST/근거 · 도식 자리 */
    if (PM.taskflow) {
      PM.taskflow.renderTaskFlow(els.detailBody, flowView);
    } else {
      var fallback = detailSection("작업 단계 (실제 업무 flow)");
      fallback.setAttribute("data-detail-section", "taskflow");
      fallback.appendChild(
        make("p", "board-detail-limit flow-unreported", "계획/작업 단계 미보고 — 작업 단계 모듈을 불러오지 못했습니다.")
      );
      els.detailBody.appendChild(fallback);
    }

    /* 보조 기록(접힘): 지시 → 읽음 → 답변 타임라인 · 원문 · 명시 ID 참조 · 답변 내용 */
    var record = detailSection("보조 기록");
    record.setAttribute("data-detail-section", "record");

    var toggle = document.createElement("button");
    toggle.type = "button";
    toggle.id = "board-record-toggle";
    toggle.className = "board-record-toggle";
    toggle.setAttribute("aria-expanded", recordOpen ? "true" : "false");
    toggle.setAttribute("aria-controls", "board-record-body");
    toggle.textContent =
      "지시 → 읽음 → 답변 기록 " + (recordOpen ? "접기 ▴" : "펼치기 ▾");
    record.appendChild(toggle);

    var recordBody = document.createElement("div");
    recordBody.id = "board-record-body";
    recordBody.className = "board-record-body";
    recordBody.hidden = !recordOpen;
    record.appendChild(recordBody);

    toggle.addEventListener("click", function () {
      recordOpen = !recordOpen;
      toggle.setAttribute("aria-expanded", recordOpen ? "true" : "false");
      toggle.textContent =
        "지시 → 읽음 → 답변 기록 " + (recordOpen ? "접기 ▴" : "펼치기 ▾");
      recordBody.hidden = !recordOpen;
    });

    /* 지시 원문 */
    recordBody.appendChild(make("h4", "board-detail-subtitle", "지시 원문"));
    recordBody.appendChild(make("div", "board-detail-message", item.message));

    /* 실제 타임라인 — 지시 → 읽음 → 답변 (보조 기록, 단계 추정 없음) */
    recordBody.appendChild(make("h4", "board-detail-subtitle", "지시 · 읽음 · 답변 시각"));
    var timeline = document.createElement("ol");
    timeline.className = "board-timeline";

    var stepCreated = make("li", "board-timeline-step");
    stepCreated.setAttribute("data-step", "created");
    stepCreated.appendChild(make("strong", "board-timeline-label", "지시"));
    stepCreated.appendChild(
      make(
        "span",
        "board-timeline-value",
        kstLabel(item.createdAt, now) + " KST · " + actor.label
      )
    );
    timeline.appendChild(stepCreated);

    var stepRead = make("li", "board-timeline-step");
    stepRead.setAttribute("data-step", "read");
    stepRead.appendChild(make("strong", "board-timeline-label", "읽음"));
    stepRead.appendChild(
      make(
        "span",
        "board-timeline-value",
        hasRead(item)
          ? kstLabel(item.readAt, now) + " KST · " + PM.chat.readByLabel(item)
          : "읽음 기록 없음"
      )
    );
    timeline.appendChild(stepRead);

    var stepReply = make("li", "board-timeline-step");
    stepReply.setAttribute("data-step", "reply");
    stepReply.appendChild(make("strong", "board-timeline-label", "답변"));
    stepReply.appendChild(
      make(
        "span",
        "board-timeline-value",
        isDone(item)
          ? kstLabel(item.repliedAt, now) + " KST · " +
            (replyActor ? replyActor.label : "답변 주체 미기록")
          : isDoneNoReply(item)
            ? "답변 기록 없음(종료 기록만 있음)"
            : "답변 대기"
      )
    );
    timeline.appendChild(stepReply);
    recordBody.appendChild(timeline);

    var limitNote = make(
      "p",
      "board-detail-limit",
      "진척 미보고 — 서버 feed에는 지시·읽음·답변 시각만 기록되며 중간 작업 단계·실제 진행률(%)은 보고되지 않습니다. 작업 단계는 위 '작업 단계 (실제 업무 flow)'에서 명시 보고만 표시합니다."
    );
    limitNote.setAttribute("data-progress", "unreported");
    recordBody.appendChild(limitNote);

    if (item.reply) {
      recordBody.appendChild(make("h4", "board-detail-subtitle", "답변 내용"));
      recordBody.appendChild(make("div", "board-detail-reply", item.reply));
    }

    /* 명시 ID 상호참조 — 본문에 정확히 적힌 ID 만. */
    var refs = extractRefIds(item);
    if (refs.length) {
      recordBody.appendChild(make("h4", "board-detail-subtitle", "명시 ID 참조"));
      recordBody.appendChild(
        make(
          "p",
          "board-detail-note",
          "지시·답변 본문에 정확히 적힌 메시지 ID만 표시합니다(임의 연관 없음)."
        )
      );
      var refList = document.createElement("ul");
      refList.className = "board-ref-list";
      refs.forEach(function (refId) {
        var li = document.createElement("li");
        var found = findItem(refId);
        if (found) {
          var refButton = document.createElement("button");
          refButton.type = "button";
          refButton.className = "board-ref";
          refButton.setAttribute("data-ref-id", refId);
          refButton.textContent = refId + " · " + excerpt(found.message, 24);
          refButton.addEventListener("click", function () {
            openDetail(refId, null);
          });
          li.appendChild(refButton);
        } else {
          li.appendChild(make("span", "board-ref board-ref--out", refId + " (조회 범위 밖)"));
        }
        refList.appendChild(li);
      });
      recordBody.appendChild(refList);
    }

    els.detailBody.appendChild(record);
  }

  function render() {
    if (!mounted) return;
    renderUpdated();
    renderScope();
    renderState();
    renderSummary();
    renderFilter();
    syncTargetOptions();
    renderList();
    renderDetail();
  }

  /* ------------------------------------------------------------ 동작 */

  function setStatusFilter(key) {
    if (STATUS_FILTERS.indexOf(key) === -1) return;
    statusFilter = key;
    render();
  }

  function setTargetFilter(key) {
    var value = key || "all";
    targetFilter = value;
    if (els.targetSelect && els.targetSelect.value !== value) {
      var exists = Array.prototype.some.call(els.targetSelect.options || [], function (option) {
        return option.value === value;
      });
      els.targetSelect.value = exists ? value : "all";
    }
    render();
  }

  function setFilterPanelOpen(open) {
    filterOpen = !!open;
    renderFilter();
  }

  function toggleFilterPanel() {
    setFilterPanelOpen(!filterOpen);
  }

  function resetFilters() {
    statusFilter = "all";
    targetFilter = "all";
    if (els.targetSelect) els.targetSelect.value = "all";
    if (els.statusSelect) els.statusSelect.value = "all";
    render();
  }

  function openDetail(id, trigger) {
    if (!id) return;
    var nextId = String(id);
    if (selectedId !== nextId) recordOpen = false;
    if (trigger && trigger.classList && trigger.classList.contains("task-card")) {
      lastTrigger = trigger;
    }
    selectedId = nextId;
    renderDetail();
  }

  function closeDetail() {
    if (!selectedId) return;
    selectedId = null;
    recordOpen = false;
    renderDetail();
    var target = lastTrigger;
    lastTrigger = null;
    if (target && target.isConnected && typeof target.focus === "function") {
      try {
        target.focus();
      } catch (ignored) {
        /* 포커스 복귀는 best-effort — 실패해도 화면 상태에는 영향 없음. */
      }
    }
  }

  /* malformed feed 응답 검증: items 배열이 없거나 비배열이거나 잘못된 행이 있으면 오류.
   * 정확히 빈 배열 [] 인 유효한 응답만 0건으로 봅니다. */
  function parseFeedData(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, error: "feed 응답 형식이 올바르지 않습니다 (객체가 아님)" };
    }
    if (!Array.isArray(data.items)) {
      return {
        ok: false,
        error:
          data.items === undefined
            ? "feed 응답에 items 배열이 없습니다"
            : "feed 응답의 items 가 배열이 아닙니다"
      };
    }
    for (var i = 0; i < data.items.length; i += 1) {
      if (!isValidRaw(data.items[i])) {
        return {
          ok: false,
          error: "feed 항목 " + (i + 1) + "번째 형식이 올바르지 않습니다 (id 없음 등)"
        };
      }
    }
    return {
      ok: true,
      items: data.items.map(normalize),
      generatedAt: data.generated_at ? data.generated_at : null
    };
  }

  async function refresh(options) {
    if (!ctx || !ctx.isSignedIn()) return;
    var manual = !!(options && options.manual);
    var seq = (requestSeq += 1);
    loading = true;
    if (manual && els.refresh) {
      els.refresh.disabled = true;
      els.refresh.textContent = "불러오는 중";
    }
    renderState();
    try {
      var data = await ctx.api.feed(board.FEED_LIMIT);
      if (seq !== requestSeq) return;
      var parsed = parseFeedData(data);
      if (!parsed.ok) {
        /* 잘못된 스키마/행: 0건으로 표시하지 않고 조회 오류로 두며 이전 성공 데이터를 보존합니다. */
        loading = false;
        loadError = parsed.error;
        try {
          render();
        } catch (ignored) {
          /* 페이지가 닫히는 중에는 다시 그리지 않습니다. */
        }
        return;
      }
      items = parsed.items;
      if (PM.taskflow) {
        var ingested = buildFlowStateFromFeed(parsed.items);
        flowState = ingested.state;
        lastFlowIngest = ingested.stats;
      }
      lastFetchedAt = nowMs();
      serverGeneratedAt = parsed.generatedAt;
      loadError = null;
      loading = false;
      if (selectedId && !findItem(selectedId)) selectedId = null;
      render();
    } catch (err) {
      if (seq !== requestSeq) return;
      loading = false;
      loadError = (err && err.message) || "알 수 없는 오류";
      try {
        if (ctx && typeof ctx.handleApiError === "function") {
          ctx.handleApiError(err, "작업 현황판을 불러오지 못했습니다");
        }
        render();
      } catch (ignored) {
        /* 페이지가 닫히는 중에는 다시 그리지 않습니다. */
      }
    } finally {
      if (manual && els.refresh) {
        els.refresh.disabled = false;
        els.refresh.textContent = "새로고침";
      }
    }
  }

  function onShow() {
    if (!mounted) return;
    shown = true;
    render();
    /* UI 전용 시계: 경과/stale 표시만 갱신하며 feed 호출은 하지 않습니다. */
    startClock();
    /* 탭을 열 때 한 번만 읽습니다 — 자동 폴링 없음. */
    refresh();
  }

  function onHide() {
    shown = false;
    stopClock();
  }

  function reset() {
    stopClock();
    items = [];
    lastFetchedAt = null;
    serverGeneratedAt = null;
    loading = false;
    loadError = null;
    statusFilter = "all";
    targetFilter = "all";
    selectedId = null;
    filterOpen = false;
    recordOpen = false;
    lastTrigger = null;
    lastFlowIngest = null;
    flowState = PM.taskflow ? PM.taskflow.createFlowState() : null;
    requestSeq += 1; /* 진행 중이던 응답 무시 */
    if (els.refresh) {
      els.refresh.disabled = false;
      els.refresh.textContent = "새로고침";
    }
    if (els.targetSelect) els.targetSelect.value = "all";
    if (els.statusSelect) els.statusSelect.value = "all";
    if (mounted) render();
    if (mounted && shown && ctx && ctx.isSignedIn()) startClock();
  }

  function init(context) {
    ctx = context;

    els.updated = document.getElementById("board-updated");
    els.refresh = document.getElementById("board-refresh");
    els.scope = document.getElementById("board-scope");
    els.state = document.getElementById("board-state");
    els.stateText = document.getElementById("board-state-text");
    els.countTotal = document.getElementById("board-count-total");
    els.countDone = document.getElementById("board-count-done");
    els.countDoneNoReply = document.getElementById("board-count-done-no-reply");
    els.countPendingRead = document.getElementById("board-count-pending-read");
    els.countPendingUnread = document.getElementById("board-count-pending-unread");
    els.countPending = document.getElementById("board-count-pending");
    els.countAttention = document.getElementById("board-count-attention");
    els.countHeld = document.getElementById("board-count-held");
    els.heldSummary = document.getElementById("board-held-summary");
    els.countAcked = document.getElementById("board-count-acked");
    els.rateLabel = document.getElementById("board-rate-label");
    els.rateValue = document.getElementById("board-rate-value");
    els.rateFoot = document.getElementById("board-rate-foot");
    els.filterToggle = document.getElementById("board-filter-toggle");
    els.filterPanel = document.getElementById("board-filter-panel");
    els.targetSelect = document.getElementById("board-target-select");
    els.statusSelect = document.getElementById("board-status-select");
    els.filterReset = document.getElementById("board-filter-reset");
    els.filterSummary = document.getElementById("board-filter-summary");
    els.list = document.getElementById("board-list");
    els.empty = document.getElementById("board-empty");
    els.detail = document.getElementById("board-detail");
    els.detailTitle = document.getElementById("board-detail-title");
    els.detailBody = document.getElementById("board-detail-body");
    els.detailClose = document.getElementById("board-detail-close");

    if (els.refresh) {
      els.refresh.addEventListener("click", function () {
        refresh({ manual: true });
      });
    }
    if (els.filterToggle) {
      els.filterToggle.addEventListener("click", toggleFilterPanel);
    }
    if (els.targetSelect) {
      els.targetSelect.addEventListener("change", function () {
        setTargetFilter(els.targetSelect.value);
      });
    }
    if (els.statusSelect) {
      els.statusSelect.addEventListener("change", function () {
        setStatusFilter(els.statusSelect.value);
      });
    }
    if (els.filterReset) {
      els.filterReset.addEventListener("click", resetFilters);
    }
    if (els.detailClose) {
      els.detailClose.addEventListener("click", closeDetail);
    }
    if (els.list) {
      els.list.addEventListener("keydown", function (event) {
        if (event.key !== "Enter" && event.key !== " " && event.key !== "Spacebar") return;
        var target = event.target;
        var card =
          target && typeof target.closest === "function" ? target.closest(".task-card") : null;
        if (!card) return;
        event.preventDefault();
        openDetail(card.getAttribute("data-id"), card);
      });
    }
    if (!keyListenerAttached) {
      keyListenerAttached = true;
      document.addEventListener("keydown", function (event) {
        if (event.key === "Escape" && selectedId) closeDetail();
      });
    }
    if (!visibilityListenerAttached) {
      visibilityListenerAttached = true;
      document.addEventListener("visibilitychange", onVisibilityChange);
    }

    mounted = true;
    render();
  }

  /* ------------------------------------------------------------ 공개 */

  board.FEED_LIMIT = FEED_LIMIT;
  board.ATTENTION_MS = ATTENTION_MS;
  board.STALE_MS = STALE_DEFAULT_MS;
  board.CLOCK_MS = CLOCK_DEFAULT_MS;
  board.EXCERPT_MAX = EXCERPT_MAX;
  board.setClock = function (partial) {
    if (!partial || typeof partial !== "object") return;
    ["now", "setInterval", "clearInterval"].forEach(function (key) {
      if (typeof partial[key] === "function") clockSource[key] = partial[key];
    });
  };
  board.tickClock = tickClock;
  board.isClockRunning = function () {
    return clockRunning;
  };
  board.getFlowState = function () {
    return ensureFlowState();
  };
  board.getFlowIngestStats = function () {
    return lastFlowIngest;
  };
  /* 향후 backend 단계 보고가 붙으면 이 자리에 명시 flow 상태를 연결합니다(현재는 빈 상태 = 미보고). */
  board.setFlowState = function (state) {
    flowState = state;
    if (mounted) render();
  };
  board.helpers = {
    normalize: normalize,
    classify: classify,
    isDone: isDone,
    isDoneNoReply: isDoneNoReply,
    isClosed: isClosed,
    isAnswerTarget: isAnswerTarget,
    hasExactHeldPrefix: hasExactHeldPrefix,
    isHeldNotRun: isHeldNotRun,
    isHeldWorkState: isHeldWorkState,
    workStateInfo: workStateInfo,
    workStateFor: workStateFor,
    parseFeedData: parseFeedData,
    buildFlowStateFromFeed: buildFlowStateFromFeed,
    hasRead: hasRead,
    needsAttention: needsAttention,
    waitMs: waitMs,
    lastUpdatedAt: lastUpdatedAt,
    taskTimeText: taskTimeText,
    elapsedText: elapsedText,
    excerpt: excerpt,
    extractRefIds: extractRefIds,
    stateInfo: stateInfo,
    ackInfo: ackInfo,
    isSharedKey: isSharedKey,
    rateInfo: rateInfo,
    groupKeyFor: groupKeyFor,
    groupInfo: groupInfo,
    filterItems: filterItems,
    compareListItems: compareListItems
  };
  board.init = init;
  board.onShow = onShow;
  board.onHide = onHide;
  board.reset = reset;
  board.refresh = refresh;
  board.openDetail = openDetail;
  board.closeDetail = closeDetail;
  board.setStatusFilter = setStatusFilter;
  board.setTargetFilter = setTargetFilter;
  board.setFilterPanelOpen = setFilterPanelOpen;
  board.toggleFilterPanel = toggleFilterPanel;
  board.resetFilters = resetFilters;

  PM.taskboard = board;
})();
