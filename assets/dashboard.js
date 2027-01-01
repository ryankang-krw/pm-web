/*
 * 2단계: 비서실 화면 — 지시 대상 선택과 대화 피드.
 * - 보내기: POST /api/muse-chat/send  ({ message, source })
 *   · 다중 발송 모드: 활성 5명(메타 뮤즈·피클AI·서브 피클·Codex·닷)을 여러 명 선택하거나 ALL 로
 *     전체 선택해 대상별로 기존 send API 를 따로 호출(fan-out)합니다. 대상별 독립 idempotency_key,
 *     독립 메시지 ID·큐, 부분 실패 시 실패 대상만 재시도(성공 대상 재발송 금지).
 *     미연결 안티그래비티·Gemini 는 disabled 이며 ALL·발송 대상에서 제외됩니다.
 * - 답변:   GET  /api/muse-chat/replies 25초 폴링 → 화면 표시 → POST /api/muse-chat/ack
 * - 기록:   현재 탭의 sessionStorage 에만 저장
 *
 * 지시 대상(활성 — 실제 릴레이 전송 가능, pm 릴레이 `canonical_source` 기준)
 *   ✨ 메타 뮤즈   source=dashboard         → target=dashboard(muse)
 *   🥒 피클AI      source=dashboard-pickle  → target=pickle
 *   🌿 서브 피클   source=dashboard-sryan   → target=sryan   (발신/수신 배지 이름은 피클(Sryan))
 *   🤖 Codex       source=dashboard-chatgpt → target=chatgpt
 *   🔵 닷          source=dashboard-dot     → target=dot
 *
 * 미연결 · 수동 지원 (선택지에는 보이지만 disabled — 릴레이로 보내지 않음)
 *   🛸 안티그래비티 / ♊ Gemini: pm 릴레이에 이들을 답하는 통로·워커가 없으므로
 *   어떤 source 로도 POST 하지 않습니다(허위 릴레이 전송 금지).
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});
  var FEED_KEY = "pm.dash.feed.v1";
  var TARGET_KEY = "pm.dash.target.v1";
  var POLL_MS = 25000;
  var MAX_TEXT = 4000;

  var TARGETS = {
    muse: {
      key: "muse",
      label: "메타 뮤즈",
      icon: "✨",
      source: "dashboard",
      target: "dashboard",
      placeholder: "메타 뮤즈에게 지시하기",
      hint: "✨ 메타 뮤즈 · 25초마다 답변을 확인해요"
    },
    pickle: {
      key: "pickle",
      label: "피클AI",
      icon: "🥒",
      source: "dashboard-pickle",
      target: "pickle",
      placeholder: "피클AI에게 지시하기",
      hint: "🥒 피클AI · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    },
    sryan: {
      key: "sryan",
      label: "서브 피클",
      icon: "🌿",
      source: "dashboard-sryan",
      target: "sryan",
      placeholder: "서브 피클에게 지시하기",
      hint: "🌿 서브 피클(피클(Sryan)) · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    },
    chatgpt: {
      key: "chatgpt",
      label: "Codex",
      icon: "🤖",
      source: "dashboard-chatgpt",
      target: "chatgpt",
      placeholder: "Codex에게 지시하기",
      hint: "🤖 Codex · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    },
    dot: {
      key: "dot",
      label: "닷",
      icon: "🔵",
      source: "dashboard-dot",
      target: "dot",
      placeholder: "닷에게 지시하기",
      hint: "🔵 닷 · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    }
  };

  /* 미연결 · 수동 지원: 선택지에는 노출하지만(disabled) 릴레이로 보낼 수 없는 대상.
   * 이 대상이 선택된 상태로 폼을 제출해도 POST /api/muse-chat/send 를 호출하지 않습니다. */
  var UNAVAILABLE_TARGETS = {
    antigravity: { key: "antigravity", label: "안티그래비티", icon: "🛸", note: "미연결 · 수동 지원" },
    gemini: { key: "gemini", label: "Gemini", icon: "♊", note: "미연결 · 수동 지원" }
  };

  /* 다중 수신 fan-out 대상 — 실제로 릴레이가 연결된 활성 5명만. 순서는 지시 대상 선택지와 같습니다.
   * 미연결 안티그래비티·Gemini 는 여기에 넣지 않으며, ALL 도 정확히 이 5명만 선택합니다. */
  var ACTIVE_KEYS = ["muse", "pickle", "sryan", "chatgpt", "dot"];

  var els = {};
  var ctx = null;
  var feed = [];
  var targetKey = "muse";
  var poller = null;
  var mounted = false;
  var sending = false;
  var multiMode = false;
  /* 마지막 다중 발송 1회의 결과: { id, text, items: [{ key, label, source, target, idemKey,
   *   entryId, id, status: "queued"|"sending"|"sent"|"failed", error, duplicate }] } */
  var multiBatch = null;
  var lastCheckedAt = null;
  var refreshTimer = null;
  var firstRender = true;

  function byCreatedAt(a, b) {
    return String(a.createdAt).localeCompare(String(b.createdAt));
  }

  function target() {
    return TARGETS[targetKey] || TARGETS.muse;
  }

  function unavailableTarget(value) {
    return UNAVAILABLE_TARGETS[value] || null;
  }

  /* --------------------------------------------------- 다중 수신 · ALL */

  function selectedMultiKeys() {
    var keys = [];
    ACTIVE_KEYS.forEach(function (key) {
      var box = els.multiBoxes && els.multiBoxes[key];
      if (box && box.checked && !box.disabled) keys.push(key);
    });
    return keys;
  }

  /* 전송 전에 항상 전체 발송 대상 목록과 개수를 보여 줍니다. */
  function updateMultiControls() {
    if (!els.multiSummary) return;
    var keys = selectedMultiKeys();
    var allSelected = keys.length === ACTIVE_KEYS.length;
    if (!keys.length) {
      els.multiSummary.textContent = "발송 대상 0명 — 대상을 1명 이상 선택하세요";
    } else {
      var names = keys.map(function (key) {
        return TARGETS[key].label;
      });
      els.multiSummary.textContent = "발송 대상 " + keys.length + "명: " + names.join(" · ");
    }
    if (els.multiAll) {
      els.multiAll.setAttribute("aria-pressed", allSelected ? "true" : "false");
      els.multiAll.classList.toggle("is-active", allSelected);
    }
  }

  function setMultiMode(value) {
    multiMode = !!value;
    if (els.targetField) els.targetField.hidden = multiMode;
    if (els.multiPanel) els.multiPanel.hidden = !multiMode;
    if (els.multiToggle) {
      els.multiToggle.setAttribute("aria-expanded", multiMode ? "true" : "false");
      els.multiToggle.setAttribute("aria-pressed", multiMode ? "true" : "false");
      els.multiToggle.classList.toggle("is-active", multiMode);
      els.multiToggle.textContent = multiMode ? "👥 다중 발송 사용 중" : "👥 다중 발송";
    }
    if (multiMode) {
      if (els.hint) els.hint.textContent = "👥 여러 대상 선택 · 대상별 독립 메시지 ID로 각각 전송해요";
      if (els.input) els.input.placeholder = "여러 대상에게 보낼 지시하기";
      updateMultiControls();
    } else if (mounted) {
      onTargetChange();
    }
  }

  /* ALL — 활성 5명만 전체 선택/해제. 미연결 대상은 disabled 라 절대 포함되지 않습니다. */
  function toggleMultiAll() {
    if (sending) return;
    var allSelected = selectedMultiKeys().length === ACTIVE_KEYS.length;
    ACTIVE_KEYS.forEach(function (key) {
      var box = els.multiBoxes[key];
      if (box && !box.disabled) box.checked = !allSelected;
    });
    updateMultiControls();
  }

  function localEntry(chosen, text) {
    return {
      id: "local_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      message: text,
      source: chosen.source,
      sender: "dashboard",
      authenticatedSource: "dashboard",
      authKind: "session",
      target: chosen.target,
      repliedBy: null,
      replyAuthKind: null,
      readAt: null,
      readBy: null,
      readAuthKind: null,
      createdAt: new Date().toISOString(),
      repliedAt: null,
      reply: null,
      status: "sending",
      acked: false,
      local: true
    };
  }

  function multiItemRow(item) {
    var li = document.createElement("li");
    var stateClass = item.status === "sent" ? "sent" : item.status === "failed" ? "failed" : "sending";
    li.className = "multi-result-item is-" + stateClass;
    var mark = item.status === "sent" ? "✓" : item.status === "failed" ? "✗" : "…";
    li.appendChild(document.createTextNode(mark + " " + item.label));
    if (item.status === "sent") {
      var idNode = document.createElement("span");
      idNode.className = "multi-result-id";
      idNode.textContent = (item.id || "") + (item.duplicate ? " (중복 방지 재확인)" : "");
      li.appendChild(idNode);
    } else if (item.status === "failed") {
      var reason = document.createElement("span");
      reason.className = "multi-result-reason";
      reason.textContent = item.error || "전송 실패";
      li.appendChild(reason);
    }
    return li;
  }

  function renderResult() {
    if (!els.multiResult) return;
    if (!multiBatch) {
      els.multiResult.hidden = true;
      if (els.multiRetry) els.multiRetry.hidden = true;
      return;
    }
    var items = multiBatch.items || [];
    var sent = items.filter(function (it) { return it.status === "sent"; });
    var failed = items.filter(function (it) { return it.status === "failed"; });
    var busy = sending;
    els.multiResult.hidden = false;
    var summary;
    if (busy) {
      var done = sent.length + failed.length;
      summary = "전송 중… (" + done + "/" + items.length + "명 완료)";
    } else if (failed.length === 0 && sent.length === items.length) {
      summary = "발송 완료 · 성공 " + sent.length + "명 (대상별 독립 메시지 ID)";
    } else if (sent.length === 0) {
      summary = "발송 실패 · 성공 0명 · 실패 " + failed.length + "명";
    } else {
      summary = "부분 실패 · 성공 " + sent.length + "명 · 실패 " + failed.length + "명";
    }
    els.multiResultSummary.textContent = summary;
    if (els.multiResultList) {
      els.multiResultList.textContent = "";
      items.forEach(function (item) {
        els.multiResultList.appendChild(multiItemRow(item));
      });
    }
    if (els.multiRetry) {
      els.multiRetry.hidden = !(failed.length > 0 && !busy);
      els.multiRetry.disabled = busy;
      els.multiRetry.textContent = "실패 대상만 재시도 (" + failed.length + "명)";
    }
  }

  function findPair(id) {
    for (var i = 0; i < feed.length; i += 1) {
      if (feed[i].id === id) return feed[i];
    }
    return null;
  }

  function normalize(raw) {
    var reply = typeof raw.reply === "string" && raw.reply ? raw.reply : null;
    var maxTurns = Number(raw.max_turns || raw.maxTurns || 1);
    if (!isFinite(maxTurns) || maxTurns < 1) maxTurns = 1;
    var turnIndex = Number(raw.turn_index || raw.turnIndex || 1);
    if (!isFinite(turnIndex) || turnIndex < 1) turnIndex = 1;
    var turnsLeft = Number(raw.turns_left || raw.turnsLeft || 0);
    if (!isFinite(turnsLeft) || turnsLeft < 0) turnsLeft = 0;
    return {
      id: String(raw.id || ""),
      message: String(raw.message || ""),
      source: raw.source || "dashboard",
      /* pm 릴레이 신규 키 계약: 서버가 인증 결과로 기록한 발신자·수신 통로·답변 주체
       * (session→대시보드 발신, api_key/bridge→공용 릴레이, relay→시스템,
       *  sryan_key/sryan→피클(Sryan), sryan_backup_key→피클(Sryan·백업),
       *  muse_key/sender=muse→✨ 뮤즈 — source 로 발신자를 추정하지 않습니다. 표시 규칙은 chat.js actorFor) */
      sender: raw.sender || null,
      authenticatedSource: raw.authenticated_source || raw.authenticatedSource || null,
      authKind: raw.auth_kind || raw.authKind || null,
      target: raw.target || null,
      repliedBy: raw.replied_by || raw.repliedBy || null,
      replyAuthKind: raw.reply_auth_kind || raw.replyAuthKind || null,
      /* 읽음 표시(read_at/read_by/read_auth_kind): 표시 전용. read_at이 없으면(레거시 필드
       * 누락 포함) UI는 "읽음 기록 없음"으로 표시합니다(읽지 않았다는 단정 금지). */
      readAt: raw.read_at || raw.readAt || null,
      readBy: raw.read_by || raw.readBy || null,
      readAuthKind: raw.read_auth_kind || raw.readAuthKind || null,
      createdAt: raw.created_at || raw.createdAt || new Date().toISOString(),
      repliedAt: raw.replied_at || raw.repliedAt || null,
      reply: reply,
      status: raw.status || (reply ? "done" : "pending"),
      acked: !!raw.acked,
      meetingId: raw.meeting_id || raw.meetingId || null,
      topic: typeof raw.topic === "string" && raw.topic ? raw.topic : null,
      turnIndex: turnIndex,
      maxTurns: maxTurns,
      turnsLeft: turnsLeft,
      local: false
    };
  }

  function isValidPair(item) {
    return item && typeof item.id === "string" && typeof item.message === "string";
  }

  function load() {
    try {
      var parsed = JSON.parse(sessionStorage.getItem(FEED_KEY) || "[]");
      if (Array.isArray(parsed)) {
        feed = parsed.filter(isValidPair).map(function (item) {
          item.status = item.status || (item.reply ? "done" : "pending");
          item.acked = !!item.acked;
          item.local = false;
          return item;
        });
      }
    } catch (err) {
      feed = [];
    }
    var savedTarget = sessionStorage.getItem(TARGET_KEY);
    if (TARGETS[savedTarget]) targetKey = savedTarget;
  }

  function persist() {
    try {
      sessionStorage.setItem(FEED_KEY, JSON.stringify(feed.slice(-200)));
    } catch (err) {
      /* 저장 공간이 가득 차면 조용히 넘어갑니다(서버 데이터와 무관). */
    }
  }

  function chipFor(pair) {
    if (PM.chat.isMeeting(pair)) return null;
    /* 서버가 기록한 수신 통로(target)를 먼저 봅니다. target 이 없는 레거시 항목만 수신 대상을 source 로 추정합니다(발신자 판정에는 쓰지 않음). */
    var targetKey = PM.chat.targetKey(pair.target);
    if (targetKey === "pickle") return { text: "🥒 피클AI에게", tone: "pickle" };
    if (targetKey === "chatgpt") return { text: "🤖 Codex에게", tone: "chatgpt" };
    if (targetKey === "dot") return { text: "🔵 닷에게", tone: "dot" };
    if (targetKey === "sryan") return { text: "🌿 피클(Sryan)에게", tone: "sryan" };
    if (targetKey === "muse") return { text: "✨ 메타 뮤즈에게", tone: "muse" };
    if (pair.source === TARGETS.pickle.source) return { text: "🥒 피클AI에게", tone: "pickle" };
    if (pair.source === "pickle") return { text: "🥒 피클AI에게", tone: "pickle" };
    if (pair.source === "sryan" || pair.source === "dashboard-sryan") return { text: "🌿 피클(Sryan)에게", tone: "sryan" };
    if (PM.chat.isChatgptSource(pair.source)) return { text: "🤖 Codex에게", tone: "chatgpt" };
    if (pair.source === "dot" || pair.source === "dashboard-dot") return { text: "🔵 닷에게", tone: "dot" };
    if (pair.source === "agent-room") return { text: "🤝 회의", tone: "room" };
    if (pair.source === "agent-chat") return { text: "💬 채팅방", tone: "room" };
    return { text: "✨ 메타 뮤즈에게", tone: "muse" };
  }

  function render() {
    if (!mounted) return;
    var scroller = els.scroll;
    var nearBottom = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
    var pairs = feed.slice().sort(byCreatedAt);
    PM.chat.renderPairs(els.feed, pairs, { chip: chipFor });
    els.empty.hidden = pairs.length > 0;
    if (scroller && (nearBottom || firstRender)) scroller.scrollTop = scroller.scrollHeight;
    firstRender = false;
    updateStats();
  }

  function updateStats() {
    if (!mounted) return;
    var pending = 0;
    var replies = 0;
    feed.forEach(function (pair) {
      if (pair.reply) replies += 1;
      else if (pair.status !== "failed") pending += 1;
    });
    els.pending.textContent = String(pending);
    els.replies.textContent = String(replies);
    els.updated.textContent = lastCheckedAt ? PM.chat.timeLabel(lastCheckedAt) : "—";
    if (ctx) ctx.setPendingBadge(pending);
    renderRelay();
  }

  function renderRelay() {
    if (!mounted || !ctx) return;
    var relay = ctx.getRelayStatus() || { status: "unknown" };
    var info;
    if (relay.status === "ok") {
      info = { label: "정상", foot: "응답 " + (relay.latency || 0) + "ms" + (relay.checkedAt ? " · " + PM.chat.timeLabel(relay.checkedAt) : "") };
    } else if (relay.status === "warn") {
      info = { label: "지연", foot: "응답이 느립니다" };
    } else if (relay.status === "down") {
      info = { label: "연결 안 됨", foot: "주소·네트워크를 확인하세요" };
    } else {
      info = { label: "확인 중", foot: "서버에 연결하는 중" };
    }
    els.statRelay.textContent = info.label;
    els.statRelay.classList.toggle("is-error", relay.status === "down");
    els.statRelayFoot.textContent = info.foot;
  }

  function setSending(value) {
    els.send.disabled = value;
    els.send.textContent = value ? "전송 중…" : "전송";
    if (els.multiToggle) els.multiToggle.disabled = value;
  }

  function updateCount() {
    var length = (els.input.value || "").length;
    els.count.textContent = length + " / " + MAX_TEXT;
    els.count.classList.toggle("is-near-limit", length > MAX_TEXT * 0.9);
  }

  function scheduleRefresh(delay) {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () {
      refreshTimer = null;
      refresh();
    }, delay);
  }

  async function refresh(options) {
    if (!ctx || !ctx.isSignedIn()) return;
    var manual = !!(options && options.manual);
    if (manual) {
      els.refresh.disabled = true;
      els.refresh.textContent = "불러오는 중";
    }
    try {
      var data = await ctx.api.replies();
      var items = data && Array.isArray(data.items) ? data.items : [];
      var fresh = [];
      items.forEach(function (raw) {
        var pair = findPair(raw.id);
        if (pair) {
          /* 답변 주체(replied_by/reply_auth_kind)와 발신자 기록을 서버 값으로 채웁니다. */
          if (!pair.sender && raw.sender) pair.sender = raw.sender;
          if (!pair.authKind && raw.auth_kind) pair.authKind = raw.auth_kind;
          if (!pair.target && raw.target) pair.target = raw.target;
          /* 읽음 기록(read_at/read_by/read_auth_kind)은 서버가 첫 읽음을 고정하므로
           * 이미 화면에 있는 항목(방금 보낸 pending·완료된 항목)에도 서버 값을 반영합니다. */
          if (raw.read_at) pair.readAt = raw.read_at;
          if (raw.read_by) pair.readBy = raw.read_by;
          if (raw.read_auth_kind) pair.readAuthKind = raw.read_auth_kind;
          if (!pair.reply && raw.reply) {
            pair.reply = raw.reply;
            pair.repliedAt = raw.replied_at || new Date().toISOString();
            pair.repliedBy = raw.replied_by || null;
            pair.replyAuthKind = raw.reply_auth_kind || null;
            pair.status = "done";
          }
        } else {
          var entry = normalize(raw);
          feed.push(entry);
          fresh.push(entry);
        }
      });
      lastCheckedAt = new Date();
      if (fresh.length) {
        ctx.announce(fresh.length + "건의 새 답변이 도착했습니다");
      }
      persist();
      render();
      await ackAll(items);
    } catch (err) {
      ctx.handleApiError(err, "답변을 불러오지 못했습니다");
    } finally {
      if (manual) {
        els.refresh.disabled = false;
        els.refresh.textContent = "새로고침";
      }
      updateStats();
    }
  }

  /* 화면에 띄운 답변은 즉시 ack — 서버의 "미확인 답변" 목록에서 빠집니다. */
  async function ackAll(items) {
    for (var i = 0; i < items.length; i += 1) {
      var id = items[i].id;
      try {
        await ctx.api.ack(id);
        var pair = findPair(id);
        if (pair) pair.acked = true;
      } catch (err) {
        if (err && err.status === 401) {
          ctx.handleApiError(err, "");
          return;
        }
        /* 404/409/네트워크 오류는 다음 폴링에서 다시 시도합니다. */
      }
    }
    persist();
    render();
  }

  /* 다중 발송: 대상별로 기존 POST /api/muse-chat/send 를 독립 호출(fan-out)합니다.
   * 한 대상이 실패해도 나머지는 계속 보내고, 성공/실패를 대상별로 결과에 남깁니다. */
  async function runBatchItems(batch, pendingItems) {
    var authExpired = false;
    for (var i = 0; i < pendingItems.length; i += 1) {
      var item = pendingItems[i];
      var entry = findPair(item.entryId);
      if (authExpired) {
        item.status = "failed";
        item.error = "로그인이 만료되었습니다";
        if (entry) entry.status = "failed";
        continue;
      }
      item.status = "sending";
      item.error = null;
      if (entry) {
        entry.status = "sending";
        entry.local = true;
      }
      persist();
      render();
      renderResult();
      try {
        var res = await ctx.api.send(batch.text, item.source, undefined, undefined, item.idemKey);
        item.status = "sent";
        item.id = (res && res.id) || null;
        item.duplicate = !!(res && res.duplicate);
        if (entry) {
          if (res && res.id) {
            entry.id = res.id;
            item.entryId = res.id;
          }
          entry.status = (res && res.status) || "pending";
          entry.local = false;
          if (res && res.target) entry.target = res.target;
        }
      } catch (err) {
        item.status = "failed";
        item.error = (err && err.message) || "전송 실패";
        if (entry) entry.status = "failed";
        if (err && err.status === 401) {
          authExpired = true;
          ctx.handleApiError(err, "");
        }
      }
      persist();
      render();
      renderResult();
    }
  }

  async function sendMulti() {
    var keys = selectedMultiKeys();
    if (!keys.length) {
      ctx.toast("다중 발송 대상이 없습니다. 대상을 1명 이상 선택하세요.", "error");
      return;
    }
    var text = (els.input.value || "").trim();
    if (!text) {
      els.input.focus();
      return;
    }
    if (text.length > MAX_TEXT) {
      ctx.toast("지시는 4,000자까지 보낼 수 있습니다.", "error");
      return;
    }

    var batchId = "dashmulti-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
    var batch = { id: batchId, text: text, items: [] };
    keys.forEach(function (key) {
      var chosen = TARGETS[key];
      var entry = localEntry(chosen, text);
      feed.push(entry);
      batch.items.push({
        key: key,
        label: chosen.label,
        source: chosen.source,
        target: chosen.target,
        /* 대상별 독립 idempotency key — 재시도해도 같은 키라 서버가 중복 생성을 막습니다. */
        idemKey: batchId + "-" + key,
        entryId: entry.id,
        id: null,
        status: "queued",
        error: null,
        duplicate: false
      });
    });
    multiBatch = batch;
    els.input.value = "";
    sending = true;
    setSending(true);
    updateCount();
    persist();
    render();
    renderResult();

    await runBatchItems(batch, batch.items.slice());

    sending = false;
    setSending(false);
    updateCount();
    persist();
    render();
    renderResult();

    var sent = batch.items.filter(function (it) { return it.status === "sent"; });
    var failed = batch.items.filter(function (it) { return it.status === "failed"; });
    if (!failed.length) {
      ctx.announce(batch.items.length + "명에게 지시를 보냈습니다");
    } else {
      ctx.toast(
        "일부 대상에 보내지 못했습니다 (성공 " + sent.length + " · 실패 " + failed.length + "). 실패 대상만 다시 시도할 수 있어요.",
        "error"
      );
      ctx.announce(batch.items.length + "명 중 " + sent.length + "명에게 지시를 보냈습니다");
    }
    if (sent.length) scheduleRefresh(3000);
  }

  /* 부분 실패 뒤 실패한 대상만 재시도합니다. 성공한 대상은 다시 호출하지 않습니다. */
  async function retryFailed() {
    if (!ctx || sending || !multiBatch) return;
    if (!ctx.isSignedIn()) {
      ctx.showGate("로그인이 필요합니다.");
      return;
    }
    var failedItems = multiBatch.items.filter(function (it) {
      return it.status === "failed";
    });
    if (!failedItems.length) return;
    sending = true;
    setSending(true);
    failedItems.forEach(function (it) {
      it.status = "queued";
      it.error = null;
    });
    renderResult();

    await runBatchItems(multiBatch, failedItems);

    sending = false;
    setSending(false);
    updateCount();
    persist();
    render();
    renderResult();

    var sent = multiBatch.items.filter(function (it) { return it.status === "sent"; });
    var failed = multiBatch.items.filter(function (it) { return it.status === "failed"; });
    if (!failed.length) {
      ctx.announce("실패했던 " + failedItems.length + "명에게 다시 보내 모두 발송했습니다");
      if (sent.length) scheduleRefresh(3000);
    } else {
      ctx.toast("재시도 후에도 " + failed.length + "명에게 보내지 못했습니다. 성공한 대상은 다시 보내지 않았습니다.", "error");
    }
  }

  async function send(event) {
    if (event) event.preventDefault();
    if (!ctx || sending) return;
    if (!ctx.isSignedIn()) {
      ctx.showGate("로그인이 필요합니다.");
      return;
    }
    if (multiMode) {
      await sendMulti();
      return;
    }
    /* 미연결 · 수동 지원 대상(안티그래비티·Gemini)은 선택지에만 있고 전송하지 않습니다. */
    var selected = els.select ? els.select.value : targetKey;
    var blocked = unavailableTarget(selected);
    if (blocked) {
      ctx.toast(blocked.label + "는 " + blocked.note + " 상태라 릴레이로 보낼 수 없어요.", "error");
      return;
    }
    var text = (els.input.value || "").trim();
    if (!text) {
      els.input.focus();
      return;
    }
    if (text.length > MAX_TEXT) {
      ctx.toast("지시는 4,000자까지 보낼 수 있습니다.", "error");
      return;
    }
    var chosen = TARGETS[selected] || target();
    var entry = {
      id: "local_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      message: text,
      source: chosen.source,
      /* 로그인 세션으로 보낸 지시: 서버가 sender="dashboard", auth_kind="session" 으로 기록합니다. */
      sender: "dashboard",
      authenticatedSource: "dashboard",
      authKind: "session",
      target: chosen.target,
      repliedBy: null,
      replyAuthKind: null,
      createdAt: new Date().toISOString(),
      repliedAt: null,
      reply: null,
      status: "sending",
      acked: false,
      local: true
    };
    feed.push(entry);
    els.input.value = "";
    sending = true;
    setSending(true);
    updateCount();
    persist();
    render();

    try {
      var res = await ctx.api.send(text, chosen.source);
      if (res && res.id) entry.id = res.id;
      entry.status = (res && res.status) || "pending";
      entry.local = false;
      ctx.announce(chosen.label + "에게 지시를 보냈습니다");
      scheduleRefresh(3000);
    } catch (err) {
      entry.status = "failed";
      if (!els.input.value) els.input.value = text;
      ctx.handleApiError(err, "지시를 보내지 못했습니다");
    } finally {
      sending = false;
      setSending(false);
      updateCount();
      persist();
      render();
    }
  }

  function onTargetChange() {
    var value = els.select.value;
    var blocked = unavailableTarget(value);
    if (blocked) {
      /* disabled 선택지는 클릭으로는 고를 수 없고, 스크립트로 값이 바뀌어도 릴레이로 보내지 않습니다. */
      els.hint.textContent = blocked.icon + " " + blocked.label + " · " + blocked.note + " — 릴레이가 연결되어 있지 않아 보낼 수 없어요";
      return;
    }
    if (!TARGETS[value]) value = "muse";
    targetKey = value;
    try {
      sessionStorage.setItem(TARGET_KEY, value);
    } catch (err) {
      /* 무시 */
    }
    var chosen = target();
    els.input.placeholder = chosen.placeholder;
    els.hint.textContent = chosen.hint;
  }

  function init(context) {
    ctx = context;
    els.input = document.getElementById("dash-input");
    els.send = document.getElementById("dash-send");
    els.count = document.getElementById("dash-count");
    els.select = document.getElementById("target-select");
    els.hint = document.getElementById("dash-hint");
    els.targetField = document.getElementById("target-field");
    els.multiToggle = document.getElementById("multi-toggle");
    els.multiPanel = document.getElementById("multi-panel");
    els.multiAll = document.getElementById("multi-all");
    els.multiSummary = document.getElementById("multi-summary");
    els.multiResult = document.getElementById("multi-result");
    els.multiResultSummary = document.getElementById("multi-result-summary");
    els.multiResultList = document.getElementById("multi-result-list");
    els.multiRetry = document.getElementById("multi-retry");
    els.multiBoxes = {};
    ACTIVE_KEYS.forEach(function (key) {
      var box = document.getElementById("multi-target-" + key);
      if (box) els.multiBoxes[key] = box;
    });
    els.form = document.getElementById("dash-composer");
    els.feed = document.getElementById("dash-feed");
    els.scroll = document.getElementById("dash-scroll");
    els.empty = document.getElementById("dash-empty");
    els.refresh = document.getElementById("dash-refresh");
    els.statRelay = document.getElementById("stat-relay");
    els.statRelayFoot = document.getElementById("stat-relay-foot");
    els.pending = document.getElementById("stat-pending");
    els.replies = document.getElementById("stat-replies");
    els.updated = document.getElementById("stat-updated");

    load();
    mounted = true;

    els.form.addEventListener("submit", send);
    els.select.addEventListener("change", onTargetChange);
    if (els.multiToggle) {
      els.multiToggle.addEventListener("click", function () {
        setMultiMode(!multiMode);
      });
    }
    if (els.multiAll) els.multiAll.addEventListener("click", toggleMultiAll);
    ACTIVE_KEYS.forEach(function (key) {
      var box = els.multiBoxes[key];
      if (box) box.addEventListener("change", updateMultiControls);
    });
    if (els.multiRetry) els.multiRetry.addEventListener("click", retryFailed);
    els.input.addEventListener("input", function () {
      updateCount();
      PM.util.autoGrow(els.input);
    });
    els.input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send(event);
    });
    els.refresh.addEventListener("click", function () {
      refresh({ manual: true });
    });

    onTargetChange();
    updateMultiControls();
    updateCount();
    render();

    poller = PM.createPoller(refresh, POLL_MS);
  }

  function onShow() {
    if (!mounted) return;
    render();
    poller.start();
    poller.touch();
  }

  function onHide() {
    if (poller) poller.stop();
  }

  function reset() {
    feed = [];
    lastCheckedAt = null;
    firstRender = true;
    multiBatch = null;
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    try {
      sessionStorage.removeItem(FEED_KEY);
    } catch (err) {
      /* 무시 */
    }
    renderResult();
    if (mounted) render();
  }

  PM.dashboard = {
    init: init,
    onShow: onShow,
    onHide: onHide,
    reset: reset,
    refresh: refresh,
    updateStats: updateStats
  };
})();
