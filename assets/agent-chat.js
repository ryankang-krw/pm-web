/*
 * 3단계: 에이전트 채팅방 탭 (카카오톡 스타일).
 * - GET /api/agent-chat/feed 를 28초마다 자동 갱신 (읽기 전용, 서버 데이터는 건드리지 않음)
 * - 입력창에서 보내면 POST /api/muse-chat/send
 *     · 💬 1회 질문  → { source: "agent-chat" }
 *     · 🤝 자동 회의 → { source: "agent-room", meeting_turns: 4|6|8 }
 * - "정리"는 이 탭 화면에서만 숨기고, 서버 기록은 그대로 둡니다.
 * - "서버 기록 삭제"는 확인 후 DELETE /api/agent-chat/feed?include_pending=false 로
 *   완료된 서버 기록을 지우고, 화면 정리(sessionStorage 기준 시각 갱신)까지 함께 합니다.
 *   진행 중(pending) 항목은 서버에 남고 화면에도 계속 보입니다.
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});
  var CACHE_KEY = "pm.agent.feed.v1";
  var HIDDEN_KEY = "pm.agent.hiddenBefore.v1";
  var MODE_KEY = "pm.agent.mode.v1";
  var TURNS_KEY = "pm.agent.turns.v1";
  var CHATGPT_KEY = "pm.agent.chatgpt.v1";
  var POLL_MS = 28000;
  var MAX_TEXT = 4000;
  /* 최하단 추종 허용 거리(px): 바닥에서 이 안쪽일 때만 새 메시지를 따라 내려갑니다. */
  var BOTTOM_THRESHOLD = 80;
  var SETTLE_MS = 2500;
  var TURN_CHOICES = [4, 6, 8];
  var DEFAULT_TURNS = 4;

  var els = {};
  var ctx = null;
  var items = [];
  var optimistic = [];
  var hiddenBefore = null;
  var poller = null;
  var mounted = false;
  var sending = false;
  var purging = false;
  var noticeMode = "view";
  var lastUpdatedAt = null;
  var settleTimer = null;
  var mode = "single";
  var turns = DEFAULT_TURNS;
  var withChatgpt = false;
  /* 🤖 ChatGPT로 보내기 모드: 이 탭을 열 때마다 항상 꺼짐(일반 채팅)으로 시작합니다. */
  var chatgptMode = false;
  var CHATGPT_ROSTER = ["agent-room", "pickle", "chatgpt"];
  /* 최초 진입·탭 활성화·첫 정상 feed 로딩 완료 직후 한 번은 최하단(최신 말풍선)으로 이동합니다.
   * 그 뒤 28초 자동 갱신에서는 사용자가 최하단 근처에 있을 때만 따라 내려갑니다. */
  var forceScroll = true;
  var firstFeedPending = true;
  var followLatest = true;
  var scrollFrame = null;

  function meetingHeader(count, topic) {
    return "[자동 회의 1/" + count + "] 주제: " + topic;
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
       * (session→대시보드 발신, api_key/bridge→표시 이름 '공용 키'(인증은 공용 키 그대로), relay→시스템,
       *  sryan_key/sryan→피클(Sryan), sryan_backup_key→피클(Sryan·백업),
       *  muse_key/sender=muse→✨ 뮤즈, vishing_key/sender=vishing→vishing — source 로 발신자를 추정하지 않습니다. 말풍선·대상 배지 규칙은 chat.js) */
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
      status: raw.status || (reply ? "done" : "pending"),
      acked: !!raw.acked,
      createdAt: raw.created_at || raw.createdAt || new Date().toISOString(),
      repliedAt: raw.replied_at || raw.repliedAt || null,
      reply: reply,
      meetingId: raw.meeting_id || raw.meetingId || null,
      topic: typeof raw.topic === "string" && raw.topic ? raw.topic : null,
      turnIndex: turnIndex,
      maxTurns: maxTurns,
      turnsLeft: turnsLeft,
      local: false
    };
  }

  function load() {
    try {
      var parsed = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "[]");
      if (Array.isArray(parsed)) {
        items = parsed
          .filter(function (item) {
            return item && typeof item.id === "string" && typeof item.message === "string";
          })
          .map(function (item) {
            return normalize(item);
          });
      }
    } catch (err) {
      items = [];
    }
    var savedHidden = sessionStorage.getItem(HIDDEN_KEY);
    hiddenBefore = savedHidden || null;

    var savedMode = sessionStorage.getItem(MODE_KEY);
    mode = savedMode === "meeting" ? "meeting" : "single";
    var savedTurns = Number(sessionStorage.getItem(TURNS_KEY));
    turns = TURN_CHOICES.indexOf(savedTurns) !== -1 ? savedTurns : DEFAULT_TURNS;
    withChatgpt = sessionStorage.getItem(CHATGPT_KEY) === "1";
  }

  function persist() {
    try {
      sessionStorage.setItem(CACHE_KEY, JSON.stringify(items.slice(-200)));
      if (hiddenBefore) sessionStorage.setItem(HIDDEN_KEY, hiddenBefore);
      else sessionStorage.removeItem(HIDDEN_KEY);
    } catch (err) {
      /* 무시 */
    }
  }

  function saveComposer() {
    try {
      sessionStorage.setItem(MODE_KEY, mode);
      sessionStorage.setItem(TURNS_KEY, String(turns));
      sessionStorage.setItem(CHATGPT_KEY, withChatgpt ? "1" : "0");
    } catch (err) {
      /* 무시 */
    }
  }

  function isHidden(value) {
    return !!(hiddenBefore && value && String(value) <= hiddenBefore);
  }

  function visibleServerItems() {
    return items.filter(function (item) {
      return !isHidden(item.createdAt);
    });
  }

  function combined() {
    var list = visibleServerItems().slice();
    optimistic.forEach(function (item) {
      list.push(item);
    });
    list.sort(function (x, y) {
      return String(x.createdAt).localeCompare(String(y.createdAt));
    });
    return list;
  }

  function sameText(a, b) {
    if (a === b) return true;
    return (
      PM.chat.stripMeetingHeader(a) === PM.chat.stripMeetingHeader(b) &&
      String(a).length > 0
    );
  }

  function reconcileOptimistic() {
    if (!optimistic.length || !items.length) return;
    optimistic = optimistic.filter(function (local) {
      var localAt = Date.parse(local.createdAt);
      return !items.some(function (item) {
        if (item.id === local.id) return true;
        if (!sameText(item.message, local.message)) return false;
        var at = Date.parse(item.createdAt);
        return isFinite(localAt) && isFinite(at) && Math.abs(at - localAt) < 180000;
      });
    });
  }

  /* 탭 전환으로 view-agent 가 hidden 이면(모바일·데스크톱 모두) 레이아웃 높이가 0이라
   * scrollTop 지정이 소용없으므로 실제로 보일 때만 스크롤을 건드립니다. */
  function isAgentPanelVisible() {
    var panel = document.getElementById("view-agent");
    return !panel || !panel.hidden;
  }

  function isNearBottom(el) {
    /* 빈 목록·스크롤할 내용 없음(모바일/데스크톱 공통)은 바닥으로 봅니다. */
    if (!el || el.scrollHeight <= el.clientHeight) return true;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= BOTTOM_THRESHOLD;
  }

  function cancelPendingScrollFrame() {
    if (scrollFrame !== null && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(scrollFrame);
    }
    scrollFrame = null;
  }

  /* 최하단(최신 말풍선)으로 이동합니다. 모바일 브라우저는 탭이 보이게 된 직후·내용이 바뀐 직후
   * 레이아웃이 다음 프레임에 확정되므로 requestAnimationFrame 에서 한 번 더 맞춥니다.
   * 그 사이 사용자가 위로 스크롤해 followLatest 가 false가 되면 건드리지 않습니다. */
  function scrollToLatest(el) {
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    cancelPendingScrollFrame();
    if (typeof window.requestAnimationFrame !== "function") return;
    scrollFrame = window.requestAnimationFrame(function () {
      scrollFrame = null;
      if (!mounted || !followLatest) return;
      el.scrollTop = el.scrollHeight;
    });
  }

  function render() {
    if (!mounted) return;
    var list = combined();
    var newest = list.length ? list[list.length - 1] : null;
    var partner = PM.chat.partnerFor(newest);
    var el = els.list;
    var panelVisible = isAgentPanelVisible();
    /* 새 내용을 그리기 전 위치로 판단합니다 — 그린 뒤에는 높이가 바뀌어 판단이 흔들립니다. */
    var prevScrollTop = el.scrollTop;
    var nearBottom = isNearBottom(el);
    var force = forceScroll && panelVisible && list.length > 0;

    PM.chat.renderPairs(el, list, {});
    els.empty.hidden = list.length > 0;
    el.hidden = list.length === 0;

    var newestAt = newest ? Date.parse(newest.createdAt) : NaN;
    var waiting = !!(
      newest &&
      !newest.reply &&
      newest.status !== "failed" &&
      (!isFinite(newestAt) || Date.now() - newestAt < 600000)
    );
    if (waiting) {
      el.appendChild(PM.chat.typingRow(partner));
    }

    if (list.length > 0 && panelVisible) {
      if (force || nearBottom) {
        /* 최초 진입·탭 활성화·첫 feed 로딩 완료(force), 또는 최하단 근처(80px 이내)에서 새 내용이 붙은 경우. */
        scrollToLatest(el);
        followLatest = true;
        forceScroll = false;
      } else {
        /* 과거 대화를 읽으며 위로 스크롤한 상태: 28초 자동 갱신이 내용을 다시 그려도 읽던 위치를 유지합니다.
         * (renderPairs 는 자체 96px 기준으로 scrollTop 을 옮길 수 있으므로 여기서 되돌립니다.) */
        el.scrollTop = prevScrollTop;
        cancelPendingScrollFrame();
        followLatest = false;
      }
    }

    els.updated.textContent = lastUpdatedAt ? "갱신 " + PM.chat.timeLabel(lastUpdatedAt) : "—";
    updateNotice();
    updateBadge(list);
    renderChatgptTargets();
  }

  function updateBadge(list) {
    if (!ctx) return;
    var pending = list.filter(function (pair) {
      return !pair.reply && pair.status !== "failed";
    }).length;
    ctx.setPendingBadge(pending);
  }

  function hiddenCount() {
    return items.filter(function (item) {
      return isHidden(item.createdAt);
    }).length;
  }

  function updateNotice() {
    var count = hiddenCount();
    if (hiddenBefore && count > 0) {
      els.notice.hidden = false;
      els.noticeText.textContent =
        noticeMode === "server"
          ? "서버 기록을 정리했습니다. 화면에서 숨긴 대화 " + count + "건은 '다시 보기'로 볼 수 있습니다."
          : "화면에서만 정리했습니다. 서버 기록은 그대로이고, 새 메시지부터 보입니다.";
      els.restore.textContent = "다시 보기 (" + count + "건)";
    } else {
      els.notice.hidden = true;
    }
  }

  function sendLabel(busy) {
    if (busy) return "전송 중…";
    return chatgptMode ? "🤖 Codex로 등록" : "전송";
  }

  function setSending(value) {
    els.send.disabled = value;
    els.send.textContent = sendLabel(value);
  }

  /* 답장을 기다리는 ChatGPT 앞 항목(dashboard-chatgpt 포함)만 고릅니다. */
  function pendingChatgptItems() {
    return visibleServerItems().filter(function (item) {
      return PM.chat.isChatgptSource(item.source) && !item.reply && item.status !== "failed";
    });
  }

  function targetLabel(item) {
    var label = PM.chat.stripMeetingHeader(item.topic || item.message) || item.message || item.id;
    if (label.length > 40) label = label.slice(0, 40) + "…";
    return "대기 중인 질문 · " + label;
  }

  /* 🤖 ChatGPT로 보내기 모드의 대상 선택지: 새 글 + 답장을 기다리는 ChatGPT 질문들 */
  function renderChatgptTargets() {
    if (!els.chatgptTarget) return;
    var pending = pendingChatgptItems();
    var signature = pending
      .map(function (item) {
        return item.id;
      })
      .join("|");
    if (els.chatgptTarget.getAttribute("data-signature") === signature) return;
    els.chatgptTarget.setAttribute("data-signature", signature);

    var current = els.chatgptTarget.value;
    els.chatgptTarget.textContent = "";

    var fresh = document.createElement("option");
    fresh.value = "";
    fresh.textContent = "새 글로 올리기 (피드에 남기기)";
    els.chatgptTarget.appendChild(fresh);

    pending.forEach(function (item) {
      var option = document.createElement("option");
      option.value = item.id;
      option.textContent = targetLabel(item);
      els.chatgptTarget.appendChild(option);
    });

    var keep = pending.some(function (item) {
      return item.id === current;
    });
    els.chatgptTarget.value = keep ? current : "";
  }

  function updateCount() {
    var length = (els.input.value || "").length;
    els.count.textContent = length + " / " + MAX_TEXT;
    els.count.classList.toggle("is-near-limit", length > MAX_TEXT * 0.9);
  }

  /* 입력창 위 💬 1회 질문 / 🤝 자동 회의 토글과 4·6·8턴 알약 */
  function renderComposer() {
    var meeting = mode === "meeting";
    if (els.modeSingle) {
      els.modeSingle.classList.toggle("is-active", !meeting);
      els.modeSingle.setAttribute("aria-pressed", meeting ? "false" : "true");
    }
    if (els.modeMeeting) {
      els.modeMeeting.classList.toggle("is-active", meeting);
      els.modeMeeting.setAttribute("aria-pressed", meeting ? "true" : "false");
    }
    if (els.turnPicker) {
      els.turnPicker.hidden = !meeting;
      Array.prototype.forEach.call(els.turnPicker.querySelectorAll(".turn-pill[data-turns]"), function (pill) {
        var value = Number(pill.getAttribute("data-turns"));
        pill.classList.toggle("is-active", value === turns);
        pill.setAttribute("aria-pressed", value === turns ? "true" : "false");
      });
    }
    if (els.chatgptToggle) {
      var joined = meeting && withChatgpt && !chatgptMode;
      els.chatgptToggle.classList.toggle("is-active", joined);
      els.chatgptToggle.setAttribute("aria-pressed", joined ? "true" : "false");
      els.chatgptToggle.disabled = chatgptMode;
    }
    if (els.modeSingle) els.modeSingle.disabled = chatgptMode;
    if (els.modeMeeting) els.modeMeeting.disabled = chatgptMode;
    if (els.chatgptMode) {
      els.chatgptMode.classList.toggle("is-active", chatgptMode);
      els.chatgptMode.setAttribute("aria-pressed", chatgptMode ? "true" : "false");
    }
    if (els.form) els.form.classList.toggle("is-chatgpt", chatgptMode);
    if (els.chatgptBar) els.chatgptBar.hidden = !chatgptMode;
    if (els.input) {
      els.input.placeholder = chatgptMode
        ? "🤖 Codex로 올릴 글을 입력하세요"
        : meeting
          ? "회의 주제를 입력하세요 · " + turns + "턴" + (withChatgpt ? " · 3인" : "")
          : "메시지를 입력하세요";
    }
    if (els.hint) {
      els.hint.textContent = chatgptMode
        ? "🤖 Codex 이름으로 피드에 바로 올립니다 · 위 선택에서 대기 중인 질문을 고르면 그 질문의 답장이 됩니다"
        : meeting
          ? withChatgpt
            ? "🤝 " + turns + "턴 자동 회의 · 메타 뮤즈 · 피클AI · Codex가 돌아가며 답해요"
            : "🤝 " + turns + "턴 자동 회의 · 메타 뮤즈와 피클AI가 번갈아 답해요"
          : "보낸 메시지는 릴레이를 거쳐 메타 뮤즈에게 전달됩니다.";
    }
    if (els.send) els.send.textContent = sendLabel(els.send.disabled);
    renderChatgptTargets();
  }

  function setChatgptMode(next) {
    chatgptMode = !!next;
    if (chatgptMode && mode === "meeting") {
      /* ChatGPT 게시는 회의가 아니라 한 번의 글이므로 회의 모드를 내립니다. */
      mode = "single";
      saveComposer();
    }
    renderComposer();
  }

  function setMode(next) {
    mode = next === "meeting" ? "meeting" : "single";
    saveComposer();
    renderComposer();
  }

  function setTurns(value) {
    var picked = Number(value);
    if (TURN_CHOICES.indexOf(picked) === -1) return;
    turns = picked;
    saveComposer();
    renderComposer();
  }

  function schedulePoll(delay) {
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(function () {
      settleTimer = null;
      poll();
    }, delay);
  }

  async function poll(options) {
    if (!ctx || !ctx.isSignedIn()) return;
    var manual = !!(options && options.manual);
    if (manual) {
      els.refresh.disabled = true;
    }
    try {
      var data = await ctx.api.feed(200);
      var list = data && Array.isArray(data.items) ? data.items : [];
      items = list.map(normalize);
      reconcileOptimistic();
      lastUpdatedAt = new Date();
      persist();
      /* 이 탭에서 처음으로 정상 feed 가 들어오면, 캐시를 먼저 그려 두었거나 내용이 길어졌더라도
       * 최신 말풍선이 보이도록 한 번 더 최하단으로 이동합니다. */
      if (firstFeedPending) {
        firstFeedPending = false;
        forceScroll = true;
      }
      render();
    } catch (err) {
      ctx.handleApiError(err, "대화를 불러오지 못했습니다");
    } finally {
      if (manual) els.refresh.disabled = false;
    }
  }

  async function send(event) {
    if (event) event.preventDefault();
    if (!ctx || sending) return;
    if (!ctx.isSignedIn()) {
      ctx.showGate("로그인이 필요합니다.");
      return;
    }
    var text = (els.input.value || "").trim();
    if (!text) {
      els.input.focus();
      return;
    }
    if (text.length > MAX_TEXT) {
      ctx.toast("메시지는 4,000자까지 보낼 수 있습니다.", "error");
      return;
    }

    if (chatgptMode) {
      await sendAsChatgpt(text);
      return;
    }

    var meetingTurns = mode === "meeting" ? turns : 1;
    var sending_meeting = meetingTurns > 1;
    var roster = sending_meeting && withChatgpt ? CHATGPT_ROSTER.slice() : null;
    var entry = {
      id: "local_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      message: sending_meeting ? meetingHeader(meetingTurns, text) : text,
      source: sending_meeting ? "agent-room" : "agent-chat",
      /* 로그인 세션으로 보낸 메시지: 서버가 sender="dashboard", auth_kind="session" 으로 기록합니다. */
      sender: "dashboard",
      authenticatedSource: "dashboard",
      authKind: "session",
      target: sending_meeting ? "agent-room" : "agent-chat",
      repliedBy: null,
      replyAuthKind: null,
      status: "sending",
      acked: false,
      createdAt: new Date().toISOString(),
      repliedAt: null,
      reply: null,
      meetingId: sending_meeting ? "local_meeting" : null,
      topic: sending_meeting ? text : null,
      turnIndex: 1,
      maxTurns: meetingTurns,
      turnsLeft: sending_meeting ? meetingTurns - 1 : 0,
      participants: roster,
      local: true
    };
    optimistic.push(entry);
    els.input.value = "";
    sending = true;
    setSending(true);
    updateCount();
    render();

    try {
      var res = await ctx.api.send(
        text,
        sending_meeting ? "agent-room" : "agent-chat",
        meetingTurns,
        roster || undefined
      );
      if (res && res.id) entry.id = res.id;
      entry.status = (res && res.status) || "pending";
      if (res && res.meeting_id) entry.meetingId = res.meeting_id;
      if (res && Array.isArray(res.participants)) entry.participants = res.participants;
      ctx.announce(
        sending_meeting
          ? "🤝 " + meetingTurns + "턴 자동 회의" + (roster ? "(3인)" : "") + "를 시작했습니다"
          : "메시지를 보냈습니다"
      );
      schedulePoll(SETTLE_MS);
    } catch (err) {
      entry.status = "failed";
      optimistic = optimistic.filter(function (item) {
        return item.id !== entry.id;
      });
      if (!els.input.value) els.input.value = text;
      ctx.handleApiError(err, "메시지를 보내지 못했습니다");
    } finally {
      sending = false;
      setSending(false);
      updateCount();
      render();
      /* 방금 보낸 메시지는 항상 보이도록 맨 아래로 내립니다. */
      if (els.list) {
        scrollToLatest(els.list);
        followLatest = true;
        forceScroll = false;
      }
    }
  }

  /*
   * 🤖 ChatGPT로 보내기: 입력창은 그대로 쓰고, 보낸 결과만 ChatGPT 이름으로 남깁니다.
   *   - 대상이 "새 글로 올리기" → POST /api/agent-chat/post { source: "chatgpt" }
   *   - 대기 중인 ChatGPT 질문을 골랐으면 → POST /api/muse-chat/reply { id, reply }
   */
  async function sendAsChatgpt(text) {
    var targetId = els.chatgptTarget ? String(els.chatgptTarget.value || "") : "";
    var answering = !!targetId;
    var entry = null;

    if (!answering) {
      entry = {
        id: "local_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        message: text,
        source: "chatgpt",
        /* 🤖 Codex로 등록 모드는 로그인 세션으로 게시합니다(서버 기록: sender="dashboard", auth_kind="session"). */
        sender: "dashboard",
        authenticatedSource: "dashboard",
        authKind: "session",
        target: null,
        repliedBy: null,
        replyAuthKind: null,
        status: "sending",
        acked: false,
        createdAt: new Date().toISOString(),
        repliedAt: null,
        reply: text,
        meetingId: null,
        topic: null,
        turnIndex: 1,
        maxTurns: 1,
        turnsLeft: 0,
        local: true
      };
      optimistic.push(entry);
    }

    els.input.value = "";
    sending = true;
    setSending(true);
    updateCount();
    render();

    try {
      var res = answering
        ? await ctx.api.reply(targetId, text)
        : await ctx.api.post({ message: text, reply: text, source: "chatgpt" });

      if (entry) {
        if (res && res.id) entry.id = res.id;
        entry.status = (res && res.status) || "done";
      }
      if (els.chatgptTarget) els.chatgptTarget.value = "";
      ctx.announce(answering ? "🤖 Codex 답장을 올렸습니다" : "🤖 Codex 이름으로 피드에 올렸습니다");
      /* 방금 올린 글이 🤖 ChatGPT 말풍선으로 바로 보이도록 즉시 새로고침합니다. */
      await poll();
    } catch (err) {
      if (entry) {
        entry.status = "failed";
        optimistic = optimistic.filter(function (item) {
          return item.id !== entry.id;
        });
      }
      if (!els.input.value) els.input.value = text;
      ctx.handleApiError(err, answering ? "Codex 답장을 올리지 못했습니다" : "Codex 글을 올리지 못했습니다");
    } finally {
      sending = false;
      setSending(false);
      updateCount();
      render();
      if (els.list) {
        scrollToLatest(els.list);
        followLatest = true;
        forceScroll = false;
      }
    }
  }

  function applyClear() {
    var newest = null;
    items.forEach(function (item) {
      if (!newest || String(item.createdAt) > newest) newest = String(item.createdAt);
    });
    var now = new Date().toISOString();
    hiddenBefore = newest && newest > now ? newest : now;
    persist();
    render();
  }

  function clearView() {
    noticeMode = "view";
    applyClear();
    ctx.announce("화면에서만 정리했습니다. 서버 기록은 그대로입니다");
  }

  /*
   * 서버 기록 삭제 직후, 서버에 남은 항목이 모두 진행 중(pending)이면 화면에서도
   * 계속 보이도록 숨김 기준 시각을 그 항목들 바로 앞으로 당깁니다.
   * (완료 항목이 섞여 있으면 화면 정리 상태를 그대로 둡니다.)
   */
  function revealPendingAfterPurge() {
    if (!items.length) return;
    var allPending = items.every(function (item) {
      return item.status === "pending";
    });
    if (!allPending) return;
    var earliest = null;
    items.forEach(function (item) {
      if (!earliest || String(item.createdAt) < earliest) earliest = String(item.createdAt);
    });
    var cutoff = Date.parse(earliest);
    if (!isFinite(cutoff)) return;
    hiddenBefore = new Date(cutoff - 1).toISOString();
    noticeMode = "view";
    persist();
    render();
  }

  async function purgeServer() {
    if (!ctx || purging) return;
    if (!ctx.isSignedIn()) {
      ctx.showGate("로그인이 필요합니다.");
      return;
    }
    var ok = window.confirm(
      "완료된 릴레이 서버 기록을 모두 삭제할까요? (진행 중 pending 항목은 유지)"
    );
    if (!ok) return;

    purging = true;
    if (els.purge) {
      els.purge.disabled = true;
      els.purge.textContent = "삭제 중…";
    }
    try {
      var res = await ctx.api.purgeFeed();
      var deleted = Number(res && res.deleted_count) || 0;

      /* 서버 삭제 성공 → 화면 정리(sessionStorage 기준 시각 갱신)도 함께 수행합니다. */
      noticeMode = "server";
      applyClear();

      /* 피드를 새로고침해 서버에 남은 항목(pending)을 다시 받아옵니다. */
      await poll();
      revealPendingAfterPurge();

      var pendingLeft = items.filter(function (item) {
        return item.status === "pending";
      }).length;
      var message =
        deleted > 0
          ? "완료된 릴레이 서버 기록 " + deleted + "건을 삭제했습니다"
          : "삭제할 완료된 릴레이 서버 기록이 없습니다";
      if (pendingLeft > 0) message += " · 진행 중 " + pendingLeft + "건은 유지";
      ctx.toast(message);
      ctx.announce(message);
    } catch (err) {
      /* 실패하면 화면을 숨기지 않고 실패 메시지를 반드시 띄웁니다. */
      if (err && (err.status === 401 || err.status === 429)) {
        ctx.handleApiError(err, "릴레이 서버 기록을 삭제하지 못했습니다");
        if (err.status === 401) {
          ctx.toast("릴레이 서버 기록을 삭제하지 못했습니다: 세션이 만료되었습니다. 다시 로그인해 주세요.", "error");
        }
      } else {
        var reason = (err && err.message) || "알 수 없는 오류";
        ctx.toast("릴레이 서버 기록을 삭제하지 못했습니다: " + reason, "error");
      }
      ctx.announce("릴레이 서버 기록을 삭제하지 못했습니다");
    } finally {
      purging = false;
      if (els.purge) {
        els.purge.disabled = false;
        els.purge.textContent = "서버 기록 삭제";
      }
    }
  }

  function restoreView() {
    noticeMode = "view";
    hiddenBefore = null;
    persist();
    render();
    ctx.toast("숨긴 대화를 다시 표시했습니다");
  }

  function init(context) {
    ctx = context;
    els.list = document.getElementById("agent-list");
    els.empty = document.getElementById("agent-empty");
    els.form = document.getElementById("agent-composer");
    els.input = document.getElementById("agent-input");
    els.send = document.getElementById("agent-send");
    els.count = document.getElementById("agent-count");
    els.updated = document.getElementById("agent-updated");
    els.refresh = document.getElementById("agent-refresh");
    els.clear = document.getElementById("agent-clear");
    els.purge = document.getElementById("agent-clear-server");
    els.notice = document.getElementById("agent-hidden-notice");
    els.noticeText = document.getElementById("agent-hidden-text");
    els.restore = document.getElementById("agent-restore");
    els.hint = document.getElementById("agent-hint");
    els.modeSingle = document.getElementById("agent-mode-single");
    els.modeMeeting = document.getElementById("agent-mode-meeting");
    els.turnPicker = document.getElementById("agent-turn-picker");
    els.chatgptToggle = document.getElementById("agent-chatgpt-toggle");
    els.chatgptMode = document.getElementById("agent-chatgpt-mode");
    els.chatgptBar = document.getElementById("agent-chatgpt-bar");
    els.chatgptTarget = document.getElementById("agent-chatgpt-target");

    load();
    mounted = true;

    els.form.addEventListener("submit", send);
    els.clear.addEventListener("click", clearView);
    if (els.purge) els.purge.addEventListener("click", purgeServer);
    els.restore.addEventListener("click", restoreView);
    els.refresh.addEventListener("click", function () {
      poll({ manual: true });
    });
    if (els.modeSingle) {
      els.modeSingle.addEventListener("click", function () {
        setMode("single");
      });
    }
    if (els.modeMeeting) {
      els.modeMeeting.addEventListener("click", function () {
        setMode("meeting");
      });
    }
    if (els.turnPicker) {
      els.turnPicker.addEventListener("click", function (event) {
        var pill = event.target && event.target.closest ? event.target.closest(".turn-pill") : null;
        if (!pill) return;
        setTurns(pill.getAttribute("data-turns"));
      });
    }
    if (els.chatgptToggle) {
      els.chatgptToggle.addEventListener("click", function (event) {
        event.stopPropagation();
        withChatgpt = !withChatgpt;
        saveComposer();
        renderComposer();
      });
    }
    if (els.chatgptMode) {
      els.chatgptMode.addEventListener("click", function () {
        setChatgptMode(!chatgptMode);
      });
    }
    if (els.input) els.input.addEventListener("input", function () {
      updateCount();
      PM.util.autoGrow(els.input);
    });
    els.list.addEventListener("scroll", function () {
      if (!mounted || els.list.hidden) return;
      /* 사용자가 위로 스크롤해 바닥에서 멀어지면 이후 자동 갱신에서 따라 내려가지 않습니다. */
      followLatest = isNearBottom(els.list);
      /* 캐시 대화를 먼저 보여 준 뒤 첫 정상 feed 응답을 기다리는 동안 사용자가 명시적으로
       * 위로 스크롤해 최하단 80px 밖으로 벗어나면, 지연 도착한 첫 feed 의 강제 최하단
       * 이동(forceScroll)과 예약된 rAF 보정을 취소해 읽던 위치를 지킵니다. */
      if (!followLatest && firstFeedPending) {
        firstFeedPending = false;
        forceScroll = false;
        cancelPendingScrollFrame();
      }
    });
    els.input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send(event);
    });

    renderComposer();
    updateCount();
    render();

    poller = PM.createPoller(poll, POLL_MS);
  }

  function onShow() {
    if (!mounted) return;
    /* 채팅 탭을 열 때 기본으로 가장 최근 말풍선이 보이게 합니다(캐시 렌더 + 첫 feed 완료). */
    forceScroll = true;
    firstFeedPending = true;
    followLatest = true;
    render();
    poller.start();
  }

  function onHide() {
    if (poller) poller.stop();
    cancelPendingScrollFrame();
  }

  function reset() {
    items = [];
    optimistic = [];
    hiddenBefore = null;
    lastUpdatedAt = null;
    chatgptMode = false;
    purging = false;
    noticeMode = "view";
    forceScroll = true;
    firstFeedPending = true;
    followLatest = true;
    cancelPendingScrollFrame();
    if (els.purge) {
      els.purge.disabled = false;
      els.purge.textContent = "서버 기록 삭제";
    }
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    try {
      sessionStorage.removeItem(CACHE_KEY);
      sessionStorage.removeItem(HIDDEN_KEY);
      sessionStorage.removeItem(CHATGPT_KEY);
    } catch (err) {
      /* 무시 */
    }
    withChatgpt = false;
    if (mounted) {
      renderComposer();
      render();
    }
  }

  PM.agentChat = {
    init: init,
    onShow: onShow,
    onHide: onHide,
    reset: reset,
    refresh: poll,
    clearView: clearView,
    purgeServer: purgeServer,
    setMode: setMode,
    setTurns: setTurns,
    setChatgptMode: setChatgptMode,
    getComposer: function () {
      return { mode: mode, turns: turns, withChatgpt: withChatgpt, chatgptMode: chatgptMode };
    }
  };
})();
