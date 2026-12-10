/*
 * 대화 렌더링 공용 모듈 (말풍선 · 날짜 구분선 · 시간/상태 표시).
 * 비서실 피드와 에이전트 채팅방이 같은 렌더러를 씁니다.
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
    pickle: { key: "pickle", name: "피클AI", avatar: "🥒" }
  };

  /*
   * 릴레이(/api/muse-chat/send → /reply)는 어떤 통로로 들어온 지시든 메타 뮤즈가 답합니다.
   * source 는 "지시가 들어온 통로"일 뿐 답변 작성자가 아니므로, 답장(theirsRow)과
   * 답변 대기(typingRow)의 상대는 항상 ✨ 메타 뮤즈입니다.
   * (source 에 "pickle" 이 들어 있어도 마찬가지 — 그건 피클AI가 뮤즈에게 보낸 메시지입니다.)
   */
  chat.partnerForSource = function () {
    return chat.PARTNERS.muse;
  };

  /* 내 쪽(오른쪽 노란 말풍선)에 붙일 보낸이 라벨. 사용자가 쓴 메시지가 아니면 알려 줍니다. */
  chat.senderLabel = function (pair) {
    var source = String((pair && pair.source) || "");
    if (source === "pickle") {
      var pickle = chat.PARTNERS.pickle;
      var muse = chat.PARTNERS.muse;
      return { text: pickle.avatar + " " + pickle.name + " → " + muse.avatar + " " + muse.name, tone: "pickle" };
    }
    return null;
  };

  /* 메타 뮤즈가 직접 피드에 남긴 글인지. 이미 완성된 발언이라 "내가 보낸 지시 → 답변" 쌍이 아닙니다. */
  chat.isPartnerPost = function (pair) {
    var source = String((pair && pair.source) || "");
    return source === "muse" && !!(pair && pair.reply);
  };

  chat.stateLabel = function (pair) {
    if (pair.status === "sending") return "보내는 중";
    if (pair.status === "failed") return "전송 실패";
    if (pair.reply) return pair.acked ? "읽음" : "답변 도착";
    return "답변 대기";
  };

  function dateSeparator(value) {
    var wrap = make("div", "date-sep");
    wrap.appendChild(make("span", "date-sep-label", chat.dateLabel(value)));
    return wrap;
  }

  function mineRow(pair, opts) {
    var row = make("div", "msg msg--mine");
    if (pair.status === "failed") row.classList.add("is-failed");

    var meta = make("div", "msg-meta");
    var chipInfo = typeof opts.chip === "function" ? opts.chip(pair) : null;
    if (chipInfo) {
      meta.appendChild(make("span", "chip" + (chipInfo.tone ? " chip--" + chipInfo.tone : ""), chipInfo.text));
    }
    var state = make("span", "msg-state", chat.stateLabel(pair));
    if (pair.status === "sending") state.classList.add("is-sending");
    if (pair.status === "failed") state.classList.add("is-error");
    meta.appendChild(state);
    meta.appendChild(make("span", "msg-time", chat.timeLabel(pair.createdAt)));

    row.appendChild(meta);

    /* 사용자가 쓴 메시지가 아니면(예: 피클AI → 메타 뮤즈) 말풍선 위에 보낸이를 작게 밝힙니다. */
    var tail = make("div", "msg-tail");
    var label = chat.senderLabel(pair);
    if (label) {
      tail.appendChild(
        make("span", "msg-sender" + (label.tone ? " msg-sender--" + label.tone : ""), label.text)
      );
    }
    tail.appendChild(make("div", "bubble bubble--mine", pair.message));
    row.appendChild(tail);
    return row;
  }

  /* 메타 뮤즈가 스스로 피드에 남긴 글(/api/agent-chat/post)
   * — message 는 제목, reply 가 본문입니다. 제목이 있으면 말풍선 위에 작게 붙입니다. */
  function postNote(pair) {
    var source = String((pair && pair.source) || "");
    if (source !== "muse" || !pair.reply) return null;
    if (!pair.message || pair.message === pair.reply) return null;
    return pair.message;
  }

  function theirsRow(pair, opts) {
    var partner = chat.partnerForSource(pair.source);

    var row = make("div", "msg msg--theirs");
    var avatar = make("span", "msg-avatar", partner.avatar);
    avatar.setAttribute("aria-hidden", "true");

    var body = make("div", "msg-body");
    body.appendChild(make("span", "msg-name", partner.name));
    var note = postNote(pair);
    if (note) body.appendChild(make("p", "msg-note", note));

    var line = make("div", "msg-line");
    line.appendChild(make("div", "bubble bubble--theirs", pair.reply));
    line.appendChild(make("span", "msg-time", chat.timeLabel(pair.repliedAt || pair.createdAt)));
    body.appendChild(line);

    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  function failRow() {
    var row = make("div", "msg-fail");
    row.appendChild(make("span", "msg-fail-text", "전송하지 못했습니다. 잠시 후 다시 보내 주세요."));
    return row;
  }

  /*
   * pairs: [{
   *   id, message, createdAt, reply, repliedAt, source, status: "sending"|"pending"|"done"|"failed", acked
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
      /* 메타 뮤즈가 피드에 직접 남긴 글은 이미 완성된 발언이라 오른쪽 내 말풍선을 그리지 않습니다. */
      if (chat.isPartnerPost(pair)) {
        frag.appendChild(theirsRow(pair, opts));
        return;
      }
      frag.appendChild(mineRow(pair, opts));
      if (pair.reply) frag.appendChild(theirsRow(pair, opts));
      else if (pair.status === "failed") frag.appendChild(failRow(pair));
    });

    container.textContent = "";
    container.appendChild(frag);

    if (nearBottom || opts.alwaysBottom) container.scrollTop = container.scrollHeight;
  };

  chat.typingRow = function (partner) {
    var row = make("div", "msg msg--theirs msg--typing");
    var avatar = make("span", "msg-avatar", (partner && partner.avatar) || "✨");
    avatar.setAttribute("aria-hidden", "true");

    var body = make("div", "msg-body");
    body.appendChild(make("span", "msg-name", (partner && partner.name) || "메타 뮤즈"));

    var line = make("div", "msg-line");
    var bubble = make("div", "bubble bubble--theirs bubble--typing");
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
