/*
 * 4단계: 비서실 작업 현황판 (읽기 전용).
 *
 * - 데이터: GET /api/agent-chat/feed?limit=200 한 번의 읽기 응답만 사용합니다.
 *   · 탭을 열 때(onShow) 한 번, '새로고침' 버튼을 누를 때 한 번만 다시 읽습니다.
 *   · 자동 데이터 폴링 없음(경과·stale 표시용 UI 전용 시계만) · 새 API 없음 · 서버/Render/키/기록 변경 없음 · 모델 호출 없음.
 * - 표시 원칙 (서버 feed에 실제로 기록된 필드만 사용)
 *   · '답변 완료'는 실제 reply(공백 아닌 문자열)가 있는 항목만입니다.
 *   · status=done 이지만 reply 가 없는 항목(feed-only /agent-chat/post 사례, acked=true·target=null 포함)은
 *     '종료 기록만 있음(답변 없음)'으로 별도 분류하며 '답변 완료'로 세지 않습니다.
 *   · 답변 전(pending) 항목은 read_at 유무로만 '읽음 · 답변 대기' / '읽음 기록 없음 · 대기'로 나눕니다.
 *   · ACK(acked)는 별도 작은 배지이며 완료 추정에 쓰지 않습니다.
 *   · 실제 작업 진행률(%)·완료 추정·단계 추정은 하지 않습니다. 중간 단계는 '진척 미보고'로 명시합니다.
 *   · 응답 완료율의 분모는 명확한 답변 대상(target 이 있는 지시)만이며, 조회 전체 건수는 별도 표기합니다.
 *   · malformed feed 응답(items 없음/비배열/잘못된 행)은 0건이 아니라 조회 오류로 표시하고 이전 성공 데이터를 보존합니다.
 *     정확히 빈 배열 [] 인 성공 응답만 0건으로 표시합니다.
 *   · stale/경과 표시는 네트워크 호출 없는 UI 전용 시계(30초)로 갱신하며, 탭이 숨겨지면 정지하고
 *     다시 보일 때 즉시 1회 갱신 후 재개합니다(빈 데이터에서도 stale 표기).
 *   · 완료 비율은 '응답 완료율(답변 대상 N건 중 M건, 조회 전체 K건)'이며 작업 진행률이 아닙니다.
 *   · AI 카드는 서버 target 기준(활성 5명: 메타 뮤즈 · 피클AI · 서브 피클 · Codex · 닷 + 데이터에 있는 기타 대상).
 *   · 공용 키(api_key/bridge) 발신은 chat.js 규칙대로 '공용 릴레이'로 표시합니다(개별 발신자 단정 금지).
 *   · 상세는 '작업 계획'(지시 원문)과 '실제 진행'(지시 → 읽음 → 답변 타임라인)을 구분해 표시합니다.
 *     다른 지시·회신과의 연관은 본문에 정확히 적힌 메시지 ID(msg_...)만 상호참조합니다.
 *   · 민감 내용은 목록에서 짧은 발췌(최대 48자, URL은 '(링크)')로 최소 표시하고 상세에서만 원문을 보여 줍니다.
 *   · 모든 텍스트 삽입은 textContent 로만 합니다(HTML 안전 이스케이프).
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});

  var FEED_LIMIT = 200;
  var ATTENTION_MS = 30 * 60 * 1000;
  var STALE_DEFAULT_MS = 2 * 60 * 1000;
  var CLOCK_DEFAULT_MS = 30 * 1000;
  var EXCERPT_MAX = 48;

  var ACTIVE_TARGETS = [
    { key: "muse", icon: "✨", label: "메타 뮤즈" },
    { key: "pickle", icon: "🥒", label: "피클AI" },
    { key: "sryan", icon: "🌿", label: "서브 피클" },
    { key: "chatgpt", icon: "🤖", label: "Codex" },
    { key: "dot", icon: "🔵", label: "닷" }
  ];

  var EXTRA_TARGET_LABELS = {
    "agent-room": { icon: "🤝", label: "에이전트 회의" },
    "agent-chat": { icon: "💬", label: "에이전트 채팅" },
    "__none__": { icon: "❔", label: "대상 미기록" }
  };

  var STATUS_FILTERS = ["all", "done", "done-no-reply", "pending-read", "pending-unread", "acked"];
  var STATUS_FILTER_LABELS = {
    all: "전체 지시",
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
      maxTurns: maxTurns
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

  /* 카드/필터 그룹: 서버 target 기준(chat.js targetKey). target 이 없으면 '__none__', 그 밖은 'other:<raw>'. */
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

  /* ------------------------------------------------------------ 카드 계산 */

  function comparePending(a, b, now) {
    var aa = needsAttention(a, now) ? 0 : 1;
    var ba = needsAttention(b, now) ? 0 : 1;
    if (aa !== ba) return aa - ba;
    var ac = parseTime(a.createdAt);
    var bc = parseTime(b.createdAt);
    return (ac === null ? Infinity : ac) - (bc === null ? Infinity : bc);
  }

  function listRank(item) {
    if (isDone(item)) return 1;
    if (isDoneNoReply(item)) return 2;
    return 0;
  }

  function compareListItems(a, b, now) {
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

  function compareCards(a, b) {
    if (a.attention !== b.attention) return a.attention ? -1 : 1;
    if (a.waitMs !== b.waitMs) return b.waitMs - a.waitMs;
    if (b.pending.length !== a.pending.length) return b.pending.length - a.pending.length;
    return a.order - b.order;
  }

  /* opts: { now, error } */
  function buildCards(list, opts) {
    var options = opts || {};
    var now = options.now === undefined ? nowMs() : options.now;
    var error = !!options.error;
    var map = {};
    var extras = {};
    var order = 0;

    ACTIVE_TARGETS.forEach(function (def) {
      map[def.key] = {
        key: def.key,
        icon: def.icon,
        label: def.label,
        items: [],
        order: order
      };
      order += 1;
    });

    (list || []).forEach(function (item) {
      var g = groupKeyFor(item);
      if (!map[g] && !extras[g]) {
        var def = groupInfo(g);
        extras[g] = { key: g, icon: def.icon, label: def.label, items: [], order: 0 };
      }
      (map[g] || extras[g]).items.push(item);
    });

    var extraKeys = Object.keys(extras).sort();
    var cards = ACTIVE_TARGETS.map(function (def) {
      return map[def.key];
    }).concat(
      extraKeys.map(function (key) {
        return extras[key];
      })
    );
    /* 기타 카드는 활성 5명 뒤에 둡니다(동점일 때). */
    cards.forEach(function (card, index) {
      if (card.items.length && card.order === 0 && !map[card.key]) card.order = 100 + index;
      card.pending = card.items.filter(function (item) {
        return !isClosed(item);
      });
      card.done = card.items.filter(function (item) {
        return isDone(item);
      });
      card.doneNoReply = card.items.filter(function (item) {
        return isDoneNoReply(item);
      });
      card.pending.sort(function (a, b) {
        return comparePending(a, b, now);
      });
      card.total = card.items.length;
      card.ackedCount = card.done.filter(function (item) {
        return item.acked;
      }).length;
      card.sharedCount = card.items.filter(function (item) {
        return isSharedKey(item);
      }).length;
      card.lastRepliedAt = null;
      var lastReplyMs = -1;
      card.done.forEach(function (item) {
        var ms = parseTime(item.repliedAt);
        if (ms !== null && ms > lastReplyMs) {
          lastReplyMs = ms;
          card.lastRepliedAt = item.repliedAt;
        }
      });
      card.waitMs = 0;
      card.pending.forEach(function (item) {
        var wait = waitMs(item, now);
        if (wait > card.waitMs) card.waitMs = wait;
      });
      card.attention = error || card.pending.some(function (item) {
        return needsAttention(item, now);
      });
    });

    cards.sort(compareCards);
    return cards;
  }

  function filterItems(list, status, target, now) {
    return (list || [])
      .filter(function (item) {
        if (target && target !== "all" && groupKeyFor(item) !== target) return false;
        if (!status || status === "all") return true;
        var cls = classify(item);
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

  /* ------------------------------------------------------------ 렌더 */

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
    parts.push("공용 키(api_key) 발신은 '공용 릴레이'로 표시 · 작업 진행률(%) 없음 · 읽기 전용");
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

  function renderSummary() {
    var total = items.length;
    var done = 0;
    var doneNoReply = 0;
    var pendingRead = 0;
    var pendingUnread = 0;
    var acked = 0;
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
    if (els.countAcked) els.countAcked.textContent = String(acked);
    var rate = rateInfo(answerTargets, answeredTargets, total);
    if (els.rateLabel) els.rateLabel.textContent = rate.label;
    if (els.rateValue) els.rateValue.textContent = rate.text;
    if (els.rateFoot) els.rateFoot.textContent = rate.foot;
    (els.tiles || []).forEach(function (tile) {
      var key = tile.getAttribute("data-status-filter");
      var active = key === statusFilter;
      tile.classList.toggle("is-active", active);
      tile.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function pendingItemNode(item, now) {
    var li = document.createElement("li");
    li.className = "board-card-item";
    var button = document.createElement("button");
    button.type = "button";
    button.className = "board-item";
    button.setAttribute("data-id", item.id);
    button.setAttribute("data-state", classify(item));

    var info = stateInfo(item);
    var actor = actorInfo(item.sender, item.authKind);
    button.appendChild(make("span", "board-item-sender", actor.label));
    button.appendChild(make("span", "board-item-title", excerpt(item.message)));
    button.appendChild(badge("board-badge--" + info.key, info.label));
    if (isSharedKey(item)) button.appendChild(badge("board-badge--shared", "공용 릴레이"));
    button.appendChild(make("span", "board-item-read", readReceiptText(item, now)));
    button.appendChild(make("span", "board-item-age", "대기 " + elapsedText(waitMs(item, now))));

    button.addEventListener("click", function () {
      openDetail(item.id);
    });
    li.appendChild(button);
    return li;
  }

  function cardNode(card, now) {
    var article = document.createElement("article");
    article.className = "board-card board-card--" + card.key.replace(/[^a-z0-9_-]/gi, "_");
    if (targetFilter === card.key) article.classList.add("is-selected");
    if (card.attention) article.classList.add("is-attention");
    article.setAttribute("data-target-key", card.key);
    article.setAttribute("data-attention", card.attention ? "true" : "false");

    var select = document.createElement("button");
    select.type = "button";
    select.className = "board-card-select";
    select.setAttribute("data-target-key", card.key);
    var pressed = targetFilter === card.key;
    select.setAttribute("aria-pressed", pressed ? "true" : "false");
    select.setAttribute(
      "aria-label",
      card.label + " — " + (pressed ? "AI 필터 해제" : "이 AI만 보기")
    );
    select.appendChild(make("span", "board-card-icon", card.icon));
    select.appendChild(make("span", "board-card-name", card.label));
    select.appendChild(
      make(
        "span",
        "board-card-counts",
        "미처리 " + card.pending.length + " · 완료 " + card.done.length +
          " · 답변 없음 " + card.doneNoReply.length
      )
    );
    if (loadError) {
      select.appendChild(badge("board-badge--error", "조회 오류"));
    } else if (card.attention) {
      select.appendChild(badge("board-badge--attention", "주의 필요"));
    }
    select.addEventListener("click", function () {
      toggleTargetFilter(card.key);
    });
    article.appendChild(select);

    var meta = make(
      "p",
      "board-card-meta",
      "최근 답변: " +
        (card.lastRepliedAt ? kstLabel(card.lastRepliedAt, now) : "없음") +
        (card.pending.length ? " · 최장 대기 " + elapsedText(card.waitMs) : "")
    );
    article.appendChild(meta);

    var list = document.createElement("ul");
    list.className = "board-card-items";
    if (!card.pending.length) {
      list.appendChild(make("li", "board-card-none", "미처리 지시 없음"));
    } else {
      card.pending.forEach(function (item) {
        list.appendChild(pendingItemNode(item, now));
      });
    }
    article.appendChild(list);

    var foot = make(
      "p",
      "board-card-foot",
      "답변 완료 " + card.done.length + "건 · 종료 기록(답변 없음) " + card.doneNoReply.length +
        "건 · ACK 확인 " + card.ackedCount + "건" +
        (card.sharedCount ? " · 공용 릴레이 " + card.sharedCount + "건" : "")
    );
    article.appendChild(foot);
    return article;
  }

  function syncTargetOptions(cards) {
    if (!els.targetSelect) return;
    var wanted = {};
    cards.forEach(function (card) {
      wanted[card.key] = card.label;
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

  function renderCards() {
    if (!els.cards) return;
    var now = nowMs();
    var cards = buildCards(items, { now: now, error: !!loadError });
    syncTargetOptions(cards);
    els.cards.textContent = "";
    cards.forEach(function (card) {
      els.cards.appendChild(cardNode(card, now));
    });
    if (els.cardsEmpty) els.cardsEmpty.hidden = cards.length > 0;
  }

  function listRowNode(item, now) {
    var li = document.createElement("li");
    li.className = "board-list-item";
    li.setAttribute("role", "listitem");
    var button = document.createElement("button");
    button.type = "button";
    button.className = "board-row";
    button.setAttribute("data-id", item.id);
    button.setAttribute("data-state", classify(item));
    button.setAttribute("data-target-key", groupKeyFor(item));

    var group = groupInfo(groupKeyFor(item));
    var actor = actorInfo(item.sender, item.authKind);
    var info = stateInfo(item);
    button.appendChild(make("span", "board-row-target", group.icon + " " + group.label));
    button.appendChild(make("span", "board-row-sender", actor.label));
    button.appendChild(make("span", "board-row-title", excerpt(item.message)));
    button.appendChild(badge("board-badge--" + info.key, info.label));
    var ack = ackInfo(item);
    if (ack) button.appendChild(badge("board-badge--ack-" + ack.key, ack.text));
    if (isSharedKey(item)) button.appendChild(badge("board-badge--shared", "공용 릴레이"));
    button.appendChild(make("span", "board-row-read", readReceiptText(item, now)));
    if (isDone(item)) {
      button.appendChild(
        make(
          "span",
          "board-row-time",
          "답변 " + kstLabel(item.repliedAt, now) + " KST"
        )
      );
    } else if (isDoneNoReply(item)) {
      button.appendChild(make("span", "board-row-time", "답변 없음 · 종료 기록"));
    } else {
      button.appendChild(make("span", "board-row-time", "대기 " + elapsedText(waitMs(item, now))));
    }

    button.addEventListener("click", function () {
      openDetail(item.id);
    });
    li.appendChild(button);
    return li;
  }

  function filterSummaryText() {
    var parts = [STATUS_FILTER_LABELS[statusFilter] || "전체 지시"];
    if (targetFilter && targetFilter !== "all") {
      var group = groupInfo(targetFilter);
      parts.push(group.icon + " " + group.label);
    } else {
      parts.push("전체 AI");
    }
    return parts.join(" · ");
  }

  function renderList() {
    if (!els.list) return;
    var now = nowMs();
    var rows = filterItems(items, statusFilter, targetFilter, now);
    els.list.textContent = "";
    rows.forEach(function (item) {
      els.list.appendChild(listRowNode(item, now));
    });
    if (els.empty) {
      els.empty.hidden = rows.length > 0;
      if (!rows.length) {
        if (loadError && !items.length) {
          els.empty.textContent = "조회 오류로 표시할 지시가 없습니다.";
        } else if (lastFetchedAt && !items.length) {
          els.empty.textContent = "조회 0건 — 표시할 지시가 없습니다.";
        } else {
          els.empty.textContent = "선택한 필터에 맞는 지시가 없습니다.";
        }
      }
    }
    if (els.filterSummary) els.filterSummary.textContent = filterSummaryText();
  }

  function renderFilterReset() {
    if (!els.filterReset) return;
    var active = statusFilter !== "all" || (targetFilter && targetFilter !== "all");
    els.filterReset.hidden = !active;
  }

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

    var badges = make("div", "board-detail-badges");
    badges.appendChild(badge("board-badge--" + info.key, info.label));
    var ack = ackInfo(item);
    if (ack) badges.appendChild(badge("board-badge--ack-" + ack.key, ack.text));
    if (isSharedKey(item)) badges.appendChild(badge("board-badge--shared", "공용 릴레이"));
    els.detailBody.appendChild(badges);

    var meta = document.createElement("dl");
    meta.className = "board-detail-meta";
    addMeta(meta, "메시지 ID", item.id);
    addMeta(meta, "수신 대상", group.icon + " " + group.label);
    addMeta(
      meta,
      "발신자",
      actor.label + (item.authKind ? " (" + item.authKind + ")" : "")
    );
    addMeta(meta, "지시 시각", kstLabel(item.createdAt, now) + " KST");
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
          "공용 키(api_key)로 인증된 항목입니다 — 개별 발신자를 단정하지 않고 '공용 릴레이'로 표시합니다."
        )
      );
    }

    /* 작업 계획 — 기존 지시 원문만. 구조화된 계획 보고는 없음. */
    var plan = detailSection("작업 계획");
    plan.setAttribute("data-detail-section", "plan");
    plan.appendChild(
      make(
        "p",
        "board-detail-note",
        "AI가 따로 보고한 작업 계획은 feed에 없습니다 — 지시 원문에 명시된 내용만 표시합니다."
      )
    );
    plan.appendChild(make("h4", "board-detail-subtitle", "지시 원문"));
    plan.appendChild(make("div", "board-detail-message", item.message));
    els.detailBody.appendChild(plan);

    /* 실제 진행 — 지시 → 읽음 → 답변 타임라인만. 단계·% 추정 없음. */
    var progress = detailSection("실제 진행");
    progress.setAttribute("data-detail-section", "progress");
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
    progress.appendChild(timeline);

    var limitNote = make(
      "p",
      "board-detail-limit",
      "진척 미보고 — 서버 feed에는 지시·읽음·답변 시각만 기록되며 중간 작업 단계·실제 진행률(%)은 보고되지 않습니다."
    );
    limitNote.setAttribute("data-progress", "unreported");
    progress.appendChild(limitNote);

    if (item.reply) {
      progress.appendChild(make("h4", "board-detail-subtitle", "답변 내용"));
      progress.appendChild(make("div", "board-detail-reply", item.reply));
    }
    els.detailBody.appendChild(progress);

    /* 명시 ID 상호참조 — 본문에 정확히 적힌 ID 만. */
    var refs = extractRefIds(item);
    if (refs.length) {
      var refSection = detailSection("명시 ID 참조");
      refSection.setAttribute("data-detail-section", "refs");
      refSection.appendChild(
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
            openDetail(refId);
          });
          li.appendChild(refButton);
        } else {
          li.appendChild(make("span", "board-ref board-ref--out", refId + " (조회 범위 밖)"));
        }
        refList.appendChild(li);
      });
      refSection.appendChild(refList);
      els.detailBody.appendChild(refSection);
    }
  }

  function render() {
    if (!mounted) return;
    renderUpdated();
    renderScope();
    renderState();
    renderSummary();
    renderCards();
    renderList();
    renderDetail();
    renderFilterReset();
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

  function toggleTargetFilter(key) {
    if (!key) return;
    targetFilter = targetFilter === key ? "all" : key;
    render();
  }

  function resetFilters() {
    statusFilter = "all";
    targetFilter = "all";
    if (els.targetSelect) els.targetSelect.value = "all";
    render();
  }

  function openDetail(id) {
    if (!id) return;
    selectedId = String(id);
    renderDetail();
  }

  function closeDetail() {
    selectedId = null;
    renderDetail();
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
    requestSeq += 1; /* 진행 중이던 응답 무시 */
    if (els.refresh) {
      els.refresh.disabled = false;
      els.refresh.textContent = "새로고침";
    }
    if (els.targetSelect) els.targetSelect.value = "all";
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
    els.tileWrap = document.getElementById("board-summary-tiles");
    els.countTotal = document.getElementById("board-count-total");
    els.countDone = document.getElementById("board-count-done");
    els.countDoneNoReply = document.getElementById("board-count-done-no-reply");
    els.countPendingRead = document.getElementById("board-count-pending-read");
    els.countPendingUnread = document.getElementById("board-count-pending-unread");
    els.countAcked = document.getElementById("board-count-acked");
    els.rateLabel = document.getElementById("board-rate-label");
    els.rateValue = document.getElementById("board-rate-value");
    els.rateFoot = document.getElementById("board-rate-foot");
    els.targetSelect = document.getElementById("board-target-select");
    els.filterReset = document.getElementById("board-filter-reset");
    els.cards = document.getElementById("board-cards");
    els.cardsEmpty = document.getElementById("board-cards-empty");
    els.list = document.getElementById("board-list");
    els.empty = document.getElementById("board-empty");
    els.filterSummary = document.getElementById("board-filter-summary");
    els.detail = document.getElementById("board-detail");
    els.detailTitle = document.getElementById("board-detail-title");
    els.detailBody = document.getElementById("board-detail-body");
    els.detailClose = document.getElementById("board-detail-close");

    els.tiles = els.tileWrap
      ? Array.prototype.slice.call(
          els.tileWrap.querySelectorAll(".board-tile[data-status-filter]")
        )
      : [];
    els.tiles.forEach(function (tile) {
      tile.addEventListener("click", function () {
        setStatusFilter(tile.getAttribute("data-status-filter"));
      });
    });

    if (els.refresh) {
      els.refresh.addEventListener("click", function () {
        refresh({ manual: true });
      });
    }
    if (els.targetSelect) {
      els.targetSelect.addEventListener("change", function () {
        setTargetFilter(els.targetSelect.value);
      });
    }
    if (els.filterReset) {
      els.filterReset.addEventListener("click", resetFilters);
    }
    if (els.detailClose) {
      els.detailClose.addEventListener("click", closeDetail);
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
  board.helpers = {
    normalize: normalize,
    classify: classify,
    isDone: isDone,
    isDoneNoReply: isDoneNoReply,
    isClosed: isClosed,
    isAnswerTarget: isAnswerTarget,
    parseFeedData: parseFeedData,
    hasRead: hasRead,
    needsAttention: needsAttention,
    waitMs: waitMs,
    elapsedText: elapsedText,
    excerpt: excerpt,
    extractRefIds: extractRefIds,
    stateInfo: stateInfo,
    ackInfo: ackInfo,
    isSharedKey: isSharedKey,
    rateInfo: rateInfo,
    groupKeyFor: groupKeyFor,
    groupInfo: groupInfo,
    buildCards: buildCards,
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
  board.resetFilters = resetFilters;

  PM.taskboard = board;
})();
