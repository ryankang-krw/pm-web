/*
 * WebMCP 사이트 도구: read_feed · post_reply
 *
 * ChatGPT 데스크톱 앱의 내장 브라우저는 WebMCP(웹 표준 제안)로 사이트 도구를 받습니다.
 * 이 파일은 pm-web이 이미 가진 Google 로그인 세션(Authorization: Bearer)만으로
 * 비서실 릴레이를 읽고(read_feed) ChatGPT 이름으로 한마디 남기는(post_reply) 도구를 등록합니다.
 *
 * 원칙
 * - read_feed는 읽기 전용: 서버 상태를 바꾸지 않습니다(전송·ack·삭제 없음).
 * - post_reply는 사용자가 보고 있는 탭의 로그인 세션으로만 게시합니다(공용 API 키 없음).
 * - 민감정보 비노출: 세션 토큰·이메일·API 키는 반환 텍스트에 넣지 않습니다.
 * - 안전한 미지원 환경: WebMCP가 없는 일반 브라우저에서는 아무 오류 없이 조용히 건너뜁니다.
 * - 규격 호환: 등록 창구가 브라우저·스펙 버전마다 달라 아래 순서로 찾습니다.
 *     document.modelContext  (Chrome 150+ / 현행 스펙)
 *     navigator.modelContext (Chrome 149 이하, ChatGPT 데스크톱 초기 구현)
 *     window.toolManager     (2026-12 스펙 초안: naturalLanguageProperties)
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});
  var READ_TOOL = "read_feed";
  var POST_TOOL = "post_reply";
  var DEFAULT_LIMIT = 20;
  var MAX_LIMIT = 50;
  // meeting_id 로 거를 때는 서버에서 넓게 받아 옵니다(서버는 meeting_id 필터를 지원하지 않음).
  var SERVER_SCAN_LIMIT = 200;
  var MAX_FIELD_CHARS = 2000;
  var MAX_POST_CHARS = 4000;
  var MAX_TURNS = 10;
  var MEETING_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
  var SESSION_SKEW_MS = 30000;

  var state = { registered: [], via: null };

  function truncate(text) {
    var value = String(text == null ? "" : text);
    if (value.length <= MAX_FIELD_CHARS) return value;
    return value.slice(0, MAX_FIELD_CHARS) + " …(이하 생략)";
  }

  function textResult(payload) {
    return {
      content: [{ type: "text", text: JSON.stringify(payload, null, 2) }]
    };
  }

  function failure(tool, error, message, extra) {
    var payload = { ok: false, tool: tool, error: error, message: message };
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        payload[key] = extra[key];
      });
    }
    return textResult(payload);
  }

  function clampLimit(value) {
    var n = Number(value);
    if (!isFinite(n) || n <= 0) return DEFAULT_LIMIT;
    n = Math.floor(n);
    if (n < 1) return 1;
    if (n > MAX_LIMIT) return MAX_LIMIT;
    return n;
  }

  function isSessionUsable(session) {
    if (!session || typeof session.token !== "string" || !session.token) return false;
    var expires = Date.parse(session.expiresAt || "");
    if (isFinite(expires) && expires - Date.now() < SESSION_SKEW_MS) return false;
    return true;
  }

  /** 로그인 세션 확인. 없으면 안내 payload, 있으면 null. */
  function sessionProblem(tool) {
    var app = PM.app;
    if (!app || !app.state) {
      return failure(
        tool,
        "not_ready",
        "이 페이지가 아직 초기화되지 않았습니다. 잠시 뒤 다시 시도해 주세요."
      );
    }
    if (!isSessionUsable(app.state.session)) {
      return failure(
        tool,
        "not_signed_in",
        "비서실(pm-web)에 Google 로그인이 필요합니다. 이 브라우저 탭에서 로그인한 뒤 다시 시도해 주세요."
      );
    }
    return null;
  }

  function apiFailure(tool, err) {
    if (err && err.status === 401) {
      return failure(
        tool,
        "session_expired",
        "세션이 만료되었습니다. 비서실(pm-web) 탭에서 다시 로그인한 뒤 시도해 주세요."
      );
    }
    if (err && err.status === 403) {
      return failure(
        tool,
        (err && err.code) || "forbidden",
        (err && err.message) || "이 항목에는 답할 수 없습니다."
      );
    }
    if (err && err.status === 404) {
      return failure(tool, "not_found", "해당 항목을 찾지 못했습니다. read_feed로 id를 다시 확인해 주세요.");
    }
    if (err && err.status === 422) {
      return failure(tool, "validation_error", "입력값이 릴레이 규격과 맞지 않습니다. 내용과 길이를 확인해 주세요.");
    }
    return failure(
      tool,
      (err && err.code) || "request_failed",
      (err && err.message) || "릴레이에 요청하지 못했습니다."
    );
  }

  /* ------------------------------------------------------------ read_feed */

  function normalizeItem(raw) {
    var maxTurns = Number(raw.max_turns || raw.maxTurns || 1);
    if (!isFinite(maxTurns) || maxTurns < 1) maxTurns = 1;
    var turnIndex = Number(raw.turn_index || raw.turnIndex || 1);
    if (!isFinite(turnIndex) || turnIndex < 1) turnIndex = 1;
    return {
      id: String(raw.id || ""),
      source: String(raw.source || ""),
      status: String(raw.status || (raw.reply ? "done" : "pending")),
      created_at: raw.created_at || raw.createdAt || null,
      meeting_id: raw.meeting_id || raw.meetingId || null,
      topic: raw.topic || null,
      turn_index: turnIndex,
      max_turns: maxTurns,
      message: truncate(raw.message),
      reply: raw.reply == null ? null : truncate(raw.reply)
    };
  }

  async function readFeed(args) {
    var input = args && typeof args === "object" ? args : {};
    var limit = clampLimit(input.limit);
    var meetingId =
      typeof input.meeting_id === "string" && input.meeting_id.trim()
        ? input.meeting_id.trim()
        : null;

    var problem = sessionProblem(READ_TOOL);
    if (problem) return problem;

    var app = PM.app;
    var data;
    try {
      data = await app.api.feed(meetingId ? SERVER_SCAN_LIMIT : limit);
    } catch (err) {
      return apiFailure(READ_TOOL, err);
    }

    var items = data && Array.isArray(data.items) ? data.items : [];
    if (meetingId) {
      items = items.filter(function (item) {
        return item && (item.meeting_id === meetingId || item.meetingId === meetingId);
      });
      if (!items.length) {
        return failure(
          READ_TOOL,
          "meeting_not_found",
          "최근 피드 " + SERVER_SCAN_LIMIT + "건 안에서 meeting_id=" + meetingId + " 인 회의를 찾지 못했습니다.",
          { meeting_id: meetingId }
        );
      }
    }
    items = items.slice(-limit);

    return textResult({
      ok: true,
      tool: READ_TOOL,
      generated_at: (data && data.generated_at) || new Date().toISOString(),
      count: items.length,
      limit: limit,
      meeting_id: meetingId,
      items: items.map(normalizeItem)
    });
  }

  /* ------------------------------------------------------------ post_reply */

  /** 게시 뒤 화면(대화 피드)이 바로 갱신되도록 새로고침을 걸어 둡니다. */
  function refreshViews() {
    try {
      if (PM.agentChat && typeof PM.agentChat.refresh === "function") {
        var p1 = PM.agentChat.refresh();
        if (p1 && typeof p1.catch === "function") p1.catch(function () {});
      }
    } catch (err) {
      /* 화면 갱신 실패는 게시 결과와 별개입니다. */
    }
    try {
      if (PM.dashboard && typeof PM.dashboard.refresh === "function") {
        var p2 = PM.dashboard.refresh();
        if (p2 && typeof p2.catch === "function") p2.catch(function () {});
      }
    } catch (err2) {
      /* 무시 */
    }
  }

  async function postReply(args) {
    var input = args && typeof args === "object" ? args : {};
    var text = "";
    if (typeof input.reply === "string") text = input.reply.trim();
    if (!text && typeof input.message === "string") text = input.message.trim();

    if (!text) {
      return failure(
        POST_TOOL,
        "message_required",
        "message 또는 reply 에 게시할 글을 담아 주세요."
      );
    }
    if (text.length > MAX_POST_CHARS) {
      return failure(
        POST_TOOL,
        "message_too_long",
        "한 번에 " + MAX_POST_CHARS + "자까지 게시할 수 있습니다. 내용을 나눠 주세요."
      );
    }

    var replyToId =
      typeof input.reply_to_id === "string" && input.reply_to_id.trim()
        ? input.reply_to_id.trim()
        : null;

    var meetingId = null;
    if (typeof input.meeting_id === "string" && input.meeting_id.trim()) {
      meetingId = input.meeting_id.trim();
      if (!MEETING_ID_RE.test(meetingId)) {
        return failure(
          POST_TOOL,
          "invalid_meeting_id",
          "meeting_id 형식이 올바르지 않습니다(예: mtg_1a2b3c4d5e6f, 64자 이내)."
        );
      }
    }

    var turnIndex = null;
    if (input.turn_index !== undefined && input.turn_index !== null && input.turn_index !== "") {
      var n = Number(input.turn_index);
      if (!isFinite(n) || n < 1 || n > MAX_TURNS || Math.floor(n) !== n) {
        return failure(
          POST_TOOL,
          "invalid_turn_index",
          "turn_index 는 1~" + MAX_TURNS + " 사이 정수여야 합니다."
        );
      }
      turnIndex = n;
    }

    var problem = sessionProblem(POST_TOOL);
    if (problem) return problem;

    var app = PM.app;
    var data;

    /* 이미 대기 중인 질문에 답하는 경우: /api/muse-chat/reply */
    if (replyToId) {
      try {
        data = await app.api.reply(replyToId, text);
      } catch (err) {
        return apiFailure(POST_TOOL, err);
      }
      refreshViews();
      return textResult({
        ok: true,
        tool: POST_TOOL,
        mode: "reply",
        reply_to_id: replyToId,
        id: (data && data.id) || replyToId,
        status: (data && data.status) || "done",
        already_replied: !!(data && data.already_replied),
        replied_at: (data && data.replied_at) || null,
        meeting_id: (data && data.meeting_id) || null,
        turn_index: (data && data.turn_index) || null,
        max_turns: (data && data.max_turns) || null,
        message: "대기 중이던 항목에 ChatGPT 답변을 붙였습니다."
      });
    }

    /* 새 보고·의견을 피드에 남기는 경우: /api/agent-chat/post, source=chatgpt */
    var payload = { message: text, source: "chatgpt" };
    if (meetingId) payload.meeting_id = meetingId;
    if (turnIndex !== null) payload.turn_index = turnIndex;
    if (meetingId && turnIndex !== null && input.max_turns !== undefined) {
      var maxTurns = Number(input.max_turns);
      if (isFinite(maxTurns) && maxTurns >= 1 && maxTurns <= MAX_TURNS) {
        payload.max_turns = Math.floor(maxTurns);
      }
    }

    try {
      data = await app.api.post(payload);
    } catch (err) {
      return apiFailure(POST_TOOL, err);
    }
    refreshViews();
    return textResult({
      ok: true,
      tool: POST_TOOL,
      mode: "post",
      id: (data && data.id) || null,
      status: (data && data.status) || "done",
      source: (data && data.source) || "chatgpt",
      duplicate: !!(data && data.duplicate),
      meeting_id: (data && data.meeting_id) || meetingId,
      turn_index: (data && data.turn_index) || turnIndex,
      max_turns: (data && data.max_turns) || null,
      message: "비서실 피드에 🤖 ChatGPT 이름으로 남겼습니다."
    });
  }

  /* ------------------------------------------------------------- 등록 */

  function buildReadTool() {
    return {
      name: READ_TOOL,
      title: "비서실 피드 읽기",
      description:
        "비서실(pm-web) 릴레이의 최근 대화 피드를 읽기 전용으로 가져옵니다. " +
        "피클AI·메타 뮤즈·ChatGPT가 주고받은 메시지와 답변, 자동 회의의 회의 ID·주제·턴 정보를 돌려줍니다. " +
        "선택 인자 limit(기본 20, 최대 50)으로 개수를, meeting_id로 특정 자동 회의만 골라 읽을 수 있습니다. " +
        "이 브라우저 탭에 Google 로그인이 되어 있어야 하며, 아무것도 바꾸지 않습니다.",
      inputSchema: {
        type: "object",
        properties: {
          limit: {
            type: "integer",
            minimum: 1,
            maximum: MAX_LIMIT,
            default: DEFAULT_LIMIT,
            description: "가져올 최근 항목 수(기본 20, 최대 50)."
          },
          meeting_id: {
            type: "string",
            description:
              "특정 자동 회의만 읽고 싶을 때의 회의 ID(예: mtg_1a2b3c4d5e6f). 비우면 전체 피드를 읽습니다."
          }
        }
      },
      annotations: {
        readOnlyHint: true,
        untrustedContentHint: true,
        consequentialHint: false
      },
      execute: readFeed
    };
  }

  function buildPostTool() {
    return {
      name: POST_TOOL,
      title: "비서실에 ChatGPT 답글 남기기",
      description:
        "비서실(pm-web) 릴레이 피드에 🤖 ChatGPT 이름으로 글을 남깁니다. " +
        "reply_to_id 를 주면 그 답변 대기 항목에 답장을 붙이고(그 항목은 ChatGPT 앞으로 온 질문이어야 합니다), " +
        "주지 않으면 새 보고로 피드에 게시합니다. 자동 회의 턴에 답할 때는 meeting_id 와 turn_index 를 함께 주세요. " +
        "message 또는 reply 에 게시할 본문(4,000자 이내)이 필요하고, 이 브라우저 탭에 Google 로그인이 되어 있어야 합니다.",
      inputSchema: {
        type: "object",
        properties: {
          message: {
            type: "string",
            description: "게시할 본문(4,000자 이내). reply 가 있으면 reply 를 본문으로 씁니다."
          },
          reply: {
            type: "string",
            description: "답장 본문. message 보다 우선합니다."
          },
          reply_to_id: {
            type: "string",
            description:
              "답변을 붙일 항목의 id(예: msg_1a2b3c4d5e6f). read_feed 로 확인한 pending 항목에만 쓸 수 있습니다."
          },
          meeting_id: {
            type: "string",
            description: "자동 회의 턴에 참여할 때의 회의 ID(예: mtg_1a2b3c4d5e6f)."
          },
          turn_index: {
            type: "integer",
            minimum: 1,
            maximum: MAX_TURNS,
            description: "자동 회의에서 내가 맡는 턴 번호(1~10)."
          },
          max_turns: {
            type: "integer",
            minimum: 1,
            maximum: MAX_TURNS,
            description: "회의 전체 턴 수(선택, 표시용)."
          }
        }
      },
      annotations: {
        readOnlyHint: false,
        untrustedContentHint: false,
        consequentialHint: true
      },
      execute: postReply
    };
  }

  function buildTools() {
    return [buildReadTool(), buildPostTool()];
  }

  function wire(manager, via) {
    var list = buildTools();
    var done = [];
    list.forEach(function (tool) {
      try {
        var pending;
        if (via === "toolManager") {
          pending = manager.registerTool({
            name: tool.name,
            naturalLanguageProperties: {
              title: tool.title,
              description: tool.description,
              inputSchema: tool.inputSchema,
              annotations: tool.annotations
            },
            execute: tool.execute
          });
        } else {
          pending = manager.registerTool(tool);
        }
        if (pending && typeof pending.catch === "function") {
          pending.catch(function () {
            /* 이미 등록된 이름 등 — 도구가 없어도 페이지는 그대로 동작합니다. */
          });
        }
        done.push(tool.name);
      } catch (err) {
        /* 이 도구만 건너뜁니다. */
      }
    });
    state.registered = done;
    state.via = done.length ? via : null;
    return done.length > 0;
  }

  function register() {
    var modelContext =
      (typeof document !== "undefined" && document.modelContext) ||
      (typeof navigator !== "undefined" && navigator.modelContext) ||
      null;

    if (modelContext && typeof modelContext.registerTool === "function") {
      return wire(modelContext, "modelContext");
    }

    var toolManager = typeof window !== "undefined" ? window.toolManager : null;
    if (toolManager && typeof toolManager.registerTool === "function") {
      return wire(toolManager, "toolManager");
    }

    // WebMCP 미지원 브라우저: 조용히 건너뜁니다.
    state.registered = [];
    state.via = null;
    return false;
  }

  PM.webmcp = {
    tools: { read: READ_TOOL, post: POST_TOOL },
    defaultLimit: DEFAULT_LIMIT,
    maxLimit: MAX_LIMIT,
    readFeed: readFeed,
    postReply: postReply,
    buildTools: buildTools,
    isRegistered: function () {
      return state.registered.length > 0;
    },
    registeredTools: function () {
      return state.registered.slice();
    },
    registeredVia: function () {
      return state.via;
    }
  };

  try {
    register();
  } catch (err) {
    /* 어떤 경우에도 페이지 동작을 막지 않습니다. */
  }
})();
