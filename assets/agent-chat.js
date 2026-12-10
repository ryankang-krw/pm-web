/*
 * 3단계: 에이전트 채팅방 탭 (카카오톡 스타일).
 * - GET /api/agent-chat/feed 를 28초마다 자동 갱신 (읽기 전용, 서버 데이터는 건드리지 않음)
 * - 입력창에서 보내면 POST /api/muse-chat/send ({ source: "agent-chat" })
 * - "정리"는 이 탭 화면에서만 숨기고, 서버 기록은 그대로 둡니다.
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});
  var CACHE_KEY = "pm.agent.feed.v1";
  var HIDDEN_KEY = "pm.agent.hiddenBefore.v1";
  var POLL_MS = 28000;
  var MAX_TEXT = 4000;
  var SETTLE_MS = 2500;

  var els = {};
  var ctx = null;
  var items = [];
  var optimistic = [];
  var hiddenBefore = null;
  var poller = null;
  var mounted = false;
  var sending = false;
  var lastUpdatedAt = null;
  var settleTimer = null;

  function normalize(raw) {
    var reply = typeof raw.reply === "string" && raw.reply ? raw.reply : null;
    return {
      id: String(raw.id || ""),
      message: String(raw.message || ""),
      source: raw.source || "dashboard",
      status: raw.status || (reply ? "done" : "pending"),
      acked: !!raw.acked,
      createdAt: raw.created_at || raw.createdAt || new Date().toISOString(),
      repliedAt: raw.replied_at || raw.repliedAt || null,
      reply: reply,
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
            item.reply = typeof item.reply === "string" && item.reply ? item.reply : null;
            item.status = item.status || (item.reply ? "done" : "pending");
            item.acked = !!item.acked;
            item.local = false;
            return item;
          });
      }
    } catch (err) {
      items = [];
    }
    var savedHidden = sessionStorage.getItem(HIDDEN_KEY);
    hiddenBefore = savedHidden || null;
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

  function reconcileOptimistic() {
    if (!optimistic.length || !items.length) return;
    optimistic = optimistic.filter(function (local) {
      var localAt = Date.parse(local.createdAt);
      return !items.some(function (item) {
        if (item.id === local.id) return true;
        if (item.message !== local.message) return false;
        var at = Date.parse(item.createdAt);
        return isFinite(localAt) && isFinite(at) && Math.abs(at - localAt) < 180000;
      });
    });
  }

  function render() {
    if (!mounted) return;
    var list = combined();
    var newest = list.length ? list[list.length - 1] : null;
    var partner = PM.chat.partnerForSource(newest ? newest.source : "dashboard");
    var nearBottom = els.list.scrollHeight - els.list.scrollTop - els.list.clientHeight < 96;

    PM.chat.renderPairs(els.list, list, {});
    els.empty.hidden = list.length > 0;
    els.list.hidden = list.length === 0;

    var newestAt = newest ? Date.parse(newest.createdAt) : NaN;
    var waiting = !!(
      newest &&
      !newest.reply &&
      newest.status !== "failed" &&
      (!isFinite(newestAt) || Date.now() - newestAt < 600000)
    );
    if (waiting) {
      els.list.appendChild(PM.chat.typingRow(partner));
      if (nearBottom) els.list.scrollTop = els.list.scrollHeight;
    }

    els.updated.textContent = lastUpdatedAt ? "갱신 " + PM.chat.timeLabel(lastUpdatedAt) : "—";
    updateNotice();
    updateBadge(list);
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
      els.noticeText.textContent = "화면에서만 정리했습니다. 서버 기록은 그대로이고, 새 메시지부터 보입니다.";
      els.restore.textContent = "다시 보기 (" + count + "건)";
    } else {
      els.notice.hidden = true;
    }
  }

  function setSending(value) {
    els.send.disabled = value;
    els.send.textContent = value ? "전송 중…" : "전송";
  }

  function updateCount() {
    var length = (els.input.value || "").length;
    els.count.textContent = length + " / " + MAX_TEXT;
    els.count.classList.toggle("is-near-limit", length > MAX_TEXT * 0.9);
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
    var entry = {
      id: "local_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      message: text,
      source: "agent-chat",
      status: "sending",
      acked: false,
      createdAt: new Date().toISOString(),
      repliedAt: null,
      reply: null,
      local: true
    };
    optimistic.push(entry);
    els.input.value = "";
    sending = true;
    setSending(true);
    updateCount();
    render();

    try {
      var res = await ctx.api.send(text, "agent-chat");
      if (res && res.id) entry.id = res.id;
      entry.status = (res && res.status) || "pending";
      ctx.announce("메시지를 보냈습니다");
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
    }
  }

  function clearView() {
    var newest = null;
    items.forEach(function (item) {
      if (!newest || String(item.createdAt) > newest) newest = String(item.createdAt);
    });
    var now = new Date().toISOString();
    hiddenBefore = newest && newest > now ? newest : now;
    persist();
    render();
    ctx.announce("화면에서만 정리했습니다. 서버 기록은 그대로입니다");
  }

  function restoreView() {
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
    els.notice = document.getElementById("agent-hidden-notice");
    els.noticeText = document.getElementById("agent-hidden-text");
    els.restore = document.getElementById("agent-restore");

    load();
    mounted = true;

    els.form.addEventListener("submit", send);
    els.clear.addEventListener("click", clearView);
    els.restore.addEventListener("click", restoreView);
    els.refresh.addEventListener("click", function () {
      poll({ manual: true });
    });
    els.input.addEventListener("input", function () {
      updateCount();
      PM.util.autoGrow(els.input);
    });
    els.input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send(event);
    });

    updateCount();
    render();

    poller = PM.createPoller(poll, POLL_MS);
  }

  function onShow() {
    if (!mounted) return;
    render();
    poller.start();
  }

  function onHide() {
    if (poller) poller.stop();
  }

  function reset() {
    items = [];
    optimistic = [];
    hiddenBefore = null;
    lastUpdatedAt = null;
    if (settleTimer) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
    try {
      sessionStorage.removeItem(CACHE_KEY);
      sessionStorage.removeItem(HIDDEN_KEY);
    } catch (err) {
      /* 무시 */
    }
    if (mounted) render();
  }

  PM.agentChat = {
    init: init,
    onShow: onShow,
    onHide: onHide,
    reset: reset,
    refresh: poll,
    clearView: clearView
  };
})();
