/*
 * 대화 렌더링 공용 모듈 (말풍선 · 날짜 구분선 · 시간/상태 표시).
 * 비서실 피드와 에이전트 채팅방이 같은 렌더러를 씁니다.
 *
 * 말하는 사람을 source 로 구분합니다.
 *   - 나(사용자)      : web · agent-room · dashboard · agent-chat · dashboard-pickle · dashboard-chatgpt → 오른쪽 노란 말풍선
 *   - 메타 뮤즈       : source "muse"(직접 올린 글), 그리고 사용자 질문의 답장 → 왼쪽 연보라
 *   - 피클AI          : source "pickle"(직접 올린 글·자동 회의 턴의 답장)      → 왼쪽 민트
 *   - ChatGPT         : source "chatgpt" · "dashboard-chatgpt"                → 왼쪽 에메랄드
 * source 는 "글이 들어온 통로"이고, pickle 통로의 글과 답장은 피클AI가 쓴 것입니다.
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
    pickle: { key: "pickle", name: "피클AI", avatar: "🥒" },
    chatgpt: { key: "chatgpt", name: "ChatGPT", avatar: "🤖" }
  };

  /* ChatGPT 는 통로 이름이 여러 개입니다(대시보드 질문은 dashboard-chatgpt). */
  chat.CHATGPT_SOURCES = { chatgpt: true, "chat-gpt": true, "dashboard-chatgpt": true };

  chat.isChatgptSource = function (source) {
    return !!chat.CHATGPT_SOURCES[String(source == null ? "" : source).trim().toLowerCase()];
  };

  /* 이 항목에 답하는(또는 이 항목을 쓴) 에이전트. pickle 통로는 피클AI, ChatGPT 통로는 ChatGPT, 나머지는 메타 뮤즈. */
  chat.responderForSource = function (source) {
    if (chat.isChatgptSource(source)) return chat.PARTNERS.chatgpt;
    return String(source || "") === "pickle" ? chat.PARTNERS.pickle : chat.PARTNERS.muse;
  };

  /* 예전 이름 — 같은 뜻으로 남겨 둡니다. */
  chat.partnerForSource = function (source) {
    return chat.responderForSource(source);
  };

  /* 한 항목(pair)을 누가 말한 것으로 그릴지. 자동 회의 턴은 그 턴을 받은 에이전트가 답합니다. */
  chat.partnerFor = function (pair) {
    if (!pair) return chat.PARTNERS.muse;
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
    var key = String(source == null ? "" : source).trim().toLowerCase();
    return key === "pickle" || key === "chatgpt" || key === "chat-gpt";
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

  function meetingChip(pair) {
    return make("span", "meeting-chip", chat.meetingChipLabel(pair));
  }

  function mineRow(pair, opts) {
    var row = make("div", "msg msg--mine");
    if (pair.status === "failed") row.classList.add("is-failed");

    var meta = make("div", "msg-meta");
    var metaLine = make("div", "msg-meta-line");
    if (chat.isMeeting(pair)) {
      metaLine.appendChild(meetingChip(pair));
    } else {
      var chipInfo = typeof opts.chip === "function" ? opts.chip(pair) : null;
      if (chipInfo) {
        metaLine.appendChild(
          make("span", "chip" + (chipInfo.tone ? " chip--" + chipInfo.tone : ""), chipInfo.text)
        );
      }
    }
    var state = make("span", "msg-state", chat.stateLabel(pair));
    if (pair.status === "sending") state.classList.add("is-sending");
    if (pair.status === "failed") state.classList.add("is-error");
    metaLine.appendChild(state);
    meta.appendChild(metaLine);
    meta.appendChild(make("span", "msg-time", chat.timeLabel(pair.createdAt)));

    row.appendChild(meta);

    /* 자동 회의 1턴은 "[자동 회의 1/4] 주제: ..." 머리말을 떼고 주제 원문만 보여 줍니다. */
    var text = chat.isMeeting(pair)
      ? pair.topic || chat.stripMeetingHeader(pair.message)
      : pair.message;
    var tail = make("div", "msg-tail");
    tail.appendChild(make("div", "bubble bubble--mine", text));
    row.appendChild(tail);
    return row;
  }

  /* 에이전트가 올린 글의 제목 줄 (본문과 다를 때만). */
  function postNote(pair) {
    if (!chat.isAgentPost(pair)) return null;
    if (!pair.message || pair.message === pair.reply) return null;
    var source = String(pair.source || "");
    if (chat.isMeeting(pair)) return null;
    /* 사용자 질문에 대한 답장이면 제목이 아니라 질문이므로 제목 줄을 만들지 않습니다. */
    if (source !== "muse" && !chat.isAgentChannel(source)) return null;
    if (pair.repliedAt && pair.repliedAt !== pair.createdAt) return null;
    return pair.message;
  }

  function meetingStatus(pair) {
    if (!chat.isMeeting(pair) || !pair.reply) return "";
    var left = Number(pair.turnsLeft || 0);
    if (left > 0) return "다음 답변을 기다려요";
    return "(" + pair.turnIndex + "/" + pair.maxTurns + "턴 종료)";
  }

  function theirsRow(pair, opts) {
    var partner = chat.partnerFor(pair);

    var row = make("div", "msg msg--theirs msg--" + partner.key);
    var avatar = make("span", "msg-avatar msg-avatar--" + partner.key, partner.avatar);
    avatar.setAttribute("aria-hidden", "true");

    var body = make("div", "msg-body");
    var nameRow = make("div", "msg-name-row");
    nameRow.appendChild(make("span", "msg-name msg-name--" + partner.key, partner.name));
    if (chat.isMeeting(pair)) nameRow.appendChild(meetingChip(pair));
    body.appendChild(nameRow);

    var note = postNote(pair);
    if (note) body.appendChild(make("p", "msg-note", note));

    var text = pair.reply || pair.message;
    var line = make("div", "msg-line");
    line.appendChild(
      make("div", "bubble bubble--theirs bubble--" + partner.key, text)
    );
    line.appendChild(make("span", "msg-time", chat.timeLabel(pair.repliedAt || pair.createdAt)));
    body.appendChild(line);

    var status = meetingStatus(pair);
    if (status) {
      row.classList.add("has-meeting-status");
      body.appendChild(make("p", "meeting-status", status));
    }

    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  /* 자동 회의 2턴 이후: 내가 쓴 노란 말풍선 대신 가운데 한 줄 배지로 접습니다. */
  function relayRow(pair) {
    var partner = chat.responderForSource(pair.source);
    var state = pair.reply ? "전달 완료" : "전달 중";
    var row = make("div", "relay-row");
    row.appendChild(
      make(
        "span",
        "relay-badge",
        "🤝 회의 " + pair.turnIndex + "/" + pair.maxTurns + " · " + partner.name + "에게 " + state
      )
    );
    row.appendChild(make("span", "relay-time", chat.timeLabel(pair.createdAt)));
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

      if (chat.isMeeting(pair)) {
        // 1턴은 사용자가 던진 주제(오른쪽 노랑), 2턴부터는 중계 배지 + 답변 말풍선.
        if (Number(pair.turnIndex || 1) >= 2) frag.appendChild(relayRow(pair));
        else frag.appendChild(mineRow(pair, opts));
        if (pair.reply) frag.appendChild(theirsRow(pair, opts));
        else if (pair.status === "failed") frag.appendChild(failRow(pair));
        return;
      }

      /* 에이전트가 직접 남긴 글은 이미 완성된 발언이라 오른쪽 내 말풍선을 그리지 않습니다. */
      if (chat.isAgentPost(pair)) {
        frag.appendChild(theirsRow(pair, opts));
        return;
      }

      /* 피클AI·ChatGPT 통로의 글(아직 답변이 없을 때)도 그 에이전트 말풍선으로 그립니다. */
      if (chat.isAgentChannel(pair.source)) {
        frag.appendChild(theirsRow(pair, opts));
        if (pair.status === "failed") frag.appendChild(failRow(pair));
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
