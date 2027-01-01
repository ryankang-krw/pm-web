#!/usr/bin/env node
/*
 * UI 동작 테스트 (jsdom)
 * 실제 index.html 과 assets/*.js 를 그대로 불러와, 네트워크(fetch)만 가짜 릴레이로 바꿔 실행합니다.
 *
 * 확인 항목
 *  - 클라이언트 ID가 없을 때 설정 안내 배너/입력칸이 뜨는지
 *  - 지시 대상(메타 뮤즈/피클AI/서브 피클/Codex/닷 → 각 source, 안티그래비티·Gemini 는 disabled·미연결 미전송)에 따라 source 가 바뀌는지, 세션 토큰으로만 호출하는지
 *  - 답변 폴링 결과가 말풍선으로 표시되고 곧바로 ack 되는지
 *  - 에이전트 채팅방: 내 말풍선/상대 말풍선/날짜 구분선/대기 표시
 *  - "정리"가 화면에서만 비우고 서버 데이터를 건드리지 않는지
 *  - "서버 기록 삭제"가 confirm 후 DELETE(include_pending=false)로 완료 기록만 지우고 pending 을 남기는지,
 *    실패(500·네트워크·401) 시 화면을 숨기지 않고 실패 메시지를 띄우는지
 *  - 401 응답 시 로그인 화면으로 돌아가는지
 *  - 세션 토큰이 sessionStorage 에만 저장되는지
 */
"use strict";

const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const SCRIPTS = [
  "assets/config.js",
  "assets/chat.js",
  "assets/taskevents.js",
  "assets/dashboard.js",
  "assets/taskboard.js",
  "assets/agent-chat.js",
  "assets/app.js",
  "assets/webmcp.js"
];
const SESSION_KEY = "pm.session.v1";
const SETTINGS_KEY = "pm.settings.v1";

let failures = 0;
let passes = 0;

function wait(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms || 0);
  });
}

function futureIso(minutes) {
  return new Date(Date.now() + (minutes || 60) * 60000).toISOString();
}

function isoAgo(minutes) {
  return new Date(Date.now() - minutes * 60000).toISOString();
}

function submit(win, form) {
  form.dispatchEvent(new win.Event("submit", { bubbles: true, cancelable: true }));
}

function type(win, element, value) {
  element.value = value;
  element.dispatchEvent(new win.Event("input", { bubbles: true }));
}

function fire(win, element, name) {
  element.dispatchEvent(new win.Event(name, { bubbles: true }));
}

/* jsdom 은 레이아웃 높이/스크롤을 계산하지 않으므로, 채팅 목록(#agent-list)에
 * 실제 브라우저처럼 scrollHeight·clientHeight·scrollTop 이 동작하도록 가짜 기하를 심습니다.
 * 자식 1개당 100px, 스크롤 가능한 최대값 = max(0, scrollHeight - clientHeight). */
function installChatScrollMock(env, clientHeight) {
  const list = env.doc.getElementById("agent-list");
  let top = 0;
  let client = clientHeight || 480;
  function max() {
    return Math.max(0, list.children.length * 100);
  }
  Object.defineProperty(list, "clientHeight", {
    get: function () {
      return client;
    },
    configurable: true
  });
  Object.defineProperty(list, "scrollHeight", {
    get: function () {
      return client + max();
    },
    configurable: true
  });
  Object.defineProperty(list, "scrollTop", {
    get: function () {
      return top;
    },
    set: function (value) {
      const n = Number(value) || 0;
      top = Math.max(0, Math.min(n, max()));
    },
    configurable: true
  });
  return {
    el: list,
    max: max,
    top: function () {
      return top;
    },
    distance: function () {
      return list.scrollHeight - top - client;
    },
    setClientHeight: function (value) {
      client = value;
    },
    /* 사용자가 스크롤한 것처럼 scroll 이벤트까지 보깝니다. */
    jumpTo: function (value) {
      list.scrollTop = value;
      fire(env.win, list, "scroll");
    },
    scrollFromBottom: function (px) {
      list.scrollTop = max() - px;
      fire(env.win, list, "scroll");
    }
  };
}

function chatFeed(count, startAgoMinutes) {
  const items = [];
  const base = startAgoMinutes || count;
  for (let i = 0; i < count; i += 1) {
    const at = new Date(Date.now() - (base - i) * 60000).toISOString();
    const repliedAt = new Date(Date.parse(at) + 1000).toISOString();
    items.push({
      id: "msg_scroll_" + (base - i),
      message: "과거 대화 " + i,
      reply: "답변 " + i,
      source: "agent-chat",
      sender: "dashboard",
      authenticated_source: "dashboard",
      auth_kind: "session",
      target: "agent-chat",
      replied_by: "muse",
      reply_auth_kind: "muse_key",
      status: "done",
      acked: true,
      created_at: at,
      replied_at: repliedAt
    });
  }
  return items;
}

function chatFeedItem(id, minutesAgo) {
  return {
    id: id,
    message: "새 메시지 " + id,
    reply: "새 답변 " + id,
    source: "agent-chat",
    sender: "dashboard",
    authenticated_source: "dashboard",
    auth_kind: "session",
    target: "agent-chat",
    replied_by: "muse",
    reply_auth_kind: "muse_key",
    status: "done",
    acked: true,
    created_at: isoAgo(minutesAgo === undefined ? 0.1 : minutesAgo),
    replied_at: isoAgo(0.05)
  };
}

/* WebMCP 사이트 도구 목. registerTool 로 넘어온 정의를 그대로 모읍니다. */
function mockModelContext() {
  const registered = [];
  return {
    registered: registered,
    registerTool: function (tool) {
      registered.push(tool);
      return Promise.resolve();
    }
  };
}

function toolByName(mock, name) {
  return mock.registered.filter(function (tool) {
    return tool && tool.name === name;
  })[0];
}

/* execute() 결과({ content:[{type,text}] })에서 JSON payload 만 꺼냅니다. */
function payloadOf(result) {
  assert.ok(result && Array.isArray(result.content), "도구 결과는 content 배열이어야 합니다");
  assert.strictEqual(result.content[0].type, "text");
  return JSON.parse(result.content[0].text);
}

function callsTo(calls, pathname) {
  return calls.filter(function (call) {
    return call.pathname === pathname;
  });
}

async function createEnv(config) {
  const cfg = config || {};
  const dom = new JSDOM(HTML, {
    url: cfg.url || "https://example.github.io/pm-web/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const win = dom.window;
  const calls = [];
  const server = {
    replies: [],
    feed: [],
    /* malformed feed 응답 재현용: null 이 아니면 GET /api/agent-chat/feed 가 이 본문을 그대로 돌려줍니다. */
    feedResponse: null,
    failNext: null,
    networkFailNext: null,
    sendCount: 0,
    /* 다중 발송 테스트용: 대상별 실패 횟수·지연·idempotency 재전송 캐시 */
    failSends: {},
    sendDelayMs: 0,
    sendDelayBySource: {},
    sendResponses: {},
    idempotent: {},
    sendLog: []
  };

  win.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : input.url;
    const method = (init && init.method) || "GET";
    const parsed = new URL(url);
    const pathname = parsed.pathname;
    const headers = Object.assign({}, (init && init.headers) || {});
    let body = null;
    if (init && init.body) {
      try {
        body = JSON.parse(init.body);
      } catch (err) {
        body = init.body;
      }
    }
    calls.push({
      pathname: pathname,
      search: parsed.search,
      method: method,
      headers: headers,
      body: body
    });

    function reply(status, payload) {
      return {
        ok: status >= 200 && status < 300,
        status: status,
        headers: { get: function () { return null; } },
        text: async function () { return JSON.stringify(payload); },
        json: async function () { return payload; }
      };
    }

    if (server.networkFailNext && server.networkFailNext.pathname === pathname) {
      server.networkFailNext = null;
      throw new TypeError("Failed to fetch");
    }

    if (server.failNext && server.failNext.pathname === pathname) {
      const failure = server.failNext;
      server.failNext = null;
      return reply(failure.status, failure.payload);
    }

    switch (pathname) {
      case "/health":
        return reply(200, { ok: true, status: "healthy" });
      case "/api/auth/google":
        return reply(200, {
          ok: true,
          token: "session-test-token",
          token_type: "Bearer",
          expires_at: futureIso(120),
          expires_in: 7200,
          email: "demo@example.com"
        });
      case "/api/muse-chat/send": {
        server.sendCount += 1;
        const sendSource = (body && body.source) || "";
        const sendDelay = (server.sendDelayBySource && server.sendDelayBySource[sendSource]) || server.sendDelayMs || 0;
        if (sendDelay) await wait(sendDelay);
        /* 창을 닫은 뒤 응답이 늦게 도착해 닫힌 document 를 건드리지 않도록, 테스트에서 응답을 붙잡아 둘 수 있습니다. */
        if (server.freeze) return new Promise(function () {});
        /* 검수 보완 테스트용: 2xx 응답 본문을 대상별로 직접 지정 */
        const overrides = server.sendResponses && server.sendResponses[sendSource];
        if (overrides && overrides.length) {
          const ov = overrides.shift();
          return reply(ov.status, ov.payload);
        }
        if (server.failSends && server.failSends[sendSource] > 0) {
          server.failSends[sendSource] -= 1;
          const failure = server.failSends[sendSource + ":response"] || {
            status: 500,
            payload: { ok: false, error: "http_500", detail: "일시적인 서버 오류" }
          };
          return reply(failure.status, failure.payload);
        }
        const dedupeKey = body && body.idempotency_key;
        if (dedupeKey && server.idempotent[dedupeKey]) {
          const previous = server.idempotent[dedupeKey];
          return reply(200, {
            ok: true,
            id: previous.id,
            status: "pending",
            source: sendSource,
            target: previous.target,
            duplicate: true,
            duplicate_reason: "idempotency_key"
          });
        }
        const CANONICAL_TARGETS = {
          dashboard: "dashboard",
          "dashboard-pickle": "pickle",
          "dashboard-sryan": "sryan",
          "dashboard-chatgpt": "chatgpt",
          "dashboard-dot": "dot"
        };
        const target = CANONICAL_TARGETS[sendSource] || sendSource;
        const sentId = "msg_sent_" + server.sendCount;
        server.sendLog.push({
          source: sendSource,
          idempotency_key: dedupeKey || null,
          id: sentId,
          message: body && body.message
        });
        if (dedupeKey) server.idempotent[dedupeKey] = { id: sentId, target: target };
        return reply(200, { ok: true, id: sentId, status: "pending", source: sendSource, target: target });
      }
      case "/api/muse-chat/replies":
        return reply(200, { ok: true, count: server.replies.length, items: server.replies });
      case "/api/muse-chat/ack":
        return reply(200, {
          ok: true,
          id: body && body.id,
          applied: true,
          already_acked: false,
          acked_at: futureIso(0)
        });
      case "/api/muse-chat/reply":
        return reply(200, {
          ok: true,
          id: (body && body.id) || "msg_unknown",
          status: "done",
          replied_at: futureIso(0)
        });
      case "/api/agent-chat/post":
        server.postCount = (server.postCount || 0) + 1;
        return reply(200, {
          ok: true,
          id: "msg_posted_" + server.postCount,
          status: "done",
          source: (body && body.source) || "chatgpt",
          meeting_id: (body && body.meeting_id) || null,
          turn_index: (body && body.turn_index) || 1,
          max_turns: (body && body.max_turns) || 1
        });
      case "/api/agent-chat/feed":
        if (method === "DELETE") {
          const params = new URLSearchParams(parsed.search);
          const includePending = params.get("include_pending") !== "false";
          const before = server.feed.length;
          server.feed = includePending
            ? []
            : server.feed.filter(function (item) {
                return item.status !== "done";
              });
          return reply(200, { ok: true, deleted_count: before - server.feed.length });
        }
        if (server.feedResponse !== null && server.feedResponse !== undefined) {
          return reply(200, server.feedResponse);
        }
        return reply(200, {
          ok: true,
          count: server.feed.length,
          generated_at: futureIso(0),
          items: server.feed
        });
      default:
        return reply(404, { ok: false, error: "not_found" });
    }
  };

  /* WebMCP 등록 창구는 스크립트보다 먼저 준비해 둡니다. */
  if (cfg.modelContext) {
    Object.defineProperty(win.navigator, "modelContext", {
      value: cfg.modelContext,
      configurable: true
    });
  }
  if (cfg.documentModelContext) {
    Object.defineProperty(win.document, "modelContext", {
      value: cfg.documentModelContext,
      configurable: true
    });
  }
  if (cfg.toolManager) {
    Object.defineProperty(win, "toolManager", { value: cfg.toolManager, configurable: true });
  }

  if (cfg.sessionStorage) {
    Object.keys(cfg.sessionStorage).forEach(function (key) {
      win.sessionStorage.setItem(key, cfg.sessionStorage[key]);
    });
  }
  if (cfg.session !== false) {
    win.sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        token: "session-test-token",
        tokenType: "Bearer",
        expiresAt: futureIso(120),
        email: cfg.sessionEmail || "demo@example.com",
        issuedAt: new Date().toISOString()
      })
    );
  }
  if (cfg.settings) {
    win.localStorage.setItem(SETTINGS_KEY, JSON.stringify(cfg.settings));
  }

  SCRIPTS.forEach(function (file) {
    win.eval(fs.readFileSync(path.join(ROOT, file), "utf8"));
    /* 기본 설정 파일에 클라이언트 ID가 들어 있어도, 테스트는 필요한 경우 빈 값으로 재현합니다. */
    if (file === "assets/config.js" && cfg.clientId !== undefined) {
      win.PM_CONFIG.GOOGLE_CLIENT_ID = cfg.clientId;
    }
  });

  await wait(50);
  return { dom: dom, win: win, doc: win.document, calls: calls, server: server };
}

function sendCalls(calls) {
  return calls.filter(function (call) {
    return call.pathname === "/api/muse-chat/send";
  });
}

async function test(name, fn) {
  try {
    await fn();
    passes += 1;
    console.log("  \u2713 " + name);
  } catch (err) {
    failures += 1;
    console.error("  \u2717 " + name + "\n      " + (err && err.message ? err.message : err));
  }
}

(async function run() {
  console.log("[UI] 로그인 · 대시보드 · 에이전트 채팅방");

  await test("클라이언트 ID가 없으면 설정 안내 배너와 입력칸을 보여준다", async function () {
    const env = await createEnv({ session: false, clientId: "" });
    try {
      assert.strictEqual(env.doc.getElementById("auth-gate").hidden, false, "로그인 화면이 보여야 합니다");
      assert.strictEqual(env.doc.getElementById("app").hidden, true, "앱은 숨겨져야 합니다");
      const banner = env.doc.querySelector(".config-banner");
      assert.ok(banner, "설정 안내 배너가 없습니다");
      assert.ok(env.doc.getElementById("banner-client-id"), "클라이언트 ID 입력칸이 없습니다");
      assert.strictEqual(
        env.doc.querySelectorAll('script[src*="accounts.google.com"]').length,
        0,
        "클라이언트 ID 없이 GIS 를 불러오면 안 됩니다"
      );
    } finally {
      env.win.close();
    }
  });

  await test("배너에서 클라이언트 ID를 저장하면 GIS 를 불러오고 배너가 사라진다", async function () {
    const env = await createEnv({ session: false, clientId: "" });
    try {
      const input = env.doc.getElementById("banner-client-id");
      input.value = "1234567890-example.apps.googleusercontent.com";
      submit(env.win, input.form);
      await wait(20);
      assert.ok(!env.doc.querySelector(".config-banner"), "배너가 남아 있습니다");
      assert.ok(
        env.doc.querySelector('script[src="https://accounts.google.com/gsi/client"]'),
        "Google Identity Services 스크립트를 불러오지 않았습니다"
      );
      const stored = JSON.parse(env.win.localStorage.getItem(SETTINGS_KEY) || "{}");
      assert.strictEqual(stored.googleClientId, "1234567890-example.apps.googleusercontent.com");
    } finally {
      env.win.close();
    }
  });

  await test("세션 토큰은 sessionStorage 에만 저장된다", async function () {
    const env = await createEnv();
    try {
      assert.ok(env.win.sessionStorage.getItem(SESSION_KEY), "sessionStorage 에 세션이 있어야 합니다");
      const stored = env.win.localStorage.getItem(SESSION_KEY);
      assert.strictEqual(stored, null, "localStorage 에 세션 토큰이 있으면 안 됩니다");
      const localDump = JSON.stringify(Object.keys(env.win.localStorage).map(function (key) {
        return env.win.localStorage.getItem(key);
      }));
      assert.ok(localDump.indexOf("session-test-token") === -1, "토큰 값이 localStorage 어디에도 없어야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 메타 뮤즈 지시를 세션 토큰으로 전송한다 (source=dashboard)", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const select = env.doc.getElementById("target-select");
      assert.strictEqual(select.value, "muse", "기본 지시 대상은 메타 뮤즈입니다");
      type(win, env.doc.getElementById("dash-input"), "오늘 일정 정리해줘");
      submit(win, env.doc.getElementById("dash-composer"));
      await wait(40);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 1, "send 호출이 한 번이어야 합니다");
      assert.strictEqual(calls[0].body.message, "오늘 일정 정리해줘");
      assert.strictEqual(calls[0].body.source, "dashboard");
      assert.strictEqual(calls[0].headers.Authorization, "Bearer session-test-token", "세션 토큰 인증이어야 합니다");
      assert.ok(
        env.doc.getElementById("dash-feed").textContent.indexOf("오늘 일정 정리해줘") !== -1,
        "보낸 지시가 피드에 표시되어야 합니다"
      );
      assert.strictEqual(env.doc.getElementById("stat-pending").textContent, "1");
      assert.strictEqual(env.doc.getElementById("dash-input").value, "", "전송 후 입력창이 비워져야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 답변 폴링 → 말풍선 표시 → 즉시 ack", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const now = new Date().toISOString();
      env.server.replies = [
        {
          id: "msg_reply_1",
          message: "오늘 일정 정리해줘",
          reply: "일정 3건을 정리했습니다. 10시 정기회의, 14시 치과, 18시 저녁 약속입니다.",
          source: "dashboard",
          status: "done",
          created_at: isoAgo(2),
          replied_at: now
        }
      ];
      env.doc.getElementById("dash-refresh").click();
      await wait(80);

      const feed = env.doc.getElementById("dash-feed");
      assert.ok(feed.textContent.indexOf("일정 3건을 정리했습니다") !== -1, "답변이 피드에 없습니다");
      const theirs = feed.querySelectorAll(".bubble--theirs");
      assert.ok(theirs.length >= 1, "상대 말풍선이 없습니다");
      assert.ok(feed.querySelector(".date-sep"), "날짜 구분선이 없습니다");

      const ackCalls = env.calls.filter(function (call) {
        return call.pathname === "/api/muse-chat/ack";
      });
      assert.strictEqual(ackCalls.length, 1, "화면에 띄운 답변은 즉시 ack 해야 합니다");
      assert.strictEqual(ackCalls[0].body.id, "msg_reply_1");
      assert.strictEqual(env.doc.getElementById("stat-replies").textContent, "1");
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 피클AI 대상은 source=dashboard-pickle 로 구분된다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const select = env.doc.getElementById("target-select");
      select.value = "pickle";
      fire(win, select, "change");
      assert.ok(
        env.doc.getElementById("dash-hint").textContent.indexOf("피클AI") !== -1,
        "대상 안내 문구가 바뀌어야 합니다"
      );
      type(win, env.doc.getElementById("dash-input"), "내일 아침 브리핑 준비해줘");
      submit(win, env.doc.getElementById("dash-composer"));
      await wait(40);
      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].body.source, "dashboard-pickle");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 내/상대 말풍선, 날짜 구분선, 대기 표시를 그린다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        {
          id: "msg_a",
          message: "보고서 요약해줘",
          reply: "네, 세 줄로 요약했습니다.",
          source: "dashboard",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "dashboard",
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          acked: true,
          created_at: isoAgo(90),
          replied_at: isoAgo(89)
        },
        {
          id: "msg_b",
          message: "일정 알려줘",
          reply: null,
          source: "agent-chat",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "agent-chat",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(1),
          replied_at: null
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);

      const list = env.doc.getElementById("agent-list");
      assert.strictEqual(list.querySelectorAll(".msg--mine").length, 2, "내 말풍선이 2개여야 합니다");
      assert.strictEqual(list.querySelectorAll(".msg--theirs:not(.msg--typing)").length, 1, "상대 말풍선이 1개여야 합니다");
      assert.ok(list.querySelector(".bubble--mine"), "노란 내 말풍선 클래스가 없습니다");
      assert.ok(list.querySelector(".date-sep"), "날짜 구분선이 없습니다");
      assert.ok(list.querySelector(".msg--typing"), "답변 대기 표시가 없습니다");
      assert.ok(list.textContent.indexOf("네, 세 줄로 요약했습니다.") !== -1);
      assert.ok(list.querySelector(".msg-name"), "상대 이름이 없습니다");
      assert.ok(
        env.doc.getElementById("agent-updated").textContent.indexOf("갱신") !== -1,
        "마지막 갱신 시각이 표시되어야 합니다"
      );
      assert.strictEqual(env.doc.getElementById("view-agent").hidden, false, "채팅 탭이 보여야 합니다");
      assert.strictEqual(env.doc.getElementById("view-dashboard").hidden, true);
    } finally {
      env.win.close();
    }
  });

  /* ---------------------------------------------------------------- 채팅방 최신 말풍선 자동 스크롤 */

  await test("채팅방 스크롤: 빈 feed 는 오류 없이 빈 화면을 유지한다", async function () {
    const env = await createEnv();
    try {
      const scroll = installChatScrollMock(env, 480);
      env.server.feed = [];
      env.doc.getElementById("tab-agent").click();
      await wait(100);
      const list = env.doc.getElementById("agent-list");
      assert.strictEqual(list.hidden, true, "빈 feed 이면 목록은 숨겨져야 합니다");
      assert.strictEqual(env.doc.getElementById("agent-empty").hidden, false, "빈 안내가 보여야 합니다");
      assert.strictEqual(scroll.top(), 0, "빈 목록에서는 스크롤할 것이 없습니다");
      /* 빈 상태에서 첫 메시지가 자동 갱신으로 들어와도 최하단으로 따라갑니다. */
      env.server.feed = [chatFeedItem("msg_after_empty", 0.1)];
      await env.win.PM.agentChat.refresh();
      await wait(30);
      assert.strictEqual(list.hidden, false, "메시지가 생기면 목록이 보여야 합니다");
      assert.strictEqual(scroll.top(), scroll.max(), "첫 메시지가 보이면 최하단이어야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("채팅방 스크롤: 비동기 첫 feed 로딩이 끝나면 최신 말풍선이 보인다", async function () {
    const env = await createEnv();
    try {
      const scroll = installChatScrollMock(env, 480);
      env.server.feed = chatFeed(12);
      env.doc.getElementById("tab-agent").click();
      await wait(120);
      const list = env.doc.getElementById("agent-list");
      assert.ok(scroll.max() > 0, "스크롤 가능한 긴 대화여야 합니다");
      assert.strictEqual(scroll.top(), scroll.max(), "첫 정상 feed 로딩 완료 직후 최하단으로 이동해야 합니다");
      assert.strictEqual(scroll.distance(), 0, "바닥에서 떨어진 거리는 0 이어야 합니다");
      const rows = list.querySelectorAll(".msg");
      assert.ok(
        rows[rows.length - 1].textContent.indexOf("답변 11") !== -1,
        "마지막에 그려진 말풍선이 최신 항목이어야 합니다"
      );
    } finally {
      env.win.close();
    }
  });

  await test("채팅방 스크롤: 다른 탭을 다녀와 채팅 탭을 다시 열면 최하단으로 이동한다", async function () {
    const env = await createEnv();
    try {
      const scroll = installChatScrollMock(env, 480);
      env.server.feed = chatFeed(12);
      env.doc.getElementById("tab-agent").click();
      await wait(120);
      assert.strictEqual(scroll.top(), scroll.max());
      /* 위로 스크롤해 과거 대화를 보던 중 다른 탭으로 이동했다가 돌아옵니다. */
      scroll.jumpTo(200);
      env.doc.getElementById("tab-dashboard").click();
      await wait(60);
      env.doc.getElementById("tab-agent").click();
      await wait(120);
      assert.strictEqual(scroll.top(), scroll.max(), "탭 재진입 시 최신 말풍선이 보여야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("채팅방 스크롤: 캐시 표시 후 첫 feed 가 지연되는 사이 위로 스크롤하면 지연 도착해도 읽던 위치를 유지한다", async function () {
    const env = await createEnv();
    try {
      const scroll = installChatScrollMock(env, 480);
      env.server.feed = chatFeed(12);
      env.doc.getElementById("tab-agent").click();
      await wait(120);
      assert.strictEqual(scroll.top(), scroll.max());
      assert.ok(
        env.win.sessionStorage.getItem("pm.agent.feed.v1"),
        "첫 정상 feed 가 sessionStorage 캐시로 저장돼 있어야 합니다"
      );

      /* 다른 탭으로 갔다가 돌아오는데, 첫 정상 feed 응답을 일부러 붙잡아 둡니다(지연 응답). */
      env.doc.getElementById("tab-dashboard").click();
      await wait(60);
      const originalFetch = env.win.fetch;
      let releaseFeed = null;
      let heldCount = 0;
      env.win.fetch = function (input, init) {
        const url = typeof input === "string" ? input : input.url;
        const method = (init && init.method) || "GET";
        if (method === "GET" && url.indexOf("/api/agent-chat/feed") !== -1) {
          heldCount += 1;
          return new Promise(function (resolve) {
            releaseFeed = function () {
              resolve(originalFetch(input, init));
            };
          });
        }
        return originalFetch(input, init);
      };
      /* 지연 도착할 feed 에는 새 항목이 하나 더합니다. */
      env.server.feed = env.server.feed.concat([chatFeedItem("msg_delayed_first_feed", 0.05)]);

      /* 탭 재진입: 캐시 대화가 즉시 최하단으로 표시됩니다. */
      env.doc.getElementById("tab-agent").click();
      await wait(80);
      assert.ok(heldCount > 0 && releaseFeed, "첫 feed 요청이 지연 상태로 붙잡혀 있어야 합니다");
      const list = env.doc.getElementById("agent-list");
      assert.strictEqual(list.hidden, false, "캐시 대화가 즉시 보여야 합니다");
      assert.ok(list.children.length > 0, "캐시 대화 말풍선이 그려져 있어야 합니다");
      assert.strictEqual(scroll.top(), scroll.max(), "캐시 표시 직후에는 최하단이어야 합니다");

      /* 첫 feed 를 기다리는 동안 사용자가 명시적으로 위로 스크롤합니다(최하단 80px 밖). */
      const readingTop = Math.max(0, scroll.max() - 500);
      scroll.jumpTo(readingTop);
      assert.ok(scroll.distance() > 80, "읽는 위치가 최하단 80px 밖이어야 합니다");
      assert.notStrictEqual(readingTop, scroll.max());

      /* 이제 지연된 첫 정상 feed 가 도착합니다. */
      releaseFeed();
      await wait(100);
      assert.ok(
        list.textContent.indexOf("msg_delayed_first_feed") !== -1,
        "지연된 첫 feed 내용이 실제로 반영돼야 합니다"
      );
      assert.strictEqual(
        scroll.top(),
        readingTop,
        "지연 도착한 첫 feed 가 위로 스크롤한 읽던 위치를 맨 아래로 강제 이동시키면 안 됩니다"
      );
      assert.ok(scroll.distance() > 80, "여전히 최하단에서 떨어진 읽던 위치여야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("채팅방 스크롤: 과거 메시지를 읽는 중 자동 갱신이 와도 위치를 유지한다", async function () {
    const env = await createEnv();
    try {
      const scroll = installChatScrollMock(env, 480);
      env.server.feed = chatFeed(12);
      env.doc.getElementById("tab-agent").click();
      await wait(120);
      const oldMax = scroll.max();
      const readingTop = oldMax - 300;
      scroll.jumpTo(readingTop);
      /* 28초 자동 갱신과 같은 경로(직접 refresh)로 새 메시지가 들어옵니다. */
      env.server.feed = env.server.feed.concat([chatFeedItem("msg_new_while_reading", 0.05)]);
      await env.win.PM.agentChat.refresh();
      await wait(40);
      assert.ok(scroll.max() > oldMax, "새 메시지로 내용이 늘어났어야 합니다");
      assert.strictEqual(scroll.top(), readingTop, "위로 스크롤한 읽던 위치를 강제로 옮기면 안 됩니다");
    } finally {
      env.win.close();
    }
  });

  await test("채팅방 스크롤: 최하단 80px 경계(안쪽은 추종, 80px 밖은 유지)", async function () {
    const env = await createEnv();
    try {
      const scroll = installChatScrollMock(env, 480);
      env.server.feed = chatFeed(12);
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      /* 바닥에서 90px 위(기존 renderPairs 96px 기준에는 걸리지만 이 기능의 80px 밖) → 유지 */
      const ninetyTop = scroll.max() - 90;
      scroll.jumpTo(ninetyTop);
      env.server.feed = env.server.feed.concat([chatFeedItem("msg_beyond_80", 0.08)]);
      await env.win.PM.agentChat.refresh();
      await wait(40);
      assert.strictEqual(scroll.top(), ninetyTop, "바닥에서 80px 밖이면 따라 내려가지 않아야 합니다");

      /* 바닥에서 40px 위(80px 이내) → 새 메시지 쪽 최하단으로 추종 */
      scroll.scrollFromBottom(40);
      env.server.feed = env.server.feed.concat([chatFeedItem("msg_within_80", 0.05)]);
      await env.win.PM.agentChat.refresh();
      await wait(40);
      assert.strictEqual(scroll.top(), scroll.max(), "최하단 근처면 새 메시지를 따라 내려가야 합니다");
      assert.strictEqual(scroll.distance(), 0);
    } finally {
      env.win.close();
    }
  });

  await test("채팅방 스크롤: 모바일·데스크톱 높이 모두에서 같은 규칙이 적용된다", async function () {
    for (const height of [360, 760]) {
      const env = await createEnv();
      try {
        const scroll = installChatScrollMock(env, height);
        env.server.feed = chatFeed(12);
        env.doc.getElementById("tab-agent").click();
        await wait(120);
        assert.strictEqual(scroll.top(), scroll.max(), "높이 " + height + ": 첫 로딩 후 최하단");

        /* 위로 읽는 중 → 유지 */
        const readingTop = scroll.max() - 200;
        scroll.jumpTo(readingTop);
        env.server.feed = env.server.feed.concat([chatFeedItem("msg_h" + height + "_far", 0.08)]);
        await env.win.PM.agentChat.refresh();
        await wait(40);
        assert.strictEqual(scroll.top(), readingTop, "높이 " + height + ": 읽던 위치 유지");

        /* 최하단 근처 → 추종 */
        scroll.scrollFromBottom(30);
        env.server.feed = env.server.feed.concat([chatFeedItem("msg_h" + height + "_near", 0.05)]);
        await env.win.PM.agentChat.refresh();
        await wait(40);
        assert.strictEqual(scroll.top(), scroll.max(), "높이 " + height + ": 최하단 근처면 추종");
      } finally {
        env.win.close();
      }
    }
  });

  await test("에이전트 채팅방: 입력 전송은 source=agent-chat", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("tab-agent").click();
      await wait(60);
      type(win, env.doc.getElementById("agent-input"), "지금 상태 알려줘");
      submit(win, env.doc.getElementById("agent-composer"));
      await wait(60);

      const calls = env.calls.filter(function (call) {
        return call.pathname === "/api/muse-chat/send";
      });
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].body.source, "agent-chat");
      assert.strictEqual(calls[0].body.message, "지금 상태 알려줘");
      assert.ok(
        env.doc.getElementById("agent-list").textContent.indexOf("지금 상태 알려줘") !== -1,
        "보낸 메시지가 말풍선으로 보여야 합니다"
      );
    } finally {
      env.win.close();
    }
  });

  await test("정리: 화면에서만 비우고 서버 데이터는 건드리지 않는다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        { id: "msg_a", message: "보고서 요약해줘", reply: "요약했습니다.", source: "dashboard", status: "done", acked: true, created_at: isoAgo(30), replied_at: isoAgo(29) },
        { id: "msg_b", message: "일정 알려줘", reply: null, source: "agent-chat", status: "pending", acked: false, created_at: isoAgo(10), replied_at: null }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);
      const list = env.doc.getElementById("agent-list");
      assert.ok(list.querySelectorAll(".msg").length > 0);

      const callsBefore = env.calls.length;
      const serverBefore = JSON.stringify(env.server.feed);
      env.doc.getElementById("agent-clear").click();
      await wait(20);

      assert.strictEqual(list.querySelectorAll(".msg").length, 0, "정리 후 화면이 비어야 합니다");
      assert.strictEqual(env.doc.getElementById("agent-hidden-notice").hidden, false, "안내 문구가 보여야 합니다");
      assert.ok(env.win.sessionStorage.getItem("pm.agent.hiddenBefore.v1"), "숨김 기준 시각이 저장되어야 합니다");
      assert.strictEqual(JSON.stringify(env.server.feed), serverBefore, "서버 데이터는 그대로여야 합니다");

      const destructive = env.calls.slice(callsBefore).filter(function (call) {
        return call.method !== "GET" && call.pathname === "/api/agent-chat/feed";
      });
      assert.strictEqual(destructive.length, 0, "피드에 쓰기 요청을 보내면 안 됩니다");
      const nonGet = env.calls.slice(callsBefore).filter(function (call) {
        return call.method !== "GET";
      });
      assert.strictEqual(nonGet.length, 0, "정리는 서버에 어떤 쓰기 요청도 보내지 않아야 합니다");

      env.doc.getElementById("agent-restore").click();
      await wait(20);
      assert.ok(list.querySelectorAll(".msg").length > 0, "다시 보기로 복원되어야 합니다");
      assert.strictEqual(env.doc.getElementById("agent-hidden-notice").hidden, true);
    } finally {
      env.win.close();
    }
  });

  await test("서버 기록 삭제: 확인 후 DELETE(include_pending=false) → 완료 기록만 삭제·pending 유지·화면 정리·새로고침", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        { id: "msg_done", message: "보고서 요약해줘", reply: "요약했습니다.", source: "dashboard", status: "done", acked: true, created_at: isoAgo(30), replied_at: isoAgo(29) },
        { id: "msg_pending", message: "일정 알려줘", reply: null, source: "agent-chat", status: "pending", acked: false, created_at: isoAgo(10), replied_at: null }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);
      const list = env.doc.getElementById("agent-list");
      assert.ok(list.textContent.indexOf("보고서 요약해줘") !== -1);
      assert.ok(list.textContent.indexOf("일정 알려줘") !== -1);

      const confirmMessages = [];
      win.confirm = function (message) {
        confirmMessages.push(String(message));
        return true;
      };

      const callsBefore = env.calls.length;
      env.doc.getElementById("agent-clear-server").click();
      await wait(120);

      assert.strictEqual(confirmMessages.length, 1, "confirm 확인창이 한 번 떠야 합니다");
      assert.ok(confirmMessages[0].indexOf("완료된 릴레이 서버 기록") !== -1, "확인 문구: " + confirmMessages[0]);
      assert.ok(confirmMessages[0].indexOf("pending") !== -1, "pending 유지 안내가 있어야 합니다");

      const deletes = env.calls.slice(callsBefore).filter(function (call) {
        return call.method === "DELETE" && call.pathname === "/api/agent-chat/feed";
      });
      assert.strictEqual(deletes.length, 1, "DELETE 요청이 한 번이어야 합니다");
      assert.ok(deletes[0].search.indexOf("include_pending=false") !== -1, "include_pending=false 여야 합니다");
      assert.strictEqual(deletes[0].headers.Authorization, "Bearer session-test-token");

      /* 서버: done 만 지우고 pending 은 남는다 */
      assert.deepStrictEqual(
        env.server.feed.map(function (item) { return item.id; }),
        ["msg_pending"],
        "서버에는 pending 항목만 남아야 합니다"
      );

      /* 화면: 완료 항목은 사라지고 pending 은 계속 보인다 */
      assert.strictEqual(list.textContent.indexOf("보고서 요약해줘"), -1, "삭제된 완료 항목이 화면에 남으면 안 됩니다");
      assert.ok(list.textContent.indexOf("일정 알려줘") !== -1, "pending 항목은 화면에도 유지되어야 합니다");
      assert.ok(env.win.sessionStorage.getItem("pm.agent.hiddenBefore.v1"), "sessionStorage 기준 시각이 갱신되어야 합니다");

      const getsAfter = env.calls.slice(callsBefore).filter(function (call) {
        return call.method === "GET" && call.pathname === "/api/agent-chat/feed";
      });
      assert.ok(getsAfter.length >= 1, "DELETE 뒤 피드를 새로고침해야 합니다");

      const toastText = env.doc.getElementById("toasts").textContent;
      assert.ok(toastText.indexOf("1건을 삭제했습니다") !== -1, "삭제 건수 안내: " + toastText);
      assert.ok(toastText.indexOf("진행 중 1건은 유지") !== -1, "pending 유지 안내: " + toastText);
      assert.strictEqual(env.doc.getElementById("agent-clear-server").disabled, false, "끝나면 버튼이 다시 활성화되어야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("서버 기록 삭제: 남는 항목이 없으면 화면과 안내 띠가 함께 비워진다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        { id: "msg_done", message: "보고서 요약해줘", reply: "요약했습니다.", source: "dashboard", status: "done", acked: true, created_at: isoAgo(30), replied_at: isoAgo(29) }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);
      win.confirm = function () { return true; };
      env.doc.getElementById("agent-clear-server").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      assert.strictEqual(list.querySelectorAll(".msg").length, 0, "삭제 후 화면이 비어야 합니다");
      assert.strictEqual(env.doc.getElementById("agent-hidden-notice").hidden, true, "남은 항목이 없으면 안내 띠는 숨겨집니다");
      assert.ok(env.doc.getElementById("toasts").textContent.indexOf("1건을 삭제했습니다") !== -1);
      assert.ok(env.win.sessionStorage.getItem("pm.agent.hiddenBefore.v1"), "sessionStorage 기준 시각이 갱신되어야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("서버 기록 삭제: confirm 에서 취소하면 요청도 화면 정리도 하지 않는다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        { id: "msg_done", message: "보고서 요약해줘", reply: "요약했습니다.", source: "dashboard", status: "done", acked: true, created_at: isoAgo(30), replied_at: isoAgo(29) }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);
      win.confirm = function () { return false; };
      const callsBefore = env.calls.length;
      env.doc.getElementById("agent-clear-server").click();
      await wait(60);

      const deletes = env.calls.slice(callsBefore).filter(function (call) {
        return call.method === "DELETE";
      });
      assert.strictEqual(deletes.length, 0, "취소하면 DELETE 요청을 보내면 안 됩니다");
      assert.strictEqual(env.server.feed.length, 1, "서버 데이터가 그대로여야 합니다");
      assert.ok(env.doc.getElementById("agent-list").textContent.indexOf("보고서 요약해줘") !== -1);
      assert.strictEqual(env.win.sessionStorage.getItem("pm.agent.hiddenBefore.v1"), null);
    } finally {
      env.win.close();
    }
  });

  await test("서버 기록 삭제: 서버 오류면 화면을 숨기지 않고 실패 메시지를 띄운다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        { id: "msg_done", message: "보고서 요약해줘", reply: "요약했습니다.", source: "dashboard", status: "done", acked: true, created_at: isoAgo(30), replied_at: isoAgo(29) }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);
      win.confirm = function () { return true; };
      env.server.failNext = {
        pathname: "/api/agent-chat/feed",
        status: 500,
        payload: { ok: false, error: "server_error", detail: "boom" }
      };
      env.doc.getElementById("agent-clear-server").click();
      await wait(120);

      assert.ok(env.doc.getElementById("agent-list").textContent.indexOf("보고서 요약해줘") !== -1, "실패 시 화면을 비우면 안 됩니다");
      assert.strictEqual(env.win.sessionStorage.getItem("pm.agent.hiddenBefore.v1"), null, "실패 시 기준 시각을 바꾸면 안 됩니다");
      assert.strictEqual(env.server.feed.length, 1, "서버 데이터가 그대로여야 합니다");
      const toastText = env.doc.getElementById("toasts").textContent;
      assert.ok(toastText.indexOf("삭제하지 못했습니다") !== -1, "실패 메시지가 떠야 합니다: " + toastText);
      assert.strictEqual(env.doc.getElementById("agent-clear-server").disabled, false);
      assert.strictEqual(env.doc.getElementById("auth-gate").hidden, true, "500 에서는 로그인 화면으로 가지 않습니다");
    } finally {
      env.win.close();
    }
  });

  await test("서버 기록 삭제: 네트워크 오류면 화면을 숨기지 않고 실패 메시지를 띄운다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        { id: "msg_done", message: "보고서 요약해줘", reply: "요약했습니다.", source: "dashboard", status: "done", acked: true, created_at: isoAgo(30), replied_at: isoAgo(29) }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);
      win.confirm = function () { return true; };
      env.server.networkFailNext = { pathname: "/api/agent-chat/feed" };
      env.doc.getElementById("agent-clear-server").click();
      await wait(120);

      assert.ok(env.doc.getElementById("agent-list").textContent.indexOf("보고서 요약해줘") !== -1, "실패 시 화면을 비우면 안 됩니다");
      assert.strictEqual(env.win.sessionStorage.getItem("pm.agent.hiddenBefore.v1"), null);
      const toastText = env.doc.getElementById("toasts").textContent;
      assert.ok(toastText.indexOf("삭제하지 못했습니다") !== -1, "실패 메시지가 떠야 합니다: " + toastText);
      assert.strictEqual(env.doc.getElementById("agent-clear-server").disabled, false);
    } finally {
      env.win.close();
    }
  });

  await test("서버 기록 삭제: 401 이면 로그인 화면으로 돌아가고 실패 안내를 띄운다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        { id: "msg_done", message: "보고서 요약해줘", reply: "요약했습니다.", source: "dashboard", status: "done", acked: true, created_at: isoAgo(30), replied_at: isoAgo(29) }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);
      win.confirm = function () { return true; };
      env.server.failNext = {
        pathname: "/api/agent-chat/feed",
        status: 401,
        payload: { ok: false, error: "unauthorized", detail: "a valid session token is required" }
      };
      env.doc.getElementById("agent-clear-server").click();
      await wait(120);

      assert.strictEqual(env.doc.getElementById("auth-gate").hidden, false, "로그인 화면이 보여야 합니다");
      assert.strictEqual(env.doc.getElementById("app").hidden, true, "앱은 숨겨져야 합니다");
      assert.ok(env.doc.getElementById("auth-note").textContent.indexOf("세션이 만료") !== -1, "만료 안내가 보여야 합니다");
      assert.ok(env.doc.getElementById("toasts").textContent.indexOf("삭제하지 못했습니다") !== -1, "실패 토스트도 떠야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("세션 만료(401) 응답이면 로그인 화면으로 돌아간다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("tab-agent").click();
      await wait(60);
      env.server.failNext = {
        pathname: "/api/muse-chat/replies",
        status: 401,
        payload: { ok: false, error: "unauthorized", detail: "a valid session token is required" }
      };
      env.doc.getElementById("tab-dashboard").click();
      await wait(100);

      assert.strictEqual(env.doc.getElementById("auth-gate").hidden, false, "로그인 화면이 보여야 합니다");
      assert.strictEqual(env.doc.getElementById("app").hidden, true, "앱은 숨겨져야 합니다");
      assert.ok(
        env.doc.getElementById("auth-note").textContent.indexOf("세션") !== -1,
        "세션 만료 안내가 있어야 합니다"
      );
      assert.strictEqual(env.win.sessionStorage.getItem(SESSION_KEY), null, "만료된 세션은 지워져야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("설정 저장: 허용된 릴레이 주소는 정규화해 저장한다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("settings-button").click();
      await wait(10);
      const relay = env.doc.getElementById("settings-relay");
      relay.value = "pm-4zqv.onrender.com/";
      submit(win, env.doc.getElementById("settings-form"));
      await wait(20);
      const stored = JSON.parse(win.localStorage.getItem(SETTINGS_KEY) || "{}");
      assert.strictEqual(stored.relayUrl, "https://pm-4zqv.onrender.com", "https:// 가 붙고 끝 슬래시가 정리되어야 합니다");
      assert.strictEqual(win.PM.app.state.settings.relayUrl, "https://pm-4zqv.onrender.com");
    } finally {
      env.win.close();
    }
  });

  await test("설정 저장: 허용 목록 밖 릴레이 주소는 오류 토스트로 거부한다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("settings-button").click();
      await wait(10);
      const relay = env.doc.getElementById("settings-relay");
      relay.value = "https://evil.example";
      submit(win, env.doc.getElementById("settings-form"));
      await wait(20);

      const stored = JSON.parse(win.localStorage.getItem(SETTINGS_KEY) || "{}");
      assert.notStrictEqual(stored.relayUrl, "https://evil.example", "허용 목록 밖 주소를 저장하면 안 됩니다");
      assert.strictEqual(
        win.PM.app.state.settings.relayUrl,
        "https://pm-4zqv.onrender.com",
        "사용 중인 릴레이 주소는 그대로여야 합니다"
      );
      assert.ok(
        env.doc.getElementById("toasts").textContent.indexOf("허용된 릴레이 주소가 아닙니다") !== -1,
        "거부 안내 토스트가 있어야 합니다"
      );
      assert.strictEqual(
        env.doc.getElementById("settings-dialog").open,
        true,
        "거부되었으면 설정 창이 닫히지 않아야 합니다"
      );
    } finally {
      env.win.close();
    }
  });

  await test("주소 파라미터 ?relay=: 허용된 주소만 적용하고 저장한다", async function () {
    const env = await createEnv({ url: "https://example.github.io/pm-web/?relay=pm-4zqv.onrender.com" });
    try {
      assert.strictEqual(env.win.PM.app.state.settings.relayUrl, "https://pm-4zqv.onrender.com");
      const stored = JSON.parse(env.win.localStorage.getItem(SETTINGS_KEY) || "{}");
      assert.strictEqual(stored.relayUrl, "https://pm-4zqv.onrender.com");
    } finally {
      env.win.close();
    }
  });

  await test("주소 파라미터 ?relay=: 허용 목록 밖 주소는 무시하고 기본값으로 돌린다", async function () {
    const env = await createEnv({ url: "https://example.github.io/pm-web/?relay=https://evil.example" });
    try {
      assert.strictEqual(
        env.win.PM.app.state.settings.relayUrl,
        "https://pm-4zqv.onrender.com",
        "허용 목록 밖 주소는 기본값으로 대체되어야 합니다"
      );
      const stored = JSON.parse(env.win.localStorage.getItem(SETTINGS_KEY) || "{}");
      assert.notStrictEqual(stored.relayUrl, "https://evil.example", "차단된 주소를 저장하면 안 됩니다");
      assert.ok(
        env.doc.getElementById("toasts").textContent.indexOf("허용되지 않은 릴레이 주소") !== -1,
        "차단 안내 토스트가 있어야 합니다"
      );
    } finally {
      env.win.close();
    }
  });

  await test("저장된 릴레이 주소가 허용 목록 밖이면 기본값으로 대체한다", async function () {
    const env = await createEnv({ settings: { relayUrl: "https://evil.example" } });
    try {
      assert.strictEqual(env.win.PM.app.state.settings.relayUrl, "https://pm-4zqv.onrender.com");
    } finally {
      env.win.close();
    }
  });

  await test("isAllowedRelay: 출처가 정확히 같을 때만 통과한다", async function () {
    const env = await createEnv();
    try {
      const allow = env.win.PM.util.isAllowedRelay;
      assert.strictEqual(allow("https://pm-4zqv.onrender.com"), true);
      assert.strictEqual(allow("pm-4zqv.onrender.com"), true, "스킴이 없으면 https 로 해석합니다");
      assert.strictEqual(allow("https://pm-4zqv.onrender.com/"), true);
      assert.strictEqual(allow("http://pm-4zqv.onrender.com"), false, "http 는 허용하지 않습니다");
      assert.strictEqual(allow("https://pm-4zqv.onrender.com/api"), false, "경로가 붙은 주소는 거부합니다");
      assert.strictEqual(allow("https://pm-4zqv.onrender.com?x=1"), false);
      assert.strictEqual(allow("https://pm-4zqv.onrender.com#x"), false);
      assert.strictEqual(allow("https://u:p@pm-4zqv.onrender.com"), false, "사용자 정보가 붙은 주소는 거부합니다");
      assert.strictEqual(allow("https://pm-4zqv.onrender.com:8443"), false, "다른 포트는 거부합니다");
      assert.strictEqual(allow("https://pm-4zqv.onrender.com.evil.example"), false, "접미사로 붙인 주소는 거부합니다");
      assert.strictEqual(allow("https://evil.example"), false);
      assert.strictEqual(allow(""), false);
      assert.strictEqual(
        JSON.stringify(env.win.PM.app.allowedRelayOrigins),
        JSON.stringify(["https://pm-4zqv.onrender.com"]),
        "허용 출처 목록은 릴레이 하나뿐이어야 합니다"
      );
    } finally {
      env.win.close();
    }
  });

  await test("index.html: CSP 가 스크립트·연결·프레임 출처를 제한한다", async function () {
    const env = await createEnv();
    try {
      const meta = env.doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
      assert.ok(meta, "CSP meta 태그가 없습니다");
      const csp = meta.getAttribute("content");
      assert.ok(/default-src 'self'/.test(csp), "default-src 'self' 가 필요합니다");
      assert.ok(/object-src 'none'/.test(csp), "object-src 'none' 이 필요합니다");
      assert.ok(/base-uri 'self'/.test(csp), "base-uri 'self' 가 필요합니다");
      assert.ok(/script-src [^;]*'self'/.test(csp), "script-src 에 'self' 가 필요합니다");
      assert.ok(/script-src [^;]*https:\/\/accounts\.google\.com/.test(csp), "Google Sign-In 스크립트 출처가 필요합니다");
      assert.ok(/connect-src [^;]*https:\/\/pm-4zqv\.onrender\.com/.test(csp), "릴레이 출처가 connect-src 에 있어야 합니다");
      assert.ok(/connect-src [^;]*https:\/\/accounts\.google\.com/.test(csp), "Google 로그인 출처가 connect-src 에 있어야 합니다");
      assert.ok(/frame-src [^;]*https:\/\/accounts\.google\.com/.test(csp), "Google 로그인 iframe 출처가 필요합니다");
      assert.ok(/img-src [^;]*data:/.test(csp), "data: 파비콘을 위해 img-src 에 data: 가 필요합니다");
      assert.ok(!/unsafe-eval/.test(csp), "unsafe-eval 을 넣으면 안 됩니다");
      /* CSP 는 'self' 로 두어야 하며 다른 릴레이를 허용하면 안 됩니다 */
      const connect = csp.split(";").map(function (part) { return part.trim(); }).filter(function (part) {
        return part.indexOf("connect-src") === 0;
      })[0];
      const hosts = connect.split(/\s+/).filter(function (token) { return token.indexOf("http") === 0; });
      assert.deepStrictEqual(hosts.slice().sort(), [
        "https://accounts.google.com",
        "https://oauth2.googleapis.com",
        "https://pm-4zqv.onrender.com"
      ]);
    } finally {
      env.win.close();
    }
  });

  await test("4,000자를 넘는 지시는 보내지 않는다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      type(win, env.doc.getElementById("dash-input"), "가".repeat(4001));
      submit(win, env.doc.getElementById("dash-composer"));
      await wait(30);
      assert.strictEqual(sendCalls(env.calls).length, 0, "4,000자 초과는 전송하지 않아야 합니다");
      assert.ok(
        env.doc.getElementById("toasts").textContent.indexOf("4,000자") !== -1,
        "길이 안내 토스트가 있어야 합니다"
      );
    } finally {
      env.win.close();
    }
  });

  await test("공용 렌더러: 3인 구분 — pickle은 피클AI, muse는 메타 뮤즈, 사용자 질문은 메타 뮤즈가 답한다", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      assert.strictEqual(chat.partnerForSource("pickle").name, "피클AI", "pickle 통로는 피클AI입니다");
      assert.strictEqual(chat.partnerForSource("pickle").avatar, "🥒");
      assert.strictEqual(chat.partnerForSource("muse").name, "메타 뮤즈");
      assert.strictEqual(chat.partnerForSource("dashboard").name, "메타 뮤즈");
      assert.strictEqual(chat.partnerForSource("agent-room").name, "메타 뮤즈");
      assert.strictEqual(chat.partnerForSource("dashboard-pickle").name, "메타 뮤즈");
      assert.strictEqual(chat.partnerFor({ source: "pickle" }).name, "피클AI");
      assert.strictEqual(chat.partnerFor({ source: "agent-room" }).name, "메타 뮤즈");
      assert.strictEqual(chat.isAgentPost({ source: "pickle", reply: "피클 보고" }), true);
      assert.strictEqual(chat.isAgentPost({ source: "muse", reply: "뮤즈 보고" }), true);
      assert.strictEqual(chat.isAgentPost({ source: "agent-chat", reply: "뮤즈 답변" }), false, "사용자 질문의 답장은 에이전트 글과 구분합니다");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 공용 키(source=pickle·muse)는 공용 릴레이로만 표시하고 피클AI·메타 뮤즈로 단정하지 않는다", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_pickle_post",
          message: "야간 점검 결과",
          reply: "야간 점검을 마쳤습니다. 특이사항 없음.",
          source: "pickle",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(6),
          replied_at: isoAgo(6)
        },
        {
          id: "msg_muse_post",
          message: "일일 브리핑",
          reply: "일정 3건과 미확인 메일 2건을 정리했습니다.",
          source: "muse",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(4),
          replied_at: isoAgo(4)
        },
        {
          id: "msg_pickle_pending",
          message: "오늘 남은 작업",
          reply: null,
          source: "pickle",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(1),
          replied_at: null
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);

      const list = env.doc.getElementById("agent-list");
      assert.strictEqual(list.querySelectorAll(".bubble--mine").length, 0, "피클·뮤즈 글에 노란 내 말풍선을 그리면 안 됩니다");
      assert.strictEqual(list.querySelectorAll(".msg--mine").length, 0);

      /* 공용 키(api_key·bridge)는 누가 보냈는지 인증만으로 확정할 수 없어 source 가 pickle·muse 여도 공용 릴레이로만 표시합니다. */
      const sharedRows = list.querySelectorAll(".msg--theirs.msg--bridge:not(.msg--typing)");
      assert.strictEqual(sharedRows.length, 3, "공용 릴레이 말풍선은 3개(source=pickle 2 + source=muse 1)");
      assert.strictEqual(sharedRows[0].querySelector(".msg-name").textContent, "공용 릴레이");
      assert.strictEqual(sharedRows[0].querySelector(".msg-avatar").textContent, "🔗");
      assert.strictEqual(sharedRows[0].querySelector(".bubble").className, "bubble bubble--theirs bubble--bridge");
      assert.ok(sharedRows[0].querySelector(".msg-note"), "제목이 있는 공용 릴레이 글은 제목 줄을 보여 줍니다");
      assert.strictEqual(sharedRows[0].querySelector(".msg-note").textContent, "야간 점검 결과");

      /* source=pickle/muse 만으로 피클AI(민트)·메타 뮤즈(연보라) 발신자로 단정하지 않습니다. */
      Array.prototype.forEach.call(sharedRows, function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.ok(row.querySelector(".bubble").classList.contains("bubble--bridge"));
        assert.ok(!row.querySelector(".bubble").classList.contains("bubble--pickle"));
        assert.ok(!row.querySelector(".bubble").classList.contains("bubble--muse"));
      });
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--pickle:not(.msg--typing)").length, 0, "source=pickle 을 피클AI 발신자로 표시하면 안 됩니다");
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--muse:not(.msg--typing)").length, 0, "source=muse 를 메타 뮤즈 발신자로 표시하면 안 됩니다");

      const typing = list.querySelector(".msg--typing");
      assert.ok(typing, "답변 대기 표시가 없습니다");
      assert.ok(typing.classList.contains("msg--pickle"), "대상(target=pickle)이 명시되면 기다리는 상대는 피클AI로 표시해야 합니다");
      assert.strictEqual(typing.querySelector(".msg-name").textContent, "피클AI");
    } finally {
      env.win.close();
    }
  });
  await test("에이전트 채팅방: source=muse 공지 글은 왼쪽 ✨ 메타 뮤즈 말풍선만 그린다", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_muse_post",
          message: "오늘 점검을 모두 마쳤습니다.",
          reply: "오늘 점검을 모두 마쳤습니다.",
          source: "muse",
          status: "done",
          acked: true,
          created_at: isoAgo(6),
          replied_at: isoAgo(6)
        },
        {
          id: "msg_muse_report",
          message: "일일 브리핑",
          reply: "일정 3건과 미확인 메일 2건을 정리했습니다.",
          source: "muse",
          status: "done",
          acked: true,
          created_at: isoAgo(2),
          replied_at: isoAgo(2)
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);

      const list = env.doc.getElementById("agent-list");
      assert.strictEqual(list.querySelectorAll(".msg--mine").length, 0, "뮤즈 공지에 오른쪽 내 말풍선을 그리면 안 됩니다");
      assert.strictEqual(list.querySelectorAll(".bubble--mine").length, 0);
      assert.strictEqual(list.querySelectorAll(".msg--theirs:not(.msg--typing)").length, 2, "왼쪽 뮤즈 말풍선 2개");
      const bubbles = list.querySelectorAll(".bubble--theirs");
      assert.strictEqual(bubbles.length, 2);
      assert.strictEqual(bubbles[0].textContent, "오늘 점검을 모두 마쳤습니다.", "같은 내용이 중복되지 않아야 합니다");
      assert.strictEqual(bubbles[1].textContent, "일정 3건과 미확인 메일 2건을 정리했습니다.");
      const notes = list.querySelectorAll(".msg-note");
      assert.strictEqual(notes.length, 1, "제목이 있는 공지는 제목을 한 번만 보여 줍니다");
      assert.strictEqual(notes[0].textContent, "일일 브리핑");
      assert.strictEqual(list.textContent.split("오늘 점검을 모두 마쳤습니다.").length - 1, 1);
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 🤝 자동 회의 토글과 4/6/8턴 알약 (기본 4턴 · sessionStorage 저장)", async function () {
    const env = await createEnv();
    try {
      env.doc.getElementById("tab-agent").click();
      await wait(60);
      const picker = env.doc.getElementById("agent-turn-picker");
      const single = env.doc.getElementById("agent-mode-single");
      const meeting = env.doc.getElementById("agent-mode-meeting");
      assert.strictEqual(picker.hidden, true, "1회 질문 모드에서는 턴 선택을 숨깁니다");
      assert.strictEqual(single.getAttribute("aria-pressed"), "true");

      meeting.click();
      await wait(20);
      assert.strictEqual(picker.hidden, false, "자동 회의를 켜면 턴 선택이 보여야 합니다");
      assert.strictEqual(meeting.getAttribute("aria-pressed"), "true");
      assert.strictEqual(single.getAttribute("aria-pressed"), "false");
      assert.strictEqual(
        picker.querySelector(".turn-pill.is-active").getAttribute("data-turns"),
        "4",
        "기본은 4턴입니다"
      );
      assert.ok(env.doc.getElementById("agent-hint").textContent.indexOf("4턴") !== -1);
      assert.ok(env.doc.getElementById("agent-input").placeholder.indexOf("4턴") !== -1);

      picker.querySelector('[data-turns="8"]').click();
      await wait(20);
      assert.strictEqual(env.win.sessionStorage.getItem("pm.agent.turns.v1"), "8");
      assert.ok(env.doc.getElementById("agent-hint").textContent.indexOf("8턴") !== -1);
      assert.ok(env.doc.getElementById("agent-input").placeholder.indexOf("8턴") !== -1);
      assert.strictEqual(
        picker.querySelector(".turn-pill.is-active").getAttribute("data-turns"),
        "8"
      );

      single.click();
      await wait(20);
      assert.strictEqual(picker.hidden, true);
      assert.strictEqual(env.win.sessionStorage.getItem("pm.agent.mode.v1"), "single");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 회의는 source=agent-room + meeting_turns, 1회 질문은 meeting_turns 없이 보낸다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("tab-agent").click();
      await wait(60);
      env.doc.getElementById("agent-mode-meeting").click();
      env.doc.getElementById("agent-turn-picker").querySelector('[data-turns="6"]').click();
      await wait(20);
      type(win, env.doc.getElementById("agent-input"), "다음 주 배포 계획");
      submit(win, env.doc.getElementById("agent-composer"));
      await wait(60);

      let calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].body.source, "agent-room");
      assert.strictEqual(calls[0].body.meeting_turns, 6);
      assert.strictEqual(calls[0].body.message, "다음 주 배포 계획");

      const list = env.doc.getElementById("agent-list");
      const mine = list.querySelector(".msg--mine .bubble--mine");
      assert.ok(mine, "1턴은 내 노란 말풍선이어야 합니다");
      assert.strictEqual(mine.textContent, "다음 주 배포 계획", "머리말 없이 주제만 보여야 합니다");
      assert.strictEqual(list.querySelector(".msg--mine .meeting-chip").textContent, "회의 1/6");

      env.doc.getElementById("agent-mode-single").click();
      await wait(20);
      type(win, env.doc.getElementById("agent-input"), "한 번만 물어볼게");
      submit(win, env.doc.getElementById("agent-composer"));
      await wait(60);
      calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 2);
      assert.strictEqual(calls[1].body.source, "agent-chat");
      assert.strictEqual("meeting_turns" in calls[1].body, false, "1회 질문에는 meeting_turns 를 붙이지 않습니다");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 4턴 회의를 발신자 표기(대시보드 발신·공용 릴레이·시스템)·회의 배지·상태줄로 그린다", async function () {
    const env = await createEnv();
    try {
      const meetingId = "mtg_test_4";
      function turn(index, source, reply, left) {
        return {
          id: "msg_t" + index,
          message: "[자동 회의 " + index + "/4] 주제: 주간 인프라 점검",
          reply: reply,
          source: source,
          sender: index === 1 ? "dashboard" : "relay",
          authenticated_source: index === 1 ? "dashboard" : "relay",
          auth_kind: index === 1 ? "session" : "relay",
          target: source,
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          acked: true,
          created_at: isoAgo(20 - index * 3),
          replied_at: isoAgo(20 - index * 3),
          meeting_id: meetingId,
          topic: "주간 인프라 점검",
          turn_index: index,
          max_turns: 4,
          turns_left: left
        };
      }
      env.server.feed = [
        turn(1, "agent-room", "1턴: 점검 범위를 정리했습니다.", 3),
        turn(2, "pickle", "2턴: 실행 순서를 짰습니다.", 2),
        turn(3, "agent-room", "3턴: 위험 요소를 봤습니다.", 1),
        turn(4, "pickle", "4턴: 최종 결론입니다.", 0)
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);

      const list = env.doc.getElementById("agent-list");
      const text = list.textContent;

      /* 1턴: 오른쪽 노란 말풍선 + 주제 원문만, 발신자는 "대시보드 발신" */
      const mine = list.querySelectorAll(".msg--mine");
      assert.strictEqual(mine.length, 1, "회의에서 내 말풍선은 1턴 하나뿐입니다");
      assert.strictEqual(mine[0].querySelector(".bubble--mine").textContent, "주간 인프라 점검");
      assert.strictEqual(mine[0].querySelector(".msg-sender").textContent, "대시보드 발신");
      assert.strictEqual(text.indexOf("[자동 회의"), -1, "머리말이 화면에 남으면 안 됩니다");

      /* 2~4턴 중계문은 가운데 배지로 접기 — 보낸이는 "시스템", 받는 대상은 "…에게" */
      const relays = list.querySelectorAll(".relay-badge");
      assert.strictEqual(relays.length, 3, "2턴부터는 중계 배지 3개");
      assert.ok(relays[0].textContent.indexOf("회의 2/4") !== -1);
      assert.ok(relays[0].textContent.indexOf("피클AI에게 전달 완료") !== -1);
      assert.ok(relays[1].textContent.indexOf("메타 뮤즈에게 전달 완료") !== -1);
      const relaySenders = list.querySelectorAll(".relay-row .msg-sender");
      assert.strictEqual(relaySenders.length, 3, "2턴부터 3개 중계 줄의 발신자 이름표");
      Array.prototype.forEach.call(relaySenders, function (node) {
        assert.strictEqual(node.textContent, "시스템");
        assert.ok(node.classList.contains("msg-sender--relay"));
      });
      assert.strictEqual(list.querySelectorAll(".bubble--mine").length, 1, "중계문에 노란 말풍선을 그리면 안 됩니다");

      /* 답변은 replied_by=bridge/api_key → 모두 공용 릴레이 (source=pickle/agent-room 으로 피클/뮤즈를 단정하지 않음) */
      const shared = list.querySelectorAll(".msg--theirs.msg--bridge");
      assert.strictEqual(shared.length, 4, "답변 4건 모두 공용 릴레이");
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--pickle").length, 0, "source=pickle 이어도 피클AI 로 단정하지 않음");
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--muse").length, 0, "source=agent-room 이어도 메타 뮤즈로 단정하지 않음");
      Array.prototype.forEach.call(shared, function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.ok(row.querySelector(".bubble").classList.contains("bubble--bridge"));
      });

      /* 회의 n/N 배지 + 상태줄 */
      const chips = Array.prototype.map.call(list.querySelectorAll(".meeting-chip"), function (node) {
        return node.textContent;
      });
      assert.deepStrictEqual(chips, ["회의 1/4", "회의 1/4", "회의 2/4", "회의 3/4", "회의 4/4"]);
      const statuses = Array.prototype.map.call(list.querySelectorAll(".meeting-status"), function (node) {
        return node.textContent;
      });
      assert.deepStrictEqual(statuses.slice(0, 3), [
        "다음 답변을 기다려요",
        "다음 답변을 기다려요",
        "다음 답변을 기다려요"
      ]);
      assert.strictEqual(statuses[3], "(4/4턴 종료)", "마지막 턴은 종료를 표시합니다");
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 회의·답장도 발신자 표기(대시보드 발신·공용 릴레이·시스템)대로 그리고 질문은 노란색", async function () {
    const env = await createEnv();
    try {
      env.server.replies = [
        {
          id: "msg_d1",
          message: "오늘 일정 정리해줘",
          reply: "일정 3건입니다.",
          source: "dashboard",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "dashboard",
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          created_at: isoAgo(9),
          replied_at: isoAgo(8)
        },
        {
          id: "msg_d2",
          message: "[자동 회의 2/4] 주제: 주간 점검",
          reply: "2턴 답변입니다.",
          source: "pickle",
          sender: "relay",
          authenticated_source: "relay",
          auth_kind: "relay",
          target: "pickle",
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          created_at: isoAgo(7),
          replied_at: isoAgo(6),
          meeting_id: "mtg_d",
          topic: "주간 점검",
          turn_index: 2,
          max_turns: 4,
          turns_left: 2
        }
      ];
      env.doc.getElementById("dash-refresh").click();
      await wait(120);

      const feed = env.doc.getElementById("dash-feed");
      assert.strictEqual(feed.querySelectorAll(".msg--mine").length, 1, "2턴 중계문은 내 말풍선을 그리지 않습니다");
      assert.strictEqual(feed.querySelector(".msg--mine .msg-sender").textContent, "대시보드 발신");
      assert.strictEqual(feed.querySelectorAll(".relay-badge").length, 1);
      assert.strictEqual(feed.querySelector(".relay-row .msg-sender").textContent, "시스템");
      /* replied_by=bridge/api_key 답장 2건은 source 와 무관하게 공용 릴레이 */
      const shared = feed.querySelectorAll(".msg--theirs.msg--bridge");
      assert.strictEqual(shared.length, 2, "공용 키 답장 2건은 공용 릴레이");
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--pickle").length, 0, "source=pickle 을 피클AI 로 단정하지 않습니다");
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--muse").length, 0, "source=dashboard 를 메타 뮤즈로 단정하지 않습니다");
      Array.prototype.forEach.call(shared, function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.ok(row.querySelector(".bubble").classList.contains("bubble--bridge"));
      });
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------------------ Codex (통로 id는 chatgpt) */

  await test("공용 렌더러: Codex 통로(chatgpt · dashboard-chatgpt)는 🤖 Codex 로 그린다", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      assert.strictEqual(chat.partnerForSource("chatgpt").name, "Codex");
      assert.strictEqual(chat.partnerForSource("chatgpt").avatar, "🤖");
      assert.strictEqual(chat.partnerForSource("chatgpt").key, "chatgpt");
      assert.strictEqual(chat.partnerForSource("dashboard-chatgpt").name, "Codex");
      assert.strictEqual(chat.partnerForSource(" ChatGPT ").name, "Codex");
      /* 기존 2인 구분은 그대로 */
      assert.strictEqual(chat.partnerForSource("pickle").name, "피클AI");
      assert.strictEqual(chat.partnerForSource("dashboard-pickle").name, "메타 뮤즈");
      assert.strictEqual(chat.partnerForSource("agent-room").name, "메타 뮤즈");
      assert.strictEqual(chat.isChatgptSource("chatgpt"), true);
      assert.strictEqual(chat.isChatgptSource("dashboard-chatgpt"), true);
      assert.strictEqual(chat.isChatgptSource("chatgpt-ish"), false);
      assert.strictEqual(chat.isAgentPost({ source: "chatgpt", reply: "리뷰 결과" }), true);
      assert.strictEqual(chat.isAgentPost({ source: "agent-chat", reply: "답변" }), false);
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: source=chatgpt 글은 왼쪽 에메랄드 Codex 말풍선", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_chatgpt_post",
          message: "코드 리뷰 결과",
          reply: "중복 로직 두 곳을 찾았습니다.",
          source: "chatgpt",
          sender: "chatgpt",
          authenticated_source: "chatgpt",
          auth_kind: "codex_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(8),
          replied_at: isoAgo(8)
        },
        {
          id: "msg_muse_post",
          message: "일일 브리핑",
          reply: "일정 2건을 정리했습니다.",
          source: "muse",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(6),
          replied_at: isoAgo(6)
        },
        {
          id: "msg_chatgpt_pending",
          message: "이번 주 릴리스 노트 써줘",
          reply: null,
          source: "chatgpt",
          sender: "chatgpt",
          authenticated_source: "chatgpt",
          auth_kind: "codex_key",
          target: "chatgpt",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(2),
          replied_at: null
        },
        {
          id: "msg_dash_chatgpt",
          message: "대시보드에서 보낸 질문",
          reply: "대시보드 질문의 답입니다.",
          source: "dashboard-chatgpt",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "chatgpt",
          replied_by: "chatgpt",
          reply_auth_kind: "codex_key",
          status: "done",
          acked: true,
          created_at: isoAgo(4),
          replied_at: isoAgo(4)
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      const rows = list.querySelectorAll(".msg--theirs.msg--chatgpt:not(.msg--typing)");
      assert.strictEqual(rows.length, 3, "Codex 말풍선은 보고 + 답장 + 대기 중 질문");
      assert.strictEqual(rows[0].querySelector(".msg-name").textContent, "Codex");
      assert.strictEqual(rows[0].querySelector(".msg-avatar").textContent, "🤖");
      assert.ok(
        rows[0].querySelector(".bubble").classList.contains("bubble--chatgpt"),
        "Codex 말풍선 클래스가 붙어야 합니다"
      );
      assert.strictEqual(rows[0].querySelector(".msg-note").textContent, "코드 리뷰 결과");
      Array.prototype.forEach.call(rows, function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "Codex");
        assert.ok(row.querySelector(".bubble").classList.contains("bubble--chatgpt"));
        assert.ok(!row.querySelector(".bubble").classList.contains("bubble--mine"));
      });

      /* Codex 글이 뮤즈·피클 말풍선으로 섞이면 안 됩니다. 공용 키(source=muse) 글은 공용 릴레이입니다. */
      const sharedRows = list.querySelectorAll(".msg--theirs.msg--bridge:not(.msg--typing)");
      assert.strictEqual(sharedRows.length, 1, "공용 키(source=muse) 글 1건은 공용 릴레이");
      assert.strictEqual(sharedRows[0].querySelector(".msg-name").textContent, "공용 릴레이");
      assert.ok(sharedRows[0].querySelector(".bubble").classList.contains("bubble--bridge"));
      const museRows = list.querySelectorAll(".msg--theirs.msg--muse:not(.msg--typing)");
      assert.strictEqual(museRows.length, 0, "source=muse 를 메타 뮤즈 발신자로 단정하지 않습니다");
      const pickleRows = list.querySelectorAll(".msg--theirs.msg--pickle:not(.msg--typing)");
      assert.strictEqual(pickleRows.length, 0, "Codex 답장이 피클AI 로 보이면 안 됩니다");

      /* 대시보드에서 보낸 질문은 대시보드 발신 노란 말풍선 하나, 답장만 ChatGPT */
      assert.strictEqual(list.querySelectorAll(".msg--mine").length, 1);
      assert.strictEqual(list.querySelector(".msg--mine .msg-sender").textContent, "대시보드 발신");

      const typing = list.querySelector(".msg--typing");
      assert.ok(typing, "답변 대기 표시가 없습니다");
      assert.ok(typing.classList.contains("msg--chatgpt"), "Codex 에게 기다리는 중이면 Codex 로 표시");
      assert.strictEqual(typing.querySelector(".msg-name").textContent, "Codex");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 4인 회의의 Codex 턴도 자기 이름·회의 배지로 그린다", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_mtg_chatgpt",
          message: "[자동 회의 3/6] 주제: 주간 점검",
          reply: "3턴: ChatGPT 의견입니다.",
          source: "chatgpt",
          sender: "relay",
          authenticated_source: "relay",
          auth_kind: "relay",
          target: "chatgpt",
          replied_by: "chatgpt",
          reply_auth_kind: "codex_key",
          status: "done",
          acked: true,
          created_at: isoAgo(4),
          replied_at: isoAgo(4),
          meeting_id: "mtg_x",
          topic: "주간 점검",
          turn_index: 3,
          max_turns: 6,
          turns_left: 3
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--chatgpt").length, 1);
      assert.strictEqual(
        list.querySelector(".msg--theirs.msg--chatgpt .msg-name").textContent,
        "Codex"
      );
      assert.strictEqual(list.querySelector(".meeting-chip").textContent, "회의 3/6");
      assert.ok(
        list.querySelector(".relay-badge").textContent.indexOf("Codex") !== -1,
        "중계 배지가 Codex 앞으로 표시되어야 합니다"
      );
      assert.strictEqual(list.querySelectorAll(".relay-badge").length, 1);
      /* 2턴 이후 회의는 내 노란 말풍선 대신 중계 배지로 접습니다 */
      assert.strictEqual(list.querySelectorAll(".msg--mine").length, 0);
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 지시 대상 Codex → source=dashboard-chatgpt, 답장은 🤖 Codex 말풍선", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const select = env.doc.getElementById("target-select");
      select.value = "chatgpt";
      fire(win, select, "change");
      assert.ok(
        env.doc.getElementById("dash-hint").textContent.indexOf("Codex") !== -1,
        "대상 안내 문구가 Codex 로 바뀌어야 합니다"
      );
      assert.ok(
        env.doc.getElementById("dash-input").placeholder.indexOf("Codex") !== -1,
        "입력칸 안내도 Codex 로 바뀌어야 합니다"
      );
      type(win, env.doc.getElementById("dash-input"), "이 문장 다듬어줘");
      submit(win, env.doc.getElementById("dash-composer"));
      await wait(60);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].body.source, "dashboard-chatgpt");
      assert.strictEqual(calls[0].body.meeting_turns, undefined, "1회 질문에는 회의 필드를 붙이지 않습니다");

      env.server.replies = [
        {
          id: calls[0].body && "msg_sent_" + env.server.sendCount,
          message: "이 문장 다듬어줘",
          reply: "다듬은 문장입니다.",
          source: "dashboard-chatgpt",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "chatgpt",
          replied_by: "chatgpt",
          reply_auth_kind: "codex_key",
          status: "done",
          created_at: isoAgo(1),
          replied_at: isoAgo(0)
        }
      ];
      env.doc.getElementById("dash-refresh").click();
      await wait(150);

      const feed = env.doc.getElementById("dash-feed");
      const theirs = feed.querySelectorAll(".msg--theirs.msg--chatgpt");
      assert.strictEqual(theirs.length, 1, "Codex 답장은 에메랄드 말풍선 하나");
      assert.strictEqual(theirs[0].querySelector(".msg-name").textContent, "Codex");
      assert.ok(theirs[0].querySelector(".bubble").classList.contains("bubble--chatgpt"));
      assert.strictEqual(feed.querySelectorAll(".msg--mine").length, 1, "내 질문은 노란 말풍선");
      const chip = feed.querySelector(".msg--mine .chip");
      assert.ok(chip, "내 질문에 대상 칩이 붙어야 합니다");
      assert.strictEqual(chip.textContent, "🤖 Codex에게");
      assert.ok(chip.classList.contains("chip--chatgpt"));
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 지시 대상 활성 5개 AI가 각각 정확한 source·target 으로 전송되고 수신 칩이 표시된다", async function () {
    const cases = [
      { value: "muse", label: "메타 뮤즈", source: "dashboard", target: "dashboard", chip: "✨ 메타 뮤즈에게" },
      { value: "pickle", label: "피클AI", source: "dashboard-pickle", target: "pickle", chip: "🥒 피클AI에게" },
      { value: "sryan", label: "서브 피클", source: "dashboard-sryan", target: "sryan", chip: "🌿 피클(Sryan)에게" },
      { value: "chatgpt", label: "Codex", source: "dashboard-chatgpt", target: "chatgpt", chip: "🤖 Codex에게" },
      { value: "dot", label: "닷", source: "dashboard-dot", target: "dot", chip: "🔵 닷에게" }
    ];
    for (const item of cases) {
      const env = await createEnv();
      try {
        const win = env.win;
        const select = env.doc.getElementById("target-select");
        const option = select.querySelector('option[value="' + item.value + '"]');
        assert.ok(option, item.label + " 선택지가 있어야 합니다");
        assert.strictEqual(option.disabled, false, item.label + " 선택지는 활성이어야 합니다");
        assert.ok(option.textContent.indexOf(item.label) !== -1, item.label + " 이름이 선택지에 없습니다");

        select.value = item.value;
        fire(win, select, "change");
        assert.ok(
          env.doc.getElementById("dash-hint").textContent.indexOf(item.label) !== -1,
          item.label + " 대상 안내 문구가 바뀌어야 합니다"
        );
        assert.ok(
          env.doc.getElementById("dash-input").placeholder.indexOf(item.label) !== -1,
          item.label + " 입력칸 안내가 바뀌어야 합니다"
        );

        type(win, env.doc.getElementById("dash-input"), item.label + "에게 보내는 지시");
        submit(win, env.doc.getElementById("dash-composer"));
        await wait(40);

        const calls = sendCalls(env.calls);
        assert.strictEqual(calls.length, 1, item.label + " 전송은 한 번이어야 합니다");
        assert.strictEqual(calls[0].body.source, item.source, item.label + " source");
        assert.strictEqual(calls[0].body.message, item.label + "에게 보내는 지시");
        assert.strictEqual(calls[0].headers.Authorization, "Bearer session-test-token", "세션 토큰 인증이어야 합니다");
        const chip = env.doc.querySelector("#dash-feed .msg--mine .chip");
        assert.ok(chip, item.label + " 수신 칩이 붙어야 합니다");
        assert.strictEqual(chip.textContent, item.chip, item.label + " 수신 칩 문구");
        assert.strictEqual(env.doc.getElementById("stat-pending").textContent, "1");
      } finally {
        env.win.close();
      }
    }
  });

  await test("대시보드: 안티그래비티·Gemini 는 disabled '미연결 · 수동 지원' 선택지이고 제출해도 POST 하지 않는다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const select = env.doc.getElementById("target-select");
      const blocked = [
        { value: "antigravity", label: "안티그래비티" },
        { value: "gemini", label: "Gemini" }
      ];
      for (const item of blocked) {
        const option = select.querySelector('option[value="' + item.value + '"]');
        assert.ok(option, item.label + " 선택지가 노출되어야 합니다");
        assert.strictEqual(option.disabled, true, item.label + " 선택지는 disabled 여야 합니다");
        assert.ok(option.textContent.indexOf(item.label) !== -1, item.label + " 이름이 선택지에 없습니다");
        assert.ok(
          option.textContent.indexOf("미연결 · 수동 지원") !== -1,
          item.label + " 선택지에 '미연결 · 수동 지원' 안내가 없습니다"
        );

        /* 사용자는 disabled 선택지를 클릭할 수 없지만, 스크립트로 값이 바뀐 경우에도 릴레이로 보내면 안 됩니다. */
        select.value = item.value;
        fire(win, select, "change");
        assert.ok(
          env.doc.getElementById("dash-hint").textContent.indexOf("미연결 · 수동 지원") !== -1,
          item.label + " 안내 문구에 미연결 · 수동 지원이 보여야 합니다"
        );
        type(win, env.doc.getElementById("dash-input"), item.label + "에게 보내는 지시");
        submit(win, env.doc.getElementById("dash-composer"));
        await wait(40);

        assert.strictEqual(sendCalls(env.calls).length, 0, item.label + " 은 /api/muse-chat/send 를 호출하면 안 됩니다");
        assert.strictEqual(env.server.sendCount, 0, item.label + " 전송으로 집계되면 안 됩니다");
        assert.ok(
          env.doc.getElementById("toasts").textContent.indexOf("미연결 · 수동 지원") !== -1,
          item.label + " 미연결 안내 토스트가 보여야 합니다"
        );
        assert.strictEqual(
          env.doc.getElementById("dash-input").value,
          item.label + "에게 보내는 지시",
          item.label + " 전송이 막히면 입력한 글을 지우지 않습니다"
        );
        assert.strictEqual(env.doc.getElementById("stat-pending").textContent, "0", "대기 항목을 만들지 않아야 합니다");
        assert.strictEqual(env.doc.querySelectorAll("#dash-feed .msg").length, 0, "가짜 말풍선을 만들지 않아야 합니다");
      }

      /* 활성 대상으로 되돌리면 그때부터 정상 전송됩니다. */
      select.value = "dot";
      fire(win, select, "change");
      submit(win, env.doc.getElementById("dash-composer"));
      await wait(40);
      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 1, "활성 대상을 고르면 한 번 전송됩니다");
      assert.strictEqual(calls[0].body.source, "dashboard-dot");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 🤖 Codex 참여 토글을 켜면 3인 회의 로스터를 보낸다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("tab-agent").click();
      await wait(60);
      env.doc.getElementById("agent-mode-meeting").click();
      await wait(30);

      const toggle = env.doc.getElementById("agent-chatgpt-toggle");
      assert.ok(toggle, "Codex 참여 토글이 없습니다");
      assert.strictEqual(toggle.getAttribute("aria-pressed"), "false", "기본은 기존 2인 회의");
      assert.strictEqual(env.win.PM.agentChat.getComposer().withChatgpt, false);
      assert.ok(env.doc.getElementById("agent-hint").textContent.indexOf("Codex") === -1);

      toggle.click();
      await wait(30);
      assert.strictEqual(toggle.getAttribute("aria-pressed"), "true");
      assert.strictEqual(env.win.sessionStorage.getItem("pm.agent.chatgpt.v1"), "1");
      assert.ok(
        env.doc.getElementById("agent-hint").textContent.indexOf("Codex") !== -1,
        "3인 회의 안내가 보여야 합니다"
      );

      type(win, env.doc.getElementById("agent-input"), "3인 회의 주제");
      submit(win, env.doc.getElementById("agent-composer"));
      await wait(80);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0].body.source, "agent-room");
      assert.strictEqual(calls[0].body.meeting_turns, 4);
      assert.deepStrictEqual(calls[0].body.meeting_participants, [
        "agent-room",
        "pickle",
        "chatgpt"
      ]);

      /* 토글을 끄면 다시 2인 회의(meeting_participants 없음) */
      toggle.click();
      await wait(30);
      type(win, env.doc.getElementById("agent-input"), "2인 회의 주제");
      submit(win, env.doc.getElementById("agent-composer"));
      await wait(80);
      const again = sendCalls(env.calls);
      assert.strictEqual(again.length, 2);
      assert.strictEqual(again[1].body.meeting_participants, undefined);
      assert.strictEqual(again[1].body.meeting_turns, 4);
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------- 🤖 Codex로 보내기 */

  await test("에이전트 채팅방: 🤖 Codex로 보내기 토글은 기본 꺼짐이고 일반 채팅 모드를 그대로 둔다", async function () {
    const env = await createEnv();
    try {
      env.doc.getElementById("tab-agent").click();
      await wait(60);

      const toggle = env.doc.getElementById("agent-chatgpt-mode");
      const bar = env.doc.getElementById("agent-chatgpt-bar");
      const composer = env.doc.getElementById("agent-composer");
      const send = env.doc.getElementById("agent-send");
      assert.ok(toggle, "🤖 Codex로 보내기 단추가 없습니다");
      assert.strictEqual(toggle.getAttribute("aria-pressed"), "false", "기본은 꺼짐이어야 합니다");
      assert.strictEqual(bar.hidden, true, "꺼져 있으면 대상 선택 줄을 숨깁니다");
      assert.strictEqual(composer.classList.contains("is-chatgpt"), false);
      assert.strictEqual(send.textContent, "전송", "보내기 단추는 기존 그대로");
      assert.strictEqual(env.win.PM.agentChat.getComposer().chatgptMode, false);
      /* 기본값은 저장하지 않아, 다시 열면 항상 일반 채팅으로 시작합니다. */
      assert.strictEqual(env.win.sessionStorage.getItem("pm.agent.chatgptMode"), null);

      /* 켜면 입력창은 그대로 두고 보내기 단추만 Codex 모드로 바뀝니다. */
      toggle.click();
      await wait(30);
      assert.strictEqual(toggle.getAttribute("aria-pressed"), "true");
      assert.strictEqual(bar.hidden, false, "켜면 대상 선택 줄이 보여야 합니다");
      assert.strictEqual(composer.classList.contains("is-chatgpt"), true);
      assert.strictEqual(send.textContent, "🤖 Codex로 등록");
      assert.strictEqual(env.win.PM.agentChat.getComposer().chatgptMode, true);
      assert.ok(env.doc.getElementById("agent-input").placeholder.indexOf("Codex") !== -1);
      assert.ok(env.doc.getElementById("agent-hint").textContent.indexOf("Codex") !== -1);
      assert.strictEqual(env.doc.getElementById("agent-mode-single").disabled, true, "Codex 모드에서는 회의 모드를 내립니다");
      assert.strictEqual(env.doc.getElementById("agent-mode-meeting").disabled, true);

      /* 다시 끄면 아무 흔적 없이 원래 채팅으로 돌아옵니다. */
      toggle.click();
      await wait(30);
      assert.strictEqual(toggle.getAttribute("aria-pressed"), "false");
      assert.strictEqual(bar.hidden, true);
      assert.strictEqual(send.textContent, "전송");
      type(env.win, env.doc.getElementById("agent-input"), "평소처럼 질문할게");
      submit(env.win, env.doc.getElementById("agent-composer"));
      await wait(60);
      const sends = sendCalls(env.calls);
      assert.strictEqual(sends.length, 1);
      assert.strictEqual(sends[0].body.source, "agent-chat", "끄면 기존 1회 질문 그대로");
      assert.strictEqual(callsTo(env.calls, "/api/agent-chat/post").length, 0);
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 🤖 Codex 모드로 보내면 source=chatgpt 로 게시하고 입력창을 비우고 피드를 새로고침한다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("tab-agent").click();
      await wait(60);
      env.doc.getElementById("agent-chatgpt-mode").click();
      await wait(30);

      const text = "릴리스 노트 초안: 이번 주 변경 3건을 정리했습니다.";
      type(win, env.doc.getElementById("agent-input"), text);
      submit(win, env.doc.getElementById("agent-composer"));
      await wait(80);

      assert.strictEqual(sendCalls(env.calls).length, 0, "Codex 모드는 /api/muse-chat/send 로 보내면 안 됩니다");
      const posts = callsTo(env.calls, "/api/agent-chat/post");
      assert.strictEqual(posts.length, 1, "Codex 글은 /api/agent-chat/post 로 게시합니다");
      assert.strictEqual(posts[0].method, "POST");
      assert.strictEqual(posts[0].headers.Authorization, "Bearer session-test-token");
      assert.strictEqual(posts[0].body.source, "chatgpt");
      assert.strictEqual(posts[0].body.message, text);
      assert.strictEqual(posts[0].body.reply, text, "이미 끝난 발언이라 reply 에도 본문을 담습니다");
      assert.strictEqual(callsTo(env.calls, "/api/muse-chat/reply").length, 0, "새 글은 reply 로 새면 안 됩니다");

      assert.strictEqual(env.doc.getElementById("agent-input").value, "", "전송 후 입력창이 비워져야 합니다");
      const list = env.doc.getElementById("agent-list");
      /* 🤖 Codex로 등록 모드는 로그인 세션으로 게시합니다 — 서버 기록은 sender=dashboard, auth_kind=session 이므로
         발신자 표기는 "대시보드 발신"(노란 말풍선)입니다. Codex 발신은 codex_key 로 들어온 글에만 붙습니다. */
      const mineRow = list.querySelector(".msg--mine.msg--dashboard");
      assert.ok(mineRow, "세션으로 게시한 글은 대시보드 발신 노란 말풍선으로 보여야 합니다");
      assert.strictEqual(mineRow.querySelector(".msg-sender").textContent, "대시보드 발신");
      const bubble = mineRow.querySelector(".bubble--mine");
      assert.ok(bubble);
      assert.ok(bubble.textContent.indexOf("릴리스 노트 초안") !== -1);
      assert.strictEqual(
        list.querySelectorAll(".msg--theirs.msg--chatgpt").length,
        0,
        "로그인 세션 게시 글을 Codex 발신자로 표시하면 안 됩니다"
      );
      assert.ok(
        callsTo(env.calls, "/api/agent-chat/feed").length >= 1,
        "게시 직후 피드 새로고침이 있어야 합니다"
      );

      /* 전송 뒤에도 모드가 유지되어 이어서 올릴 수 있고, 단추 한 번으로 끌 수 있습니다. */
      assert.strictEqual(env.doc.getElementById("agent-chatgpt-mode").getAttribute("aria-pressed"), "true");
      env.doc.getElementById("agent-chatgpt-mode").click();
      await wait(20);
      assert.strictEqual(env.doc.getElementById("agent-chatgpt-mode").getAttribute("aria-pressed"), "false");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 🤖 Codex 모드에서 대기 중 질문을 고르면 /api/muse-chat/reply 로 답한다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.server.feed = [
        {
          id: "msg_pending_chatgpt",
          message: "이번 주 릴리스 노트 써줘",
          reply: null,
          source: "chatgpt",
          status: "pending",
          acked: false,
          created_at: isoAgo(3),
          replied_at: null
        },
        {
          id: "msg_pending_dash",
          message: "[자동 회의 2/4] 주제: 주간 점검",
          reply: null,
          source: "dashboard-chatgpt",
          status: "pending",
          acked: false,
          created_at: isoAgo(2),
          replied_at: null,
          meeting_id: "mtg_pick",
          topic: "주간 점검",
          turn_index: 2,
          max_turns: 4,
          turns_left: 2
        },
        {
          id: "msg_pending_muse",
          message: "뮤즈에게 온 질문",
          reply: null,
          source: "agent-chat",
          status: "pending",
          acked: false,
          created_at: isoAgo(1),
          replied_at: null
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);
      env.doc.getElementById("agent-chatgpt-mode").click();
      await wait(30);

      const select = env.doc.getElementById("agent-chatgpt-target");
      const labels = Array.prototype.map.call(select.options, function (option) {
        return { value: option.value, text: option.textContent };
      });
      assert.strictEqual(labels.length, 3, "새 글 + 대기 중인 Codex 질문 2건");
      assert.strictEqual(labels[0].value, "", "기본은 새 글로 올리기");
      assert.strictEqual(select.value, "", "처음에는 새 글로 올리기가 선택되어야 합니다");
      assert.ok(labels[1].text.indexOf("릴리스 노트") !== -1, "대기 중 질문 제목이 보여야 합니다");
      assert.ok(labels[2].text.indexOf("주간 점검") !== -1, "머리말을 떼고 주제를 보여 줍니다");
      assert.strictEqual(
        labels.filter(function (label) {
          return label.value === "msg_pending_muse";
        }).length,
        0,
        "내가 보낸 질문(agent-chat)은 Codex 가 답할 대상이 아닙니다"
      );

      select.value = "msg_pending_chatgpt";
      fire(win, select, "change");
      type(win, env.doc.getElementById("agent-input"), "2턴 의견: 문서부터 정리하는 게 좋겠습니다.");
      submit(win, env.doc.getElementById("agent-composer"));
      await wait(80);

      const replies = callsTo(env.calls, "/api/muse-chat/reply");
      assert.strictEqual(replies.length, 1, "대기 항목 답장은 /api/muse-chat/reply");
      assert.strictEqual(replies[0].body.id, "msg_pending_chatgpt");
      assert.strictEqual(replies[0].body.reply, "2턴 의견: 문서부터 정리하는 게 좋겠습니다.");
      assert.strictEqual(callsTo(env.calls, "/api/agent-chat/post").length, 0, "새 게시글로 새면 안 됩니다");
      assert.strictEqual(sendCalls(env.calls).length, 0);
      assert.strictEqual(env.doc.getElementById("agent-input").value, "");
      assert.strictEqual(select.value, "", "답한 뒤에는 새 글로 되돌아갑니다");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 🤖 Codex 게시가 실패하면 입력한 글을 되돌려 준다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("tab-agent").click();
      await wait(60);
      env.doc.getElementById("agent-chatgpt-mode").click();
      await wait(30);

      env.server.failNext = {
        pathname: "/api/agent-chat/post",
        status: 500,
        payload: { ok: false, error: "internal", detail: "릴레이 오류" }
      };
      type(win, env.doc.getElementById("agent-input"), "실패해도 남아야 할 글");
      submit(win, env.doc.getElementById("agent-composer"));
      await wait(80);

      assert.strictEqual(env.doc.getElementById("agent-input").value, "실패해도 남아야 할 글");
      assert.strictEqual(env.doc.getElementById("agent-send").disabled, false, "실패 뒤에도 다시 보낼 수 있어야 합니다");
      assert.strictEqual(
        env.doc.getElementById("agent-list").querySelectorAll(".msg--chatgpt").length,
        0,
        "실패한 글은 말풍선으로 남기지 않습니다"
      );
      assert.ok(env.doc.getElementById("toasts").textContent.indexOf("Codex") !== -1);
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------------------ WebMCP */
  console.log("\n[UI] WebMCP 사이트 도구 (read_feed · post_reply)");

  const FEED_ITEMS = [
    {
      id: "msg_old",
      message: "[자동 회의 1/4] 주제: 주간 점검",
      reply: "1턴: 뮤즈 의견입니다.",
      source: "agent-room",
      status: "done",
      acked: true,
      created_at: isoAgo(6),
      replied_at: isoAgo(6),
      meeting_id: "mtg_test0001",
      topic: "주간 점검",
      turn_index: 1,
      max_turns: 4,
      turns_left: 3
    },
    {
      id: "msg_pending_chatgpt",
      message: "[자동 회의 2/4] 주제: 주간 점검",
      reply: null,
      source: "dashboard-chatgpt",
      status: "pending",
      acked: false,
      created_at: isoAgo(3),
      replied_at: null,
      meeting_id: "mtg_test0001",
      topic: "주간 점검",
      turn_index: 2,
      max_turns: 4,
      turns_left: 2
    },
    {
      id: "msg_other",
      message: "다른 대화입니다",
      reply: "다른 답변",
      source: "pickle",
      status: "done",
      acked: true,
      created_at: isoAgo(1),
      replied_at: isoAgo(1)
    }
  ];

  await test("WebMCP: 일반 브라우저에서는 아무 도구도 등록하지 않고 조용히 건너뛴다", async function () {
    const env = await createEnv();
    try {
      assert.ok(env.win.PM.webmcp, "PM.webmcp 이 있어야 합니다");
      assert.strictEqual(env.win.PM.webmcp.isRegistered(), false);
      assert.strictEqual(env.win.PM.webmcp.registeredTools().length, 0);
      assert.strictEqual(env.win.PM.webmcp.registeredVia(), null);
      /* 도구 정의 자체는 언제든 만들 수 있어야 합니다. */
      assert.strictEqual(env.win.PM.webmcp.buildTools().length, 2);
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: read_feed(읽기 전용)와 post_reply(게시)를 규격대로 등록한다", async function () {
    const mock = mockModelContext();
    const env = await createEnv({ modelContext: mock });
    try {
      assert.strictEqual(mock.registered.length, 2, "도구 두 개가 등록되어야 합니다");
      assert.strictEqual(
        env.win.PM.webmcp.registeredTools().join(","),
        "read_feed,post_reply",
        "등록된 도구 이름"
      );
      assert.strictEqual(env.win.PM.webmcp.registeredVia(), "modelContext");

      const read = toolByName(mock, "read_feed");
      assert.ok(read, "read_feed 가 등록되지 않았습니다");
      assert.ok(read.description.indexOf("피드") !== -1, "설명이 비어 있습니다");
      assert.strictEqual(read.inputSchema.type, "object");
      assert.strictEqual(read.inputSchema.properties.limit.maximum, 50);
      assert.strictEqual(read.inputSchema.properties.limit.default, 20);
      assert.ok(read.inputSchema.properties.meeting_id, "meeting_id 입력이 있어야 합니다");
      assert.strictEqual(read.annotations.readOnlyHint, true, "read_feed 는 읽기 전용이어야 합니다");
      assert.strictEqual(typeof read.execute, "function");

      const post = toolByName(mock, "post_reply");
      assert.ok(post, "post_reply 가 등록되지 않았습니다");
      assert.strictEqual(post.annotations.readOnlyHint, false, "post_reply 는 쓰기 도구입니다");
      assert.strictEqual(post.annotations.consequentialHint, true, "게시는 확인이 필요한 동작으로 표시");
      assert.ok(post.inputSchema.properties.message);
      assert.ok(post.inputSchema.properties.reply_to_id);
      assert.ok(post.inputSchema.properties.meeting_id);
      assert.ok(post.inputSchema.properties.turn_index);
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: read_feed 는 로그인 세션으로 피드를 읽고 토큰·이메일을 노출하지 않는다", async function () {
    const mock = mockModelContext();
    const env = await createEnv({ modelContext: mock });
    try {
      env.server.feed = FEED_ITEMS;
      const result = await toolByName(mock, "read_feed").execute({});
      const payload = payloadOf(result);

      assert.strictEqual(payload.ok, true);
      assert.strictEqual(payload.tool, "read_feed");
      assert.strictEqual(payload.count, 3);
      assert.strictEqual(payload.limit, 20, "기본 limit 은 20");
      assert.strictEqual(payload.items[0].id, "msg_old");
      assert.strictEqual(payload.items[0].source, "agent-room");
      assert.strictEqual(payload.items[0].meeting_id, "mtg_test0001");
      assert.strictEqual(payload.items[0].turn_index, 1);
      assert.strictEqual(payload.items[0].max_turns, 4);
      assert.strictEqual(payload.items[0].message.indexOf("[자동 회의 1/4]"), 0);
      assert.strictEqual(payload.items[1].status, "pending");
      assert.strictEqual(payload.items[1].reply, null);

      const feeds = callsTo(env.calls, "/api/agent-chat/feed");
      assert.strictEqual(feeds.length, 1);
      assert.ok(feeds[0].search.indexOf("limit=20") !== -1, "기본 limit 20으로 요청: " + feeds[0].search);
      assert.ok(feeds[0].headers.Authorization.indexOf("Bearer session-test-token") !== -1);
      assert.ok(feeds[0].headers.Authorization.indexOf("Bearer session-test-token") === 0);

      const text = result.content[0].text;
      assert.ok(text.indexOf("session-test-token") === -1, "세션 토큰이 도구 결과에 노출되면 안 됩니다");
      assert.ok(text.indexOf("demo@example.com") === -1, "이메일이 도구 결과에 노출되면 안 됩니다");
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: read_feed 의 limit 은 최대 50으로 잘리고 meeting_id 로 회의만 골라 읽는다", async function () {
    const mock = mockModelContext();
    const env = await createEnv({ modelContext: mock });
    try {
      env.server.feed = FEED_ITEMS;
      const tool = toolByName(mock, "read_feed");

      const wide = payloadOf(await tool.execute({ limit: 999 }));
      assert.strictEqual(wide.limit, 50, "최대 50");
      const wideCall = callsTo(env.calls, "/api/agent-chat/feed").pop();
      assert.ok(wideCall.search.indexOf("limit=50") !== -1, "limit 50으로 요청해야 합니다: " + wideCall.search);

      const meeting = payloadOf(await tool.execute({ meeting_id: "mtg_test0001" }));
      assert.strictEqual(meeting.ok, true);
      assert.strictEqual(meeting.count, 2, "그 회의 두 턴만");
      assert.strictEqual(meeting.meeting_id, "mtg_test0001");
      meeting.items.forEach(function (item) {
        assert.strictEqual(item.meeting_id, "mtg_test0001");
      });

      const meetingCall = callsTo(env.calls, "/api/agent-chat/feed").pop();
      assert.ok(meetingCall.search.indexOf("limit=200") !== -1, "meeting_id 필터는 넓게 받아 옵니다");

      const missing = payloadOf(await tool.execute({ meeting_id: "mtg_none" }));
      assert.strictEqual(missing.ok, false);
      assert.strictEqual(missing.error, "meeting_not_found");
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: 로그인하지 않았으면 read_feed·post_reply 모두 안내만 돌려준다", async function () {
    const mock = mockModelContext();
    const env = await createEnv({ session: false, modelContext: mock });
    try {
      const read = payloadOf(await toolByName(mock, "read_feed").execute({}));
      assert.strictEqual(read.ok, false);
      assert.strictEqual(read.error, "not_signed_in");
      assert.ok(read.message.indexOf("로그인") !== -1);

      const post = payloadOf(await toolByName(mock, "post_reply").execute({ message: "안녕" }));
      assert.strictEqual(post.ok, false);
      assert.strictEqual(post.error, "not_signed_in");

      assert.strictEqual(callsTo(env.calls, "/api/agent-chat/feed").length, 0);
      assert.strictEqual(callsTo(env.calls, "/api/agent-chat/post").length, 0);
      assert.strictEqual(callsTo(env.calls, "/api/muse-chat/reply").length, 0);
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: post_reply 는 로그인 세션으로 source=chatgpt 보고를 피드에 남긴다", async function () {
    const mock = mockModelContext();
    const env = await createEnv({ modelContext: mock });
    try {
      env.server.feed = FEED_ITEMS;
      const result = await toolByName(mock, "post_reply").execute({
        message: "주간 점검 의견: 릴리스 노트부터 정리하는 게 좋겠습니다."
      });
      const payload = payloadOf(result);
      assert.strictEqual(payload.ok, true);
      assert.strictEqual(payload.mode, "post");
      assert.strictEqual(payload.source, "chatgpt");

      const posts = callsTo(env.calls, "/api/agent-chat/post");
      assert.strictEqual(posts.length, 1);
      assert.strictEqual(posts[0].method, "POST");
      assert.strictEqual(posts[0].headers.Authorization, "Bearer session-test-token");
      assert.strictEqual(posts[0].body.source, "chatgpt");
      assert.strictEqual(
        posts[0].body.message,
        "주간 점검 의견: 릴리스 노트부터 정리하는 게 좋겠습니다."
      );
      assert.strictEqual(posts[0].body.meeting_id, undefined, "회의 정보가 없으면 붙이지 않습니다");
      assert.strictEqual(callsTo(env.calls, "/api/muse-chat/reply").length, 0);

      /* 게시 직후 화면(대화 피드) 새로고침이 걸려야 합니다. */
      await wait(60);
      assert.ok(
        callsTo(env.calls, "/api/agent-chat/feed").length >= 1,
        "게시 뒤 피드 새로고침이 있어야 합니다"
      );
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: post_reply 의 reply_to_id 는 /api/muse-chat/reply 로 대기 항목에 답한다", async function () {
    const mock = mockModelContext();
    const env = await createEnv({ modelContext: mock });
    try {
      env.server.feed = FEED_ITEMS;
      const result = await toolByName(mock, "post_reply").execute({
        reply_to_id: "msg_pending_chatgpt",
        reply: "2턴 의견: 동의합니다. 문서부터 정리하죠."
      });
      const payload = payloadOf(result);
      assert.strictEqual(payload.ok, true);
      assert.strictEqual(payload.mode, "reply");
      assert.strictEqual(payload.reply_to_id, "msg_pending_chatgpt");

      const replies = callsTo(env.calls, "/api/muse-chat/reply");
      assert.strictEqual(replies.length, 1);
      assert.strictEqual(replies[0].method, "POST");
      assert.strictEqual(replies[0].headers.Authorization, "Bearer session-test-token");
      assert.strictEqual(replies[0].body.id, "msg_pending_chatgpt");
      assert.strictEqual(replies[0].body.reply, "2턴 의견: 동의합니다. 문서부터 정리하죠.");
      assert.strictEqual(callsTo(env.calls, "/api/agent-chat/post").length, 0, "새 게시글로 새면 안 됩니다");
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: post_reply 는 회의 턴(meeting_id·turn_index)을 함께 보낸다", async function () {
    const mock = mockModelContext();
    const env = await createEnv({ modelContext: mock });
    try {
      const payload = payloadOf(
        await toolByName(mock, "post_reply").execute({
          message: "3턴: ChatGPT 의견입니다.",
          meeting_id: "mtg_abc123",
          turn_index: 3,
          max_turns: 6
        })
      );
      assert.strictEqual(payload.ok, true);
      assert.strictEqual(payload.mode, "post");
      const posts = callsTo(env.calls, "/api/agent-chat/post");
      assert.strictEqual(posts.length, 1);
      assert.strictEqual(posts[0].body.source, "chatgpt");
      assert.strictEqual(posts[0].body.meeting_id, "mtg_abc123");
      assert.strictEqual(posts[0].body.turn_index, 3);
      assert.strictEqual(posts[0].body.max_turns, 6);
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: post_reply 는 빈 본문·잘못된 turn_index 를 요청 전에 막는다", async function () {
    const mock = mockModelContext();
    const env = await createEnv({ modelContext: mock });
    try {
      const tool = toolByName(mock, "post_reply");
      const empty = payloadOf(await tool.execute({ message: "   " }));
      assert.strictEqual(empty.ok, false);
      assert.strictEqual(empty.error, "message_required");

      const badTurn = payloadOf(
        await tool.execute({ message: "의견", meeting_id: "mtg_abc123", turn_index: 99 })
      );
      assert.strictEqual(badTurn.ok, false);
      assert.strictEqual(badTurn.error, "invalid_turn_index");

      assert.strictEqual(callsTo(env.calls, "/api/agent-chat/post").length, 0);
      assert.strictEqual(callsTo(env.calls, "/api/muse-chat/reply").length, 0);
    } finally {
      env.win.close();
    }
  });

  await test("WebMCP: 2026-12 스펙 초안의 window.toolManager 로도 같은 도구를 등록한다", async function () {
    const registered = [];
    const manager = {
      registerTool: function (tool) {
        registered.push(tool);
        return Promise.resolve();
      }
    };
    const env = await createEnv({ toolManager: manager });
    try {
      assert.strictEqual(registered.length, 2);
      assert.strictEqual(env.win.PM.webmcp.registeredVia(), "toolManager");
      const read = registered.filter(function (tool) {
        return tool.name === "read_feed";
      })[0];
      assert.ok(read.naturalLanguageProperties, "naturalLanguageProperties 로 감싸야 합니다");
      assert.strictEqual(read.naturalLanguageProperties.annotations.readOnlyHint, true);
      assert.strictEqual(read.naturalLanguageProperties.inputSchema.type, "object");
      assert.strictEqual(typeof read.execute, "function");

      env.server.feed = FEED_ITEMS;
      const payload = payloadOf(await read.execute({ limit: 1 }));
      assert.strictEqual(payload.ok, true);
      assert.strictEqual(payload.count, 1, "limit=1 이면 한 건");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------- 발신자별 말풍선 · 수신 대상 (pm PR #2 스키마) */

  await test("공용 렌더러: 서버 발신자 필드(sender·auth_kind·replied_by·target)를 말하는 사람으로 해석한다", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      /* pm PR #2(#3823e98): 세션=dashboard, 공용 키=bridge, codex_key=chatgpt, dot_key=dot, 회의 다음 턴=relay */
      assert.strictEqual(chat.actorFor("dashboard", "session"), "dashboard");
      assert.strictEqual(chat.actorFor(null, "session"), "dashboard");
      assert.strictEqual(chat.actorFor("chatgpt", "codex_key"), "chatgpt");
      assert.strictEqual(chat.actorFor(null, "codex_key"), "chatgpt", "sender 가 비어도 auth_kind=codex_key 로 Codex");
      assert.strictEqual(chat.actorFor("dot", "dot_key"), "dot");
      assert.strictEqual(chat.actorFor(null, "dot_key"), "dot");
      assert.strictEqual(chat.actorFor("bridge", "api_key"), "bridge");
      assert.strictEqual(chat.actorFor("relay", "relay"), "relay");
      assert.strictEqual(chat.actorFor("pickle", null), "unknown", "인증된 발신자가 아닌 값은 source 로 추정하지 않고 미확인");
      assert.strictEqual(chat.actorFor(null, null), null, "발신자 정보가 없으면 null(레거시)");

      assert.strictEqual(chat.senderIdFor({ sender: "dashboard", authKind: "session", source: "agent-chat" }), "dashboard");
      assert.strictEqual(chat.senderIdFor({ sender: "chatgpt", authKind: "codex_key", source: "agent-chat" }), "chatgpt");
      assert.strictEqual(chat.senderIdFor({ sender: "dot", authKind: "dot_key", source: "muse" }), "dot");
      /* 공용 키는 source 와 무관하게 공용 릴레이 — 피클AI·메타 뮤즈로 단정하지 않습니다. */
      assert.strictEqual(chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "pickle" }), "bridge");
      assert.strictEqual(chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "dashboard-pickle" }), "bridge");
      assert.strictEqual(chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "muse" }), "bridge");
      assert.strictEqual(chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "dashboard" }), "bridge");
      /* 회의 다음 턴은 source 와 무관하게 시스템 */
      assert.strictEqual(chat.senderIdFor({ sender: "relay", authKind: "relay", source: "pickle" }), "relay");
      assert.strictEqual(chat.senderIdFor({ sender: "relay", authKind: "relay", source: "chatgpt" }), "relay");
      assert.strictEqual(chat.senderIdFor({ source: "dashboard" }), "unknown", "발신자 필드가 없는 레거시는 미확인");

      assert.strictEqual(chat.replyIdFor({ reply: "x" }), null, "답변자 기록이 없으면 null");
      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "chatgpt", replyAuthKind: "codex_key" }), "chatgpt");
      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "dot", replyAuthKind: "dot_key" }), "dot");
      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "bridge", replyAuthKind: "api_key", source: "pickle" }), "bridge");
      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "relay", replyAuthKind: "relay", source: "muse" }), "relay");

      assert.strictEqual(chat.targetLabel("pickle"), "→ 피클");
      assert.strictEqual(chat.targetLabel("dashboard-pickle"), "→ 피클");
      assert.strictEqual(chat.targetLabel("muse"), "→ 뮤즈");
      assert.strictEqual(chat.targetLabel("dashboard"), "→ 뮤즈", "대시보드의 뮤즈 통로(source=dashboard)는 target 도 dashboard");
      assert.strictEqual(chat.targetLabel("chatgpt"), "→ Codex");
      assert.strictEqual(chat.targetLabel("dashboard-chatgpt"), "→ Codex");
      assert.strictEqual(chat.targetLabel("dot"), "→ 닷");
      assert.strictEqual(chat.targetLabel("agent-chat"), null, "에이전트 채팅방 공통 통로는 대상 배지를 붙이지 않습니다");
      assert.strictEqual(chat.targetLabel("agent-room"), null, "자동 회의 공통 통로에도 대상 배지를 붙이지 않습니다");
      assert.strictEqual(chat.PARTNERS.dot.name, "닷");
      assert.strictEqual(chat.PARTNERS.bridge.name, "공용 릴레이");
      assert.strictEqual(chat.PARTNERS.relay.name, "시스템");
      assert.strictEqual(chat.PARTNERS.dashboard.name, "대시보드 발신");
      assert.strictEqual(chat.PARTNERS.unknown.name, "발신자 미확인");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 발신자 7종(대시보드 발신·Codex·닷·피클(Sryan·백업)·공용 릴레이·시스템·발신자 미확인)을 말풍선·이름·색으로 구분한다", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_ryan",
          message: "피클에게 지시: 아침 브리핑 준비해줘",
          reply: null,
          source: "dashboard-pickle",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(60),
          replied_at: null
        },
        {
          id: "msg_codex_task",
          message: "Codex 업무 지시: 릴리스 노트를 먼저 정리해 주세요",
          reply: null,
          source: "agent-chat",
          sender: "chatgpt",
          authenticated_source: "chatgpt",
          auth_kind: "codex_key",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(50),
          replied_at: null
        },
        {
          id: "msg_dot_post",
          message: "닷: 오늘 일정 요약입니다",
          reply: "닷: 오늘 일정 요약입니다",
          source: "dot",
          sender: "dot",
          authenticated_source: "dot",
          auth_kind: "dot_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(40),
          replied_at: isoAgo(40)
        },
        {
          id: "msg_dot_to_muse",
          message: "닷: 뮤즈에게 자료 정리 부탁",
          reply: null,
          source: "muse",
          sender: "dot",
          authenticated_source: "dot",
          auth_kind: "dot_key",
          target: "muse",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(32),
          replied_at: null
        },
        {
          id: "msg_pickle_post",
          message: "야간 점검 결과",
          reply: "야간 점검을 마쳤습니다.",
          source: "pickle",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(24),
          replied_at: isoAgo(24)
        },
        {
          id: "msg_muse_post",
          message: "일일 브리핑",
          reply: "일정 3건을 정리했습니다.",
          source: "muse",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(16),
          replied_at: isoAgo(16)
        },
        {
          id: "msg_sryan_post",
          message: "피클 창구 대리 응답입니다.",
          reply: "피클 창구 대리 응답입니다.",
          source: "pickle",
          sender: "sryan",
          authenticated_source: "sryan",
          auth_kind: "sryan_backup_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(12),
          replied_at: isoAgo(12)
        },
        {
          id: "msg_system_turn",
          message: "자동 회의 다음 턴이 전달되었습니다.",
          reply: null,
          source: "pickle",
          sender: "relay",
          authenticated_source: "relay",
          auth_kind: "relay",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(10),
          replied_at: null
        },
        {
          id: "msg_legacy",
          message: "예전 질문",
          reply: "예전 답변입니다.",
          source: "dashboard",
          status: "done",
          acked: true,
          created_at: isoAgo(8),
          replied_at: isoAgo(7)
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");

      /* 1) 세션 발신 → 오른쪽 노란 말풍선 + 발신자 이름표 "대시보드 발신" + 수신 대상 "→ 피클" */
      const mine = list.querySelectorAll(".msg--mine.msg--dashboard:not(.msg--typing)");
      assert.strictEqual(mine.length, 1, "세션 발신 1건만 노란 말풍선");
      assert.ok(mine[0].querySelector(".bubble--mine"));
      assert.strictEqual(mine[0].querySelector(".msg-sender").textContent, "대시보드 발신");
      assert.strictEqual(mine[0].querySelector(".msg-target").textContent, "→ 피클");

      /* 2) Codex API 발신 → 왼쪽 에메랄드 Codex 말풍선 (노란색이면 안 됨) */
      const codex = list.querySelectorAll(".msg--theirs.msg--chatgpt:not(.msg--typing)");
      assert.strictEqual(codex.length, 1, "Codex 발신 1건");
      assert.strictEqual(codex[0].querySelector(".msg-name").textContent, "Codex");
      assert.ok(codex[0].querySelector(".bubble--theirs.bubble--chatgpt"));
      assert.ok(!codex[0].querySelector(".bubble--mine"));
      assert.strictEqual(codex[0].querySelector(".msg-target").textContent, "→ 피클");

      /* 3) 닷 발신 → 왼쪽 파랑 닷 말풍선 2건(보고 + 뮤즈로 보낸 지시) */
      const dot = list.querySelectorAll(".msg--theirs.msg--dot:not(.msg--typing)");
      assert.strictEqual(dot.length, 2, "닷 말풍선 2건");
      dot.forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "닷");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "🔵");
        assert.ok(row.querySelector(".bubble--theirs.bubble--dot"));
      });
      assert.strictEqual(dot[1].querySelector(".msg-target").textContent, "→ 뮤즈");

      /* 4) 공용 키(bridge·api_key) → source=pickle / source=muse 여도 공용 릴레이로만 표시 */
      const shared = list.querySelectorAll(".msg--theirs.msg--bridge:not(.msg--typing)");
      assert.strictEqual(shared.length, 2, "공용 릴레이 말풍선 2건(source=pickle, source=muse)");
      shared.forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "🔗");
        assert.ok(row.querySelector(".bubble--theirs.bubble--bridge"));
      });
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--pickle:not(.msg--typing)").length, 0, "공용 키를 피클AI 발신자로 단정하지 않습니다");
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--muse:not(.msg--typing)").length, 0, "공용 키를 메타 뮤즈 발신자로 단정하지 않습니다");

      /* 4b) 피클(Sryan·백업) → 왼쪽 청록 + 점선 테두리 + 🛡️, source=pickle 이어도 피클AI 민트가 아님 */
      const sryan = list.querySelectorAll(".msg--theirs.msg--sryan_backup:not(.msg--typing)");
      assert.strictEqual(sryan.length, 1);
      assert.strictEqual(sryan[0].querySelector(".msg-name").textContent, "피클(Sryan·백업)");
      assert.strictEqual(sryan[0].querySelector(".msg-avatar").textContent, "🛡️");
      assert.ok(sryan[0].querySelector(".bubble--theirs.bubble--sryan_backup"));

      /* 4c) 회의 다음 턴(relay) → 왼쪽 중립 "시스템" (source=pickle 이어도 피클AI 로 단정하지 않음) */
      const system = list.querySelectorAll(".msg--theirs.msg--relay:not(.msg--typing)");
      assert.strictEqual(system.length, 1);
      assert.strictEqual(system[0].querySelector(".msg-name").textContent, "시스템");
      assert.strictEqual(system[0].querySelector(".msg-avatar").textContent, "⚙️");
      assert.ok(system[0].querySelector(".bubble--theirs.bubble--relay"));
      assert.strictEqual(system[0].querySelector(".msg-target").textContent, "→ 피클", "수신 대상은 발신자와 분리된 배지");

      /* 5) 레거시(발신자 필드 없음) → 회색 "발신자 미확인" (노란 말풍선으로 그리지 않음) */
      const unknown = list.querySelectorAll(".msg--theirs.msg--unknown:not(.msg--typing)");
      assert.strictEqual(unknown.length, 1, "레거시 1건은 발신자 미확인");
      assert.strictEqual(unknown[0].querySelector(".msg-name").textContent, "발신자 미확인");
      assert.ok(unknown[0].querySelector(".bubble--theirs.bubble--unknown"));
      assert.ok(!unknown[0].querySelector(".bubble--mine"));
      assert.strictEqual(unknown[0].querySelector(".msg-note").textContent, "예전 질문");
      assert.ok(unknown[0].textContent.indexOf("예전 답변입니다.") !== -1);

      assert.strictEqual(list.querySelectorAll(".msg--mine").length, 1, "레거시·에이전트·공용 릴레이·시스템 글을 노란 말풍선으로 그리면 안 됩니다");
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 답변자(replied_by·reply_auth_kind)별로 Codex·닷·공용 릴레이·시스템·미확인 답변을 구분한다", async function () {
    const env = await createEnv();
    try {
      function question(id, source, target, reply, repliedBy, replyKind) {
        return {
          id: id,
          message: id + " 질문",
          reply: reply,
          source: source,
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: target,
          replied_by: repliedBy,
          reply_auth_kind: replyKind,
          status: "done",
          created_at: isoAgo(20),
          replied_at: isoAgo(19)
        };
      }
      env.server.replies = [
        question("q_codex", "dashboard-chatgpt", "chatgpt", "다듬은 문장입니다.", "chatgpt", "codex_key"),
        question("q_muse", "dashboard", "dashboard", "일정 3건입니다.", "bridge", "api_key"),
        question("q_pickle", "dashboard-pickle", "pickle", "브리핑을 준비했습니다.", "bridge", "api_key"),
        question("q_dot", "dashboard-dot", "dot", "닷이 정리했습니다.", "dot", "dot_key"),
        question("q_system", "dashboard", "dashboard", "회의 다음 턴입니다.", "relay", "relay"),
        {
          id: "q_legacy",
          message: "예전 질문",
          reply: "레거시 답변입니다.",
          source: "dashboard",
          status: "done",
          created_at: isoAgo(30),
          replied_at: isoAgo(29)
        }
      ];
      env.doc.getElementById("dash-refresh").click();
      await wait(180);

      const feed = env.doc.getElementById("dash-feed");
      assert.strictEqual(feed.querySelectorAll(".msg--mine.msg--dashboard").length, 5, "세션 질문 5건만 노란 말풍선");
      Array.prototype.forEach.call(feed.querySelectorAll(".msg--mine .msg-sender"), function (node) {
        assert.strictEqual(node.textContent, "대시보드 발신");
      });
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--chatgpt").length, 1);
      assert.strictEqual(feed.querySelector(".msg--theirs.msg--chatgpt .msg-name").textContent, "Codex");
      assert.ok(feed.querySelector(".msg--theirs.msg--chatgpt .bubble--chatgpt"));

      /* replied_by=bridge·api_key 답변 2건은 source(dashboard / dashboard-pickle)와 무관하게 공용 릴레이 */
      const shared = feed.querySelectorAll(".msg--theirs.msg--bridge");
      assert.strictEqual(shared.length, 2, "공용 키 답변 2건");
      shared.forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.ok(row.querySelector(".bubble--bridge"));
      });
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--pickle").length, 0, "공용 키를 피클AI 로 단정하지 않습니다");
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--muse").length, 0, "공용 키를 메타 뮤즈로 단정하지 않습니다");

      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--dot").length, 1);
      assert.strictEqual(feed.querySelector(".msg--theirs.msg--dot .msg-name").textContent, "닷");
      assert.ok(feed.querySelector(".msg--theirs.msg--dot .bubble--dot"));

      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--relay").length, 1, "reply_auth_kind=relay 답변은 시스템");
      assert.strictEqual(feed.querySelector(".msg--theirs.msg--relay .msg-name").textContent, "시스템");
      assert.ok(feed.querySelector(".msg--theirs.msg--relay .bubble--relay"));

      /* 레거시(답변자 기록 없음)는 미확인 한 줄로만 그리고 노란 말풍선을 만들지 않습니다. */
      const unknown = feed.querySelectorAll(".msg--theirs.msg--unknown");
      assert.strictEqual(unknown.length, 1);
      assert.strictEqual(unknown[0].querySelector(".msg-name").textContent, "발신자 미확인");
      assert.ok(unknown[0].querySelector(".bubble--unknown"));

      /* 내 질문의 수신 대상 칩은 target(서버 기록)을 기준으로 붙습니다. */
      const chips = Array.prototype.map.call(feed.querySelectorAll(".msg--mine .chip"), function (node) {
        return node.textContent;
      });
      assert.deepStrictEqual(chips, [
        "🤖 Codex에게",
        "✨ 메타 뮤즈에게",
        "🥒 피클AI에게",
        "🔵 닷에게",
        "✨ 메타 뮤즈에게"
      ]);
      assert.ok(feed.querySelector(".msg--mine .chip--dot"), "닷 대상 칩 색");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 발신자 기록이 없는 레거시 메시지는 노란 말풍선 없이 '발신자 미확인'으로만 그린다", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_legacy_done",
          message: "예전 질문",
          reply: "예전 답변입니다.",
          source: "dashboard",
          status: "done",
          acked: true,
          created_at: isoAgo(30),
          replied_at: isoAgo(29)
        },
        {
          id: "msg_legacy_pending",
          message: "예전 대기 질문",
          reply: null,
          source: "agent-chat",
          status: "pending",
          acked: false,
          created_at: isoAgo(2),
          replied_at: null
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      assert.strictEqual(list.querySelectorAll(".msg--mine").length, 0, "레거시를 Ryan 노란 말풍선으로 그리면 안 됩니다");
      assert.strictEqual(list.querySelectorAll(".bubble--mine").length, 0);
      const unknown = list.querySelectorAll(".msg--theirs.msg--unknown:not(.msg--typing)");
      assert.strictEqual(unknown.length, 2, "레거시 2건 모두 발신자 미확인");
      unknown.forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "발신자 미확인");
        assert.ok(row.querySelector(".bubble--unknown"));
      });
      assert.strictEqual(unknown[0].querySelector(".msg-note").textContent, "예전 질문");
      assert.strictEqual(unknown[0].querySelector(".bubble").textContent, "예전 답변입니다.");
      assert.strictEqual(unknown[1].querySelector(".bubble").textContent, "예전 대기 질문");
      assert.strictEqual(list.querySelectorAll(".msg-target").length, 0, "target 이 없는 레거시에는 대상 배지를 붙이지 않습니다");
      /* 답변 대기 표시는 레거시가 아니라 예상 응답자(통로 기준)로 그립니다. */
      assert.ok(list.querySelector(".msg--typing.msg--muse"));
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 로그인 세션으로 남긴 글(Codex 등록 모드·WebMCP)은 대시보드 발신 노란 말풍선, codex_key 글만 Codex", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_session_post",
          message: "세션으로 등록한 글",
          reply: "세션으로 등록한 글",
          source: "chatgpt",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(10),
          replied_at: isoAgo(10)
        },
        {
          id: "msg_codex_post",
          message: "Codex가 codex_key 로 올린 보고",
          reply: "Codex가 codex_key 로 올린 보고",
          source: "chatgpt",
          sender: "chatgpt",
          authenticated_source: "chatgpt",
          auth_kind: "codex_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(5),
          replied_at: isoAgo(5)
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      const mine = list.querySelectorAll(".msg--mine.msg--dashboard");
      assert.strictEqual(mine.length, 1, "세션 게시 글은 대시보드 발신");
      assert.strictEqual(mine[0].querySelector(".msg-sender").textContent, "대시보드 발신");
      assert.strictEqual(mine[0].querySelector(".bubble--mine").textContent, "세션으로 등록한 글");
      const codex = list.querySelectorAll(".msg--theirs.msg--chatgpt");
      assert.strictEqual(codex.length, 1, "codex_key 게시 글만 Codex");
      assert.strictEqual(codex[0].querySelector(".msg-name").textContent, "Codex");
      assert.strictEqual(codex[0].querySelector(".bubble").textContent, "Codex가 codex_key 로 올린 보고");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 로그인 세션으로 단 답변(replied_by=dashboard, reply_auth_kind=session)도 대시보드 발신 노란 말풍선", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_codex_q",
          message: "Codex가 물어본 항목",
          reply: "세션이 직접 단 답변입니다.",
          source: "chatgpt",
          sender: "chatgpt",
          authenticated_source: "chatgpt",
          auth_kind: "codex_key",
          target: null,
          replied_by: "dashboard",
          reply_auth_kind: "session",
          status: "done",
          acked: true,
          created_at: isoAgo(6),
          replied_at: isoAgo(5)
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      const codex = list.querySelectorAll(".msg--theirs.msg--chatgpt");
      assert.strictEqual(codex.length, 1, "질문 본문은 Codex 말풍선");
      const mine = list.querySelectorAll(".msg--mine.msg--dashboard");
      assert.strictEqual(mine.length, 1, "세션 답변은 대시보드 발신 노란 말풍선");
      assert.strictEqual(mine[0].querySelector(".msg-sender").textContent, "대시보드 발신");
      assert.strictEqual(mine[0].querySelector(".bubble--mine").textContent, "세션이 직접 단 답변입니다.");
      assert.strictEqual(list.querySelectorAll(".msg--unknown").length, 0, "세션 답변을 발신자 미확인으로 그리면 안 됩니다");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------- 피클(Sryan) 독립 키 · 예비 백업 키 (sryan_key · sryan_backup_key) */

  await test("공용 렌더러: sryan_key·sryan 은 피클(Sryan), sryan_backup_key 는 피클(Sryan·백업)으로 해석하고 공용 릴레이(api_key·bridge)와 구분한다", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      /* pm 신규 키 계약: sryan_key → sender/replied_by="sryan", auth_kind/reply_auth_kind="sryan_key" (평소 독립)
       *                   sryan_backup_key → sender/replied_by="sryan", auth_kind/reply_auth_kind="sryan_backup_key" (예비 백업) */
      assert.strictEqual(chat.actorFor("sryan", "sryan_key"), "sryan");
      assert.strictEqual(chat.actorFor(null, "sryan_key"), "sryan", "sender 가 비어도 auth_kind=sryan_key 만으로 피클(Sryan)");
      assert.strictEqual(chat.actorFor("sryan", null), "sryan", "auth_kind 가 비어도(백업 키가 아니면) sender=sryan 만으로 피클(Sryan)");
      assert.strictEqual(chat.actorFor("SRYAN", "SRYAN_KEY"), "sryan", "대소문자는 무시합니다");
      assert.strictEqual(chat.actorFor("sryan", "sryan_backup_key"), "sryan_backup");
      assert.strictEqual(chat.actorFor(null, "sryan_backup_key"), "sryan_backup", "sender 가 비어도 auth_kind=sryan_backup_key 만으로 피클(Sryan·백업)");
      assert.strictEqual(chat.actorFor("sryan", "SRYAN_BACKUP_KEY"), "sryan_backup", "대소문자는 무시합니다");

      assert.strictEqual(chat.senderIdFor({ sender: "sryan", authKind: "sryan_key", source: "sryan" }), "sryan");
      assert.strictEqual(chat.senderIdFor({ sender: "sryan", authKind: "sryan_key", source: "pickle" }), "sryan");
      assert.strictEqual(
        chat.senderIdFor({ sender: "sryan", authKind: "sryan_backup_key", source: "pickle" }),
        "sryan_backup",
        "source=pickle/agent-room 이어도 피클AI 말풍선으로 섞지 않습니다"
      );
      assert.strictEqual(
        chat.senderIdFor({ sender: "sryan", authKind: "sryan_backup_key", source: "agent-room" }),
        "sryan_backup"
      );
      /* 공용 키는 source=pickle 이어도 피클AI 가 아니라 공용 릴레이 */
      assert.strictEqual(chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "pickle" }), "bridge");
      assert.strictEqual(chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "dashboard-pickle" }), "bridge");

      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "sryan", replyAuthKind: "sryan_key" }), "sryan");
      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "sryan" }), "sryan");
      assert.strictEqual(chat.replyIdFor({ reply: "x", replyAuthKind: "sryan_key" }), "sryan");
      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "sryan", replyAuthKind: "sryan_backup_key" }), "sryan_backup");
      assert.strictEqual(chat.replyIdFor({ reply: "x", replyAuthKind: "sryan_backup_key" }), "sryan_backup");
      assert.strictEqual(
        chat.replyIdFor({ reply: "x", repliedBy: "bridge", replyAuthKind: "api_key", source: "dashboard-pickle" }),
        "bridge",
        "공용 키로 단 답변은 공용 릴레이"
      );

      assert.strictEqual(chat.PARTNERS.sryan.name, "피클(Sryan)");
      assert.strictEqual(chat.PARTNERS.sryan.avatar, "🌿");
      assert.notStrictEqual(chat.PARTNERS.sryan.avatar, chat.PARTNERS.pickle.avatar, "피클AI(🥒)와 다른 아이콘");
      assert.strictEqual(chat.PARTNERS.sryan_backup.name, "피클(Sryan·백업)");
      assert.strictEqual(chat.PARTNERS.sryan_backup.avatar, "🛡️");
      assert.notStrictEqual(chat.PARTNERS.sryan_backup.avatar, chat.PARTNERS.sryan.avatar, "평소 피클(Sryan)(🌿)과 다른 아이콘");
      assert.notStrictEqual(chat.PARTNERS.sryan_backup.avatar, chat.PARTNERS.pickle.avatar);
      assert.strictEqual(chat.PARTNERS.bridge.name, "공용 릴레이");
      assert.strictEqual(chat.PARTNERS.relay.name, "시스템");
      assert.strictEqual(chat.PARTNERS.dashboard.name, "대시보드 발신");

      assert.strictEqual(chat.targetKey("sryan"), "sryan");
      assert.strictEqual(chat.targetKey("dashboard-sryan"), "sryan");
      assert.strictEqual(chat.targetLabel("sryan"), "→ 피클(Sryan)");
      assert.strictEqual(chat.targetLabel("SRYAN"), "→ 피클(Sryan)");
      assert.strictEqual(chat.targetLabel("dashboard-sryan"), "→ 피클(Sryan)");
      assert.strictEqual(chat.targetLabel("pickle"), "→ 피클", "기존 대상 배지 유지");
      assert.strictEqual(chat.targetLabel("dashboard-pickle"), "→ 피클", "기존 대상 배지 유지");
      assert.strictEqual(chat.partnerFor({ target: "sryan" }).key, "sryan");
      assert.strictEqual(chat.partnerFor({ target: "dashboard-sryan" }).key, "sryan");

      /* 색·테두리: 피클AI 민트·Codex 에메랄드·닷 파랑과 다른 청록(틸) 계열 + 실선(평소)/점선(백업) 테두리 */
      const css = fs.readFileSync(path.join(ROOT, "assets/styles.css"), "utf8");
      function cssVar(name) {
        const match = css.match(new RegExp(name + ":\\s*([^;]+);"));
        return match ? match[1].trim() : null;
      }
      const sryanSoft = cssVar("--sryan-soft");
      assert.ok(sryanSoft, "--sryan-soft 색 변수");
      assert.notStrictEqual(sryanSoft, cssVar("--pickle-soft"), "피클AI 민트와 다른 배경색");
      assert.notStrictEqual(sryanSoft, cssVar("--chatgpt-soft"));
      assert.notStrictEqual(sryanSoft, cssVar("--dot-soft"));
      assert.notStrictEqual(sryanSoft, cssVar("--shared-soft"));
      assert.notStrictEqual(sryanSoft, cssVar("--system-soft"));
      assert.ok(/\.bubble--theirs\.bubble--sryan\s*\{[^}]*border:\s*1px solid/.test(css), "피클(Sryan) 말풍선 실선 테두리");
      assert.ok(/\.bubble--theirs\.bubble--sryan_backup\s*\{[^}]*border:\s*1px dashed/.test(css), "피클(Sryan·백업) 말풍선 점선 테두리");
      assert.ok(/\.msg-name--sryan\s*\{/.test(css));
      assert.ok(/\.msg-name--sryan_backup\s*\{/.test(css));
      assert.ok(/\.msg-avatar--sryan_backup\s*\{/.test(css));
      assert.ok(/\.chip--sryan\s*\{/.test(css));

      /* 공용 릴레이·시스템은 중립/별도 전용 스타일 (피클AI·뮤즈·Codex 색과 다름) */
      const sharedSoft = cssVar("--shared-soft");
      const systemSoft = cssVar("--system-soft");
      assert.ok(sharedSoft, "--shared-soft 색 변수");
      assert.ok(systemSoft, "--system-soft 색 변수");
      assert.notStrictEqual(sharedSoft, systemSoft, "공용 릴레이와 시스템은 서로 다른 배경색");
      assert.notStrictEqual(sharedSoft, cssVar("--pickle-soft"), "공용 릴레이는 피클AI 민트를 쓰지 않음");
      assert.notStrictEqual(sharedSoft, cssVar("--muse-soft"), "공용 릴레이는 메타 뮤즈 연보라를 쓰지 않음");
      assert.notStrictEqual(systemSoft, cssVar("--pickle-soft"));
      assert.notStrictEqual(systemSoft, cssVar("--muse-soft"));
      assert.notStrictEqual(systemSoft, cssVar("--chatgpt-soft"));
      assert.ok(/\.bubble--theirs\.bubble--bridge\s*\{/.test(css), "공용 릴레이 말풍선 규칙");
      assert.ok(/\.bubble--theirs\.bubble--relay\s*\{[^}]*border:\s*1px solid/.test(css), "시스템 말풍선 규칙");
      assert.ok(/\.msg-name--bridge\s*\{/.test(css));
      assert.ok(/\.msg-name--relay\s*\{/.test(css));
      assert.ok(/\.msg-sender--dashboard\s*\{/.test(css), "대시보드 발신 이름표 규칙");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 피클(Sryan)·피클(Sryan·백업) 말풍선을 피클AI(민트)·공용 릴레이와 구분하고 target=sryan 을 → 피클(Sryan)으로 그린다", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_sryan_question",
          message: "피클 창구로 보낸 질문",
          reply: "Sryan 이 피클 창구 대신 답했습니다.",
          source: "dashboard-pickle",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "pickle",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: true,
          created_at: isoAgo(30),
          replied_at: isoAgo(29)
        },
        {
          id: "msg_sryan_post",
          message: "피클 창구 대리 응답입니다.",
          reply: "피클 창구 대리 응답입니다.",
          source: "pickle",
          sender: "sryan",
          authenticated_source: "sryan",
          auth_kind: "sryan_backup_key",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(22),
          replied_at: isoAgo(22)
        },
        {
          id: "msg_pickle_post",
          message: "피클AI 정상 응답입니다.",
          reply: "피클AI 정상 응답입니다.",
          source: "pickle",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(16),
          replied_at: isoAgo(16)
        },
        {
          id: "msg_to_sryan",
          message: "Sryan 예비 창구에게 지시",
          reply: null,
          source: "dashboard-pickle",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(10),
          replied_at: null
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");

      /* 피클(Sryan) 평소(sryan_key): 답변 1건 → 왼쪽 청록 + 실선 테두리 + 🌿 (노란 말풍선·피클AI 민트 아님) */
      const sryan = list.querySelectorAll(".msg--theirs.msg--sryan:not(.msg--typing)");
      assert.strictEqual(sryan.length, 1, "평소 피클(Sryan) 말풍선 1건");
      sryan.forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "피클(Sryan)");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "🌿");
        assert.ok(row.querySelector(".bubble--theirs.bubble--sryan"));
        assert.ok(!row.querySelector(".bubble--pickle"), "피클AI 민트로 그리면 안 됩니다");
        assert.ok(!row.querySelector(".bubble--mine"), "Ryan 노란 말풍선으로 그리면 안 됩니다");
      });
      assert.strictEqual(sryan[0].querySelector(".bubble").textContent, "Sryan 이 피클 창구 대신 답했습니다.");

      /* 피클(Sryan·백업)(sryan_backup_key): 게시 글 1건 → 왼쪽 청록 + 점선 테두리 + 🛡️ */
      const backup = list.querySelectorAll(".msg--theirs.msg--sryan_backup:not(.msg--typing)");
      assert.strictEqual(backup.length, 1, "피클(Sryan·백업) 말풍선 1건");
      assert.strictEqual(backup[0].querySelector(".msg-name").textContent, "피클(Sryan·백업)");
      assert.strictEqual(backup[0].querySelector(".msg-avatar").textContent, "🛡️");
      assert.ok(backup[0].querySelector(".bubble--theirs.bubble--sryan_backup"));
      assert.ok(!backup[0].querySelector(".bubble--sryan"), "평소 피클(Sryan) 말풍선으로 그리면 안 됩니다");
      assert.ok(!backup[0].querySelector(".bubble--pickle"), "피클AI 민트로 그리면 안 됩니다");
      assert.strictEqual(backup[0].querySelector(".bubble").textContent, "피클 창구 대리 응답입니다.");
      assert.strictEqual(backup[0].querySelector(".msg-target").textContent, "→ 피클", "target=pickle 대상 배지 유지");

      /* 같은 source=pickle 이어도 공용 키(bridge/api_key)는 피클AI 가 아니라 공용 릴레이 */
      const shared = list.querySelectorAll(".msg--theirs.msg--bridge:not(.msg--typing)");
      assert.strictEqual(shared.length, 1, "공용 릴레이 말풍선 1건");
      assert.strictEqual(shared[0].querySelector(".msg-name").textContent, "공용 릴레이");
      assert.strictEqual(shared[0].querySelector(".msg-avatar").textContent, "🔗");
      assert.ok(shared[0].querySelector(".bubble--theirs.bubble--bridge"));
      assert.ok(!shared[0].querySelector(".bubble--sryan"));
      assert.ok(!shared[0].querySelector(".bubble--pickle"), "공용 키를 피클AI 민트로 그리면 안 됩니다");
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--pickle:not(.msg--typing)").length, 0, "source=pickle 을 피클AI 발신자로 단정하지 않습니다");

      /* target=sryan → → 피클(Sryan) 대상 배지 (질문은 대시보드 발신 노란 말풍선) */
      const mine = list.querySelectorAll(".msg--mine.msg--dashboard:not(.msg--typing)");
      assert.strictEqual(mine.length, 2, "세션 질문 2건");
      Array.prototype.forEach.call(mine, function (row) {
        assert.strictEqual(row.querySelector(".msg-sender").textContent, "대시보드 발신");
      });
      assert.strictEqual(mine[1].querySelector(".msg-target").textContent, "→ 피클(Sryan)");
      assert.strictEqual(mine[0].querySelector(".msg-target").textContent, "→ 피클", "target=pickle 은 기존 → 피클");

      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--unknown").length, 0, "피클(Sryan)을 발신자 미확인으로 그리면 안 됩니다");
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 피클(Sryan)·피클(Sryan·백업) 답변을 피클AI·공용 릴레이와 구분하고 target=sryan·dashboard-sryan 칩을 🌿 피클(Sryan)에게 로 그린다", async function () {
    const env = await createEnv();
    try {
      function question(id, source, target, reply, repliedBy, replyKind, minutes) {
        return {
          id: id,
          message: id + " 질문",
          reply: reply,
          source: source,
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: target,
          replied_by: repliedBy,
          reply_auth_kind: replyKind,
          status: reply ? "done" : "pending",
          acked: !!reply,
          created_at: isoAgo(minutes),
          replied_at: reply ? isoAgo(minutes - 1) : null
        };
      }
      env.server.replies = [
        question("q_sryan", "dashboard-pickle", "pickle", "Sryan 이 답했습니다.", "sryan", "sryan_key", 40),
        question("q_sryan_backup", "dashboard-pickle", "pickle", "Sryan 이 백업으로 답했습니다.", "sryan", "sryan_backup_key", 30),
        question("q_pickle", "dashboard-pickle", "pickle", "피클AI 가 답했습니다.", "bridge", "api_key", 20),
        question("q_to_sryan", "dashboard-pickle", "sryan", null, null, null, 12),
        question("q_to_sryan_dash", "dashboard-sryan", "dashboard-sryan", null, null, null, 8)
      ];
      env.doc.getElementById("dash-refresh").click();
      await wait(180);

      const feed = env.doc.getElementById("dash-feed");

      const sryan = feed.querySelectorAll(".msg--theirs.msg--sryan");
      assert.strictEqual(sryan.length, 1, "피클(Sryan) 답변 1건");
      assert.strictEqual(sryan[0].querySelector(".msg-name").textContent, "피클(Sryan)");
      assert.strictEqual(sryan[0].querySelector(".msg-avatar").textContent, "🌿");
      assert.ok(sryan[0].querySelector(".bubble--theirs.bubble--sryan"));
      assert.ok(!sryan[0].querySelector(".bubble--pickle"));
      assert.strictEqual(sryan[0].querySelector(".bubble").textContent, "Sryan 이 답했습니다.");

      const backup = feed.querySelectorAll(".msg--theirs.msg--sryan_backup");
      assert.strictEqual(backup.length, 1, "피클(Sryan·백업) 답변 1건");
      assert.strictEqual(backup[0].querySelector(".msg-name").textContent, "피클(Sryan·백업)");
      assert.strictEqual(backup[0].querySelector(".msg-avatar").textContent, "🛡️");
      assert.ok(backup[0].querySelector(".bubble--theirs.bubble--sryan_backup"));
      assert.ok(!backup[0].querySelector(".bubble--sryan"));
      assert.ok(!backup[0].querySelector(".bubble--pickle"));
      assert.strictEqual(backup[0].querySelector(".bubble").textContent, "Sryan 이 백업으로 답했습니다.");

      const shared = feed.querySelectorAll(".msg--theirs.msg--bridge");
      assert.strictEqual(shared.length, 1, "공용 키(api_key·bridge) 답변 1건은 공용 릴레이");
      assert.strictEqual(shared[0].querySelector(".msg-name").textContent, "공용 릴레이");
      assert.ok(shared[0].querySelector(".bubble--theirs.bubble--bridge"));
      assert.ok(!shared[0].querySelector(".bubble--sryan"));
      assert.ok(!shared[0].querySelector(".bubble--sryan_backup"));
      assert.ok(!shared[0].querySelector(".bubble--pickle"), "공용 키를 피클AI 민트로 그리면 안 됩니다");
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--pickle").length, 0, "source=dashboard-pickle 을 피클AI 발신자로 단정하지 않습니다");

      /* target=sryan·dashboard-sryan 칩은 피클AI(🥒)와 구분되는 🌿 피클(Sryan)에게 + chip--sryan 색 */
      const chips = Array.prototype.map.call(feed.querySelectorAll(".msg--mine .chip"), function (node) {
        return node.textContent;
      });
      assert.deepStrictEqual(chips, ["🥒 피클AI에게", "🥒 피클AI에게", "🥒 피클AI에게", "🌿 피클(Sryan)에게", "🌿 피클(Sryan)에게"]);
      const sryanChips = feed.querySelectorAll(".msg--mine .chip--sryan");
      assert.strictEqual(sryanChips.length, 2, "target=sryan·dashboard-sryan 칩 색");
      Array.prototype.forEach.call(sryanChips, function (node) {
        assert.strictEqual(node.textContent, "🌿 피클(Sryan)에게");
      });
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--unknown").length, 0);
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 피클(Sryan)·피클(Sryan·백업)·공용 릴레이 3종을 한 화면에 동시에 그려도 서로 섞이지 않고 → 피클(Sryan)과 → 피클(기존)을 함께 표시한다", async function () {
    const env = await createEnv();
    try {
      function question(id, target, reply, repliedBy, replyKind, minutes) {
        return {
          id: id,
          message: id + " 질문",
          reply: reply,
          source: target === "pickle" ? "dashboard-pickle" : "dashboard-sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: target,
          replied_by: repliedBy,
          reply_auth_kind: replyKind,
          status: reply ? "done" : "pending",
          acked: !!reply,
          created_at: isoAgo(minutes),
          replied_at: reply ? isoAgo(minutes - 1) : null
        };
      }
      env.server.feed = [
        question("q_to_pickle", "pickle", "Sryan 평소 키가 답했습니다.", "sryan", "sryan_key", 60),
        question("q_to_pickle_bk", "pickle", "Sryan 백업 키가 답했습니다.", "sryan", "sryan_backup_key", 50),
        question("q_to_pickle_shared", "pickle", "공용 키가 답했습니다.", "bridge", "api_key", 40),
        {
          id: "post_sryan",
          message: "Sryan 피클 보고입니다.",
          reply: "Sryan 피클 보고입니다.",
          source: "sryan",
          sender: "sryan",
          authenticated_source: "sryan",
          auth_kind: "sryan_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(30),
          replied_at: isoAgo(30)
        },
        {
          id: "post_sryan_backup",
          message: "Sryan 백업 피클 보고입니다.",
          reply: "Sryan 백업 피클 보고입니다.",
          source: "pickle",
          sender: "sryan",
          authenticated_source: "sryan",
          auth_kind: "sryan_backup_key",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(20),
          replied_at: isoAgo(20)
        },
        {
          id: "post_shared",
          message: "공용 키 보고입니다.",
          reply: "공용 키 보고입니다.",
          source: "pickle",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(10),
          replied_at: isoAgo(10)
        },
        question("q_to_sryan", "sryan", null, null, null, 5),
        question("q_to_sryan_dash", "dashboard-sryan", null, null, null, 2)
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      const chat = env.win.PM.chat;

      /* 기존 target=pickle 표기는 → 피클 그대로 유지 */
      assert.strictEqual(chat.targetLabel("pickle"), "→ 피클");
      assert.strictEqual(chat.targetLabel("dashboard-pickle"), "→ 피클");
      assert.strictEqual(chat.targetLabel("sryan"), "→ 피클(Sryan)");
      assert.strictEqual(chat.targetLabel("dashboard-sryan"), "→ 피클(Sryan)");

      /* 피클(Sryan) 평소: 답변 2건(키 답변 + sryan 통로 게시 글) */
      const sryanRows = list.querySelectorAll(".msg--theirs.msg--sryan:not(.msg--typing)");
      assert.strictEqual(sryanRows.length, 2, "피클(Sryan) 말풍선 2건");
      sryanRows.forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "피클(Sryan)");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "🌿");
        assert.ok(row.querySelector(".bubble--theirs.bubble--sryan"));
        assert.ok(!row.querySelector(".bubble--sryan_backup"));
        assert.ok(!row.querySelector(".bubble--pickle"));
        assert.ok(!row.querySelector(".bubble--bridge"));
      });

      /* 피클(Sryan·백업): 답변 1건 + 백업 게시 글 1건 */
      const backupRows = list.querySelectorAll(".msg--theirs.msg--sryan_backup:not(.msg--typing)");
      assert.strictEqual(backupRows.length, 2, "피클(Sryan·백업) 말풍선 2건");
      backupRows.forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "피클(Sryan·백업)");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "🛡️");
        assert.ok(row.querySelector(".bubble--theirs.bubble--sryan_backup"));
        assert.ok(!row.querySelector(".bubble--sryan"));
        assert.ok(!row.querySelector(".bubble--pickle"));
        assert.ok(!row.querySelector(".bubble--bridge"));
      });

      /* 공용 릴레이: 답변 1건 + 게시 글 1건 — 피클(Sryan)·백업으로 세지 않음 */
      const sharedRows = list.querySelectorAll(".msg--theirs.msg--bridge:not(.msg--typing)");
      assert.strictEqual(sharedRows.length, 2, "공용 릴레이 말풍선 2건");
      sharedRows.forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "🔗");
        assert.ok(row.querySelector(".bubble--theirs.bubble--bridge"));
        assert.ok(!row.querySelector(".bubble--sryan"));
        assert.ok(!row.querySelector(".bubble--sryan_backup"));
        assert.ok(!row.querySelector(".bubble--pickle"));
      });

      /* 피클AI(민트) 발신자로 단정한 말풍선은 없음 */
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--pickle:not(.msg--typing)").length, 0);

      /* 수신 배지: 요청 말풍선은 target 그대로(pickle→→ 피클, sryan·dashboard-sryan→→ 피클(Sryan)),
       * 답변 말풍선은 원본 발신자(sender=dashboard·session) 기준 → 대시보드 발신 */
      const targets = Array.prototype.map.call(list.querySelectorAll(".msg-target"), function (node) {
        return node.textContent;
      });
      assert.ok(targets.indexOf("→ 피클") !== -1, "기존 → 피클 배지 유지");
      assert.strictEqual(targets.filter(function (t) { return t === "→ 피클"; }).length, 4, "요청 말풍선 3건 + 백업 게시 글 1건의 target=pickle 배지");
      assert.strictEqual(targets.filter(function (t) { return t === "→ 대시보드 발신"; }).length, 3, "답변 말풍선 3건은 원본 발신자(대시보드 발신) 기준");
      assert.strictEqual(targets.filter(function (t) { return t === "→ 피클(Sryan)"; }).length, 2, "target=sryan·dashboard-sryan 대기 질문 2건");
      assert.strictEqual(targets.indexOf("→ 피클(Ryan)"), -1, "→ 피클(Ryan) 표기는 쓰지 않습니다(최소 변경)");

      /* 대기 표시는 target=sryan 쪽이므로 피클(Sryan)으로 그린다 */
      const typing = list.querySelector(".msg--typing");
      assert.ok(typing);
      assert.ok(typing.classList.contains("msg--sryan"));
      assert.strictEqual(typing.querySelector(".msg-name").textContent, "피클(Sryan)");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------- 답변 말풍선 수신 대상 = 원본 인증 발신자 */

  await test("공용 렌더러: 답변 말풍선 수신 대상은 원본 요청의 인증된 발신자(sender·auth_kind)로만 정하고 미확인이면 target 으로 역추정하지 않는다", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      /* 실제 버그 사례 msg_2edd7a92d46a4c2aa5dd: sender=dot·auth_kind=dot_key·target=chatgpt → 답변 수신은 → 닷 */
      assert.strictEqual(chat.replyTargetLabel({ sender: "dot", authKind: "dot_key", target: "chatgpt" }), "→ 닷");
      assert.strictEqual(chat.replyTargetLabel({ sender: "chatgpt", authKind: "codex_key", target: "dot" }), "→ Codex");
      assert.strictEqual(chat.replyTargetLabel({ sender: "codex", target: "dot" }), "→ Codex");
      assert.strictEqual(chat.replyTargetLabel({ sender: "sryan", authKind: "sryan_key", target: "pickle" }), "→ 피클(Sryan)");
      assert.strictEqual(chat.replyTargetLabel({ sender: "sryan", authKind: "sryan_backup_key", target: "pickle" }), "→ 피클(Sryan)", "예비 백업 키도 수신 배지 표시는 → 피클(Sryan)");
      assert.strictEqual(chat.replyTargetLabel({ sender: "dashboard", authKind: "session", target: "chatgpt" }), "→ 대시보드 발신");
      assert.strictEqual(chat.replyTargetLabel({ sender: "bridge", authKind: "api_key", target: "pickle" }), "→ 공용 릴레이");
      assert.strictEqual(chat.replyTargetLabel({ sender: "relay", authKind: "relay", target: "pickle" }), "→ 시스템");
      /* sender 가 비어도 auth_kind 만으로 인증된 발신자를 씁니다. */
      assert.strictEqual(chat.replyTargetLabel({ authKind: "dot_key", target: "chatgpt" }), "→ 닷");
      /* 발신자 미확인(레거시)이면 기존 target 으로 역추정하지 않고 수신 배지를 붙이지 않습니다. */
      assert.strictEqual(chat.replyTargetLabel({ target: "chatgpt" }), null, "sender/auth_kind 없는 레거시");
      assert.strictEqual(chat.replyTargetLabel({ sender: null, authKind: null, target: "dot" }), null);
      assert.strictEqual(chat.replyTargetLabel({ sender: "pickle", authKind: "unknown_kind", target: "chatgpt" }), null, "인증되지 않은 sender 로 추정하지 않음");
      assert.strictEqual(chat.replyTargetLabel({}), null);
      /* 요청 말풍선(targetLabel)은 기존 target 규칙 그대로 */
      assert.strictEqual(chat.targetLabel("chatgpt"), "→ Codex");
      assert.strictEqual(chat.targetLabel("dot"), "→ 닷");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 답변 말풍선 수신 배지를 원본 인증 발신자로 표시한다 (dot→chatgpt 사례 · sryan_key · sryan_backup_key · api_key · session · relay · 레거시 · 자기 자신)", async function () {
    const env = await createEnv();
    try {
      function pair(id, sender, authKind, target, repliedBy, replyKind, minutes) {
        return {
          id: id,
          message: id + " 요청입니다.",
          reply: id + " 답변입니다.",
          source: "agent-chat",
          sender: sender,
          authenticated_source: sender,
          auth_kind: authKind,
          target: target,
          replied_by: repliedBy,
          reply_auth_kind: replyKind,
          status: "done",
          acked: true,
          created_at: isoAgo(minutes),
          replied_at: isoAgo(minutes - 1)
        };
      }
      env.server.feed = [
        /* 22:01 실제 버그 사례 msg_2edd7a92d46a4c2aa5dd: 닷(dot)이 Codex 에게 보냈고 Codex(codex_key)가 답함 */
        pair("msg_2edd7a92d46a4c2aa5dd", "dot", "dot_key", "chatgpt", "chatgpt", "codex_key", 60),
        pair("q_sryan_key", "sryan", "sryan_key", "chatgpt", "chatgpt", "codex_key", 50),
        pair("q_sryan_backup_key", "sryan", "sryan_backup_key", "dot", "dot", "dot_key", 40),
        pair("q_api_key", "bridge", "api_key", "muse", "chatgpt", "codex_key", 30),
        pair("q_session", "dashboard", "session", "chatgpt", "chatgpt", "codex_key", 20),
        pair("q_relay", "relay", "relay", "pickle", "chatgpt", "codex_key", 10),
        {
          id: "q_legacy",
          message: "q_legacy 요청입니다.",
          reply: "q_legacy 답변입니다.",
          source: "chatgpt",
          target: "chatgpt",
          replied_by: "chatgpt",
          reply_auth_kind: "codex_key",
          status: "done",
          acked: true,
          created_at: isoAgo(6),
          replied_at: isoAgo(5)
        },
        pair("q_self_codex", "chatgpt", "codex_key", "chatgpt", "chatgpt", "codex_key", 2)
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      function rowWithText(selector, text) {
        const all = Array.prototype.slice.call(list.querySelectorAll(selector));
        return all.filter(function (row) {
          const bubble = row.querySelector(".bubble");
          return bubble && bubble.textContent === text;
        })[0];
      }
      function badges(row) {
        return Array.prototype.map.call(row.querySelectorAll(".msg-target"), function (node) {
          return node.textContent;
        });
      }

      /* 1) msg_2edd7a92d46a4c2aa5dd: 요청은 닷 → Codex(target 그대로), 답변은 Codex → 닷 (Codex → Codex 아님) */
      const reqDot = rowWithText(".msg--theirs.msg--dot", "msg_2edd7a92d46a4c2aa5dd 요청입니다.");
      assert.ok(reqDot, "원본 요청 말풍선(닷)");
      assert.deepStrictEqual(badges(reqDot), ["→ Codex"], "원본 요청 말풍선은 기존 target 유지");
      const repDot = rowWithText(".msg--theirs.msg--chatgpt", "msg_2edd7a92d46a4c2aa5dd 답변입니다.");
      assert.ok(repDot, "Codex 답변 말풍선");
      assert.strictEqual(repDot.querySelector(".msg-name").textContent, "Codex");
      assert.deepStrictEqual(badges(repDot), ["→ 닷"], "답변 말풍선의 수신 대상은 원본 발신자 닷");

      /* 2) sryan_key 요청(sender=sryan) → 답변 수신 배지 → 피클(Sryan) */
      const repSryan = rowWithText(".msg--theirs.msg--chatgpt", "q_sryan_key 답변입니다.");
      assert.deepStrictEqual(badges(repSryan), ["→ 피클(Sryan)"]);

      /* 3) sryan_backup_key 요청 → 답변 수신 배지 → 피클(Sryan) */
      const reqBackup = rowWithText(".msg--theirs.msg--sryan_backup", "q_sryan_backup_key 요청입니다.");
      assert.strictEqual(reqBackup.querySelector(".msg-name").textContent, "피클(Sryan·백업)");
      assert.deepStrictEqual(badges(reqBackup), ["→ 닷"], "요청 말풍선은 target 유지");
      const repBackup = rowWithText(".msg--theirs.msg--dot", "q_sryan_backup_key 답변입니다.");
      assert.deepStrictEqual(badges(repBackup), ["→ 피클(Sryan)"], "백업 키로 보낸 요청의 답변 수신 배지");

      /* 4) api_key(공용 릴레이) 요청 → 답변 수신 배지 → 공용 릴레이 */
      const reqBridge = rowWithText(".msg--theirs.msg--bridge", "q_api_key 요청입니다.");
      assert.deepStrictEqual(badges(reqBridge), ["→ 뮤즈"], "요청 말풍선은 target 유지");
      const repBridge = rowWithText(".msg--theirs.msg--chatgpt", "q_api_key 답변입니다.");
      assert.deepStrictEqual(badges(repBridge), ["→ 공용 릴레이"]);

      /* 5) session(대시보드 발신) 요청 → 답변 수신 배지 → 대시보드 발신 */
      const reqSession = rowWithText(".msg--mine.msg--dashboard", "q_session 요청입니다.");
      assert.ok(reqSession, "세션 요청은 노란 말풍선");
      assert.deepStrictEqual(badges(reqSession), ["→ Codex"], "요청 말풍선은 target 유지");
      const repSession = rowWithText(".msg--theirs.msg--chatgpt", "q_session 답변입니다.");
      assert.deepStrictEqual(badges(repSession), ["→ 대시보드 발신"]);

      /* 6) relay(시스템) 요청 → 답변 수신 배지 → 시스템 */
      const reqRelay = rowWithText(".msg--theirs.msg--relay", "q_relay 요청입니다.");
      assert.deepStrictEqual(badges(reqRelay), ["→ 피클"], "요청 말풍선은 target 유지");
      const repRelay = rowWithText(".msg--theirs.msg--chatgpt", "q_relay 답변입니다.");
      assert.deepStrictEqual(badges(repRelay), ["→ 시스템"]);

      /* 7) 레거시(발신자 미확인) → 요청 말풍선은 target 그대로, 답변 말풍선에는 수신 배지를 붙이지 않음(역추정 금지) */
      const reqLegacy = rowWithText(".msg--theirs.msg--unknown", "q_legacy 요청입니다.");
      assert.deepStrictEqual(badges(reqLegacy), ["→ Codex"]);
      const repLegacy = rowWithText(".msg--theirs.msg--chatgpt", "q_legacy 답변입니다.");
      assert.strictEqual(repLegacy.querySelector(".msg-name").textContent, "Codex");
      assert.deepStrictEqual(badges(repLegacy), [], "발신자 미확인 요청의 답변에는 수신 배지 없음");

      /* 8) 자기 자신 요청·답변(sender=chatgpt, replied_by=chatgpt)은 그대로 Codex 로 표시 */
      const reqSelf = rowWithText(".msg--theirs.msg--chatgpt", "q_self_codex 요청입니다.");
      assert.deepStrictEqual(badges(reqSelf), ["→ Codex"]);
      const repSelf = rowWithText(".msg--theirs.msg--chatgpt", "q_self_codex 답변입니다.");
      assert.deepStrictEqual(badges(repSelf), ["→ Codex"]);

      /* 전체 배지 수: 2×7 + 레거시 요청 1 = 15 (레거시 답변에는 배지 없음) */
      assert.strictEqual(list.querySelectorAll(".msg-target").length, 15);
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 답변 말풍선 수신 배지도 원본 인증 발신자 기준이다 (닷→Codex 요청의 답변은 → 닷, 세션 질문의 답변은 → 대시보드 발신)", async function () {
    const env = await createEnv();
    try {
      env.server.replies = [
        {
          id: "msg_2edd7a92d46a4c2aa5dd",
          message: "닷이 Codex 에게 보낸 요청",
          reply: "Codex 의 답변",
          source: "agent-chat",
          sender: "dot",
          authenticated_source: "dot",
          auth_kind: "dot_key",
          target: "chatgpt",
          replied_by: "chatgpt",
          reply_auth_kind: "codex_key",
          status: "done",
          acked: true,
          created_at: isoAgo(20),
          replied_at: isoAgo(19)
        },
        {
          id: "dash_q",
          message: "대시보드가 Codex 에게 보낸 질문",
          reply: "Codex 의 두 번째 답변",
          source: "dashboard-chatgpt",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "chatgpt",
          replied_by: "chatgpt",
          reply_auth_kind: "codex_key",
          status: "done",
          acked: true,
          created_at: isoAgo(10),
          replied_at: isoAgo(9)
        }
      ];
      env.doc.getElementById("dash-refresh").click();
      await wait(180);

      const feed = env.doc.getElementById("dash-feed");
      const dotRow = feed.querySelector(".msg--theirs.msg--dot");
      assert.ok(dotRow, "원본 요청(닷) 말풍선");
      assert.strictEqual(dotRow.querySelector(".msg-target").textContent, "→ Codex", "요청 말풍선은 target 유지");
      const codexRows = feed.querySelectorAll(".msg--theirs.msg--chatgpt");
      assert.strictEqual(codexRows.length, 2);
      assert.strictEqual(codexRows[0].querySelector(".msg-target").textContent, "→ 닷", "닷 요청의 답변 수신 배지");
      assert.strictEqual(codexRows[1].querySelector(".msg-target").textContent, "→ 대시보드 발신", "세션 질문의 답변 수신 배지");
      const mine = feed.querySelectorAll(".msg--mine");
      assert.strictEqual(mine.length, 1);
      assert.strictEqual(mine[0].querySelector(".chip").textContent, "🤖 Codex에게", "세션 질문의 수신 칩은 target 그대로");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------- 공용 키·회의 다음 턴: source 로 발신자를 단정하지 않음 */

  await test("공용 키(api_key·bridge)는 source=pickle/muse 여도 공용 릴레이로만 표시하고 피클·뮤즈 발신자로 단정하지 않는다", async function () {
    const env = await createEnv();
    try {
      /* 해석 함수: bridge·api_key 는 source 와 무관하게 bridge, relay 는 relay */
      assert.strictEqual(env.win.PM.chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "pickle" }), "bridge");
      assert.strictEqual(env.win.PM.chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "muse" }), "bridge");
      assert.strictEqual(env.win.PM.chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "dashboard-pickle" }), "bridge");
      assert.strictEqual(env.win.PM.chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "agent-room" }), "bridge");
      assert.strictEqual(env.win.PM.chat.senderIdFor({ sender: "relay", authKind: "relay", source: "pickle" }), "relay");
      assert.strictEqual(env.win.PM.chat.senderIdFor({ sender: "relay", authKind: "relay", source: "muse" }), "relay");
      assert.strictEqual(env.win.PM.chat.senderIdFor({ sender: "relay", authKind: "relay", source: "chatgpt" }), "relay");
      assert.strictEqual(env.win.PM.chat.senderIdFor({ sender: "bridge", authKind: "api_key", source: "pickle" }), "bridge");
      assert.strictEqual(
        env.win.PM.chat.replyIdFor({ reply: "x", repliedBy: "bridge", replyAuthKind: "api_key", source: "muse" }),
        "bridge",
        "공용 키 답변도 source=muse 여도 공용 릴레이"
      );

      /* 같은 픽스처를 에이전트 채팅방과 비서실 피드에서 공용 렌더러로 그려 확인 */
      const sharedItems = [
        {
          id: "shared_pickle_post",
          message: "피클 통로로 들어온 글",
          reply: "피클 통로로 들어온 글 본문",
          source: "pickle",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(14),
          replied_at: isoAgo(14)
        },
        {
          id: "shared_muse_post",
          message: "뮤즈 통로로 들어온 글",
          reply: "뮤즈 통로로 들어온 글 본문",
          source: "muse",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(12),
          replied_at: isoAgo(12)
        },
        {
          id: "shared_to_pickle",
          message: "공용 키가 피클 앞으로 남긴 대기 항목",
          reply: null,
          source: "agent-room",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(10),
          replied_at: null
        },
        {
          id: "system_pickle_turn",
          message: "자동 회의 다음 턴(피클 통로)",
          reply: "자동 회의 다음 턴입니다.",
          source: "pickle",
          sender: "relay",
          authenticated_source: "relay",
          auth_kind: "relay",
          target: "pickle",
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(8),
          replied_at: isoAgo(8)
        }
      ];
      env.server.feed = sharedItems;
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      const sharedRows = list.querySelectorAll(".msg--theirs.msg--bridge:not(.msg--typing)");
      assert.strictEqual(sharedRows.length, 3, "source=pickle·muse·agent-room 공용 키 3건 모두 공용 릴레이");
      Array.prototype.forEach.call(sharedRows, function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "🔗");
        assert.ok(row.querySelector(".bubble--theirs.bubble--bridge"));
        assert.ok(!row.querySelector(".bubble--pickle"), "source=pickle 이어도 피클AI 민트로 그리지 않습니다");
        assert.ok(!row.querySelector(".bubble--muse"), "source=muse 여도 메타 뮤즈 연보라로 그리지 않습니다");
        assert.ok(!row.querySelector(".bubble--mine"), "노란 말풍선으로 그리지 않습니다");
      });
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--pickle:not(.msg--typing)").length, 0);
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--muse:not(.msg--typing)").length, 0);
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--chatgpt:not(.msg--typing)").length, 0);

      /* 발신자는 시스템, 받는 대상은 target 배지로 분리 */
      const system = list.querySelectorAll(".msg--theirs.msg--relay:not(.msg--typing)");
      assert.strictEqual(system.length, 1, "relay 는 시스템");
      assert.strictEqual(system[0].querySelector(".msg-name").textContent, "시스템");
      assert.ok(system[0].querySelector(".bubble--theirs.bubble--relay"));
      assert.strictEqual(system[0].querySelector(".msg-target").textContent, "→ 피클", "수신자 배지는 발신자와 별도");

      /* 대시보드 피드에서도 같은 규칙: reply=bridge/api_key + source=dashboard-pickle → 공용 릴레이 */
      env.server.replies = [
        {
          id: "dash_shared_pickle",
          message: "피클에게 보낸 질문",
          reply: "피클 통로의 공용 키 답변",
          source: "dashboard-pickle",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "pickle",
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          created_at: isoAgo(6),
          replied_at: isoAgo(5)
        }
      ];
      env.doc.getElementById("tab-dashboard").click();
      await wait(60);
      env.doc.getElementById("dash-refresh").click();
      await wait(150);

      const feed = env.doc.getElementById("dash-feed");
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--bridge").length, 1, "대시보드에서도 공용 키 답변은 공용 릴레이");
      assert.strictEqual(feed.querySelector(".msg--theirs.msg--bridge .msg-name").textContent, "공용 릴레이");
      assert.strictEqual(feed.querySelectorAll(".msg--theirs.msg--pickle").length, 0, "source=dashboard-pickle 을 피클AI 발신자로 단정하지 않습니다");
      assert.strictEqual(feed.querySelector(".msg--mine .msg-sender").textContent, "대시보드 발신", "세션 질문의 발신자 이름표");
      assert.strictEqual(feed.querySelector(".msg--mine .chip").textContent, "🥒 피클AI에게", "수신 대상은 발신자와 분리된 칩");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------- 메타 뮤즈 인증 키 (MUSE_API_KEY · muse_key) */

  await test("공용 렌더러: muse_key·sender=muse 는 ✨ 뮤즈로 해석하고 공용 키(api_key·bridge)는 공용 릴레이로 유지한다", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      /* pm MUSE_API_KEY 계약: auth_kind=muse_key → sender/authenticated_source=muse */
      assert.strictEqual(chat.actorFor("muse", "muse_key"), "muse_key");
      assert.strictEqual(chat.actorFor(null, "muse_key"), "muse_key", "sender 가 비어도 auth_kind=muse_key 만으로 뮤즈");
      assert.strictEqual(chat.actorFor("muse", null), "muse_key", "auth_kind 가 비어도 서버 인증 sender=muse 만으로 뮤즈");
      assert.strictEqual(chat.actorFor("MUSE", "MUSE_KEY"), "muse_key", "대소문자는 무시합니다");
      /* 공용 키는 sender/muse 문자열이 있어도 절대 뮤즈로 단정하지 않습니다. */
      assert.strictEqual(chat.actorFor("bridge", "api_key"), "bridge");
      assert.strictEqual(chat.actorFor("muse", "api_key"), "bridge", "공용 키(api_key)로는 뮤즈를 사칭할 수 없습니다");
      assert.strictEqual(chat.actorFor(null, "api_key"), "bridge");
      assert.strictEqual(chat.actorFor("muse", "api_key") === "muse_key", false);

      assert.strictEqual(chat.senderIdFor({ sender: "muse", authKind: "muse_key", source: "dot" }), "muse_key");
      assert.strictEqual(chat.senderIdFor({ sender: "muse", authKind: "muse_key", source: "dashboard-dot" }), "muse_key");
      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "muse", replyAuthKind: "muse_key" }), "muse_key");
      assert.strictEqual(chat.replyIdFor({ reply: "x", repliedBy: "dot", replyAuthKind: "dot_key" }), "dot");
      assert.strictEqual(
        chat.replyIdFor({ reply: "x", repliedBy: "bridge", replyAuthKind: "api_key", source: "dashboard-dot" }),
        "bridge",
        "공용 키 답변은 여전히 공용 릴레이"
      );

      assert.strictEqual(chat.PARTNERS.muse_key.name, "✨ 뮤즈");
      assert.strictEqual(chat.PARTNERS.muse_key.avatar, "✨");
      assert.strictEqual(chat.PARTNERS.muse_key.key, "muse_key");
      assert.strictEqual(chat.PARTNERS.bridge.name, "공용 릴레이", "공용 키 배지 유지");
      assert.strictEqual(chat.PARTNERS.muse.name, "메타 뮤즈", "수신 대상 이름(메타 뮤즈)은 그대로");

      /* 뮤즈 → 닷: 수신 배지와 답변 수신 배지(닷 → 뮤즈) */
      assert.strictEqual(chat.targetLabel("dot"), "→ 닷");
      assert.strictEqual(chat.partnerFor({ target: "dot" }).key, "dot");
      assert.strictEqual(
        chat.replyTargetLabel({ sender: "muse", authKind: "muse_key", target: "dot" }),
        "→ 뮤즈",
        "닷이 답한 말풍선의 수신 배지는 뮤즈"
      );
      assert.strictEqual(
        chat.replyTargetLabel({ sender: "muse", authKind: "api_key", target: "dot" }),
        "→ 공용 릴레이",
        "공용 키로 보낸 요청에는 뮤즈 수신 배지를 붙이지 않습니다"
      );

      const css = fs.readFileSync(path.join(ROOT, "assets/styles.css"), "utf8");
      assert.ok(/\.bubble--theirs\.bubble--muse_key\s*\{[^}]*var\(--muse-soft\)/.test(css), "뮤즈 전용 말풍선 스타일");
      assert.ok(/\.msg-name--muse_key\s*\{/.test(css));
      assert.ok(/\.msg-avatar--muse_key\s*\{/.test(css));
      assert.ok(/\.bubble--theirs\.bubble--bridge\s*\{/.test(css), "공용 릴레이 스타일 유지");
      assert.ok(!/\.bubble--theirs\.bubble--muse_key\s*\{[^}]*var\(--shared-soft\)/.test(css), "뮤즈 배지는 공용 릴레이 색을 쓰지 않습니다");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: 뮤즈→닷 지시는 ✨ 뮤즈 → 닷으로 표시되고 닷 답변은 → 뮤즈로 이어지며 공용 키는 공용 릴레이로 남는다", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_muse_dot_pending",
          message: "[발신: 뮤즈 → 수신: 닷] 주간 점검 지시",
          reply: null,
          source: "dot",
          sender: "muse",
          authenticated_source: "muse",
          auth_kind: "muse_key",
          target: "dot",
          replied_by: null,
          reply_auth_kind: null,
          status: "pending",
          acked: false,
          created_at: isoAgo(12),
          replied_at: null
        },
        {
          id: "msg_muse_dot_done",
          message: "[발신: 뮤즈 → 수신: 닷] 점검 완료해줘",
          reply: "닷 처리 완료입니다.",
          source: "dot",
          sender: "muse",
          authenticated_source: "muse",
          auth_kind: "muse_key",
          target: "dot",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          status: "done",
          acked: true,
          created_at: isoAgo(10),
          replied_at: isoAgo(9)
        },
        {
          id: "msg_muse_post_report",
          message: "뮤즈 야간 보고입니다.",
          reply: "뮤즈 야간 보고입니다.",
          source: "muse",
          sender: "muse",
          authenticated_source: "muse",
          auth_kind: "muse_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(8),
          replied_at: isoAgo(8)
        },
        {
          id: "msg_legacy_bridge_dot",
          message: "[발신: 뮤즈 → 수신: 닷] 공용 키로 post 한 옛 지시",
          reply: "[발신: 뮤즈 → 수신: 닷] 공용 키로 post 한 옛 지시",
          source: "dashboard-dot",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(7),
          replied_at: isoAgo(7)
        },
        {
          id: "msg_forged_muse_sender",
          message: "공용 키인데 sender=muse 로 적힌 항목",
          reply: "공용 키인데 sender=muse 로 적힌 항목",
          source: "muse",
          sender: "muse",
          authenticated_source: "muse",
          auth_kind: "api_key",
          target: null,
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          created_at: isoAgo(6),
          replied_at: isoAgo(6)
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");

      /* 서버 인증 뮤즈(muse_key): ✨ 뮤즈 이름표 + 뮤즈 연보라 전용 말풍선 3건(대기 1·답변 1·보고 1) */
      const museRows = list.querySelectorAll(".msg--theirs.msg--muse_key:not(.msg--typing)");
      assert.strictEqual(museRows.length, 3, "muse_key 발신 말풍선 3건");
      Array.prototype.forEach.call(museRows, function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "✨ 뮤즈");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "✨");
        assert.ok(row.querySelector(".bubble--theirs.bubble--muse_key"));
        assert.ok(!row.querySelector(".bubble--bridge"), "공용 릴레이 말풍선으로 그리면 안 됩니다");
        assert.ok(!row.querySelector(".bubble--mine"), "노란 말풍선으로 그리면 안 됩니다");
      });
      assert.strictEqual(list.querySelectorAll(".msg--theirs.msg--muse:not(.msg--typing)").length, 0, "수신자용 muse 클래스로 그리지 않습니다");

      /* 뮤즈 → 닷: 이름표(✨ 뮤즈)와 수신 배지(→ 닷)가 한 줄에 나란히 붙습니다. */
      const pendingRow = museRows[0];
      assert.strictEqual(pendingRow.querySelector(".bubble").textContent, "[발신: 뮤즈 → 수신: 닷] 주간 점검 지시");
      assert.strictEqual(pendingRow.querySelector(".msg-target").textContent, "→ 닷");
      const pendingNameRow = pendingRow.querySelector(".msg-name-row").textContent;
      assert.ok(pendingNameRow.indexOf("✨ 뮤즈") !== -1 && pendingNameRow.indexOf("→ 닷") !== -1, "뮤즈 → 닷 표기");
      assert.ok(pendingNameRow.indexOf("✨ 뮤즈") < pendingNameRow.indexOf("→ 닷"), "발신 뮤즈 다음에 수신 닷");
      assert.strictEqual(museRows[1].querySelector(".msg-target").textContent, "→ 닷", "답변 완료 항목도 뮤즈 → 닷");

      /* 닷 답변 말풍선: 발신 닷 + 답변 수신 배지 → 뮤즈 */
      const dotRows = list.querySelectorAll(".msg--theirs.msg--dot:not(.msg--typing)");
      assert.strictEqual(dotRows.length, 1, "닷 답변 말풍선 1건");
      assert.strictEqual(dotRows[0].querySelector(".msg-name").textContent, "닷");
      assert.strictEqual(dotRows[0].querySelector(".bubble").textContent, "닷 처리 완료입니다.");
      assert.strictEqual(dotRows[0].querySelector(".msg-target").textContent, "→ 뮤즈", "닷 답변의 수신 배지는 → 뮤즈");

      /* 레거시 공용 키(post·source=dashboard-dot)와 api_key 사칭은 계속 공용 릴레이(🔗) */
      const bridgeRows = list.querySelectorAll(".msg--theirs.msg--bridge:not(.msg--typing)");
      assert.strictEqual(bridgeRows.length, 2, "공용 키 2건(레거시 post + api_key 사칭)");
      Array.prototype.forEach.call(bridgeRows, function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.strictEqual(row.querySelector(".msg-avatar").textContent, "🔗");
        assert.ok(row.querySelector(".bubble--theirs.bubble--bridge"));
        assert.ok(!row.querySelector(".bubble--muse_key"), "공용 키를 뮤즈로 단정하지 않습니다");
        assert.strictEqual(row.querySelector(".msg-target"), null, "post 항목(target=null)에는 수신 배지 없음");
      });
    } finally {
      env.win.close();
    }
  });

  await test("대시보드: 뮤즈→닷 요청과 닷 답변이 ✨ 뮤즈 → 닷 · 닷 → 뮤즈로 표시되고 공용 키 레거시는 공용 릴레이로 남는다", async function () {
    const env = await createEnv();
    try {
      env.server.replies = [
        {
          id: "dash_muse_dot",
          message: "닷에게 업무 지시",
          reply: "닷 처리 결과입니다.",
          source: "dot",
          sender: "muse",
          authenticated_source: "muse",
          auth_kind: "muse_key",
          target: "dot",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          status: "done",
          acked: false,
          created_at: isoAgo(4),
          replied_at: isoAgo(3)
        },
        {
          id: "dash_bridge_legacy",
          message: "공용 키로 보낸 옛 지시",
          reply: "공용 키로 남은 옛 답변",
          source: "dashboard-dot",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: null,
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          acked: false,
          created_at: isoAgo(2),
          replied_at: isoAgo(1)
        }
      ];
      env.doc.getElementById("tab-dashboard").click();
      await wait(60);
      env.doc.getElementById("dash-refresh").click();
      await wait(150);

      const feed = env.doc.getElementById("dash-feed");
      const museRows = feed.querySelectorAll(".msg--theirs.msg--muse_key");
      assert.strictEqual(museRows.length, 1, "대시보드 뮤즈 질문 말풍선 1건");
      assert.strictEqual(museRows[0].querySelector(".msg-name").textContent, "✨ 뮤즈");
      assert.strictEqual(museRows[0].querySelector(".msg-target").textContent, "→ 닷");
      assert.ok(museRows[0].querySelector(".bubble--theirs.bubble--muse_key"));

      const dotRows = feed.querySelectorAll(".msg--theirs.msg--dot");
      assert.strictEqual(dotRows.length, 1, "대시보드 닷 답변 말풍선 1건");
      assert.strictEqual(dotRows[0].querySelector(".msg-name").textContent, "닷");
      assert.strictEqual(dotRows[0].querySelector(".msg-target").textContent, "→ 뮤즈");

      const bridgeRows = feed.querySelectorAll(".msg--theirs.msg--bridge");
      assert.strictEqual(bridgeRows.length, 2, "공용 키 질문·답변 모두 공용 릴레이");
      Array.prototype.forEach.call(bridgeRows, function (row) {
        assert.strictEqual(row.querySelector(".msg-name").textContent, "공용 릴레이");
        assert.ok(row.querySelector(".bubble--theirs.bubble--bridge"));
        assert.ok(!row.querySelector(".bubble--muse_key"));
      });
      assert.strictEqual(feed.querySelector(".msg--mine"), null, "뮤즈·닷 항목은 대시보드 발신 노란 말풍선이 아닙니다");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------- 읽음 표시 (read_at / read_by) */

  await test("읽음 표시: 모든 상태(pending·done·기타)와 incoming/outgoing 말풍선에 읽음 · {표시명} · KST 시각 또는 읽음 기록 없음 배지를 같은 위치에 표시한다", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      /* 기준 시각: 2027-01-01 03:54Z = KST 2027-01-01 12:54 */
      const now = new Date("2027-01-01T03:54:00.000Z");

      /* KST 시각 표기: 오늘(KST)은 HH:mm, 날짜가 다르면 MM/DD HH:mm */
      assert.strictEqual(chat.kstShortLabel("2027-01-01T01:20:00.000Z", now), "10:20", "KST 오늘은 HH:mm");
      assert.strictEqual(
        chat.kstShortLabel("2026-12-31T16:30:00.000Z", now),
        "01:30",
        "UTC 날짜가 달라도 KST로는 오늘(2027-01-01 01:30)이면 HH:mm만"
      );
      assert.strictEqual(
        chat.kstShortLabel("2026-12-31T14:59:00.000Z", now),
        "12/31 23:59",
        "KST 날짜가 오늘과 다르면 MM/DD HH:mm"
      );

      /* 경과 시간: 10분 미만은 표시 없음, 이후 분/시간/일 단위 */
      assert.strictEqual(chat.readElapsedLabel("2027-01-01T03:45:00.000Z", now), "", "9분은 임계치 미만");
      assert.strictEqual(chat.readElapsedLabel("2027-01-01T03:44:00.000Z", now), "10분 경과");
      assert.strictEqual(chat.readElapsedLabel("2027-01-01T03:24:00.000Z", now), "30분 경과");
      assert.strictEqual(chat.readElapsedLabel("2027-01-01T00:54:00.000Z", now), "3시간 경과");
      assert.strictEqual(chat.readElapsedLabel("2026-12-30T03:54:00.000Z", now), "2일 경과");
      assert.strictEqual(chat.readElapsedLabel("2027-01-01T04:00:00.000Z", now), "", "미래 시각은 경과 없음");

      /* 상태 규칙: pending·done·sending·failed 모두 read_at 있으면 읽음 배지, 없으면 읽음 기록 없음.
       * 답변 완료(done)만으로 읽음 시각·주체를 지어내지 않습니다. */
      const noneNull = chat.readReceiptState({ status: "pending", readAt: null, readBy: null });
      assert.strictEqual(noneNull.key, "none");
      assert.strictEqual(noneNull.text, "읽음 기록 없음");
      const noneLegacy = chat.readReceiptState({ status: "pending" });
      assert.strictEqual(noneLegacy.key, "none");
      assert.strictEqual(noneLegacy.text, "읽음 기록 없음", "레거시 필드 누락도 읽음 기록 없음");
      assert.strictEqual(noneLegacy.text.indexOf("미열람"), -1);

      const readState = chat.readReceiptState(
        { status: "pending", readAt: "2027-01-01T03:50:00.000Z", readBy: "sryan", readAuthKind: "sryan_key" },
        now
      );
      assert.strictEqual(readState.key, "read");
      assert.strictEqual(readState.text, "읽음 · 피클(Sryan) · 12:50 (처리 대기)");
      assert.strictEqual(
        chat.readReceiptState(
          { status: "pending", readAt: "2027-01-01T03:50:00.000Z", readBy: "sryan", readAuthKind: "sryan_backup_key" },
          now
        ).text,
        "읽음 · 피클(Sryan·백업) · 12:50 (처리 대기)"
      );
      assert.strictEqual(
        chat.readReceiptState({ status: "pending", readAt: "2027-01-01T03:50:00.000Z", readBy: "dot", readAuthKind: "dot_key" }, now).text,
        "읽음 · 닷 · 12:50 (처리 대기)"
      );
      assert.strictEqual(
        chat.readReceiptState({ status: "pending", readAt: "2027-01-01T03:50:00.000Z", readBy: "muse", readAuthKind: "muse_key" }, now).text,
        "읽음 · ✨ 뮤즈 · 12:50 (처리 대기)"
      );
      assert.strictEqual(
        chat.readReceiptState({ status: "pending", readAt: "2027-01-01T03:50:00.000Z", readBy: "chatgpt", readAuthKind: "codex_key" }, now).text,
        "읽음 · Codex · 12:50 (처리 대기)"
      );
      /* 날짜가 다르면 MM/DD HH:mm, 오래 대기하면 같은 배지 안에 경과 시간 */
      assert.strictEqual(
        chat.readReceiptState({ status: "pending", readAt: "2026-12-31T14:59:00.000Z", readBy: "sryan", readAuthKind: "sryan_key" }, now).text,
        "읽음 · 피클(Sryan) · 12/31 23:59 (처리 대기 · 12시간 경과)"
      );
      assert.strictEqual(
        chat.readReceiptState({ status: "pending", readAt: "2027-01-01T03:24:00.000Z", readBy: "sryan", readAuthKind: "sryan_key" }, now).text,
        "읽음 · 피클(Sryan) · 12:24 (처리 대기 · 30분 경과)"
      );
      assert.strictEqual(
        chat.readReceiptState({ status: "pending", readAt: "2027-01-01T03:50:00.000Z", readBy: "sryan", readAuthKind: "sryan_key" }, now).text,
        "읽음 · 피클(Sryan) · 12:50 (처리 대기)",
        "10분 미만은 경과 시간 없이 처리 대기만"
      );

      /* 완료(done): read_at/read_by 가 있으면 같은 형식에서 "(처리 대기)"만 뺀다. */
      const doneRead = chat.readReceiptState(
        { status: "done", readAt: "2027-01-01T01:20:00.000Z", readBy: "sryan", readAuthKind: "sryan_key" },
        now
      );
      assert.strictEqual(doneRead.key, "read");
      assert.strictEqual(doneRead.text, "읽음 · 피클(Sryan) · 10:20");
      assert.strictEqual(doneRead.text.indexOf("처리 대기"), -1, "완료 항목에 처리 대기를 붙이지 않습니다");
      assert.strictEqual(
        chat.readReceiptState({ status: "done", readAt: "2027-01-01T03:50:00.000Z", readBy: "dot", readAuthKind: "dot_key" }, now).text,
        "읽음 · 닷 · 12:50"
      );
      /* read_at 만 있고 주체가 없으면 시각은 사실대로, 주체는 확인 불가 */
      assert.strictEqual(
        chat.readReceiptState({ status: "done", readAt: "2027-01-01T03:50:00.000Z", readBy: null, readAuthKind: null }, now).text,
        "읽음 · 확인 불가 · 12:50"
      );
      /* 완료·실패·전송 중이라도 read_at 이 없으면 읽음 기록 없음 (완료 기준 가짜 시각·주체 금지) */
      [
        { status: "done", readAt: null, readBy: null },
        { status: "done" },
        { status: "failed", readAt: null, readBy: null },
        { status: "sending" }
      ].forEach(function (pair) {
        const st = chat.readReceiptState(pair, now);
        assert.strictEqual(st.key, "none", JSON.stringify(pair));
        assert.strictEqual(st.text, "읽음 기록 없음", JSON.stringify(pair));
      });
      assert.strictEqual(chat.readReceiptState(null), null);

      /* ② 답변 완료 표시(stateLabel)는 읽음(read_at)과 분리: pair.reply && acked → "답변 완료", 미확인 → "답변 도착" */
      assert.strictEqual(chat.stateLabel({ status: "done", reply: "답", acked: true, readAt: null }), "답변 완료");
      assert.strictEqual(chat.stateLabel({ status: "done", reply: "답", acked: true }), "답변 완료");
      assert.strictEqual(chat.stateLabel({ status: "done", reply: "답", acked: false }), "답변 도착");
      assert.strictEqual(chat.stateLabel({ status: "pending", reply: null, acked: false }), "답변 대기");
      assert.strictEqual(chat.stateLabel({ status: "sending", reply: null }), "보내는 중");
      assert.strictEqual(chat.stateLabel({ status: "failed", reply: null }), "전송 실패");
      assert.notStrictEqual(chat.stateLabel({ status: "done", reply: "답", acked: true }), "읽음", "완료 표시를 읽음으로 쓰지 않습니다");

      /* ③ invalid read_at(NaN 등 파싱 불가 문자열)은 읽음 기록 없음으로 처리 */
      ["not-a-date", "2027-13-40T99:99:99Z", "abc", ""].forEach(function (bad) {
        const st = chat.readReceiptState({ status: "done", readAt: bad, readBy: "sryan", readAuthKind: "sryan_key" }, now);
        assert.strictEqual(st.key, "none", "invalid read_at: " + JSON.stringify(bad));
        assert.strictEqual(st.text, "읽음 기록 없음", "invalid read_at: " + JSON.stringify(bad));
      });
      /* 유효한 read_at 인데 주체가 없거나 알 수 없는 값이면 확인 불가 */
      assert.strictEqual(
        chat.readReceiptState({ status: "pending", readAt: "2027-01-01T03:50:00.000Z", readBy: "", readAuthKind: "" }, now).text,
        "읽음 · 확인 불가 · 12:50 (처리 대기)"
      );
      assert.strictEqual(
        chat.readReceiptState({ status: "done", readAt: "2027-01-01T03:50:00.000Z", readBy: "who-knows", readAuthKind: "odd_kind" }, now).text,
        "읽음 · 확인 불가 · 12:50"
      );

      /* ① 답변 말풍선은 원 지시 읽음을 복제하지 않는다 — 별도 답변 읽음 기록 없음 */
      const replyState = chat.readReceiptState(
        { status: "done", reply: "답", acked: true, readAt: "2027-01-01T03:50:00.000Z", readBy: "sryan", readAuthKind: "sryan_key" },
        now,
        "reply"
      );
      assert.strictEqual(replyState.key, "none");
      assert.strictEqual(replyState.text, "답변 읽음 기록 없음");
      assert.strictEqual(chat.readReceiptState(null, now, "reply").text, "답변 읽음 기록 없음");
      /* 회의 중계 줄은 "중계 읽음" 으로 구분 */
      assert.strictEqual(
        chat.readReceiptState({ status: "done", readAt: "2027-01-01T03:50:00.000Z", readBy: "bridge", readAuthKind: "api_key" }, now, "relay").text,
        "중계 읽음 · 공용 릴레이 · 12:50"
      );
      assert.strictEqual(
        chat.readReceiptState({ status: "done", readAt: null }, now, "relay").text,
        "중계 읽음 기록 없음"
      );

      /* 화면 렌더링(에이전트 채팅방 = 전체 피드): 모든 상태·방향의 말풍선에 같은 위치로 배지가 붙는다.
       *   - incoming(theirs): 이름 줄(.msg-name-row)의 이름·수신 배지 뒤
       *   - outgoing(mine) : 메타 줄(.msg-meta-line)의 수신 칩·상태 문구 뒤
       *   - 회의 2턴 이후 중계 줄(.relay-row): 중계 배지·시각 뒤 */
      const readAtRecent = new Date(Date.now() - 2 * 60000).toISOString();
      const readAtLong = new Date(Date.now() - 30 * 60000).toISOString();
      const readAtDone = new Date(Date.now() - 45 * 60000).toISOString();
      const readAtOut = new Date(Date.now() - 39 * 60000).toISOString();
      const readAtMeeting = new Date(Date.now() - 35 * 60000).toISOString();
      env.server.feed = [
        {
          id: "msg_rr_none_null",
          message: "읽음 기록이 없는 지시(read_at null)",
          reply: null,
          source: "sryan",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "sryan",
          status: "pending",
          acked: false,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(50),
          replied_at: null
        },
        {
          id: "msg_rr_legacy",
          message: "읽음 필드가 없는 레거시 지시",
          reply: null,
          source: "sryan",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "sryan",
          status: "pending",
          acked: false,
          created_at: isoAgo(49),
          replied_at: null
        },
        {
          id: "msg_rr_read",
          message: "피클(Sryan)이 읽은 지시",
          reply: null,
          source: "sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          status: "pending",
          acked: false,
          read_at: readAtRecent,
          read_by: "sryan",
          read_auth_kind: "sryan_key",
          created_at: isoAgo(48),
          replied_at: null
        },
        {
          id: "msg_rr_read_long",
          message: "백업 키가 읽고 오래 대기 중인 지시",
          reply: null,
          source: "sryan",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "sryan",
          status: "pending",
          acked: false,
          read_at: readAtLong,
          read_by: "sryan",
          read_auth_kind: "sryan_backup_key",
          created_at: isoAgo(47),
          replied_at: null
        },
        {
          id: "msg_rr_done",
          message: "이미 완료된 지시",
          reply: "처리 완료했습니다.",
          source: "sryan",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: true,
          read_at: readAtDone,
          read_by: "sryan",
          read_auth_kind: "sryan_key",
          created_at: isoAgo(46),
          replied_at: isoAgo(45)
        },
        {
          id: "msg_rr_done_noread",
          message: "읽음 기록 없이 완료된 지시",
          reply: "읽음 기록이 없는 답변",
          source: "sryan",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: true,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(44),
          replied_at: isoAgo(43)
        },
        {
          id: "msg_rr_done_legacy",
          message: "레거시 완료 지시",
          reply: "레거시 완료 답변",
          source: "sryan",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: true,
          created_at: isoAgo(42),
          replied_at: isoAgo(41)
        },
        {
          id: "msg_rr_out_done",
          message: "닷에게 보낸 완료 지시",
          reply: "닷 답변입니다.",
          source: "dashboard-dot",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "dot",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          status: "done",
          acked: true,
          read_at: readAtOut,
          read_by: "dot",
          read_auth_kind: "dot_key",
          created_at: isoAgo(40),
          replied_at: isoAgo(38)
        },
        {
          id: "msg_rr_failed",
          message: "전송에 실패한 지시",
          reply: null,
          source: "dashboard-sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          status: "failed",
          acked: false,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(37),
          replied_at: null
        },
        {
          id: "msg_rr_sending",
          message: "보내는 중인 지시",
          reply: null,
          source: "dashboard-sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          status: "sending",
          acked: false,
          created_at: isoAgo(36),
          replied_at: null
        },
        {
          id: "msg_rr_meeting2",
          message: "[자동 회의 2/4] 주제: 읽음 표시 회의",
          reply: "2턴 답변입니다.",
          source: "pickle",
          sender: "relay",
          authenticated_source: "relay",
          auth_kind: "relay",
          target: "pickle",
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          acked: true,
          read_at: readAtMeeting,
          read_by: "bridge",
          read_auth_kind: "api_key",
          created_at: isoAgo(35),
          replied_at: isoAgo(34),
          meeting_id: "mtg_rr",
          topic: "읽음 표시 회의",
          turn_index: 2,
          max_turns: 4,
          turns_left: 2
        }
      ];
      const expectedRecent =
        "읽음 · 피클(Sryan) · " + chat.kstShortLabel(readAtRecent) + " (처리 대기)";
      const expectedLong =
        "읽음 · 피클(Sryan·백업) · " + chat.kstShortLabel(readAtLong) + " (처리 대기 · " +
        chat.readElapsedLabel(readAtLong) + ")";
      const expectedDone = "읽음 · 피클(Sryan) · " + chat.kstShortLabel(readAtDone);
      const expectedOut = "읽음 · 닷 · " + chat.kstShortLabel(readAtOut);
      const expectedMeetingRelay = "중계 읽음 · 공용 릴레이 · " + chat.kstShortLabel(readAtMeeting);
      const REPLY_NONE = "답변 읽음 기록 없음";

      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      function rowsForBubble(text) {
        return Array.prototype.filter.call(list.querySelectorAll(".msg"), function (row) {
          const bubble = row.querySelector(".bubble");
          return bubble && bubble.textContent === text;
        });
      }
      function receiptForBubble(text) {
        const rows = rowsForBubble(text);
        assert.strictEqual(rows.length, 1, "말풍선 1건: " + text + " (실제 " + rows.length + ")");
        return rows[0].querySelector(".msg-read-receipt");
      }

      /* incoming(theirs) — 이름 줄 안, 이름표·수신 배지 뒤 */
      const noneRow = receiptForBubble("읽음 기록이 없는 지시(read_at null)");
      assert.ok(noneRow, "pending read_at null 말풍선에 읽음 배지가 있어야 합니다");
      assert.strictEqual(noneRow.textContent, "읽음 기록 없음");
      assert.ok(noneRow.classList.contains("msg-read-receipt--none"));
      assert.ok(noneRow.parentNode.classList.contains("msg-name-row"), "incoming 배지는 이름 줄에 붙습니다");
      assert.strictEqual(receiptForBubble("읽음 필드가 없는 레거시 지시").textContent, "읽음 기록 없음");

      /* outgoing(mine) — 메타 줄 안, 수신 칩·상태 문구 뒤 */
      const mineRow = rowsForBubble("피클(Sryan)이 읽은 지시")[0];
      assert.ok(mineRow && mineRow.classList.contains("msg--mine"), "대시보드 발신 지시 말풍선이 있어야 합니다");
      assert.strictEqual(mineRow.querySelector(".msg-state").textContent, "답변 대기", "기존 답변 대기 표시 유지");
      const mineReceipt = mineRow.querySelector(".msg-meta-line .msg-read-receipt");
      assert.ok(mineReceipt, "outgoing 배지는 메타 줄에 붙습니다");
      assert.strictEqual(mineReceipt.textContent, expectedRecent);
      assert.strictEqual(receiptForBubble("백업 키가 읽고 오래 대기 중인 지시").textContent, expectedLong);

      /* 완료(done) + read_at 있음: 원 지시 말풍선에만 실제 읽음(처리 대기 없음), 답변 말풍선은 답변 읽음 기록 없음 */
      const doneRequest = receiptForBubble("이미 완료된 지시");
      assert.ok(doneRequest, "완료 원 지시 말풍선에 읽음 배지가 있어야 합니다");
      assert.strictEqual(doneRequest.textContent, expectedDone, "완료 원 지시는 처리 대기 없이 읽음 · 표시명 · 시각");
      assert.strictEqual(doneRequest.textContent.indexOf("처리 대기"), -1, "완료 항목에 처리 대기를 붙이지 않습니다");
      assert.ok(doneRequest.classList.contains("msg-read-receipt--read"));
      const doneReply = receiptForBubble("처리 완료했습니다.");
      assert.ok(doneReply, "완료 답변 말풍선에도 읽음 상태 배지가 있어야 합니다");
      assert.strictEqual(doneReply.textContent, REPLY_NONE, "답변 말풍선에 원 지시 읽음을 복제하지 않습니다");
      assert.strictEqual(doneReply.textContent.indexOf("읽음 · "), -1, "답변 말풍선에 읽음 시각·주체를 붙이지 않습니다");
      assert.ok(doneReply.classList.contains("msg-read-receipt--none"));

      /* 완료(done) + read_at 없음(null·레거시): 원 지시는 읽음 기록 없음, 답변은 답변 읽음 기록 없음 */
      [
        ["읽음 기록 없이 완료된 지시", "읽음 기록 없음"],
        ["읽음 기록이 없는 답변", REPLY_NONE],
        ["레거시 완료 지시", "읽음 기록 없음"],
        ["레거시 완료 답변", REPLY_NONE]
      ].forEach(function (entry) {
        const badge = receiptForBubble(entry[0]);
        assert.ok(badge, "완료 말풍선에 읽음 상태 배지가 있어야 합니다: " + entry[0]);
        assert.strictEqual(badge.textContent, entry[1], "완료만으로 읽음을 지어내지 않습니다: " + entry[0]);
        assert.strictEqual(badge.textContent.indexOf("읽음 · "), -1, "가짜 읽음 시각·주체 금지: " + entry[0]);
        assert.ok(badge.classList.contains("msg-read-receipt--none"));
      });

      /* outgoing 완료: 노란 말풍선은 메타 줄에 실제 읽음, 닷 답변 말풍선은 이름 줄에 답변 읽음 기록 없음 */
      const outMine = rowsForBubble("닷에게 보낸 완료 지시")[0];
      assert.ok(outMine && outMine.classList.contains("msg--mine"));
      assert.strictEqual(outMine.querySelector(".msg-meta-line .msg-read-receipt").textContent, expectedOut);
      assert.strictEqual(outMine.querySelector(".msg-state").textContent, "답변 완료", "완료 표시는 읽음이 아니라 답변 완료");
      const outReply = rowsForBubble("닷 답변입니다.")[0];
      assert.ok(outReply && outReply.classList.contains("msg--theirs") && outReply.classList.contains("msg--dot"));
      assert.strictEqual(outReply.querySelector(".msg-name-row .msg-read-receipt").textContent, REPLY_NONE, "닷 답변 말풍선은 답변 읽음 기록 없음");
      assert.strictEqual(outReply.querySelector(".msg-target").textContent, "→ 대시보드 발신", "기존 답변 수신 배지 유지");

      /* 기타 상태(failed · sending)도 같은 위치에 읽음 기록 없음 */
      const failedMine = rowsForBubble("전송에 실패한 지시")[0];
      assert.ok(failedMine && failedMine.classList.contains("msg--mine") && failedMine.classList.contains("is-failed"));
      assert.strictEqual(failedMine.querySelector(".msg-state").textContent, "전송 실패");
      assert.strictEqual(failedMine.querySelector(".msg-meta-line .msg-read-receipt").textContent, "읽음 기록 없음");
      const sendingMine = rowsForBubble("보내는 중인 지시")[0];
      assert.ok(sendingMine && sendingMine.classList.contains("msg--mine"));
      assert.strictEqual(sendingMine.querySelector(".msg-state").textContent, "보내는 중");
      assert.strictEqual(sendingMine.querySelector(".msg-meta-line .msg-read-receipt").textContent, "읽음 기록 없음");

      /* 회의 2턴 이후 중계 줄은 "중계 읽음 · …", 2턴 답변 말풍선은 답변 읽음 기록 없음 */
      const relayReceipt = list.querySelector(".relay-row .msg-read-receipt");
      assert.ok(relayReceipt, "중계 줄에 읽음 배지가 있어야 합니다");
      assert.strictEqual(relayReceipt.textContent, expectedMeetingRelay);
      assert.strictEqual(relayReceipt.textContent.indexOf("중계 읽음 · "), 0, "중계 줄은 원 지시 읽음과 구분된 중계 읽음으로 표시");
      assert.strictEqual(receiptForBubble("2턴 답변입니다.").textContent, REPLY_NONE);

      /* 전체 배지: 말풍선마다 1개(총 16개), 금지 문구·잘못된 클래스 없음 */
      const badges = list.querySelectorAll(".msg-read-receipt");
      assert.strictEqual(badges.length, 16, "모든 항목의 말풍선·중계 줄에 1개씩 총 16개");
      assert.ok(
        Array.prototype.every.call(badges, function (el) {
          const t = el.textContent;
          return (
            t === "읽음 기록 없음" ||
            t === REPLY_NONE ||
            t.indexOf("읽음 · ") === 0 ||
            t.indexOf("중계 읽음 · ") === 0
          );
        }),
        "배지 문구는 읽음 기록 없음 · 답변 읽음 기록 없음 · 읽음 · · 중계 읽음 · 형식뿐입니다"
      );
      assert.strictEqual(list.querySelector(".msg-read-receipt--unread"), null, "미열람 배지 없음");
      assert.strictEqual(list.querySelector(".msg-read-receipt--unknown"), null, "읽음 미확인 배지 없음");
      assert.strictEqual(list.textContent.indexOf("미열람"), -1, "미열람 문구 금지");
      assert.ok(list.querySelector(".msg-read-receipt--read"), "읽음 배지 클래스");
      assert.ok(list.querySelector(".msg-read-receipt--none"), "읽음 기록 없음 배지 클래스");

      /* UI 자동 새로고침은 읽음 API를 절대 호출하지 않습니다. */
      env.doc.getElementById("agent-refresh").click();
      await wait(80);
      const readCalls = env.calls.filter(function (call) {
        return call.pathname === "/api/muse-chat/read" || String(call.search || "").indexOf("mark_read") !== -1;
      });
      assert.strictEqual(readCalls.length, 0, "UI는 읽음 API를 호출하면 안 됩니다");
    } finally {
      env.win.close();
    }
  });

  await test("읽음 표시: 대시보드 자동 새로고침은 읽음 API를 호출하지 않고, 방금 보낸 pending 항목은 읽음 기록 없음으로 둔다(허위 읽음 금지)", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const select = env.doc.getElementById("target-select");
      select.value = "sryan";
      fire(win, select, "change");
      type(win, env.doc.getElementById("dash-input"), "서브 피클에게 보내는 지시");
      submit(win, env.doc.getElementById("dash-composer"));
      await wait(60);

      const feed = env.doc.getElementById("dash-feed");
      const badge = feed.querySelector(".msg-read-receipt");
      assert.ok(badge, "보낸 pending 지시에 읽음 상태 배지가 있어야 합니다");
      assert.strictEqual(badge.textContent, "읽음 기록 없음", "전송 응답만으로는 읽음을 추정하지 않습니다(허위 읽음 금지)");
      assert.ok(badge.classList.contains("msg-read-receipt--none"));
      assert.ok(badge.parentNode.classList.contains("msg-meta-line"), "outgoing 배지는 메타 줄에 붙습니다");

      const sentReadAt = isoAgo(1);
      env.server.replies = [
        {
          id: "msg_sent_1",
          message: "서브 피클에게 보내는 지시",
          reply: "처리했습니다.",
          source: "sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: false,
          read_at: sentReadAt,
          read_by: "sryan",
          read_auth_kind: "sryan_key",
          created_at: isoAgo(2),
          replied_at: isoAgo(1)
        },
        {
          id: "msg_rr_dash_done_noread",
          message: "읽음 기록 없이 완료된 지시",
          reply: "읽음 기록이 없는 답변",
          source: "sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: false,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(4),
          replied_at: isoAgo(3)
        }
      ];
      env.doc.getElementById("dash-refresh").click();
      await wait(120);

      const chat = win.PM.chat;
      const expectedDone = "읽음 · 피클(Sryan) · " + chat.kstShortLabel(sentReadAt);
      function dashRowsForBubble(text) {
        return Array.prototype.filter.call(feed.querySelectorAll(".msg"), function (row) {
          const bubble = row.querySelector(".bubble");
          return bubble && bubble.textContent === text;
        });
      }

      /* 방금 보낸 pending 항목이 완료 답변과 함께 read_at/read_by 를 받으면, 대시보드 갱신에서도
       * 기존 항목의 읽음 기록을 서버 값으로 반영해 완료 말풍선에 같은 형식으로 표시합니다. */
      const sentMine = dashRowsForBubble("서브 피클에게 보내는 지시")[0];
      assert.ok(sentMine && sentMine.classList.contains("msg--mine"));
      assert.strictEqual(sentMine.querySelector(".msg-meta-line .msg-read-receipt").textContent, expectedDone);
      assert.strictEqual(sentMine.querySelector(".msg-state").textContent, "답변 완료", "완료 표시는 읽음이 아니라 답변 완료");
      const sentReply = dashRowsForBubble("처리했습니다.")[0];
      assert.ok(sentReply && sentReply.classList.contains("msg--theirs"));
      assert.strictEqual(sentReply.querySelector(".msg-name-row .msg-read-receipt").textContent, "답변 읽음 기록 없음", "답변 말풍선은 답변 읽음 기록 없음");
      assert.strictEqual(sentReply.querySelector(".msg-read-receipt").textContent.indexOf("처리 대기"), -1);
      assert.strictEqual(sentReply.querySelector(".msg-read-receipt").textContent.indexOf("읽음 · "), -1);

      /* 완료됐지만 read_at 이 없는 항목: 원 지시는 읽음 기록 없음, 답변은 답변 읽음 기록 없음(가짜 시각·주체 금지) */
      [
        ["읽음 기록 없이 완료된 지시", "읽음 기록 없음"],
        ["읽음 기록이 없는 답변", "답변 읽음 기록 없음"]
      ].forEach(function (entry) {
        const rows = dashRowsForBubble(entry[0]);
        assert.strictEqual(rows.length, 1, "대시보드 말풍선 1건: " + entry[0]);
        const receipt = rows[0].querySelector(".msg-read-receipt");
        assert.ok(receipt, "완료 말풍선에도 읽음 상태 배지: " + entry[0]);
        assert.strictEqual(receipt.textContent, entry[1], "완료만으로 읽음을 지어내지 않습니다: " + entry[0]);
        assert.strictEqual(receipt.textContent.indexOf("읽음 · "), -1);
      });
      assert.strictEqual(feed.querySelectorAll(".msg-read-receipt").length, 4, "대시보드 말풍선 4개에 각각 1개");

      const readCalls = env.calls.filter(function (call) {
        return call.pathname === "/api/muse-chat/read" || String(call.search || "").indexOf("mark_read") !== -1;
      });
      assert.strictEqual(readCalls.length, 0, "대시보드 새로고침도 읽음 API를 부르지 않습니다");
      const pendingCalls = env.calls.filter(function (call) {
        return call.pathname === "/api/muse-chat/pending";
      });
      assert.strictEqual(pendingCalls.length, 0, "UI는 pending 폴링을 하지 않습니다");
    } finally {
      env.win.close();
    }
  });

  await test("읽음 표시: 같은 항목이 전체 피드(에이전트 채팅방)와 비서실(대시보드)에서 같은 문구·클래스·위치로 표시된다", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      const readAtA = isoAgo(5);
      const readAtB = isoAgo(7);
      const shared = [
        {
          id: "msg_par_pending_read",
          message: "공통 대기 읽음",
          reply: null,
          source: "dashboard-sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          status: "pending",
          acked: false,
          read_at: readAtA,
          read_by: "sryan",
          read_auth_kind: "sryan_key",
          created_at: isoAgo(10),
          replied_at: null
        },
        {
          id: "msg_par_pending_none",
          message: "공통 대기 기록없음",
          reply: null,
          source: "sryan",
          sender: "dot",
          authenticated_source: "dot",
          auth_kind: "dot_key",
          target: "sryan",
          status: "pending",
          acked: false,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(9),
          replied_at: null
        },
        {
          id: "msg_par_done_read",
          message: "공통 완료 읽음",
          reply: "공통 완료 읽음 답변",
          source: "dot",
          sender: "dot",
          authenticated_source: "dot",
          auth_kind: "dot_key",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: true,
          read_at: readAtB,
          read_by: "dot",
          read_auth_kind: "dot_key",
          created_at: isoAgo(8),
          replied_at: isoAgo(7)
        },
        {
          id: "msg_par_done_none",
          message: "공통 완료 기록없음",
          reply: "공통 완료 기록없음 답변",
          source: "dot",
          sender: "dot",
          authenticated_source: "dot",
          auth_kind: "dot_key",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: true,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(6),
          replied_at: isoAgo(5)
        }
      ];
      env.server.feed = shared;
      env.server.replies = shared;

      function collect(container) {
        const out = {};
        Array.prototype.forEach.call(container.querySelectorAll(".msg"), function (row) {
          const bubble = row.querySelector(".bubble");
          const badge = row.querySelector(".msg-read-receipt");
          if (!bubble || !badge) return;
          out[bubble.textContent] = {
            text: badge.textContent,
            read: badge.classList.contains("msg-read-receipt--read"),
            none: badge.classList.contains("msg-read-receipt--none"),
            anchor: badge.parentNode.classList.contains("msg-name-row")
              ? "name-row"
              : badge.parentNode.classList.contains("msg-meta-line")
                ? "meta-line"
                : "other"
          };
        });
        return out;
      }

      env.doc.getElementById("tab-agent").click();
      await wait(120);
      const agentView = collect(env.doc.getElementById("agent-list"));

      env.doc.getElementById("tab-dashboard").click();
      env.doc.getElementById("dash-refresh").click();
      await wait(150);
      const dashView = collect(env.doc.getElementById("dash-feed"));

      assert.deepStrictEqual(Object.keys(agentView).sort(), Object.keys(dashView).sort(), "두 화면에 같은 말풍선 집합");
      assert.deepStrictEqual(dashView, agentView, "전체 피드와 비서실의 읽음 배지 문구·클래스·위치가 같아야 합니다");
      assert.strictEqual(
        agentView["공통 대기 읽음"].text,
        "읽음 · 피클(Sryan) · " + chat.kstShortLabel(readAtA) + " (처리 대기)"
      );
      assert.strictEqual(agentView["공통 대기 읽음"].anchor, "meta-line", "outgoing 배지 위치");
      assert.strictEqual(agentView["공통 대기 기록없음"].text, "읽음 기록 없음");
      assert.strictEqual(agentView["공통 대기 기록없음"].anchor, "name-row", "incoming 배지 위치");
      assert.strictEqual(agentView["공통 완료 읽음"].text, "읽음 · 닷 · " + chat.kstShortLabel(readAtB));
      assert.strictEqual(agentView["공통 완료 읽음 답변"].text, "답변 읽음 기록 없음", "답변 말풍선은 원 지시 읽음을 복제하지 않습니다");
      assert.strictEqual(agentView["공통 완료 기록없음"].text, "읽음 기록 없음");
      assert.strictEqual(agentView["공통 완료 기록없음 답변"].text, "답변 읽음 기록 없음");
    } finally {
      env.win.close();
    }
  });

  await test("읽음 표시: 원 지시·답변·post-only 구분, invalid read_at·주체 없음, 완료+미확인(답변 완료/답변 도착) 처리", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      const readAtToday = new Date(Date.now() - 20 * 60000).toISOString();
      const readAtYesterday = new Date(Date.now() - 26 * 60 * 60 * 1000).toISOString();

      env.server.feed = [
        {
          id: "msg_x_post_dot",
          message: "닷 자체 글 제목",
          reply: "닷이 스스로 남긴 글",
          source: "dot",
          sender: "dot",
          authenticated_source: "dot",
          auth_kind: "dot_key",
          target: "sryan",
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          read_at: readAtToday,
          read_by: "sryan",
          read_auth_kind: "sryan_key",
          created_at: isoAgo(25),
          replied_at: isoAgo(24)
        },
        {
          id: "msg_x_post_none",
          message: "읽음 기록 없는 자체 글",
          reply: "읽음 기록 없는 자체 글",
          source: "dot",
          sender: "dot",
          authenticated_source: "dot",
          auth_kind: "dot_key",
          target: "sryan",
          replied_by: null,
          reply_auth_kind: null,
          status: "done",
          acked: true,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(23),
          replied_at: isoAgo(23)
        },
        {
          id: "msg_x_invalid_read_at",
          message: "잘못된 read_at 지시",
          reply: "잘못된 read_at 답변",
          source: "dashboard-sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: true,
          read_at: "not-a-date",
          read_by: "sryan",
          read_auth_kind: "sryan_key",
          created_at: isoAgo(22),
          replied_at: isoAgo(21)
        },
        {
          id: "msg_x_no_actor",
          message: "주체 없는 읽음 지시",
          reply: "주체 없는 읽음 답변",
          source: "sryan",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: true,
          read_at: readAtYesterday,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(20),
          replied_at: isoAgo(19)
        },
        {
          id: "msg_x_unacked",
          message: "아직 확인 전인 완료 지시",
          reply: "아직 확인 전인 답변",
          source: "dashboard-sryan",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "sryan",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          status: "done",
          acked: false,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(18),
          replied_at: isoAgo(17)
        }
      ];

      env.doc.getElementById("tab-agent").click();
      await wait(120);

      const list = env.doc.getElementById("agent-list");
      function rowsForBubble(text) {
        return Array.prototype.filter.call(list.querySelectorAll(".msg"), function (row) {
          const bubble = row.querySelector(".bubble");
          return bubble && bubble.textContent === text;
        });
      }
      function receiptForBubble(text) {
        const rows = rowsForBubble(text);
        assert.strictEqual(rows.length, 1, "말풍선 1건: " + text + " (실제 " + rows.length + ")");
        return rows[0].querySelector(".msg-read-receipt");
      }

      /* post-only(답변 주체 없는 자체 글)는 원 지시와 같은 서버 기록 기준 */
      assert.strictEqual(
        receiptForBubble("닷이 스스로 남긴 글").textContent,
        "읽음 · 피클(Sryan) · " + chat.kstShortLabel(readAtToday)
      );
      assert.ok(receiptForBubble("닷이 스스로 남긴 글").classList.contains("msg-read-receipt--read"));
      assert.strictEqual(receiptForBubble("읽음 기록 없는 자체 글").textContent, "읽음 기록 없음");

      /* invalid read_at: 원 지시는 읽음 기록 없음, 답변은 답변 읽음 기록 없음 */
      assert.strictEqual(receiptForBubble("잘못된 read_at 지시").textContent, "읽음 기록 없음");
      assert.strictEqual(receiptForBubble("잘못된 read_at 답변").textContent, "답변 읽음 기록 없음");

      /* 유효한 다른 날짜(MM/DD HH:mm) + 주체 없음 → 확인 불가 */
      const expectedYesterday = "읽음 · 확인 불가 · " + chat.kstShortLabel(readAtYesterday);
      assert.ok(/\d{2}\/\d{2} \d{2}:\d{2}$/.test(expectedYesterday), "다른 날짜는 MM/DD HH:mm 포함: " + expectedYesterday);
      assert.strictEqual(receiptForBubble("주체 없는 읽음 지시").textContent, expectedYesterday);
      assert.strictEqual(receiptForBubble("주체 없는 읽음 답변").textContent, "답변 읽음 기록 없음");

      /* 완료+미확인(acked false): 상태 문구는 답변 도착, 읽음 배지와 모순 없음 */
      const unackedMine = rowsForBubble("아직 확인 전인 완료 지시")[0];
      assert.ok(unackedMine && unackedMine.classList.contains("msg--mine"));
      assert.strictEqual(unackedMine.querySelector(".msg-state").textContent, "답변 도착", "미확인 답변은 답변 도착 유지");
      assert.strictEqual(unackedMine.querySelector(".msg-read-receipt").textContent, "읽음 기록 없음");
      assert.strictEqual(receiptForBubble("아직 확인 전인 답변").textContent, "답변 읽음 기록 없음");

      /* 완료+확인(acked true): 상태 문구는 답변 완료, 읽음 기록이 없어도 모순 없음 */
      const invalidMine = rowsForBubble("잘못된 read_at 지시")[0];
      assert.ok(invalidMine && invalidMine.classList.contains("msg--mine"));
      assert.strictEqual(invalidMine.querySelector(".msg-state").textContent, "답변 완료");
      assert.strictEqual(invalidMine.querySelector(".msg-read-receipt").textContent, "읽음 기록 없음");
    } finally {
      env.win.close();
    }
  });


  /* ------------------------------------------------ 다중 수신 · ALL fan-out */

  function storedDashboardFeed(win) {
    return JSON.parse(win.sessionStorage.getItem("pm.dash.feed.v1") || "[]");
  }

  function dashboardMineByChip(doc, chipText) {
    return Array.prototype.filter.call(doc.querySelectorAll("#dash-feed .msg--mine"), function (row) {
      const chip = row.querySelector(".chip");
      return chip && chip.textContent === chipText;
    });
  }

  function dashboardRowByBubble(doc, bubbleText) {
    return Array.prototype.filter.call(doc.querySelectorAll("#dash-feed .msg"), function (row) {
      const bubble = row.querySelector(".bubble");
      return bubble && bubble.textContent === bubbleText;
    });
  }

  function checkMulti(doc, key) {
    const box = doc.getElementById("multi-target-" + key);
    assert.ok(box, key + " 체크박스가 없습니다");
    box.checked = true;
    fire(doc.defaultView, box, "change");
    return box;
  }

  function selectedCount(doc) {
    return ["muse", "pickle", "sryan", "chatgpt", "dot"].filter(function (key) {
      return doc.getElementById("multi-target-" + key).checked;
    }).length;
  }

  await test("다중 발송: 3명 선택 fan-out → 대상별 독립 호출 · 독립 idempotency key · 독립 메시지 ID · 정확한 수신 칩", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      assert.strictEqual(doc.getElementById("multi-panel").hidden, false, "다중 패널이 보여야 합니다");
      assert.strictEqual(doc.getElementById("target-field").hidden, true, "단일 선택은 숨겨야 합니다");
      ["pickle", "sryan", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      assert.strictEqual(
        doc.getElementById("multi-summary").textContent,
        "발송 대상 3명: 피클AI · 서브 피클 · 닷",
        "전송 전 발송 대상 목록/개수 표시"
      );
      type(win, doc.getElementById("dash-input"), "다중 테스트 지시");
      submit(win, doc.getElementById("dash-composer"));
      await wait(150);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 3, "3명에게 각각 1회씩 독립 호출해야 합니다");
      assert.deepStrictEqual(
        calls.map(function (c) { return c.body.source; }),
        ["dashboard-pickle", "dashboard-sryan", "dashboard-dot"],
        "대상별 source 가 정확해야 합니다"
      );
      const keys = calls.map(function (c) { return c.body.idempotency_key; });
      assert.ok(
        keys.every(function (k) { return typeof k === "string" && k.length > 0; }),
        "대상별 idempotency_key 가 있어야 합니다"
      );
      assert.strictEqual(new Set(keys).size, 3, "대상별 idempotency_key 는 독립이어야 합니다");
      calls.forEach(function (c) {
        assert.strictEqual(c.body.message, "다중 테스트 지시");
        assert.strictEqual(c.body.meeting_turns, undefined);
        assert.strictEqual(c.headers.Authorization, "Bearer session-test-token");
      });

      const stored = storedDashboardFeed(win).filter(function (e) { return e.message === "다중 테스트 지시"; });
      assert.strictEqual(stored.length, 3);
      assert.deepStrictEqual(
        stored.map(function (e) { return e.id; }),
        ["msg_sent_1", "msg_sent_2", "msg_sent_3"],
        "대상별 독립 메시지 ID"
      );
      assert.deepStrictEqual(stored.map(function (e) { return e.target; }), ["pickle", "sryan", "dot"]);
      assert.deepStrictEqual(stored.map(function (e) { return e.status; }), ["pending", "pending", "pending"]);

      const chips = Array.prototype.map.call(doc.querySelectorAll("#dash-feed .msg--mine .chip"), function (el) {
        return el.textContent;
      });
      assert.deepStrictEqual(chips, ["🥒 피클AI에게", "🌿 피클(Sryan)에게", "🔵 닷에게"]);
      assert.strictEqual(doc.getElementById("stat-pending").textContent, "3");

      assert.strictEqual(doc.getElementById("multi-result").hidden, false);
      assert.ok(doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1);
      const items = doc.querySelectorAll("#multi-result-list .multi-result-item");
      assert.strictEqual(items.length, 3);
      ["피클AI", "서브 피클", "닷"].forEach(function (label, idx) {
        assert.ok(items[idx].classList.contains("is-sent"), label + " 성공 표시");
        assert.ok(items[idx].textContent.indexOf(label) !== -1, label + " 이름 표시");
        assert.ok(
          items[idx].querySelector(".multi-result-id").textContent.indexOf("msg_sent_" + (idx + 1)) !== -1,
          label + " 독립 ID 표시"
        );
      });
      assert.strictEqual(doc.getElementById("multi-retry").hidden, true, "모두 성공하면 재시도 버튼은 숨김");
      assert.strictEqual(doc.getElementById("dash-send").disabled, false);
      assert.strictEqual(doc.getElementById("dash-input").value, "");
    } finally {
      env.win.close();
    }
  });

  await test("ALL 전체 선택: 활성 5명에게만 각각 독립 fan-out — 미연결 AG/Gemini 호출 0건 · source=all 0건 · 사전 표시", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      const allButton = doc.getElementById("multi-all");
      assert.ok(/\bALL\b/.test(allButton.textContent), "ALL 버튼 라벨");
      allButton.click();

      ["muse", "pickle", "sryan", "chatgpt", "dot"].forEach(function (key) {
        const box = doc.getElementById("multi-target-" + key);
        assert.strictEqual(box.checked, true, key + " 가 ALL 로 선택되어야 합니다");
        assert.strictEqual(box.disabled, false, key + " 는 활성 대상");
      });
      ["antigravity", "gemini"].forEach(function (key) {
        const box = doc.getElementById("multi-target-" + key);
        assert.strictEqual(box.checked, false, key + " 는 선택되면 안 됩니다");
        assert.strictEqual(box.disabled, true, key + " 는 disabled 여야 합니다");
        assert.ok(box.closest("label").textContent.indexOf("미연결 · 수동 지원") !== -1);
      });
      assert.strictEqual(allButton.getAttribute("aria-pressed"), "true");
      assert.strictEqual(
        doc.getElementById("multi-summary").textContent,
        "발송 대상 5명: 메타 뮤즈 · 피클AI · 서브 피클 · Codex · 닷",
        "전송 전 전체 발송 대상/개수 사전 표시"
      );
      assert.strictEqual(sendCalls(env.calls).length, 0, "선택만으로는 전송하지 않습니다");

      type(win, doc.getElementById("dash-input"), "ALL 공지 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await wait(200);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 5, "ALL 은 정확히 활성 5명에게만 호출해야 합니다");
      assert.deepStrictEqual(
        calls.map(function (c) { return c.body.source; }),
        ["dashboard", "dashboard-pickle", "dashboard-sryan", "dashboard-chatgpt", "dashboard-dot"]
      );
      calls.forEach(function (c) {
        assert.notStrictEqual(c.body.source, "all", "가짜 source=all 금지");
        assert.ok(!/antigravity|gemini/i.test(String(c.body.source)), "미연결 대상 source 금지");
        assert.strictEqual(c.body.message, "ALL 공지 테스트");
      });
      const keys = calls.map(function (c) { return c.body.idempotency_key; });
      assert.strictEqual(new Set(keys).size, 5, "5명 각각 독립 idempotency key");

      const stored = storedDashboardFeed(win).filter(function (e) { return e.message === "ALL 공지 테스트"; });
      assert.strictEqual(stored.length, 5);
      assert.strictEqual(new Set(stored.map(function (e) { return e.id; })).size, 5, "5명 각각 독립 메시지 ID");
      assert.ok(
        stored.every(function (e) { return String(e.id).indexOf("msg_sent_") === 0; }),
        "모두 서버가 돌려준 독립 ID"
      );
      const chips = Array.prototype.map.call(doc.querySelectorAll("#dash-feed .msg--mine .chip"), function (el) {
        return el.textContent;
      });
      assert.deepStrictEqual(chips, [
        "✨ 메타 뮤즈에게",
        "🥒 피클AI에게",
        "🌿 피클(Sryan)에게",
        "🤖 Codex에게",
        "🔵 닷에게"
      ]);
      assert.ok(doc.getElementById("multi-result-summary").textContent.indexOf("성공 5명") !== -1);
      assert.strictEqual(doc.getElementById("multi-retry").hidden, true);

      /* ALL 을 다시 누르면 활성 5명 전체 해제, 선택 0명이면 전송하지 않습니다. */
      allButton.click();
      assert.strictEqual(selectedCount(doc), 0, "ALL 재클릭 시 전체 해제");
      assert.strictEqual(allButton.getAttribute("aria-pressed"), "false");
      assert.strictEqual(
        doc.getElementById("multi-summary").textContent,
        "발송 대상 0명 — 대상을 1명 이상 선택하세요"
      );
      const before = sendCalls(env.calls).length;
      type(win, doc.getElementById("dash-input"), "대상 없이 제출");
      submit(win, doc.getElementById("dash-composer"));
      await wait(60);
      assert.strictEqual(sendCalls(env.calls).length, before, "대상이 없으면 호출 0건");
      assert.strictEqual(doc.getElementById("dash-input").value, "대상 없이 제출", "대상이 없으면 입력을 지우지 않습니다");
      assert.ok(doc.getElementById("toasts").textContent.indexOf("1명 이상 선택") !== -1);
    } finally {
      env.win.close();
    }
  });

  await test("부분 실패: 성공/실패 구분 표시 + '실패 대상만 재시도'는 실패 대상만 같은 idempotency key 로 재호출(성공 대상 재발송 0건)", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.failSends["dashboard-chatgpt"] = 1;
      type(win, doc.getElementById("dash-input"), "부분 실패 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await wait(200);

      let calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 3, "실패해도 나머지 대상은 계속 보내야 합니다");
      assert.deepStrictEqual(
        calls.map(function (c) { return c.body.source; }),
        ["dashboard-pickle", "dashboard-chatgpt", "dashboard-dot"]
      );
      const pickleCall = calls[0];
      const chatgptCall = calls[1];
      const dotCall = calls[2];

      const summary = doc.getElementById("multi-result-summary").textContent;
      assert.ok(summary.indexOf("부분 실패") !== -1, "부분 실패 표시: " + summary);
      assert.ok(summary.indexOf("성공 2명") !== -1, "성공 2명 표시");
      assert.ok(summary.indexOf("실패 1명") !== -1, "실패 1명 표시");

      const items = doc.querySelectorAll("#multi-result-list .multi-result-item");
      assert.strictEqual(items.length, 3);
      assert.ok(items[0].classList.contains("is-sent"), "피클AI 성공");
      assert.ok(items[0].textContent.indexOf("msg_sent_1") !== -1);
      assert.ok(items[1].classList.contains("is-failed"), "Codex 실패");
      assert.ok(items[1].textContent.indexOf("Codex") !== -1, "실패 대상 이름");
      assert.ok(items[1].textContent.indexOf("일시적인 서버 오류") !== -1, "실패 사유 표시");
      assert.ok(items[2].classList.contains("is-sent"), "닷 성공");
      assert.ok(items[2].textContent.indexOf("msg_sent_3") !== -1);

      const retry = doc.getElementById("multi-retry");
      assert.strictEqual(retry.hidden, false, "실패가 있으면 재시도 버튼 표시");
      assert.ok(retry.textContent.indexOf("실패 대상만 재시도") !== -1);

      let stored = storedDashboardFeed(win).filter(function (e) { return e.message === "부분 실패 테스트"; });
      assert.strictEqual(stored.length, 3);
      assert.deepStrictEqual(stored.map(function (e) { return e.status; }), ["pending", "failed", "pending"]);
      assert.strictEqual(stored[0].id, "msg_sent_1");
      assert.strictEqual(stored[2].id, "msg_sent_3");
      assert.ok(String(stored[1].id).indexOf("local_") === 0, "실패 항목은 아직 서버 ID 없음");

      retry.click();
      await wait(200);

      calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 4, "재시도는 실패한 1명만 추가 호출해야 합니다");
      assert.strictEqual(calls[3].body.source, "dashboard-chatgpt");
      assert.strictEqual(calls[3].body.message, "부분 실패 테스트");
      assert.strictEqual(
        calls[3].body.idempotency_key,
        chatgptCall.body.idempotency_key,
        "재시도는 처음과 같은 idempotency key 로 보내 중복 생성을 막습니다"
      );
      assert.strictEqual(
        calls.filter(function (c) { return c.body.source === "dashboard-pickle"; }).length,
        1,
        "성공 대상(피클AI) 재발송 0건"
      );
      assert.strictEqual(
        calls.filter(function (c) { return c.body.source === "dashboard-dot"; }).length,
        1,
        "성공 대상(닷) 재발송 0건"
      );
      assert.notStrictEqual(chatgptCall.body.idempotency_key, pickleCall.body.idempotency_key);
      assert.notStrictEqual(chatgptCall.body.idempotency_key, dotCall.body.idempotency_key);

      assert.ok(doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1);
      assert.ok(doc.getElementById("multi-result-summary").textContent.indexOf("성공 3명") !== -1);
      assert.strictEqual(retry.hidden, true, "모두 성공하면 재시도 버튼 숨김");

      stored = storedDashboardFeed(win).filter(function (e) { return e.message === "부분 실패 테스트"; });
      assert.deepStrictEqual(stored.map(function (e) { return e.status; }), ["pending", "pending", "pending"]);
      assert.deepStrictEqual(
        stored.map(function (e) { return e.id; }),
        ["msg_sent_1", "msg_sent_4", "msg_sent_3"],
        "재시도 후 실패 항목도 독립 서버 ID 로 교체"
      );
      assert.strictEqual(new Set(stored.map(function (e) { return e.id; })).size, 3);
    } finally {
      env.win.close();
    }
  });

  await test("전송 중에는 버튼이 잠기고 같은 폼을 여러 번 제출해도 중복 발송하지 않는다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      env.server.sendDelayMs = 40;
      doc.getElementById("multi-toggle").click();
      ["pickle", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      type(win, doc.getElementById("dash-input"), "중복 방지 테스트");
      submit(win, doc.getElementById("dash-composer"));
      assert.strictEqual(doc.getElementById("dash-send").disabled, true, "전송 중 전송 버튼 잠김");
      assert.strictEqual(doc.getElementById("multi-toggle").disabled, true, "전송 중 모드 토글 잠김");
      /* 전송 중 두 번 더 제출 */
      submit(win, doc.getElementById("dash-composer"));
      submit(win, doc.getElementById("dash-composer"));
      await wait(250);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 2, "대상 2명에게 정확히 1회씩만 호출");
      assert.deepStrictEqual(calls.map(function (c) { return c.body.source; }), ["dashboard-pickle", "dashboard-dot"]);
      const stored = storedDashboardFeed(win).filter(function (e) { return e.message === "중복 방지 테스트"; });
      assert.strictEqual(stored.length, 2, "중복 말풍선 없음");
      assert.strictEqual(doc.getElementById("dash-send").disabled, false, "전송 후 버튼 해제");
      assert.strictEqual(doc.getElementById("multi-toggle").disabled, false);
    } finally {
      env.win.close();
    }
  });

  await test("다중 발송: 대상별 독립 read_at/read_by 배지와 회신 상태가 따로 표시된다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      ["muse", "pickle", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      type(win, doc.getElementById("dash-input"), "개별 상태 확인");
      submit(win, doc.getElementById("dash-composer"));
      await wait(150);
      assert.strictEqual(sendCalls(env.calls).length, 3);

      const readAtMuse = isoAgo(3);
      const readAtPickle = isoAgo(2);
      env.server.replies = [
        {
          id: "msg_sent_1",
          message: "개별 상태 확인",
          reply: "뮤즈 응답입니다",
          source: "dashboard",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "dashboard",
          replied_by: "muse",
          reply_auth_kind: "muse_key",
          status: "done",
          acked: false,
          read_at: readAtMuse,
          read_by: "muse",
          read_auth_kind: "muse_key",
          created_at: isoAgo(5),
          replied_at: isoAgo(3)
        },
        {
          id: "msg_sent_2",
          message: "개별 상태 확인",
          reply: "피클 응답입니다",
          source: "dashboard-pickle",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "pickle",
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          acked: false,
          read_at: readAtPickle,
          read_by: "bridge",
          read_auth_kind: "api_key",
          created_at: isoAgo(5),
          replied_at: isoAgo(2)
        },
        {
          id: "msg_sent_3",
          message: "개별 상태 확인",
          reply: "닷 응답입니다",
          source: "dashboard-dot",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "dot",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          status: "done",
          acked: false,
          read_at: null,
          read_by: null,
          read_auth_kind: null,
          created_at: isoAgo(5),
          replied_at: isoAgo(1)
        }
      ];
      doc.getElementById("dash-refresh").click();
      await wait(200);

      const chat = win.PM.chat;
      const museRows = dashboardMineByChip(doc, "✨ 메타 뮤즈에게");
      const pickleRows = dashboardMineByChip(doc, "🥒 피클AI에게");
      const dotRows = dashboardMineByChip(doc, "🔵 닷에게");
      assert.strictEqual(museRows.length, 1);
      assert.strictEqual(pickleRows.length, 1);
      assert.strictEqual(dotRows.length, 1);

      assert.strictEqual(
        museRows[0].querySelector(".msg-read-receipt").textContent,
        "읽음 · ✨ 뮤즈 · " + chat.kstShortLabel(readAtMuse),
        "뮤즈 대상 독립 read_at/read_by"
      );
      assert.strictEqual(
        pickleRows[0].querySelector(".msg-read-receipt").textContent,
        "읽음 · 공용 릴레이 · " + chat.kstShortLabel(readAtPickle),
        "피클AI 대상의 공용 키 읽음은 공용 릴레이로 표시(위조 금지)"
      );
      assert.strictEqual(
        dotRows[0].querySelector(".msg-read-receipt").textContent,
        "읽음 기록 없음",
        "read_at 없는 대상은 읽음 기록 없음"
      );
      [museRows[0], pickleRows[0], dotRows[0]].forEach(function (row) {
        assert.strictEqual(row.querySelector(".msg-state").textContent, "답변 완료", "대상별 회신 상태 완료");
      });

      const museReplyRows = dashboardRowByBubble(doc, "뮤즈 응답입니다");
      const pickleReplyRows = dashboardRowByBubble(doc, "피클 응답입니다");
      const dotReplyRows = dashboardRowByBubble(doc, "닷 응답입니다");
      assert.strictEqual(museReplyRows.length, 1);
      assert.strictEqual(pickleReplyRows.length, 1);
      assert.strictEqual(dotReplyRows.length, 1);
      assert.strictEqual(museReplyRows[0].querySelector(".msg-name").textContent, "✨ 뮤즈");
      assert.strictEqual(
        pickleReplyRows[0].querySelector(".msg-name").textContent,
        "공용 릴레이",
        "공용 키 답변은 피클AI로 추정하지 않고 공용 릴레이로 표시"
      );
      assert.strictEqual(dotReplyRows[0].querySelector(".msg-name").textContent, "닷");

      const ackCalls = env.calls.filter(function (call) {
        return call.pathname === "/api/muse-chat/ack";
      });
      assert.deepStrictEqual(
        ackCalls.map(function (call) { return call.body.id; }).sort(),
        ["msg_sent_1", "msg_sent_2", "msg_sent_3"],
        "각 대상의 독립 ID 로 따로 ack"
      );
      assert.strictEqual(doc.getElementById("stat-replies").textContent, "3");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------ PR #9 검수 보완 3건 */

  function waitFor(condition, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 1000);
    return new Promise(function (resolve, reject) {
      function tick() {
        let ok = false;
        try {
          ok = !!condition();
        } catch (err) {
          ok = false;
        }
        if (ok) return resolve();
        if (Date.now() > deadline) return reject(new Error("waitFor timeout"));
        setTimeout(tick, 5);
      }
      tick();
    });
  }

  function snapshotSessionStorage(win) {
    const out = {};
    for (let i = 0; i < win.sessionStorage.length; i += 1) {
      const key = win.sessionStorage.key(i);
      out[key] = win.sessionStorage.getItem(key);
    }
    return out;
  }

  function storedMultiBatch(win) {
    const raw = win.sessionStorage.getItem("pm.dash.multi.v1");
    return raw ? JSON.parse(raw) : null;
  }

  await test("새로고침 복원: queued/sending → 결과 미확인 분류 · 기존 idemKey 로 해당 대상만 재시도(성공 대상 재발송 0건)", async function () {
    const env1 = await createEnv();
    let snapshot;
    let chatgptKey;
    let dotKey;
    try {
      const win = env1.win;
      const doc = env1.doc;
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env1.server.sendDelayBySource["dashboard-chatgpt"] = 400;
      env1.server.sendDelayBySource["dashboard-dot"] = 400;
      type(win, doc.getElementById("dash-input"), "새로고침 복원 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        const b = storedMultiBatch(win);
        if (!b) return false;
        const by = {};
        b.items.forEach(function (it) { by[it.target] = it.state; });
        return by.pickle === "sent" && by.chatgpt === "sending" && by.dot === "queued";
      }, 1500);
      const b1 = storedMultiBatch(win);
      assert.strictEqual(b1.account, "demo@example.com", "저장된 account 식별자");
      assert.ok(b1.batchId && b1.text === "새로고침 복원 테스트");
      b1.items.forEach(function (it) {
        assert.ok(it.idemKey && it.source && it.target && it.state, "최소 batch 항목 필드");
        assert.strictEqual(typeof it.msgId === "string" || it.msgId === null, true, "msgId 필드");
        assert.ok("error" in it, "error 필드");
      });
      const calls1 = callsTo(env1.calls, "/api/muse-chat/send");
      chatgptKey = calls1[1].body.idempotency_key;
      dotKey = b1.items.filter(function (it) { return it.target === "dot"; })[0].idemKey;
      snapshot = snapshotSessionStorage(win);
      /* 새로고침 직전 상태를 스냅샷했으므로, 닫는 창으로 늦은 응답이 오지 않게 붙잡아 둡니다. */
      env1.server.freeze = true;
    } finally {
      env1.win.close();
    }

    const env2 = await createEnv({ sessionStorage: snapshot });
    try {
      const win = env2.win;
      const doc = env2.doc;
      const restored = storedMultiBatch(win);
      assert.ok(restored, "복원 후에도 batch 저장 유지");
      const stateBy = {};
      restored.items.forEach(function (it) { stateBy[it.target] = it.state; });
      assert.strictEqual(stateBy.pickle, "sent", "성공 대상은 sent 유지");
      assert.strictEqual(stateBy.chatgpt, "unverified", "sending → 결과 미확인");
      assert.strictEqual(stateBy.dot, "unverified", "queued → 결과 미확인");
      restored.items.forEach(function (it) {
        if (it.target === "chatgpt") assert.strictEqual(it.idemKey, chatgptKey, "기존 idemKey 유지(sending)");
        if (it.target === "dot") assert.strictEqual(it.idemKey, dotKey, "기존 idemKey 유지(queued)");
      });

      assert.strictEqual(doc.getElementById("multi-result").hidden, false, "복원 결과 패널 표시");
      const summary = doc.getElementById("multi-result-summary").textContent;
      assert.ok(summary.indexOf("성공 1명") !== -1, summary);
      assert.ok(summary.indexOf("결과 미확인 2명") !== -1, summary);
      const items = doc.querySelectorAll("#multi-result-list .multi-result-item");
      assert.strictEqual(items.length, 3);
      assert.ok(items[0].classList.contains("is-sent"));
      assert.ok(items[1].classList.contains("is-unverified"), "결과 미확인 스타일");
      assert.ok(items[1].textContent.indexOf("결과 미확인") !== -1);
      assert.ok(items[2].classList.contains("is-unverified"));
      const retry = doc.getElementById("multi-retry");
      assert.strictEqual(retry.hidden, false);
      assert.ok(retry.textContent.indexOf("실패·미확인 대상만 재시도 (2명)") !== -1, retry.textContent);

      const feedStored = storedDashboardFeed(win).filter(function (e) {
        return e.message === "새로고침 복원 테스트";
      });
      assert.strictEqual(feedStored.length, 3);
      assert.strictEqual(feedStored.filter(function (e) { return e.status === "unverified"; }).length, 2, "피드에도 결과 미확인 상태로 복원");
      assert.strictEqual(doc.getElementById("stat-pending").textContent, "1", "답변 대기 수는 성공 1건만");
      assert.ok(doc.querySelectorAll("#dash-feed .msg-state.is-unverified").length >= 2, "말풍선에도 결과 미확인 표시");

      /* 서버가 이미 기존 키로 받아둔 경우를 재현(duplicate 응답) */
      env2.server.idempotent[chatgptKey] = { id: "msg_prev_chatgpt", target: "chatgpt" };
      retry.click();
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1500);
      await wait(30);

      const calls2 = callsTo(env2.calls, "/api/muse-chat/send");
      assert.strictEqual(calls2.length, 2, "복원 후 재시도는 미확인 2명만 호출");
      assert.deepStrictEqual(calls2.map(function (c) { return c.body.source; }), ["dashboard-chatgpt", "dashboard-dot"]);
      assert.strictEqual(calls2[0].body.idempotency_key, chatgptKey, "기존 키(sending)로 재확인");
      assert.strictEqual(calls2[1].body.idempotency_key, dotKey, "기존 키(queued)로 재시도");
      assert.strictEqual(calls2.filter(function (c) { return c.body.source === "dashboard-pickle"; }).length, 0, "성공 대상 재발송 0건");

      const summaryAfter = doc.getElementById("multi-result-summary").textContent;
      assert.ok(summaryAfter.indexOf("발송 완료") !== -1, summaryAfter);
      assert.ok(summaryAfter.indexOf("성공 3명") !== -1, summaryAfter);
      assert.strictEqual(retry.hidden, true);

      const feedAfter = storedDashboardFeed(win).filter(function (e) {
        return e.message === "새로고침 복원 테스트";
      });
      assert.strictEqual(feedAfter.length, 3, "복원·재시도 후에도 말풍선 중복 0");
      const byTarget = {};
      feedAfter.forEach(function (e) { byTarget[e.target] = e; });
      assert.strictEqual(byTarget.pickle.id, "msg_sent_1");
      assert.strictEqual(byTarget.chatgpt.id, "msg_prev_chatgpt", "duplicate 응답의 기존 서버 ID 채택");
      assert.ok(String(byTarget.dot.id).indexOf("msg_sent_") === 0, "재시도 성공 서버 ID 채택");
      assert.strictEqual(new Set(feedAfter.map(function (e) { return e.id; })).size, 3, "독립 서버 ID 3개");
      feedAfter.forEach(function (e) { assert.strictEqual(e.status, "pending"); });
      const batchAfter = storedMultiBatch(win);
      batchAfter.items.forEach(function (it) { assert.strictEqual(it.state, "sent"); });
      assert.strictEqual(batchAfter.items.filter(function (it) { return it.target === "chatgpt"; })[0].msgId, "msg_prev_chatgpt");
      assert.strictEqual(dashboardRowByBubble(doc, "새로고침 복원 테스트").length, 3, "대상별 말풍선 3개, 중복 0");
    } finally {
      env2.win.close();
    }
  });

  await test("로그아웃·임시 기록 지우기 시 다중 batch 즉시 삭제 · 저장된 계정 식별자가 다르면 재사용하지 않고 폐기", async function () {
    /* (a) 다른 계정이 저장한 batch 는 현재 로그인 계정과 달라 폐기되고 재사용하지 않습니다. */
    const foreign = {
      v: 1,
      account: "other@example.com",
      batchId: "dashmulti-foreign",
      text: "다른 계정의 지시",
      createdAt: isoAgo(1),
      items: [
        {
          target: "pickle",
          source: "dashboard-pickle",
          idemKey: "dashmulti-foreign-pickle",
          state: "unverified",
          msgId: null,
          error: "x",
          entryId: "local_foreign"
        }
      ]
    };
    const envF = await createEnv({ sessionStorage: { "pm.dash.multi.v1": JSON.stringify(foreign) } });
    try {
      assert.strictEqual(envF.win.sessionStorage.getItem("pm.dash.multi.v1"), null, "다른 계정 batch 는 폐기");
      assert.strictEqual(envF.doc.getElementById("multi-result").hidden, true, "복원 결과 없음");
      assert.strictEqual(envF.doc.getElementById("multi-retry").hidden, true);
      assert.strictEqual(callsTo(envF.calls, "/api/muse-chat/send").length, 0, "폐기된 batch 로 재요청하지 않음");
      assert.strictEqual(envF.doc.querySelectorAll("#dash-feed .msg").length, 0, "다른 계정 batch 피드 미복원");
    } finally {
      envF.win.close();
    }

    /* (b) 임시 기록 지우기와 로그아웃은 기존 삭제 정책과 함께 저장된 batch 도 즉시 지웁니다. */
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      ["pickle", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.failSends["dashboard-dot"] = 1;
      type(win, doc.getElementById("dash-input"), "삭제 확인 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        const b = storedMultiBatch(win);
        return b && b.items.some(function (it) { return it.state === "failed"; });
      }, 1000);
      assert.ok(storedMultiBatch(win), "실패 batch 저장됨");

      doc.getElementById("settings-clear").click();
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null, "임시 기록 지우기 → batch 즉시 삭제");
      assert.strictEqual(doc.getElementById("multi-result").hidden, true);

      env.server.failSends["dashboard-dot"] = 1;
      type(win, doc.getElementById("dash-input"), "로그아웃 삭제 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        const b = storedMultiBatch(win);
        return b && b.items.some(function (it) { return it.state === "failed"; });
      }, 1000);
      assert.ok(storedMultiBatch(win));
      win.PM.app.signOut({ silent: true });
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null, "로그아웃 → batch 즉시 삭제");
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.feed.v1"), null, "기존 피드 삭제 정책 유지");
      assert.strictEqual(doc.getElementById("auth-gate").hidden, false, "로그인 화면으로 돌아감");
      assert.strictEqual(doc.getElementById("multi-result").hidden, true);
    } finally {
      env.win.close();
    }
  });

  await test("실패·미확인 batch 잔존 시 새 다중 발송은 confirm 확인 후에만 대체한다 — 취소 시 유지 · 확인 시 새 batch", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const confirms = [];
      win.confirm = function (message) {
        confirms.push(String(message));
        return false;
      };
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.failSends["dashboard-chatgpt"] = 1;
      type(win, doc.getElementById("dash-input"), "첫 배치");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("부분 실패") !== -1;
      }, 1000);
      const firstBatch = storedMultiBatch(win);
      const firstCalls = callsTo(env.calls, "/api/muse-chat/send").length;
      assert.strictEqual(firstCalls, 2);
      assert.strictEqual(confirms.length, 0, "첫 발송에는 confirm 없음");

      /* 취소: 새 호출 0건, 입력·이전 결과 유지 */
      const chatgptBox = doc.getElementById("multi-target-chatgpt");
      chatgptBox.checked = false;
      fire(win, chatgptBox, "change");
      type(win, doc.getElementById("dash-input"), "새 배치 시도");
      submit(win, doc.getElementById("dash-composer"));
      await wait(60);
      assert.strictEqual(confirms.length, 1, "잔존 실패 batch 에서 confirm 1회");
      assert.ok(confirms[0].indexOf("실패·결과 미확인 1명") !== -1, confirms[0]);
      assert.ok(confirms[0].indexOf("대체") !== -1, confirms[0]);
      assert.strictEqual(callsTo(env.calls, "/api/muse-chat/send").length, firstCalls, "취소 시 새 호출 0건");
      assert.strictEqual(doc.getElementById("dash-input").value, "새 배치 시도", "취소 시 입력 유지");
      assert.deepStrictEqual(storedMultiBatch(win), firstBatch, "이전 batch 저장 유지");
      assert.ok(doc.getElementById("multi-result-summary").textContent.indexOf("부분 실패") !== -1, "이전 결과 유지");

      /* 확인: 새 batch 로 대체, 새 idemKey */
      win.confirm = function (message) {
        confirms.push(String(message));
        return true;
      };
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return callsTo(env.calls, "/api/muse-chat/send").length === firstCalls + 1;
      }, 1000);
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1000);
      assert.strictEqual(confirms.length, 2);
      const secondBatch = storedMultiBatch(win);
      assert.notStrictEqual(secondBatch.batchId, firstBatch.batchId, "새 batch 로 대체");
      assert.strictEqual(secondBatch.items.length, 1);
      assert.strictEqual(secondBatch.items[0].target, "pickle");
      const oldKeys = firstBatch.items.map(function (it) { return it.idemKey; });
      const newKey = callsTo(env.calls, "/api/muse-chat/send").slice(firstCalls)[0].body.idempotency_key;
      assert.ok(oldKeys.indexOf(newKey) === -1, "새 batch 는 새 idemKey");

      /* 모두 성공한 batch 는 다음 발송에서 confirm 없이 진행 */
      const before = confirms.length;
      type(win, doc.getElementById("dash-input"), "세 번째 발송");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return callsTo(env.calls, "/api/muse-chat/send").length === firstCalls + 2;
      }, 1000);
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1000);
      await wait(30);
      assert.strictEqual(confirms.length, before, "성공 batch 는 confirm 없이 새 발송");
    } finally {
      env.win.close();
    }
  });

  await test("res.id 없는 2xx · target 불일치 응답은 성공으로 세지 않고 결과 미확인으로 표시 — 같은 idemKey 로 재확인", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      ["pickle", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.sendResponses["dashboard-pickle"] = [
        { status: 200, payload: { ok: true, status: "pending", source: "dashboard-pickle", target: "pickle" } }
      ];
      env.server.sendResponses["dashboard-dot"] = [
        { status: 200, payload: { ok: true, id: "msg_wrong_9", status: "pending", source: "dashboard-dot", target: "pickle" } }
      ];
      type(win, doc.getElementById("dash-input"), "응답 검증 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 실패") !== -1;
      }, 1000);

      const calls = callsTo(env.calls, "/api/muse-chat/send");
      assert.strictEqual(calls.length, 2);
      const keys = calls.map(function (c) { return c.body.idempotency_key; });
      const summary = doc.getElementById("multi-result-summary").textContent;
      assert.ok(summary.indexOf("성공 0명") !== -1, summary);
      assert.ok(summary.indexOf("결과 미확인 2명") !== -1, summary);
      assert.ok(summary.indexOf("발송 완료") === -1);
      const items = doc.querySelectorAll("#multi-result-list .multi-result-item");
      assert.strictEqual(items.length, 2);
      items.forEach(function (item) {
        assert.ok(item.classList.contains("is-unverified"), "성공으로 표시되면 안 됩니다: " + item.className);
        assert.ok(item.textContent.indexOf("결과 미확인") !== -1, item.textContent);
      });
      assert.ok(items[0].textContent.indexOf("메시지 ID") !== -1, items[0].textContent);
      assert.ok(items[1].textContent.indexOf("일치하지 않습니다") !== -1, items[1].textContent);
      assert.ok(items[1].textContent.indexOf("msg_wrong_9") === -1, "불일치 응답 ID 를 성공 ID 로 쓰지 않습니다");

      let stored = storedDashboardFeed(win).filter(function (e) {
        return e.message === "응답 검증 테스트";
      });
      assert.strictEqual(stored.length, 2);
      stored.forEach(function (e) {
        assert.strictEqual(e.status, "unverified");
        assert.ok(String(e.id).indexOf("local_") === 0, "서버 ID 를 채택하지 않음");
        assert.notStrictEqual(e.id, "msg_wrong_9");
      });
      assert.strictEqual(doc.getElementById("stat-pending").textContent, "0", "미확인 항목은 답변 대기로 세지 않음");
      assert.ok(doc.querySelectorAll("#dash-feed .msg-state.is-unverified").length >= 2);
      const retry = doc.getElementById("multi-retry");
      assert.strictEqual(retry.hidden, false);
      assert.ok(retry.textContent.indexOf("실패·미확인 대상만 재시도 (2명)") !== -1, retry.textContent);
      const midBatch = storedMultiBatch(win);
      midBatch.items.forEach(function (it) {
        assert.strictEqual(it.state, "unverified");
        assert.strictEqual(it.msgId, null);
        assert.ok(it.error && it.error.length > 0, "사유 표시용 error 유지");
      });

      retry.click();
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1000);
      const after = callsTo(env.calls, "/api/muse-chat/send");
      assert.strictEqual(after.length, 4, "미확인 2명만 재시도");
      assert.strictEqual(after[2].body.source, "dashboard-pickle");
      assert.strictEqual(after[3].body.source, "dashboard-dot");
      assert.strictEqual(after[2].body.idempotency_key, keys[0], "같은 idemKey 로 재확인");
      assert.strictEqual(after[3].body.idempotency_key, keys[1], "같은 idemKey 로 재확인");
      const summary2 = doc.getElementById("multi-result-summary").textContent;
      assert.ok(summary2.indexOf("성공 2명") !== -1, summary2);
      assert.strictEqual(retry.hidden, true);
      stored = storedDashboardFeed(win).filter(function (e) {
        return e.message === "응답 검증 테스트";
      });
      stored.forEach(function (e) {
        assert.strictEqual(e.status, "pending");
        assert.ok(String(e.id).indexOf("msg_sent_") === 0, "재시도 성공 후 서버 ID 채택: " + e.id);
      });
      assert.strictEqual(new Set(stored.map(function (e) { return e.id; })).size, 2, "독립 서버 ID 2개, 중복 0");
      assert.strictEqual(dashboardRowByBubble(doc, "응답 검증 테스트").length, 2, "말풍선 중복 0");
      assert.strictEqual(doc.getElementById("stat-pending").textContent, "2");
    } finally {
      env.win.close();
    }
  });

  await test("refresh() race: 서버 ID 행이 먼저 삽입돼도 동일 ID 로 병합 — 중복 행 0 · 서버 read/reply/status 보존(성공/실패)", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      checkMulti(doc, "pickle");
      env.server.sendDelayMs = 120;
      type(win, doc.getElementById("dash-input"), "race 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return callsTo(env.calls, "/api/muse-chat/send").length >= 1;
      }, 500);
      const readAt = isoAgo(1);
      env.server.replies = [
        {
          id: "msg_sent_1",
          message: "race 테스트",
          reply: "서버가 먼저 받은 답변",
          source: "dashboard-pickle",
          sender: "dashboard",
          authenticated_source: "dashboard",
          auth_kind: "session",
          target: "pickle",
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          status: "done",
          acked: false,
          read_at: readAt,
          read_by: "bridge",
          read_auth_kind: "api_key",
          created_at: isoAgo(1.5),
          replied_at: isoAgo(1)
        }
      ];
      doc.getElementById("dash-refresh").click();
      await waitFor(function () {
        return env.calls.some(function (c) {
          return c.pathname === "/api/muse-chat/ack" && c.body && c.body.id === "msg_sent_1";
        });
      }, 500);
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1500);
      await wait(60);

      const rows = dashboardRowByBubble(doc, "race 테스트");
      assert.strictEqual(rows.length, 1, "동일 server ID 병합 — 말풍선 중복 0 (실제 " + rows.length + ")");
      const stored = storedDashboardFeed(win).filter(function (e) { return e.message === "race 테스트"; });
      assert.strictEqual(stored.length, 1, "저장 피드 중복 0");
      assert.strictEqual(stored[0].id, "msg_sent_1");
      assert.strictEqual(stored[0].reply, "서버가 먼저 받은 답변", "서버 reply 보존");
      assert.strictEqual(stored[0].status, "done", "서버 status(done) 보존 — pending 으로 덮지 않음");
      assert.strictEqual(stored[0].readAt, readAt, "서버 read_at 보존");
      assert.strictEqual(stored[0].readBy, "bridge");
      assert.strictEqual(stored[0].repliedBy, "bridge");
      assert.strictEqual(stored[0].acked, true, "refresh ack 유지");
      assert.strictEqual(dashboardRowByBubble(doc, "서버가 먼저 받은 답변").length, 1, "답변 말풍선 1개(중복 0)");
      const resultItems = doc.querySelectorAll("#multi-result-list .multi-result-item");
      assert.strictEqual(resultItems.length, 1);
      assert.ok(resultItems[0].classList.contains("is-sent"));
      assert.ok(resultItems[0].textContent.indexOf("msg_sent_1") !== -1);
      const storedBatch = storedMultiBatch(win);
      assert.strictEqual(storedBatch.items[0].state, "sent");
      assert.strictEqual(storedBatch.items[0].msgId, "msg_sent_1");

      /* 실패 경로 중복 0 */
      env.server.sendDelayMs = 0;
      const pick = doc.getElementById("multi-target-pickle");
      pick.checked = false;
      fire(win, pick, "change");
      checkMulti(doc, "dot");
      env.server.failSends["dashboard-dot"] = 1;
      type(win, doc.getElementById("dash-input"), "실패 중복 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 실패") !== -1;
      }, 1000);
      const failedRows = dashboardRowByBubble(doc, "실패 중복 테스트");
      assert.strictEqual(failedRows.length, 1, "실패 항목 말풍선 중복 0");
      const failedStored = storedDashboardFeed(win).filter(function (e) {
        return e.message === "실패 중복 테스트";
      });
      assert.strictEqual(failedStored.length, 1);
      assert.strictEqual(failedStored[0].status, "failed");
    } finally {
      env.win.close();
    }
  });

  await test("전송 중 다중 체크박스·ALL 실제 disabled · 선택 0명이면 전송 버튼 disabled", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const sendBtn = doc.getElementById("dash-send");
      const allBtn = doc.getElementById("multi-all");
      assert.strictEqual(sendBtn.disabled, false, "단일 모드 기본 전송 가능");
      doc.getElementById("multi-toggle").click();
      assert.strictEqual(sendBtn.disabled, true, "다중 모드 선택 0명 → 전송 버튼 disabled");
      assert.strictEqual(
        doc.getElementById("multi-summary").textContent,
        "발송 대상 0명 — 대상을 1명 이상 선택하세요"
      );

      checkMulti(doc, "pickle");
      assert.strictEqual(sendBtn.disabled, false, "1명 선택 → 전송 가능");
      checkMulti(doc, "dot");
      assert.strictEqual(sendBtn.disabled, false);

      env.server.sendDelayMs = 50;
      type(win, doc.getElementById("dash-input"), "disabled 확인");
      submit(win, doc.getElementById("dash-composer"));
      assert.strictEqual(sendBtn.disabled, true, "전송 중 전송 버튼 disabled");
      assert.strictEqual(doc.getElementById("multi-toggle").disabled, true);
      assert.strictEqual(allBtn.disabled, true, "전송 중 ALL 버튼 실제 disabled");
      ["muse", "pickle", "sryan", "chatgpt", "dot"].forEach(function (key) {
        assert.strictEqual(doc.getElementById("multi-target-" + key).disabled, true, "전송 중 " + key + " 체크박스 실제 disabled");
      });
      const selectedBefore = selectedCount(doc);
      allBtn.click();
      assert.strictEqual(selectedCount(doc), selectedBefore, "전송 중 ALL 클릭 무시");
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1000);
      assert.strictEqual(sendBtn.disabled, false, "전송 후 선택이 남아 있으면 전송 버튼 해제");
      assert.strictEqual(allBtn.disabled, false, "전송 후 ALL 재활성화");
      ["muse", "pickle", "sryan", "chatgpt", "dot"].forEach(function (key) {
        assert.strictEqual(doc.getElementById("multi-target-" + key).disabled, false, "전송 후 체크박스 재활성화");
      });

      ["pickle", "dot"].forEach(function (key) {
        const box = doc.getElementById("multi-target-" + key);
        box.checked = false;
        fire(win, box, "change");
      });
      assert.strictEqual(sendBtn.disabled, true, "0명 선택 → 전송 버튼 disabled");
      assert.strictEqual(allBtn.getAttribute("aria-pressed"), "false");
      doc.getElementById("multi-toggle").click();
      assert.strictEqual(sendBtn.disabled, false, "단일 모드 복귀 시 전송 버튼 활성");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------ PR #9 최종 보안 보완 3건 */

  await test("401 세션 만료 중 retryFailed: TypeError 없음 · 남은 대상 발송 중단 · 세션 종료 후 결과·저장 반영 없음", async function () {
    const env = await createEnv();
    const unhandled = [];
    const onUnhandled = function (reason) { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      const win = env.win;
      const doc = env.doc;
      const windowErrors = [];
      win.addEventListener("error", function (ev) { windowErrors.push(ev.message || String(ev.error)); });
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      /* 1차: 피클AI 성공, Codex·닷 실패(500) → 재시도 대상 2명 */
      env.server.failSends["dashboard-chatgpt"] = 1;
      env.server.failSends["dashboard-dot"] = 1;
      type(win, doc.getElementById("dash-input"), "401 재시도 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("부분 실패") !== -1;
      }, 1000);
      assert.strictEqual(sendCalls(env.calls).length, 3, "1차 3명 호출");
      assert.strictEqual(doc.getElementById("multi-retry").hidden, false);

      /* 재시도 첫 대상(Codex)이 401 → handleApiError → signOut → reset → multiBatch=null */
      env.server.failSends["dashboard-chatgpt"] = 1;
      env.server.failSends["dashboard-chatgpt:response"] = {
        status: 401,
        payload: { ok: false, error: "unauthorized", detail: "세션이 만료되었습니다" }
      };
      doc.getElementById("multi-retry").click();
      await waitFor(function () {
        return doc.getElementById("auth-gate").hidden === false;
      }, 1000);
      await wait(150);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 4, "401 확인 후 남은 대상(닷)은 발송하지 않아야 합니다: " + calls.length);
      assert.strictEqual(
        calls.filter(function (c) { return c.body.source === "dashboard-dot"; }).length,
        1,
        "실패했던 닷은 재시도 호출 0건(1차 호출만)"
      );
      assert.strictEqual(doc.getElementById("app").hidden, true, "세션 종료 후 로그인 화면");
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null, "batch 저장 삭제");
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.feed.v1"), null, "피드 저장 삭제");
      assert.strictEqual(doc.getElementById("multi-result").hidden, true, "결과 패널 반영 없음");
      assert.strictEqual(doc.getElementById("multi-retry").hidden, true);
      assert.strictEqual(doc.querySelectorAll("#dash-feed .msg").length, 0, "종료 후 피드 반영 없음");
      assert.strictEqual(doc.getElementById("stat-pending").textContent, "0");
      assert.strictEqual(windowErrors.length, 0, "window error 없음: " + windowErrors.join(" | "));
      assert.strictEqual(unhandled.length, 0, "unhandled rejection(TypeError) 없음: " + unhandled.map(String).join(" | "));
      /* 로그아웃 후 sending 이 풀려 다음 로그인에서 바로 입력 가능해야 합니다. */
      assert.strictEqual(doc.getElementById("dash-send").disabled, false, "전송 잠금 해제");
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      env.win.close();
    }
  });

  await test("401 세션 만료가 다중 발송 중간에 나면 남은 대상 발송 중단 · in-flight 결과 반영 없음", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const windowErrors = [];
      win.addEventListener("error", function (ev) { windowErrors.push(ev.message || String(ev.error)); });
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.failSends["dashboard-chatgpt"] = 1;
      env.server.failSends["dashboard-chatgpt:response"] = {
        status: 401,
        payload: { ok: false, error: "unauthorized", detail: "세션이 만료되었습니다" }
      };
      type(win, doc.getElementById("dash-input"), "401 중간 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("auth-gate").hidden === false;
      }, 1000);
      await wait(150);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 2, "피클AI 성공 → Codex 401 → 닷 발송 중단: " + calls.length);
      assert.deepStrictEqual(calls.map(function (c) { return c.body.source; }), ["dashboard-pickle", "dashboard-chatgpt"]);
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null);
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.feed.v1"), null);
      assert.strictEqual(doc.getElementById("multi-result").hidden, true);
      assert.strictEqual(doc.querySelectorAll("#dash-feed .msg").length, 0);
      assert.strictEqual(windowErrors.length, 0, "window error 없음: " + windowErrors.join(" | "));
    } finally {
      env.win.close();
    }
  });

  await test("mid-batch 임시 기록 지우기: in-flight 응답이 새 세션 피드·sessionStorage 에 반영되지 않고 남은 대상 발송 중단", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const windowErrors = [];
      win.addEventListener("error", function (ev) { windowErrors.push(ev.message || String(ev.error)); });
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.sendDelayBySource["dashboard-pickle"] = 120;
      type(win, doc.getElementById("dash-input"), "이전 배치 지시");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return sendCalls(env.calls).length >= 1;
      }, 500);
      /* 첫 대상(피클AI) 응답이 in-flight 인 동안 임시 기록 지우기 → reset() */
      doc.getElementById("settings-clear").click();
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null, "지우기 직후 batch 삭제");
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.feed.v1"), null, "지우기 직후 피드 삭제");

      /* 새 세션에서 곧바로 새 다중 발송 — 이전 in-flight 응답보다 먼저 새 batch 가 시작됩니다. */
      type(win, doc.getElementById("dash-input"), "새 배치 지시");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 2000);
      await wait(300);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 4, "이전 batch 는 in-flight 1건만 + 새 batch 3건: " + calls.length);
      assert.strictEqual(
        calls.filter(function (c) { return c.body.message === "이전 배치 지시"; }).length,
        1,
        "이전 batch 의 남은 대상(Codex·닷)은 발송 중단"
      );
      assert.strictEqual(
        calls.filter(function (c) { return c.body.message === "새 배치 지시"; }).length,
        3,
        "새 batch 는 3명 모두 발송"
      );

      const feedStored = storedDashboardFeed(win);
      assert.strictEqual(
        feedStored.filter(function (e) { return e.message === "이전 배치 지시"; }).length,
        0,
        "이전 in-flight 응답이 새 세션 피드에 반영되면 안 됩니다"
      );
      const freshStored = feedStored.filter(function (e) { return e.message === "새 배치 지시"; });
      assert.strictEqual(freshStored.length, 3, "새 batch 피드만 유지");
      assert.strictEqual(new Set(freshStored.map(function (e) { return e.id; })).size, 3, "새 batch 독립 서버 ID");
      freshStored.forEach(function (e) {
        assert.ok(String(e.id).indexOf("msg_sent_") === 0, "새 batch 서버 ID: " + e.id);
        assert.strictEqual(e.status, "pending");
      });
      const batchNow = storedMultiBatch(win);
      assert.ok(batchNow, "새 batch 저장 유지");
      assert.strictEqual(batchNow.text, "새 배치 지시");
      batchNow.items.forEach(function (it) {
        assert.strictEqual(it.state, "sent", "새 batch 결과 " + it.target);
      });
      assert.strictEqual(dashboardRowByBubble(doc, "이전 배치 지시").length, 0, "이전 지시 말풍선 없음");
      assert.strictEqual(dashboardRowByBubble(doc, "새 배치 지시").length, 3, "새 지시 말풍선 3개");
      assert.strictEqual(windowErrors.length, 0, "window error 없음: " + windowErrors.join(" | "));
    } finally {
      env.win.close();
    }
  });

  await test("mid-batch 계정 전환: in-flight 응답이 피드·sessionStorage 에 반영되지 않고 남은 대상 발송 중단", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const windowErrors = [];
      win.addEventListener("error", function (ev) { windowErrors.push(ev.message || String(ev.error)); });
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.sendDelayBySource["dashboard-pickle"] = 80;
      type(win, doc.getElementById("dash-input"), "계정 전환 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return sendCalls(env.calls).length >= 1;
      }, 500);
      /* in-flight 중 로그인 계정이 바뀐 상황 */
      win.PM.app.state.session.email = "other@example.com";
      await wait(250);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 1, "계정 전환 후 남은 대상은 발송하지 않아야 합니다: " + calls.length);
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null, "이전 계정 batch 폐기");
      const feedStored = storedDashboardFeed(win).filter(function (e) { return e.message === "계정 전환 테스트"; });
      feedStored.forEach(function (e) {
        assert.ok(String(e.id).indexOf("local_") === 0, "늦은 응답의 서버 ID가 반영되면 안 됩니다: " + e.id);
        assert.notStrictEqual(e.status, "pending", "늦은 응답의 성공 상태가 반영되면 안 됩니다");
      });
      assert.strictEqual(
        feedStored.filter(function (e) { return String(e.id).indexOf("msg_sent_") === 0; }).length,
        0,
        "서버 ID 채택 0건"
      );
      assert.strictEqual(doc.getElementById("multi-result").hidden, true, "이전 batch 결과 패널 숨김");
      assert.strictEqual(doc.getElementById("dash-send").disabled, false, "전송 잠금 해제");
      assert.strictEqual(windowErrors.length, 0, "window error 없음: " + windowErrors.join(" | "));
    } finally {
      env.win.close();
    }
  });

  await test("res.target 누락 · duplicate:true 의 target/id 누락·불일치 → 결과 미확인 · target 일치 duplicate 만 성공", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.sendResponses["dashboard-pickle"] = [
        { status: 200, payload: { ok: true, id: "msg_no_target_1", status: "pending", source: "dashboard-pickle" } }
      ];
      env.server.sendResponses["dashboard-chatgpt"] = [
        { status: 200, payload: { ok: true, id: "msg_dup_no_target", status: "pending", source: "dashboard-chatgpt", duplicate: true, target: "" } }
      ];
      env.server.sendResponses["dashboard-dot"] = [
        { status: 200, payload: { ok: true, id: "msg_dup_wrong_target", status: "pending", source: "dashboard-dot", duplicate: true, target: "pickle" } }
      ];
      type(win, doc.getElementById("dash-input"), "target 검증 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 실패") !== -1;
      }, 1000);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 3);
      const keys = calls.map(function (c) { return c.body.idempotency_key; });
      const summary = doc.getElementById("multi-result-summary").textContent;
      assert.ok(summary.indexOf("성공 0명") !== -1, summary);
      assert.ok(summary.indexOf("결과 미확인 3명") !== -1, summary);
      assert.ok(summary.indexOf("발송 완료") === -1);
      let rows = doc.querySelectorAll("#multi-result-list .multi-result-item");
      assert.strictEqual(rows.length, 3);
      rows.forEach(function (row) {
        assert.ok(row.classList.contains("is-unverified"), "성공으로 표시되면 안 됩니다: " + row.className);
      });
      assert.ok(rows[0].textContent.indexOf("target") !== -1 && rows[0].textContent.indexOf("없어") !== -1, rows[0].textContent);
      assert.ok(rows[1].textContent.indexOf("target") !== -1 && rows[1].textContent.indexOf("없어") !== -1, rows[1].textContent);
      assert.ok(rows[2].textContent.indexOf("일치하지 않습니다") !== -1, rows[2].textContent);
      assert.ok(rows[2].textContent.indexOf("msg_dup_wrong_target") === -1, "불일치 응답 ID 를 성공 ID 로 쓰지 않습니다");
      assert.ok(rows[1].textContent.indexOf("msg_dup_no_target") === -1);
      assert.ok(rows[0].textContent.indexOf("msg_no_target_1") === -1);

      let stored = storedDashboardFeed(win).filter(function (e) { return e.message === "target 검증 테스트"; });
      assert.strictEqual(stored.length, 3);
      stored.forEach(function (e) {
        assert.strictEqual(e.status, "unverified");
        assert.ok(String(e.id).indexOf("local_") === 0, "서버 ID 를 채택하지 않음");
      });
      const batchMid = storedMultiBatch(win);
      batchMid.items.forEach(function (it) {
        assert.strictEqual(it.state, "unverified", it.target);
        assert.strictEqual(it.msgId, null);
        assert.ok(it.idemKey && it.error, "idemKey 유지 + 사유 표시");
      });
      const retry = doc.getElementById("multi-retry");
      assert.strictEqual(retry.hidden, false);
      assert.ok(retry.textContent.indexOf("실패·미확인 대상만 재시도 (3명)") !== -1, retry.textContent);

      /* 재시도: 닷은 target 일치 + 기존 ID 인 duplicate 응답 → 성공 채택, 나머지는 신규 성공 */
      env.server.idempotent[keys[2]] = { id: "msg_prev_dup_dot", target: "dot" };
      retry.click();
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1000);
      const after = sendCalls(env.calls);
      assert.strictEqual(after.length, 6, "미확인 3명만 같은 idemKey 로 재시도");
      assert.deepStrictEqual(after.slice(3).map(function (c) { return c.body.idempotency_key; }), keys);
      const summary2 = doc.getElementById("multi-result-summary").textContent;
      assert.ok(summary2.indexOf("성공 3명") !== -1, summary2);
      rows = doc.querySelectorAll("#multi-result-list .multi-result-item");
      rows.forEach(function (row) { assert.ok(row.classList.contains("is-sent")); });
      assert.ok(rows[2].textContent.indexOf("msg_prev_dup_dot") !== -1, rows[2].textContent);
      assert.ok(rows[2].textContent.indexOf("중복 방지 재확인") !== -1, rows[2].textContent);
      stored = storedDashboardFeed(win).filter(function (e) { return e.message === "target 검증 테스트"; });
      const byTarget = {};
      stored.forEach(function (e) { byTarget[e.target] = e; });
      assert.strictEqual(byTarget.dot.id, "msg_prev_dup_dot", "duplicate 응답의 기존 서버 ID 채택");
      assert.ok(String(byTarget.pickle.id).indexOf("msg_sent_") === 0);
      assert.ok(String(byTarget.chatgpt.id).indexOf("msg_sent_") === 0);

      /* duplicate:true 인데 id 없음 → 미확인 · duplicate:true + target/id 일치 → 성공 */
      const dotBox = doc.getElementById("multi-target-dot");
      dotBox.checked = false;
      fire(win, dotBox, "change");
      env.server.sendResponses["dashboard-pickle"] = [
        { status: 200, payload: { ok: true, status: "pending", source: "dashboard-pickle", duplicate: true, target: "pickle" } }
      ];
      env.server.sendResponses["dashboard-chatgpt"] = [
        { status: 200, payload: { ok: true, id: "msg_dup_ok_1", status: "pending", source: "dashboard-chatgpt", duplicate: true, target: "chatgpt" } }
      ];
      type(win, doc.getElementById("dash-input"), "duplicate 검증 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("부분 실패") !== -1;
      }, 1100);
      const summary3 = doc.getElementById("multi-result-summary").textContent;
      assert.ok(summary3.indexOf("성공 1명") !== -1, summary3);
      assert.ok(summary3.indexOf("결과 미확인 1명") !== -1, summary3);
      rows = doc.querySelectorAll("#multi-result-list .multi-result-item");
      assert.strictEqual(rows.length, 2);
      assert.ok(rows[0].classList.contains("is-unverified"), "duplicate + id 없음 → 미확인");
      assert.ok(rows[0].textContent.indexOf("메시지 ID") !== -1, rows[0].textContent);
      assert.ok(rows[1].classList.contains("is-sent"), "duplicate + target/id 일치 → 성공");
      assert.ok(rows[1].textContent.indexOf("msg_dup_ok_1") !== -1 && rows[1].textContent.indexOf("중복 방지 재확인") !== -1, rows[1].textContent);
      const storedDup = storedDashboardFeed(win).filter(function (e) { return e.message === "duplicate 검증 테스트"; });
      const dupByTarget = {};
      storedDup.forEach(function (e) { dupByTarget[e.target] = e; });
      assert.strictEqual(dupByTarget.pickle.status, "unverified");
      assert.strictEqual(dupByTarget.chatgpt.status, "pending");
      assert.strictEqual(dupByTarget.chatgpt.id, "msg_dup_ok_1");
    } finally {
      env.win.close();
    }
  });

  await test("sessionStorage.setItem 실패 시 새로고침 복구 불가 경고를 UI 에 표시하고 전송 전에 확인한다", async function () {
    const env = await createEnv();
    const win = env.win;
    const originalSetItem = win.Storage.prototype.setItem;
    try {
      const doc = env.doc;
      doc.getElementById("multi-toggle").click();
      checkMulti(doc, "pickle");
      checkMulti(doc, "dot");
      const warning = doc.getElementById("multi-storage-warning");
      assert.ok(warning, "경고 요소가 있어야 합니다");
      assert.strictEqual(warning.hidden, true, "정상 저장이면 경고는 숨김");

      let writeAttempts = 0;
      win.Storage.prototype.setItem = function () {
        writeAttempts += 1;
        throw new win.DOMException("quota exceeded", "QuotaExceededError");
      };
      /* 전송 전 다중 모드 재진입(임시 저장 probe 실패) → 경고 표시 */
      doc.getElementById("multi-toggle").click();
      doc.getElementById("multi-toggle").click();
      assert.ok(writeAttempts > 0, "저장 실패 감지 시도");
      assert.strictEqual(warning.hidden, false, "sessionStorage 쓰기 실패 시 경고 표시");
      assert.ok(warning.textContent.indexOf("새로고침") !== -1, warning.textContent);
      assert.ok(warning.textContent.indexOf("복구") !== -1, warning.textContent);
      assert.ok(warning.textContent.indexOf("중복 방지") !== -1, warning.textContent);

      type(win, doc.getElementById("dash-input"), "저장 실패 테스트");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1000);
      assert.strictEqual(sendCalls(env.calls).length, 2, "저장 실패해도 전송 자체는 진행");
      assert.strictEqual(warning.hidden, false, "전송 후에도 경고 유지");
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null, "저장 실패로 batch 미보존");
      assert.ok(doc.getElementById("multi-result-summary").textContent.indexOf("성공 2명") !== -1);
    } finally {
      win.Storage.prototype.setItem = originalSetItem;
      env.win.close();
    }
  });

  await test("stale batch 지연 401(임시 기록 지우기 후 새 batch): 새 세션·토큰·배치·피드 유지 — handleApiError/signOut 미호출", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const windowErrors = [];
      win.addEventListener("error", function (ev) { windowErrors.push(ev.message || String(ev.error)); });
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      /* 1차 batch: 첫 대상(피클AI) 응답이 150ms 뒤 401 로 도착하도록 지연 */
      env.server.sendDelayBySource["dashboard-pickle"] = 150;
      env.server.failSends["dashboard-pickle"] = 1;
      env.server.failSends["dashboard-pickle:response"] = {
        status: 401,
        payload: { ok: false, error: "unauthorized", detail: "세션이 만료되었습니다" }
      };
      type(win, doc.getElementById("dash-input"), "이전 배치 지시");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return sendCalls(env.calls).length >= 1;
      }, 500);

      /* in-flight 중 임시 기록 지우기 → 이전 batch 폐기, 곧바로 새 batch 시작(피클AI 제외라 지연·401 없음) */
      doc.getElementById("settings-clear").click();
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null, "지우기 직후 이전 batch 삭제");
      /* 피클AI 해제 + 뮤즈·서브 피클 추가 선택(지연·401 없는 대상만) */
      const pickleBox = doc.getElementById("multi-target-pickle");
      pickleBox.checked = false;
      fire(win, pickleBox, "change");
      ["muse", "sryan"].forEach(function (key) {
        checkMulti(doc, key);
      });
      type(win, doc.getElementById("dash-input"), "새 배치 지시");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1;
      }, 1000);
      const newBatchDoneAt = sendCalls(env.calls).length;

      /* 이전 batch 의 지연된 401 이 지금 도착하도록 충분히 기다립니다. */
      await wait(300);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, newBatchDoneAt, "늦은 401 이후 추가 발송 없음: " + calls.length);
      assert.strictEqual(
        calls.filter(function (c) { return c.body.message === "이전 배치 지시"; }).length,
        1,
        "이전 batch 는 in-flight 1건만(남은 대상 발송 중단)"
      );
      assert.strictEqual(
        calls.filter(function (c) { return c.body.message === "새 배치 지시"; }).length,
        4,
        "새 batch 는 4명 모두 발송(기존 체크 유지: chatgpt·dot + muse·sryan)"
      );

      /* 새 세션·토큰 그대로 — stale 401 로 signOut/handleApiError 가 호출되면 안 됩니다. */
      assert.ok(win.PM.app.state.session, "새 세션이 유지되어야 합니다");
      assert.strictEqual(win.PM.app.state.session.email, "demo@example.com", "세션 계정 유지");
      assert.strictEqual(win.PM.app.state.session.token, "session-test-token", "세션 토큰 유지");
      const storedSession = JSON.parse(win.sessionStorage.getItem(SESSION_KEY) || "null");
      assert.ok(storedSession, "sessionStorage 세션 유지");
      assert.strictEqual(storedSession.token, "session-test-token", "sessionStorage 토큰 유지");
      assert.strictEqual(storedSession.email, "demo@example.com");
      assert.strictEqual(doc.getElementById("auth-gate").hidden, true, "로그인 화면으로 돌아가면 안 됩니다");
      assert.strictEqual(doc.getElementById("app").hidden, false, "앱 화면 유지");

      const batchNow = storedMultiBatch(win);
      assert.ok(batchNow, "새 batch 저장 유지");
      assert.strictEqual(batchNow.text, "새 배치 지시", "새 batch 가 이전 batch 로 덮이면 안 됩니다");
      batchNow.items.forEach(function (it) {
        assert.strictEqual(it.state, "sent", "새 batch 결과 " + it.target);
      });
      const feedStored = storedDashboardFeed(win);
      assert.strictEqual(
        feedStored.filter(function (e) { return e.message === "이전 배치 지시"; }).length,
        0,
        "이전 batch 피드가 섞이면 안 됩니다"
      );
      const freshStored = feedStored.filter(function (e) { return e.message === "새 배치 지시"; });
      assert.strictEqual(freshStored.length, 4, "새 batch 피드 4건 유지");
      freshStored.forEach(function (e) {
        assert.ok(String(e.id).indexOf("msg_sent_") === 0, "새 batch 서버 ID 유지: " + e.id);
      });
      assert.strictEqual(dashboardRowByBubble(doc, "이전 배치 지시").length, 0, "이전 지시 말풍선 없음");
      assert.strictEqual(dashboardRowByBubble(doc, "새 배치 지시").length, 4, "새 지시 말풍선 4개");
      assert.ok(doc.getElementById("multi-result-summary").textContent.indexOf("발송 완료") !== -1, "새 batch 결과 요약 유지");
      assert.strictEqual(windowErrors.length, 0, "window error 없음: " + windowErrors.join(" | "));
    } finally {
      env.win.close();
    }
  });

  await test("stale batch 지연 401(새 계정 로그인): 새 세션·토큰 유지 · 로그아웃/재설정 없음", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const windowErrors = [];
      win.addEventListener("error", function (ev) { windowErrors.push(ev.message || String(ev.error)); });
      doc.getElementById("multi-toggle").click();
      ["pickle", "chatgpt", "dot"].forEach(function (key) {
        checkMulti(doc, key);
      });
      env.server.sendDelayBySource["dashboard-pickle"] = 120;
      env.server.failSends["dashboard-pickle"] = 1;
      env.server.failSends["dashboard-pickle:response"] = {
        status: 401,
        payload: { ok: false, error: "unauthorized", detail: "세션이 만료되었습니다" }
      };
      type(win, doc.getElementById("dash-input"), "이전 계정 배치");
      submit(win, doc.getElementById("dash-composer"));
      await waitFor(function () {
        return sendCalls(env.calls).length >= 1;
      }, 500);

      /* in-flight 중 새 계정으로 로그인된 상황 */
      const newSession = {
        token: "session-new-token",
        tokenType: "Bearer",
        expiresAt: futureIso(120),
        email: "new@example.com",
        issuedAt: new Date().toISOString()
      };
      win.PM.app.state.session = newSession;
      win.sessionStorage.setItem(SESSION_KEY, JSON.stringify(newSession));

      /* 이전 batch 의 지연된 401 이 도착하도록 기다립니다. */
      await wait(300);

      const calls = sendCalls(env.calls);
      assert.strictEqual(calls.length, 1, "계정 전환 후 남은 대상은 발송하지 않습니다: " + calls.length);
      assert.deepStrictEqual(calls.map(function (c) { return c.body.message; }), ["이전 계정 배치"]);
      /* stale 401 로 새 계정 세션이 signOut 되면 안 됩니다. */
      assert.ok(win.PM.app.state.session, "새 계정 세션 유지");
      assert.strictEqual(win.PM.app.state.session.email, "new@example.com", "새 계정 유지");
      assert.strictEqual(win.PM.app.state.session.token, "session-new-token", "새 계정 토큰 유지");
      const storedSession = JSON.parse(win.sessionStorage.getItem(SESSION_KEY) || "null");
      assert.ok(storedSession, "sessionStorage 새 세션 유지");
      assert.strictEqual(storedSession.email, "new@example.com");
      assert.strictEqual(storedSession.token, "session-new-token");
      assert.strictEqual(doc.getElementById("auth-gate").hidden, true, "로그인 화면으로 돌아가면 안 됩니다");
      assert.strictEqual(doc.getElementById("app").hidden, false, "앱 화면 유지");
      assert.strictEqual(win.sessionStorage.getItem("pm.dash.multi.v1"), null, "이전 계정 batch 는 폐기");
      const feedStored = storedDashboardFeed(win).filter(function (e) { return e.message === "이전 계정 배치"; });
      feedStored.forEach(function (e) {
        assert.ok(String(e.id).indexOf("local_") === 0, "늦은 응답의 서버 ID가 반영되면 안 됩니다: " + e.id);
      });
      assert.strictEqual(doc.getElementById("multi-result").hidden, true, "이전 batch 결과 패널 숨김");
      assert.strictEqual(doc.getElementById("dash-send").disabled, false, "전송 잠금 해제");
      assert.strictEqual(windowErrors.length, 0, "window error 없음: " + windowErrors.join(" | "));
    } finally {
      env.win.close();
    }
  });

  await test("범위 명시: 다중 발송은 비서실 대시보드 전용 · 에이전트 채팅방 1회 질문/자동 회의는 기존 유지", async function () {
    const env = await createEnv();
    try {
      const doc = env.doc;
      const note = doc.querySelector(".multi-note").textContent;
      assert.ok(note.indexOf("비서실 대시보드 전용") !== -1, note);
      assert.ok(note.indexOf("에이전트 채팅방") !== -1, note);
      assert.ok(note.indexOf("1회 질문") !== -1 && note.indexOf("자동 회의") !== -1, note);
      assert.ok(doc.getElementById("agent-mode-single"), "에이전트 채팅방 1회 질문 모드 유지");
      assert.ok(doc.getElementById("agent-mode-meeting"), "에이전트 채팅방 자동 회의 모드 유지");
      assert.ok(doc.getElementById("agent-turn-picker"), "회의 턴 선택 유지");
      assert.ok(doc.querySelector("#view-dashboard #multi-panel"), "다중 패널은 대시보드 전용");
      assert.strictEqual(doc.querySelectorAll("#view-agent #multi-panel, #view-agent #multi-toggle").length, 0, "에이전트 채팅방에는 다중 발송 UI 없음");
    } finally {
      env.win.close();
    }
  });

  /* ------------------------------------------------ 작업 현황판 (읽기 전용) */

  function boardFeedItem(overrides) {
    const base = {
      id: "msg_" + Math.random().toString(16).slice(2, 10) + "000000000000",
      message: "기본 지시 내용입니다.",
      reply: null,
      source: "dot",
      sender: "muse",
      authenticated_source: "muse",
      auth_kind: "muse_key",
      target: "dot",
      replied_by: null,
      reply_auth_kind: null,
      status: "pending",
      acked: false,
      created_at: isoAgo(120),
      replied_at: null,
      read_at: null,
      read_by: null,
      read_auth_kind: null
    };
    return Object.assign(base, overrides || {});
  }

  function feedCalls(calls) {
    return callsTo(calls, "/api/agent-chat/feed");
  }

  function boardRows(doc) {
    return Array.prototype.slice.call(doc.querySelectorAll("#board-list .board-row"));
  }

  function boardCards(doc) {
    return Array.prototype.slice.call(doc.querySelectorAll("#board-cards .board-card"));
  }

  async function openBoard(env) {
    env.doc.getElementById("tab-board").click();
    await waitFor(function () {
      return env.doc.getElementById("board-scope").textContent.indexOf("이번 조회") !== -1;
    }, 1500);
  }

  await test("작업 현황판: 탭 전환 · feed 1회만 읽기(자동 폴링 없음) · 새로고침은 같은 feed 재조회 · 기존 화면 유지", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({ id: "msg_a1b2c3d4e5f60718293a", message: "닷 확인 항목", target: "dot" }),
        boardFeedItem({ id: "msg_a1b2c3d4e5f60718293b", message: "서브 항목", target: "sryan", source: "sryan" })
      ];
      const beforeCalls = env.calls.length;
      doc.getElementById("tab-board").click();
      await waitFor(function () {
        return doc.getElementById("board-scope").textContent.indexOf("이번 조회 2건") !== -1;
      }, 1500);

      assert.strictEqual(doc.getElementById("view-board").hidden, false, "작업 현황판 뷰가 보여야 합니다");
      assert.strictEqual(doc.getElementById("view-dashboard").hidden, true, "비서실 뷰는 숨겨야 합니다");
      assert.strictEqual(doc.getElementById("view-agent").hidden, true, "채팅방 뷰는 숨겨야 합니다");
      assert.strictEqual(doc.getElementById("tab-board").getAttribute("aria-selected"), "true");
      assert.strictEqual(doc.getElementById("tab-dashboard").getAttribute("aria-selected"), "false");
      assert.ok(doc.title.indexOf("작업 현황판") !== -1, "문서 제목이 작업 현황판이어야 합니다: " + doc.title);

      const fetched = feedCalls(env.calls);
      assert.strictEqual(fetched.length, 1, "탭을 열 때 feed 조회는 1회여야 합니다: " + fetched.length);
      assert.ok(fetched[0].search.indexOf("limit=200") !== -1, "limit=200 조회여야 합니다: " + fetched[0].search);
      assert.strictEqual(fetched[0].headers.Authorization, "Bearer session-test-token", "세션 토큰 인증");
      assert.strictEqual(doc.getElementById("board-scope").textContent.indexOf("GET /api/agent-chat/feed?limit=200") !== -1, true, "조회 범위 표시");

      /* 읽기 전용: send/reply/ack/post 호출 0건 */
      const writeCalls = env.calls.slice(beforeCalls).filter(function (call) {
        return ["/api/muse-chat/send", "/api/muse-chat/reply", "/api/muse-chat/ack", "/api/agent-chat/post"].indexOf(call.pathname) !== -1;
      });
      assert.strictEqual(writeCalls.length, 0, "작업 현황판은 쓰기 API를 호출하지 않습니다: " + JSON.stringify(writeCalls));

      /* 자동 폴링 없음: 잠시 기다려도 추가 호출이 없어야 합니다. */
      const totalBefore = env.calls.length;
      await wait(180);
      assert.strictEqual(env.calls.length, totalBefore, "자동 폴링/추가 호출이 없어야 합니다");
      assert.strictEqual(feedCalls(env.calls).length, 1, "feed 추가 호출 없음");

      /* 수동 새로고침 버튼: 같은 feed 1회 재조회 */
      doc.getElementById("board-refresh").click();
      await waitFor(function () {
        return feedCalls(env.calls).length === 2 && doc.getElementById("board-refresh").disabled === false;
      }, 1500);
      assert.strictEqual(doc.getElementById("board-refresh").textContent, "새로고침");
      const postRefreshWrites = env.calls.filter(function (call) {
        return call.method !== "GET";
      });
      assert.strictEqual(postRefreshWrites.length, 0, "새로고침도 GET 읽기만 합니다");

      /* 기존 화면 유지: 비서실 · 채팅방 탭으로 돌아가도 동작 */
      doc.getElementById("tab-dashboard").click();
      await wait(30);
      assert.strictEqual(doc.getElementById("view-dashboard").hidden, false, "비서실 탭 복귀");
      assert.ok(doc.getElementById("dash-composer"), "비서실 입력 폼 유지");
      doc.getElementById("tab-agent").click();
      await wait(30);
      assert.strictEqual(doc.getElementById("view-agent").hidden, false, "채팅방 탭 유지");
      assert.ok(doc.getElementById("agent-composer"), "채팅방 입력 폼 유지");
      const beforeReopen = feedCalls(env.calls).length;
      doc.getElementById("tab-board").click();
      await waitFor(function () {
        return feedCalls(env.calls).length === beforeReopen + 1;
      }, 1500);
      assert.strictEqual(feedCalls(env.calls).length, beforeReopen + 1, "다시 열면 feed 1회 재조회");
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: 상태 분류 요약(답변 완료 / 종료 기록만 있음(답변 없음) / 읽음·답변 대기 / 읽음 기록 없음·대기) · 응답 완료율(답변 대상·조회 전체) · ACK 별도 배지", async function () {
    const env = await createEnv();
    try {
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({
          id: "msg_done_acked000000000001",
          message: "완료 + ACK 항목",
          reply: "처리 완료했습니다",
          status: "done",
          target: "dot",
          sender: "muse",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          acked: true,
          created_at: isoAgo(120),
          read_at: isoAgo(90),
          read_by: "dot",
          read_auth_kind: "dot_key",
          replied_at: isoAgo(30)
        }),
        boardFeedItem({
          id: "msg_done_unacked0000000002",
          message: "완료 + ACK 대기 항목",
          reply: "답변만 있고 ACK 없음",
          status: "done",
          target: "muse",
          source: "dashboard",
          sender: "dashboard",
          auth_kind: "session",
          replied_by: "muse",
          reply_auth_kind: "muse_key",
          acked: false,
          created_at: isoAgo(80),
          read_at: isoAgo(50),
          read_by: "muse",
          read_auth_kind: "muse_key",
          replied_at: isoAgo(20)
        }),
        boardFeedItem({
          id: "msg_pending_read0000000003",
          message: "읽었지만 답변 전 항목",
          status: "pending",
          target: "sryan",
          source: "sryan",
          sender: "dot",
          auth_kind: "dot_key",
          acked: false,
          created_at: isoAgo(90),
          read_at: isoAgo(40),
          read_by: "sryan",
          read_auth_kind: "sryan_key"
        }),
        boardFeedItem({
          id: "msg_pending_unread00000004",
          message: "읽음 기록 없는 대기 항목",
          status: "pending",
          target: "dot",
          sender: "muse",
          acked: false,
          created_at: isoAgo(5)
        })
      ];
      await openBoard(env);

      assert.strictEqual(doc.getElementById("board-count-total").textContent, "4");
      assert.strictEqual(doc.getElementById("board-count-done").textContent, "2", "답변 완료 2건(ACK 여부와 무관)");
      assert.strictEqual(doc.getElementById("board-count-done-no-reply").textContent, "0", "종료 기록만 있음(답변 없음) 0건");
      assert.strictEqual(doc.getElementById("board-count-pending-read").textContent, "1");
      assert.strictEqual(doc.getElementById("board-count-pending-unread").textContent, "1");
      assert.strictEqual(doc.getElementById("board-count-acked").textContent, "1", "ACK 확인은 답변 완료와 별도 집계");
      assert.strictEqual(doc.getElementById("board-rate-label").textContent, "응답 완료율(답변 대상 4건 중 2건, 조회 전체 4건)");
      assert.strictEqual(doc.getElementById("board-rate-value").textContent, "50% (2/4)");
      assert.ok(doc.getElementById("board-rate-foot").textContent.indexOf("작업 진행률이 아닙니다") !== -1);
      assert.ok(doc.getElementById("board-rate-foot").textContent.indexOf("조회 전체 4건") !== -1, "조회 전체 별도 표기");
      assert.ok(doc.getElementById("board-summary-tiles").textContent.indexOf("응답 완료율") === -1, "비율 라벨은 별도 영역에 표시");

      const rowDone = doc.querySelector('#board-list .board-row[data-id="msg_done_acked000000000001"]');
      const rowUnacked = doc.querySelector('#board-list .board-row[data-id="msg_done_unacked0000000002"]');
      const rowRead = doc.querySelector('#board-list .board-row[data-id="msg_pending_read0000000003"]');
      const rowUnread = doc.querySelector('#board-list .board-row[data-id="msg_pending_unread00000004"]');
      assert.ok(rowDone && rowUnacked && rowRead && rowUnread, "4건 모두 목록에 표시");

      /* 답변 완료 분류는 acked 와 무관 */
      assert.strictEqual(rowDone.getAttribute("data-state"), "done");
      assert.strictEqual(rowUnacked.getAttribute("data-state"), "done");
      assert.ok(rowDone.textContent.indexOf("답변 완료") !== -1);
      assert.ok(rowUnacked.textContent.indexOf("답변 완료") !== -1);
      /* ACK 는 별도 작은 배지 */
      assert.ok(rowDone.querySelector(".board-badge--ack-acked").textContent.indexOf("ACK 확인") !== -1);
      assert.ok(rowUnacked.querySelector(".board-badge--ack-unacked").textContent.indexOf("ACK 대기") !== -1);
      assert.strictEqual(rowDone.querySelectorAll(".board-badge").length, 2, "상태 배지와 ACK 배지가 별도 요소로 분리");
      assert.ok(rowDone.querySelector(".board-badge--done") !== rowDone.querySelector(".board-badge--ack-acked"), "ACK 배지는 답변 완료 배지와 다른 요소");

      /* 답변 전 항목은 읽음 여부로만 구분, ACK 배지 없음 */
      assert.strictEqual(rowRead.getAttribute("data-state"), "pending-read");
      assert.ok(rowRead.textContent.indexOf("읽음 · 답변 대기") !== -1);
      assert.ok(rowRead.textContent.indexOf("읽음 · 피클(Sryan) ·") !== -1, "읽음 표시(KST 포함): " + rowRead.textContent);
      assert.ok(/\d\d:\d\d/.test(rowRead.textContent), "읽음 KST 시각 표시");
      assert.strictEqual(rowRead.querySelector(".board-badge--ack-acked, .board-badge--ack-unacked"), null, "대기 항목에는 ACK 배지 없음");

      assert.strictEqual(rowUnread.getAttribute("data-state"), "pending-unread");
      assert.ok(rowUnread.textContent.indexOf("읽음 기록 없음 · 대기") !== -1);
      assert.ok(rowUnread.textContent.indexOf("읽음 기록 없음") !== -1);

      /* 정렬: 주의 필요(미읽음·오래 대기) 먼저 → 대기 시간 긴 순 */
      const order = boardRows(doc).map(function (row) { return row.getAttribute("data-id"); });
      assert.strictEqual(order[0], "msg_pending_read0000000003", "오래 대기(90분)가 먼저: " + order.join(","));
      assert.strictEqual(order[1], "msg_pending_unread00000004", "미읽음(주의 필요) 다음: " + order.join(","));
      assert.strictEqual(order[2], "msg_done_unacked0000000002", "답변 완료는 대기 뒤: " + order.join(","));
      assert.strictEqual(order[3], "msg_done_acked000000000001", "완료는 최근 답변 순: " + order.join(","));
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: AI별 카드(target 기준) · 주의 필요 먼저 → 대기 시간 긴 순 · 발신자/제목/읽음/경과/최근 답변 · 카드 클릭 필터", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      env.server.feed = [
        /* dot: 미읽음(주의) + 최근 답변 */
        boardFeedItem({
          id: "msg_dot_unread00000000001",
          message: "[발신: 뮤즈 → 수신: 닷] Ryan 지시다. 현황판 문구를 정리해줘.",
          status: "pending",
          target: "dot",
          sender: "muse",
          auth_kind: "muse_key",
          created_at: isoAgo(10)
        }),
        boardFeedItem({
          id: "msg_dot_done0000000000002",
          message: "닷 완료 항목",
          reply: "닷 답변",
          status: "done",
          target: "dot",
          sender: "muse",
          auth_kind: "muse_key",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          acked: true,
          created_at: isoAgo(300),
          read_at: isoAgo(280),
          read_by: "dot",
          read_auth_kind: "dot_key",
          replied_at: isoAgo(15)
        }),
        /* sryan: 200분 대기(오래 미처리, 주의) */
        boardFeedItem({
          id: "msg_sryan_old000000000003",
          message: "서브 오래 대기 항목",
          status: "pending",
          target: "sryan",
          source: "sryan",
          sender: "dot",
          auth_kind: "dot_key",
          created_at: isoAgo(200),
          read_at: isoAgo(150),
          read_by: "sryan",
          read_auth_kind: "sryan_key"
        }),
        boardFeedItem({
          id: "msg_sryan_done00000000004",
          message: "서브 완료 항목",
          reply: "서브 답변",
          status: "done",
          target: "sryan",
          source: "sryan",
          sender: "dot",
          auth_kind: "dot_key",
          replied_by: "sryan",
          reply_auth_kind: "sryan_key",
          acked: false,
          created_at: isoAgo(500),
          read_at: isoAgo(480),
          read_by: "sryan",
          read_auth_kind: "sryan_key",
          replied_at: isoAgo(400)
        }),
        /* chatgpt: 3분 대기(주의 아님) */
        boardFeedItem({
          id: "msg_codex_wait00000000005",
          message: "Codex 대기 항목",
          status: "pending",
          target: "chatgpt",
          source: "chatgpt",
          sender: "dashboard",
          auth_kind: "session",
          created_at: isoAgo(3),
          read_at: isoAgo(2),
          read_by: "chatgpt",
          read_auth_kind: "codex_key"
        }),
        /* muse: 완료만 */
        boardFeedItem({
          id: "msg_muse_done000000000006",
          message: "뮤즈 완료 항목",
          reply: "뮤즈 답변",
          status: "done",
          target: "dashboard",
          source: "dashboard",
          sender: "dashboard",
          auth_kind: "session",
          replied_by: "muse",
          reply_auth_kind: "muse_key",
          acked: true,
          created_at: isoAgo(60),
          read_at: isoAgo(59),
          read_by: "muse",
          read_auth_kind: "muse_key",
          replied_at: isoAgo(5)
        }),
        /* 기타 대상(agent-room) 카드 */
        boardFeedItem({
          id: "msg_room_done000000000007",
          message: "회의 항목",
          reply: "회의 답변",
          status: "done",
          target: "agent-room",
          source: "agent-room",
          sender: "dashboard",
          auth_kind: "session",
          replied_by: "muse",
          reply_auth_kind: "muse_key",
          acked: true,
          created_at: isoAgo(30),
          read_at: isoAgo(29),
          read_by: "muse",
          read_auth_kind: "muse_key",
          replied_at: isoAgo(25)
        })
      ];
      await openBoard(env);

      const cards = boardCards(doc);
      const keys = cards.map(function (card) { return card.getAttribute("data-target-key"); });
      assert.strictEqual(keys.length, 6, "활성 5명 + 데이터에 있는 기타 대상 1 = 6 카드: " + keys.join(","));
      /* 주의 필요(오래 미처리/미읽음) 먼저 → 대기 시간 긴 순: sryan(200m) → dot(10m, 미읽음) → chatgpt(3m, 주의 아님) → 완료만/빈 카드 */
      assert.strictEqual(keys[0], "sryan", "가장 오래 대기한 주의 카드가 먼저: " + keys.join(","));
      assert.strictEqual(keys[1], "dot", "미읽음 주의 카드가 다음: " + keys.join(","));
      assert.strictEqual(keys[2], "chatgpt", "주의 아닌 대기 카드 다음: " + keys.join(","));
      assert.strictEqual(keys[3], "muse");
      assert.strictEqual(keys[4], "pickle");
      assert.strictEqual(keys[5], "other:agent-room");
      assert.strictEqual(cards[0].getAttribute("data-attention"), "true");
      assert.strictEqual(cards[1].getAttribute("data-attention"), "true");
      assert.strictEqual(cards[2].getAttribute("data-attention"), "false");
      assert.ok(cards[0].textContent.indexOf("주의 필요") !== -1);
      assert.ok(cards[2].querySelector(".board-badge--attention") === null, "주의 아닌 카드에는 주의 배지 없음");

      /* 카드 내용: 미처리 수 · 발신자 · 짧은 내용 · 읽음/경과 · 최근 답변 */
      const sryanCard = cards[0];
      assert.ok(sryanCard.textContent.indexOf("서브 피클") !== -1);
      assert.ok(sryanCard.textContent.indexOf("미처리 1 · 완료 1") !== -1, sryanCard.textContent);
      assert.ok(sryanCard.textContent.indexOf("닷") !== -1, "발신자 표시");
      assert.ok(sryanCard.textContent.indexOf("서브 오래 대기 항목") !== -1, "요청 내용 표시");
      assert.ok(sryanCard.textContent.indexOf("읽음 · 피클(Sryan) ·") !== -1, "읽음 시간/주체");
      assert.ok(sryanCard.textContent.indexOf("대기 3시간 경과") !== -1, "경과 시간: " + sryanCard.textContent);
      assert.ok(/최근 답변: \d\d:\d\d/.test(sryanCard.textContent), "최근 답변 시각(KST): " + sryanCard.textContent);

      const dotCard = cards[1];
      assert.ok(dotCard.textContent.indexOf("미읽음") === -1, "미읽음 단정 문구 없음");
      assert.ok(dotCard.textContent.indexOf("읽음 기록 없음 · 대기") !== -1);
      assert.ok(dotCard.textContent.indexOf("현황판 문구를 정리해줘") !== -1, "머리말 [..] 제거 후 내용 표시");

      const pickleCard = cards[4];
      assert.ok(pickleCard.textContent.indexOf("미처리 0 · 완료 0") !== -1);
      assert.ok(pickleCard.textContent.indexOf("미처리 지시 없음") !== -1);
      assert.ok(pickleCard.textContent.indexOf("최근 답변: 없음") !== -1);
      assert.strictEqual(doc.getElementById("board-count-total").textContent, "7");

      /* 카드 클릭 → AI 필터 (aria-pressed · select 동기화 · 목록 필터) */
      doc.querySelector('#board-cards .board-card[data-target-key="dot"] .board-card-select').click();
      assert.strictEqual(
        doc.querySelector('#board-cards .board-card[data-target-key="dot"] .board-card-select').getAttribute("aria-pressed"),
        "true",
        "선택한 카드는 aria-pressed=true"
      );
      assert.strictEqual(doc.getElementById("board-target-select").value, "dot");
      let rows = boardRows(doc);
      assert.strictEqual(rows.length, 2, "닷 대상 2건만 표시");
      rows.forEach(function (row) {
        assert.strictEqual(row.getAttribute("data-target-key"), "dot");
      });
      assert.ok(doc.getElementById("board-filter-reset").hidden === false, "필터 초기화 버튼 표시");
      /* 같은 카드 다시 클릭 → 해제 */
      doc.querySelector('#board-cards .board-card[data-target-key="dot"] .board-card-select').click();
      assert.strictEqual(boardRows(doc).length, 7, "필터 해제 시 전체 7건");
      assert.strictEqual(doc.getElementById("board-filter-reset").hidden, true);

      /* select 로 AI 필터 */
      const select = doc.getElementById("board-target-select");
      select.value = "sryan";
      fire(win, select, "change");
      rows = boardRows(doc);
      assert.strictEqual(rows.length, 2);
      rows.forEach(function (row) {
        assert.strictEqual(row.getAttribute("data-target-key"), "sryan");
      });
      /* 기타 대상도 select 로 필터 가능 */
      select.value = "other:agent-room";
      fire(win, select, "change");
      assert.strictEqual(boardRows(doc).length, 1);
      assert.strictEqual(boardRows(doc)[0].getAttribute("data-id"), "msg_room_done000000000007");
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: 상단 타일 필터(답변 완료/읽음·대기/읽음 기록 없음/ACK) · 필터 초기화 · 빈 필터 결과 문구", async function () {
    const env = await createEnv();
    try {
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({
          id: "msg_f1_done_ack000000000001",
          message: "완료+ACK",
          reply: "답",
          status: "done",
          target: "dot",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          acked: true,
          read_at: isoAgo(30),
          read_by: "dot",
          read_auth_kind: "dot_key",
          replied_at: isoAgo(10),
          created_at: isoAgo(60)
        }),
        boardFeedItem({
          id: "msg_f1_done_unack000000002",
          message: "완료+ACK대기",
          reply: "답",
          status: "done",
          target: "muse",
          source: "dashboard",
          sender: "dashboard",
          auth_kind: "session",
          replied_by: "muse",
          reply_auth_kind: "muse_key",
          acked: false,
          read_at: isoAgo(30),
          read_by: "muse",
          read_auth_kind: "muse_key",
          replied_at: isoAgo(20),
          created_at: isoAgo(60)
        }),
        boardFeedItem({
          id: "msg_f1_pending_read0000003",
          message: "읽음 대기",
          status: "pending",
          target: "sryan",
          source: "sryan",
          read_at: isoAgo(20),
          read_by: "sryan",
          read_auth_kind: "sryan_key",
          created_at: isoAgo(60)
        }),
        boardFeedItem({
          id: "msg_f1_pending_unread00004",
          message: "읽음 기록 없음 대기",
          status: "pending",
          target: "pickle",
          source: "pickle",
          created_at: isoAgo(1)
        })
      ];
      await openBoard(env);

      function rowsFor() {
        return boardRows(doc).map(function (row) { return row.getAttribute("data-id"); });
      }

      /* 답변 완료 필터 */
      doc.querySelector('.board-tile[data-status-filter="done"]').click();
      assert.strictEqual(doc.querySelector('.board-tile[data-status-filter="done"]').getAttribute("aria-pressed"), "true");
      assert.deepStrictEqual(rowsFor().sort(), ["msg_f1_done_ack000000000001", "msg_f1_done_unack000000002"]);
      assert.ok(doc.getElementById("board-filter-summary").textContent.indexOf("답변 완료") !== -1);

      /* ACK 확인 필터 */
      doc.querySelector('.board-tile[data-status-filter="acked"]').click();
      assert.deepStrictEqual(rowsFor(), ["msg_f1_done_ack000000000001"]);

      /* 읽음 · 답변 대기 필터 */
      doc.querySelector('.board-tile[data-status-filter="pending-read"]').click();
      assert.deepStrictEqual(rowsFor(), ["msg_f1_pending_read0000003"]);

      /* 읽음 기록 없음 · 대기 필터 */
      doc.querySelector('.board-tile[data-status-filter="pending-unread"]').click();
      assert.deepStrictEqual(rowsFor(), ["msg_f1_pending_unread00004"]);

      /* 타일 + AI 필터 조합 → 결과 0건이면 필터 문구 (조회 0건과 구분) */
      doc.querySelector('.board-tile[data-status-filter="done"]').click();
      const museCard = doc.querySelector('#board-cards .board-card[data-target-key="dot"] .board-card-select');
      museCard.click();
      assert.strictEqual(doc.getElementById("board-target-select").value, "dot");
      doc.querySelector('.board-tile[data-status-filter="pending-read"]').click();
      assert.deepStrictEqual(rowsFor(), []);
      assert.strictEqual(doc.getElementById("board-empty").hidden, false);
      assert.ok(doc.getElementById("board-empty").textContent.indexOf("선택한 필터에 맞는 지시가 없습니다") !== -1);

      /* 필터 초기화 */
      doc.getElementById("board-filter-reset").click();
      assert.strictEqual(rowsFor().length, 4);
      assert.strictEqual(doc.getElementById("board-target-select").value, "all");
      assert.strictEqual(doc.getElementById("board-filter-reset").hidden, true);
      assert.strictEqual(doc.getElementById("board-filter-summary").textContent, "전체 지시 · 전체 AI");
      assert.strictEqual(doc.querySelector('.board-tile[data-status-filter="all"]').getAttribute("aria-pressed"), "true");
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: 상세 보기 — 원문/ID · 작업 계획 vs 실제 진행(지시→읽음→답변) · 진척 미보고 · 명시 ID만 상호참조 · 닫기", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const mainId = "msg_05b9535b32fc4d699ee5";
      const refA = "msg_5baba1b6c3ef4865b9ff";
      const refB = "msg_45bbb726e9c04cfab733";
      const missingRef = "msg_ffffffffffffffffffff";
      const unrelated = "msg_aaaaaaaaaaaaaaaaaaaa";
      env.server.feed = [
        boardFeedItem({
          id: mainId,
          message: "[닷→서브 | 비서실 작업 현황판] Ryan 요청 " + refA + " + " + refB + " 및 " + missingRef + ": 지시 원문 전체를 보여줘.",
          status: "pending",
          target: "sryan",
          source: "sryan",
          sender: "dot",
          auth_kind: "dot_key",
          created_at: isoAgo(120),
          read_at: isoAgo(100),
          read_by: "sryan",
          read_auth_kind: "sryan_key"
        }),
        boardFeedItem({
          id: refA,
          message: "원본 요청 A",
          reply: "A 답변",
          status: "done",
          target: "dot",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          acked: true,
          created_at: isoAgo(180),
          read_at: isoAgo(179),
          read_by: "dot",
          read_auth_kind: "dot_key",
          replied_at: isoAgo(170)
        }),
        boardFeedItem({
          id: refB,
          message: "추가 요청 B",
          status: "pending",
          target: "dot",
          created_at: isoAgo(170)
        }),
        boardFeedItem({
          id: unrelated,
          message: "본문에 언급되지 않은 다른 지시",
          status: "pending",
          target: "dot",
          created_at: isoAgo(160)
        })
      ];
      await openBoard(env);

      /* 상세 열기 */
      const row = doc.querySelector('#board-list .board-row[data-id="' + mainId + '"]');
      row.click();
      const detail = doc.getElementById("board-detail");
      assert.strictEqual(detail.hidden, false, "상세 패널이 열려야 합니다");
      assert.strictEqual(detail.getAttribute("role"), "dialog");
      assert.strictEqual(detail.getAttribute("data-id"), mainId);
      const body = doc.getElementById("board-detail-body");
      const text = body.textContent;

      assert.ok(text.indexOf("메시지 ID") !== -1 && text.indexOf(mainId) !== -1, "메시지 ID 표시");
      assert.ok(text.indexOf("지시 시각") !== -1 && /KST/.test(text), "지시 시각 KST 표시");
      assert.ok(text.indexOf("공용 릴레이") === -1, "dot_key 발신은 공용 릴레이가 아님");
      assert.ok(text.indexOf("닷") !== -1, "발신자 닷 표시");

      /* 작업 계획 vs 실제 진행 구분 */
      const plan = body.querySelector('[data-detail-section="plan"]');
      const progress = body.querySelector('[data-detail-section="progress"]');
      assert.ok(plan && progress, "작업 계획/실제 진행 섹션 분리");
      assert.ok(plan.textContent.indexOf("작업 계획") !== -1);
      assert.ok(plan.textContent.indexOf("지시 원문") !== -1);
      assert.ok(plan.textContent.indexOf("전체를 보여줘") !== -1, "지시 원문 표시");
      assert.ok(plan.textContent.indexOf("따로 보고한 작업 계획은 feed에 없습니다") !== -1, "계획 미보고 명시");
      assert.ok(progress.textContent.indexOf("실제 진행") !== -1);

      const steps = Array.prototype.slice.call(progress.querySelectorAll(".board-timeline-step"));
      assert.strictEqual(steps.length, 3, "지시 → 읽음 → 답변 3단계");
      assert.strictEqual(steps[0].getAttribute("data-step"), "created");
      assert.strictEqual(steps[1].getAttribute("data-step"), "read");
      assert.strictEqual(steps[2].getAttribute("data-step"), "reply");
      assert.ok(steps[0].textContent.indexOf("지시") !== -1);
      assert.ok(steps[1].textContent.indexOf("읽음") !== -1 && steps[1].textContent.indexOf("피클(Sryan)") !== -1, "읽음 read_at/read_by 표시: " + steps[1].textContent);
      assert.ok(steps[2].textContent.indexOf("답변 대기") !== -1, "답변 전이면 답변 대기");
      assert.ok(progress.textContent.indexOf("진척 미보고") !== -1, "진척 미보고 명시");
      assert.ok(/진행률\(%\)은 보고되지 않습니다/.test(progress.textContent));
      assert.ok(!/\d+\s*%/.test(progress.textContent), "숫자 진행률 % 표시 없음: " + progress.textContent);
      assert.strictEqual(progress.querySelectorAll("progress, meter, [data-progress-percent]").length, 0, "진행률 UI 요소 없음");
      assert.strictEqual(progress.querySelector('[data-progress="unreported"]') !== null, true);

      /* 명시 ID 상호참조만: 본문에 적힌 ID 중 조회 범위 내 2건 + 범위 밖 1건, 언급 없는 unrelated 없음 */
      const refSection = body.querySelector('[data-detail-section="refs"]');
      assert.ok(refSection, "명시 ID 참조 섹션");
      assert.ok(refSection.textContent.indexOf("임의 연관 없음") !== -1);
      const refButtons = Array.prototype.slice.call(refSection.querySelectorAll("button.board-ref"));
      assert.strictEqual(refButtons.length, 2, "조회 범위 내 명시 ID 2건만 버튼");
      const refIds = refButtons.map(function (btn) { return btn.getAttribute("data-ref-id"); }).sort();
      assert.deepStrictEqual(refIds, [refA, refB].sort());
      assert.ok(refSection.textContent.indexOf(missingRef + " (조회 범위 밖)") !== -1, "조회 범위 밖 명시 ID는 링크 없이 표시");
      assert.ok(refSection.textContent.indexOf(unrelated) === -1, "언급되지 않은 다른 지시는 연관 짓지 않음");

      /* 참조 ID 클릭 → 해당 지시 상세로 이동(그 지시의 실제 필드만) */
      const refAButton = refSection.querySelector('button.board-ref[data-ref-id="' + refA + '"]');
      refAButton.click();
      assert.strictEqual(detail.getAttribute("data-id"), refA);
      assert.ok(body.textContent.indexOf("원본 요청 A") !== -1);
      assert.ok(body.textContent.indexOf("A 답변") !== -1, "답변 내용 표시");
      const doneSteps = Array.prototype.slice.call(body.querySelectorAll(".board-timeline-step"));
      assert.ok(doneSteps[2].textContent.indexOf("답변") !== -1 && doneSteps[2].textContent.indexOf("닷") !== -1, "답변 주체/시각");
      assert.ok(body.textContent.indexOf("ACK 확인") !== -1, "ACK 별도 배지");
      assert.strictEqual(body.querySelector('[data-detail-section="refs"]'), null, "언급 없으면 참조 섹션 없음");

      /* 언급 없는 지시 상세에는 참조 섹션 없음 */
      doc.querySelector('#board-list .board-row[data-id="' + unrelated + '"]').click();
      assert.strictEqual(detail.getAttribute("data-id"), unrelated);
      assert.strictEqual(body.querySelector('[data-detail-section="refs"]'), null);

      /* 닫기 */
      doc.getElementById("board-detail-close").click();
      assert.strictEqual(detail.hidden, true, "닫기 버튼으로 상세 닫힘");
      diffEmpty(body);
      function diffEmpty(node) {
        assert.strictEqual(node.textContent, "", "닫으면 상세 내용 비움");
      }

      /* ESC 로도 닫힘 */
      doc.querySelector('#board-list .board-row[data-id="' + mainId + '"]').click();
      assert.strictEqual(detail.hidden, false);
      doc.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      assert.strictEqual(detail.hidden, true, "ESC로 상세 닫힘");
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: HTML 안전 이스케이프(textContent만) · 민감 내용 목록 최소 표시(발췌/링크 마스킹) · 상세에서는 원문", async function () {
    const env = await createEnv();
    try {
      const doc = env.doc;
      const longSecret = "매우 긴 민감 내용 ".repeat(12) + "https://example.com/secret-token-abc123?x=1 끝";
      const xss = '<img src=x onerror="window.__boardXss=1"><script>window.__boardXss=2</script><b>굵게</b>';
      env.server.feed = [
        boardFeedItem({
          id: "msg_xss_pending000000001",
          message: "[닷→서브 | 비밀] " + xss + " " + longSecret,
          status: "pending",
          target: "dot",
          sender: "muse",
          auth_kind: "muse_key",
          created_at: isoAgo(60),
          read_at: isoAgo(50),
          read_by: "dot",
          read_auth_kind: "dot_key"
        }),
        boardFeedItem({
          id: "msg_xss_done00000000002",
          message: xss,
          reply: xss + " 답변",
          status: "done",
          target: "muse",
          source: "dashboard",
          sender: "dashboard",
          auth_kind: "session",
          replied_by: "muse",
          reply_auth_kind: "muse_key",
          acked: true,
          created_at: isoAgo(90),
          read_at: isoAgo(80),
          read_by: "muse",
          read_auth_kind: "muse_key",
          replied_at: isoAgo(70)
        })
      ];
      await openBoard(env);

      /* 어떤 영역에도 실제 요소가 만들어지지 않음 */
      ["#board-cards", "#board-list", "#board-detail-body"].forEach(function (sel) {
        const root = doc.querySelector(sel);
        assert.strictEqual(root.querySelectorAll("img, script, b, iframe").length, 0, sel + " 에 HTML이 주입되면 안 됩니다");
      });
      assert.strictEqual(env.win.__boardXss, undefined, "스크립트 실행 없음");

      /* 목록/카드 발췌: 머리말 제거 · 48자 이하 + … · URL 마스킹 */
      const row = doc.querySelector('#board-list .board-row[data-id="msg_xss_pending000000001"]');
      const title = row.querySelector(".board-row-title").textContent;
      assert.ok(title.length <= 48, "목록 발췌는 48자 이하여야 합니다: " + title.length);
      assert.ok(title.slice(-1) === "…", "발췌 말줄임: " + title);
      assert.ok(title.indexOf("[닷→서브") === -1, "머리말 [..] 제거");
      assert.ok(title.indexOf("secret-token-abc123") === -1, "목록에는 URL 원문을 노출하지 않음");
      assert.ok(title.indexOf("<img") !== -1, "태그는 텍스트 그대로(이스케이프)");
      const cardTitle = doc.querySelector('#board-cards .board-card[data-target-key="dot"] .board-item-title').textContent;
      assert.ok(cardTitle.length <= 48 && cardTitle.slice(-1) === "…", "카드 목록도 짧은 발췌");
      assert.ok(cardTitle.indexOf("secret-token-abc123") === -1, "카드 목록에는 URL 원문 없음");

      /* URL 만 있는 지시는 '(링크)' 로 최소 표시 */
      const linkExcerpt = env.win.PM.taskboard.helpers.excerpt("https://example.com/secret-token-abc123 문서를 확인해줘");
      assert.ok(linkExcerpt.indexOf("secret-token-abc123") === -1, linkExcerpt);
      assert.ok(linkExcerpt.indexOf("(링크)") !== -1, linkExcerpt);

      /* 상세에서는 원문 전체(텍스트로만) */
      row.click();
      const detailBody = doc.getElementById("board-detail-body");
      assert.strictEqual(detailBody.querySelectorAll("img, script, b").length, 0, "상세에도 HTML 주입 없음");
      assert.ok(detailBody.querySelector(".board-detail-message").textContent.indexOf("secret-token-abc123") !== -1, "상세는 지시 원문 전체 표시");
      assert.ok(detailBody.querySelector(".board-detail-message").textContent.indexOf("<script>") !== -1, "원문이 텍스트로 그대로 보임");
      assert.strictEqual(env.win.__boardXss, undefined);
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: 공용 키(api_key/bridge)는 '공용 릴레이'로 표시 · 뮤즈 키는 ✨ 뮤즈로 구분", async function () {
    const env = await createEnv();
    try {
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({
          id: "msg_shared_bridge000000001",
          message: "공용 키로 들어온 항목",
          reply: "공용 키 답변",
          status: "done",
          target: "agent-room",
          source: "agent-room",
          sender: "bridge",
          authenticated_source: "bridge",
          auth_kind: "api_key",
          replied_by: "bridge",
          reply_auth_kind: "api_key",
          acked: true,
          created_at: isoAgo(40),
          read_at: isoAgo(39),
          read_by: "bridge",
          read_auth_kind: "api_key",
          replied_at: isoAgo(35)
        }),
        boardFeedItem({
          id: "msg_muse_key0000000000002",
          message: "뮤즈 키 항목",
          status: "pending",
          target: "dot",
          sender: "muse",
          authenticated_source: "muse",
          auth_kind: "muse_key",
          created_at: isoAgo(5)
        })
      ];
      await openBoard(env);

      const sharedRow = doc.querySelector('#board-list .board-row[data-id="msg_shared_bridge000000001"]');
      assert.ok(sharedRow.querySelector(".board-row-sender").textContent.indexOf("공용 릴레이") !== -1, "발신자 공용 릴레이: " + sharedRow.textContent);
      assert.ok(sharedRow.querySelector(".board-badge--shared").textContent.indexOf("공용 릴레이") !== -1, "공용 릴레이 배지");
      assert.ok(sharedRow.textContent.indexOf("읽음 · 공용 릴레이 ·") !== -1, "읽은 주체도 공용 릴레이: " + sharedRow.textContent);
      assert.ok(sharedRow.querySelector(".board-row-sender").textContent.indexOf("피클") === -1 && sharedRow.querySelector(".board-row-sender").textContent.indexOf("뮤즈") === -1, "공용 키를 개별 AI로 단정하지 않음");
      const sharedCard = doc.querySelector('#board-cards .board-card[data-target-key="other:agent-room"]');
      assert.ok(sharedCard.textContent.indexOf("공용 릴레이") !== -1, "카드 목록에도 공용 릴레이 표시");

      sharedRow.click();
      const detailText = doc.getElementById("board-detail-body").textContent;
      assert.ok(detailText.indexOf("공용 키(api_key)") !== -1, "상세에 공용 키 안내");
      assert.ok(detailText.indexOf("공용 릴레이") !== -1);

      const museRow = doc.querySelector('#board-list .board-row[data-id="msg_muse_key0000000000002"]');
      assert.ok(museRow.querySelector(".board-row-sender").textContent.indexOf("뮤즈") !== -1, "muse_key 는 ✨ 뮤즈: " + museRow.querySelector(".board-row-sender").textContent);
      assert.strictEqual(museRow.querySelector(".board-badge--shared"), null, "muse_key 는 공용 릴레이 배지 없음");
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: 0건(빈) / 조회 오류 / 오류 후 마지막 데이터 / stale 상태 분리 표시 · 새로고침", async function () {
    /* 1) 조회 성공 0건 */
    const emptyEnv = await createEnv();
    try {
      const doc = emptyEnv.doc;
      emptyEnv.server.feed = [];
      await openBoard(emptyEnv);
      const state = doc.getElementById("board-state");
      assert.strictEqual(state.hidden, false, "0건 안내 표시");
      assert.strictEqual(state.getAttribute("data-tone"), "empty", "오류가 아닌 빈 상태");
      assert.ok(doc.getElementById("board-state-text").textContent.indexOf("조회 0건") !== -1);
      assert.strictEqual(doc.getElementById("board-state-text").textContent.indexOf("조회 오류"), -1);
      assert.strictEqual(doc.getElementById("board-count-total").textContent, "0");
      assert.strictEqual(doc.getElementById("board-rate-label").textContent, "응답 완료율(답변 대상 0건 중 0건, 조회 전체 0건)");
      assert.strictEqual(doc.getElementById("board-rate-value").textContent, "— (답변 대상 0건 · 조회 전체 0건)");
      assert.strictEqual(doc.getElementById("board-empty").hidden, false);
      assert.ok(doc.getElementById("board-empty").textContent.indexOf("조회 0건 — 표시할 지시가 없습니다") !== -1);
      assert.strictEqual(boardCards(doc).length, 5, "활성 5명 카드는 0건이어도 표시");
      boardCards(doc).forEach(function (card) {
        assert.ok(card.textContent.indexOf("미처리 0 · 완료 0") !== -1);
      });
      assert.strictEqual(doc.getElementById("board-state-text").textContent.indexOf("stale"), -1);
    } finally {
      emptyEnv.win.close();
    }

    /* 2) 첫 조회 오류(데이터 없음) */
    const errEnv = await createEnv();
    try {
      const doc = errEnv.doc;
      errEnv.server.failNext = {
        pathname: "/api/agent-chat/feed",
        status: 500,
        payload: { ok: false, error: "http_500", detail: "일시적인 서버 오류" }
      };
      doc.getElementById("tab-board").click();
      await waitFor(function () {
        return doc.getElementById("board-state").getAttribute("data-tone") === "error";
      }, 1500);
      const stateText = doc.getElementById("board-state-text").textContent;
      assert.ok(stateText.indexOf("조회 오류") !== -1, stateText);
      assert.ok(stateText.indexOf("일시적인 서버 오류") !== -1, stateText);
      assert.ok(stateText.indexOf("새로고침") !== -1, "오류 안내에 새로고침 방법 포함");
      assert.strictEqual(doc.getElementById("board-state-text").textContent.indexOf("조회 0건"), -1, "오류를 0건으로 표시하지 않음");
      assert.strictEqual(doc.getElementById("board-empty").hidden, false);
      assert.ok(doc.getElementById("board-empty").textContent.indexOf("조회 오류") !== -1);
      boardCards(doc).forEach(function (card) {
        assert.ok(card.querySelector(".board-badge--error"), "카드에 조회 오류 배지");
        assert.strictEqual(card.getAttribute("data-attention"), "true", "조회 오류 카드는 주의 필요");
      });
    } finally {
      errEnv.win.close();
    }

    /* 3) 성공 후 오류 → 마지막 성공 데이터 유지 + 오류 표시, 4) stale */
    const env = await createEnv();
    try {
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({ id: "msg_err_keep00000000001", message: "마지막 성공 데이터 항목", target: "dot" })
      ];
      await openBoard(env);
      assert.strictEqual(doc.getElementById("board-state").hidden, true, "정상 최신 상태에는 상태 배너 숨김");
      assert.ok(doc.getElementById("board-scope").textContent.indexOf("이번 조회 1건") !== -1);

      env.server.failNext = {
        pathname: "/api/agent-chat/feed",
        status: 503,
        payload: { ok: false, error: "http_503", detail: "릴레이 서버 점검 중" }
      };
      doc.getElementById("board-refresh").click();
      await waitFor(function () {
        return doc.getElementById("board-state").getAttribute("data-tone") === "error";
      }, 1500);
      const errorText = doc.getElementById("board-state-text").textContent;
      assert.ok(errorText.indexOf("조회 오류") !== -1);
      assert.ok(errorText.indexOf("릴레이 서버 점검 중") !== -1);
      assert.ok(errorText.indexOf("마지막 성공 데이터") !== -1, "마지막 성공 데이터 기준임을 명시: " + errorText);
      assert.strictEqual(boardRows(doc).length, 1, "마지막 성공 데이터는 유지");
      assert.strictEqual(boardRows(doc)[0].getAttribute("data-id"), "msg_err_keep00000000001");
      assert.ok(doc.getElementById("board-cards").textContent.indexOf("조회 오류") !== -1, "카드에도 조회 오류 배지");
      assert.strictEqual(doc.getElementById("board-refresh").disabled, false, "오류 후 새로고침 버튼 복구");

      /* 정상 새로고침 → 오류 해소 */
      doc.getElementById("board-refresh").click();
      await waitFor(function () {
        return doc.getElementById("board-state").hidden === true;
      }, 1500);

      /* stale: 마지막 갱신이 기준 시간을 넘기면 stale 표시(데이터는 유지) */
      env.win.PM.taskboard.STALE_MS = -1;
      doc.getElementById("board-refresh").click();
      await waitFor(function () {
        return (
          doc.getElementById("board-state").getAttribute("data-tone") === "stale" &&
          doc.getElementById("board-updated").textContent.indexOf("stale") !== -1 &&
          doc.getElementById("board-refresh").disabled === false
        );
      }, 1500);
      const staleText = doc.getElementById("board-state-text").textContent;
      assert.ok(staleText.indexOf("데이터 stale") !== -1, staleText);
      assert.ok(staleText.indexOf("마지막 갱신") !== -1, staleText);
      assert.ok(staleText.indexOf("새로고침") !== -1, staleText);
      assert.ok(doc.getElementById("board-updated").textContent.indexOf("stale") !== -1, "갱신 시각에도 stale 표시");
      assert.strictEqual(boardRows(doc).length, 1, "stale 이어도 데이터 유지");
      assert.strictEqual(staleText.indexOf("조회 오류"), -1, "stale 은 조회 오류와 분리");

      env.win.PM.taskboard.STALE_MS = 120000;
      doc.getElementById("board-refresh").click();
      await waitFor(function () {
        return doc.getElementById("board-state").hidden === true;
      }, 1500);
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: '답변 완료'는 실제 reply 존재만 — done+reply 없음(feed-only · acked=true · target=null)은 '종료 기록만 있음(답변 없음)'으로 분리 · 응답 완료율 분모는 답변 대상만", async function () {
    const env = await createEnv();
    try {
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({
          id: "msg_answer_only0000000001",
          message: "실제 답변이 있는 지시",
          reply: "처리 완료했습니다",
          status: "done",
          target: "dot",
          sender: "muse",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          acked: true,
          created_at: isoAgo(60),
          read_at: isoAgo(55),
          read_by: "dot",
          read_auth_kind: "dot_key",
          replied_at: isoAgo(30)
        }),
        boardFeedItem({
          /* 이전 /agent-chat/post 사례: status=done, acked=true, target=null, reply 없음 → feed-only(답변 없음) */
          id: "msg_feed_only_post00000001",
          message: "[에이전트 회의] 중계 게시",
          reply: null,
          status: "done",
          target: null,
          source: "agent-chat",
          sender: "bridge",
          auth_kind: "api_key",
          acked: true,
          created_at: isoAgo(50),
          replied_at: isoAgo(49)
        }),
        boardFeedItem({
          /* target 은 있지만 reply 없이 status=done → 답변 대상 분모에는 들고 분자에는 안 듦 */
          id: "msg_done_no_reply_target001",
          message: "종료 기록만 있고 답변 없음",
          reply: null,
          status: "done",
          target: "dot",
          acked: true,
          created_at: isoAgo(40),
          replied_at: isoAgo(39)
        }),
        boardFeedItem({
          id: "msg_pending_target_read00001",
          message: "읽음 · 답변 대기 항목",
          status: "pending",
          target: "sryan",
          source: "sryan",
          sender: "dot",
          auth_kind: "dot_key",
          created_at: isoAgo(40),
          read_at: isoAgo(20),
          read_by: "sryan",
          read_auth_kind: "sryan_key"
        }),
        boardFeedItem({
          id: "msg_pending_no_target00002",
          message: "대상 없는 대기 게시",
          status: "pending",
          target: null,
          created_at: isoAgo(5)
        })
      ];
      await openBoard(env);

      assert.strictEqual(doc.getElementById("board-count-total").textContent, "5", "전체 조회 5건");
      assert.strictEqual(doc.getElementById("board-count-done").textContent, "1", "답변 완료는 실제 reply 가 있는 1건만");
      assert.strictEqual(doc.getElementById("board-count-done-no-reply").textContent, "2", "done+reply 없음 2건 별도");
      assert.strictEqual(doc.getElementById("board-count-pending-read").textContent, "1");
      assert.strictEqual(doc.getElementById("board-count-pending-unread").textContent, "1");
      assert.strictEqual(doc.getElementById("board-count-acked").textContent, "1", "ACK 확인은 답변 완료 중에서만 집계");

      /* 응답 완료율: 분모 = 답변 대상(target 있는 지시) 3건, 분자 = 그중 reply 존재 1건, 조회 전체 5건 별도 */
      assert.strictEqual(
        doc.getElementById("board-rate-label").textContent,
        "응답 완료율(답변 대상 3건 중 1건, 조회 전체 5건)"
      );
      assert.strictEqual(doc.getElementById("board-rate-value").textContent, "33% (1/3)");
      assert.ok(doc.getElementById("board-rate-foot").textContent.indexOf("조회 전체 5건") !== -1);

      const rowAnswer = doc.querySelector('#board-list .board-row[data-id="msg_answer_only0000000001"]');
      const rowFeedOnly = doc.querySelector('#board-list .board-row[data-id="msg_feed_only_post00000001"]');
      const rowDoneNoReply = doc.querySelector('#board-list .board-row[data-id="msg_done_no_reply_target001"]');
      assert.ok(rowAnswer && rowFeedOnly && rowDoneNoReply, "3건 모두 목록에 표시");

      assert.strictEqual(rowAnswer.getAttribute("data-state"), "done");
      assert.ok(rowAnswer.querySelector(".board-badge--done").textContent.indexOf("답변 완료") !== -1);

      /* done + reply 없음(feed-only)은 답변 완료로 세지 않고 별도 상태로 표시 */
      assert.strictEqual(rowFeedOnly.getAttribute("data-state"), "done-no-reply");
      assert.strictEqual(rowFeedOnly.querySelector(".board-badge--done"), null, "답변 완료 배지 없음");
      assert.ok(
        rowFeedOnly.querySelector(".board-badge--done-no-reply").textContent.indexOf("종료 기록만 있음(답변 없음)") !== -1
      );
      assert.strictEqual(rowFeedOnly.textContent.indexOf("답변 완료"), -1);
      assert.strictEqual(rowFeedOnly.textContent.indexOf("답변 대기"), -1);
      assert.strictEqual(rowFeedOnly.textContent.indexOf("대기 "), -1, "종료 기록을 대기로 표시하지 않음");
      assert.ok(rowFeedOnly.textContent.indexOf("답변 없음 · 종료 기록") !== -1, rowFeedOnly.textContent);
      assert.strictEqual(rowDoneNoReply.getAttribute("data-state"), "done-no-reply");

      /* 카드에도 답변 없음이 답변 완료와 별도로 집계 */
      const dotCard = doc.querySelector('#board-cards .board-card[data-target-key="dot"]');
      assert.ok(dotCard.textContent.indexOf("미처리 0 · 완료 1 · 답변 없음 1") !== -1, dotCard.textContent);

      /* 타일 필터: 종료 기록만 있음(답변 없음) */
      doc.querySelector('#board-summary-tiles .board-tile[data-status-filter="done-no-reply"]').click();
      const filtered = boardRows(doc).map(function (row) { return row.getAttribute("data-id"); });
      assert.strictEqual(filtered.length, 2, "done-no-reply 필터 2건");
      assert.ok(doc.getElementById("board-filter-summary").textContent.indexOf("종료 기록만 있음(답변 없음)") !== -1);
      doc.getElementById("board-filter-reset").click();

      /* 상세: done+reply 없음은 '답변 기록 없음(종료 기록만 있음)' — '답변 대기'로 표시하지 않음 */
      rowFeedOnly.click();
      const detail = doc.getElementById("board-detail-body");
      const progress = detail.querySelector('[data-detail-section="progress"]');
      assert.ok(progress.textContent.indexOf("답변 기록 없음(종료 기록만 있음)") !== -1, progress.textContent);
      assert.strictEqual(progress.textContent.indexOf("답변 대기"), -1, "종료 기록을 답변 대기로 표시하지 않음");
      doc.getElementById("board-detail-close").click();
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: malformed feed 응답(items 없음/비배열/invalid 행)은 조회 오류 + 이전 성공 데이터 보존 — 정확한 빈 배열 [] 만 0건", async function () {
    /* 1) 첫 조회부터 malformed: 0건으로 표시하지 않고 조회 오류 */
    const firstEnv = await createEnv();
    try {
      const doc = firstEnv.doc;
      firstEnv.server.feedResponse = { ok: true, count: 0 };
      doc.getElementById("tab-board").click();
      await waitFor(function () {
        return doc.getElementById("board-state").getAttribute("data-tone") === "error";
      }, 1500);
      const text = doc.getElementById("board-state-text").textContent;
      assert.ok(text.indexOf("조회 오류") !== -1, text);
      assert.ok(text.indexOf("items") !== -1, "사유에 items 누락을 알림: " + text);
      assert.strictEqual(text.indexOf("조회 0건"), -1, "malformed 를 0건으로 표시하지 않음");
      assert.ok(doc.getElementById("board-empty").textContent.indexOf("조회 오류") !== -1);
      assert.strictEqual(doc.getElementById("board-refresh").disabled, false, "오류 후 새로고침 버튼 복구");
    } finally {
      firstEnv.win.close();
    }

    /* 2) 성공 후 malformed 여러 유형 → 이전 성공 데이터 보존 + 오류, [] 만 0건 */
    const env = await createEnv();
    try {
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({ id: "msg_keep_success00000001", message: "마지막 성공 항목", target: "dot" })
      ];
      await openBoard(env);
      assert.strictEqual(boardRows(doc).length, 1);

      const malformedCases = [
        { label: "items 없음", payload: { ok: true, count: 0 } },
        { label: "items 비배열", payload: { ok: true, count: 0, items: "nope" } },
        { label: "items 객체", payload: { ok: true, items: { a: 1 } } },
        { label: "id 없는 행", payload: { ok: true, items: [{ message: "id 없음" }] } },
        { label: "빈 id 행", payload: { ok: true, items: [boardFeedItem({ id: "" })] } },
        { label: "유효+invalid 혼합", payload: { ok: true, items: [boardFeedItem({ id: "msg_valid_but_mixed001" }), { message: "no id" }] } },
        { label: "items null", payload: { ok: true, items: null } }
      ];
      for (let i = 0; i < malformedCases.length; i += 1) {
        const item = malformedCases[i];
        env.server.feedResponse = item.payload;
        doc.getElementById("board-refresh").click();
        await waitFor(function () {
          return (
            doc.getElementById("board-state").getAttribute("data-tone") === "error" &&
            doc.getElementById("board-refresh").disabled === false
          );
        }, 1500);
        const text = doc.getElementById("board-state-text").textContent;
        assert.ok(text.indexOf("조회 오류") !== -1, item.label + ": " + text);
        assert.ok(text.indexOf("마지막 성공 데이터") !== -1, item.label + ": 이전 성공 데이터 기준 명시 — " + text);
        assert.strictEqual(boardRows(doc).length, 1, item.label + ": 이전 성공 데이터 보존");
        assert.strictEqual(boardRows(doc)[0].getAttribute("data-id"), "msg_keep_success00000001");
        assert.strictEqual(doc.getElementById("board-count-total").textContent, "1", item.label + ": 이전 건수 보존");
        assert.strictEqual(text.indexOf("조회 0건"), -1, item.label + ": 0건으로 표시하지 않음");
      }

      /* 정상 응답으로 회복 */
      env.server.feedResponse = null;
      doc.getElementById("board-refresh").click();
      await waitFor(function () {
        return doc.getElementById("board-state").hidden === true && doc.getElementById("board-refresh").disabled === false;
      }, 1500);

      /* 정확히 빈 배열 [] 인 유효 응답만 0건 */
      env.server.feedResponse = { ok: true, count: 0, items: [] };
      doc.getElementById("board-refresh").click();
      await waitFor(function () {
        return doc.getElementById("board-state").getAttribute("data-tone") === "empty";
      }, 1500);
      assert.strictEqual(boardRows(doc).length, 0);
      assert.strictEqual(doc.getElementById("board-count-total").textContent, "0");
      assert.ok(doc.getElementById("board-state-text").textContent.indexOf("조회 0건") !== -1);

      /* 빈 성공 후 malformed → 0건이 아니라 오류 */
      env.server.feedResponse = { ok: true };
      doc.getElementById("board-refresh").click();
      await waitFor(function () {
        return doc.getElementById("board-state").getAttribute("data-tone") === "error";
      }, 1500);
      assert.ok(doc.getElementById("board-state-text").textContent.indexOf("조회 오류") !== -1);
      assert.strictEqual(doc.getElementById("board-state-text").textContent.indexOf("조회 0건"), -1);
      assert.ok(doc.getElementById("board-empty").textContent.indexOf("조회 오류") !== -1);
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판: UI-only clock — 네트워크 호출 없이 경과·stale 갱신, 숨김 시 정지·재진입 즉시 1회 갱신 후 재개, 빈 데이터 stale", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      const tb = win.PM.taskboard;
      let fakeNow = Date.now();
      const timers = [];
      const cleared = [];
      const intervals = [];
      tb.setClock({
        now: function () { return fakeNow; },
        setInterval: function (fn, ms) {
          intervals.push(ms);
          const id = timers.length + 1;
          timers.push({ id: id, fn: fn });
          return id;
        },
        clearInterval: function (id) {
          cleared.push(id);
        }
      });

      env.server.feed = [
        boardFeedItem({ id: "msg_clock_item0000000001", message: "시계 확인 항목", target: "dot" })
      ];
      doc.getElementById("tab-board").click();
      await waitFor(function () {
        return doc.getElementById("board-scope").textContent.indexOf("이번 조회 1건") !== -1;
      }, 1500);

      const feedAfterOpen = feedCalls(env.calls).length;
      assert.strictEqual(intervals.length, 1, "UI-only clock 하나만 시작");
      assert.strictEqual(intervals[0], 30000, "기본 30초 주기");
      assert.strictEqual(tb.isClockRunning(), true);
      assert.strictEqual(doc.getElementById("board-state").hidden, true, "최신 상태에는 배너 숨김");

      /* 3분 경과 후 tick → stale·경과 표시 갱신, 네트워크 호출 0 */
      fakeNow += 3 * 60 * 1000;
      const callsBeforeTick = env.calls.length;
      timers[0].fn();
      assert.strictEqual(env.calls.length, callsBeforeTick, "clock tick 은 네트워크 호출 0");
      assert.strictEqual(feedCalls(env.calls).length, feedAfterOpen, "clock tick 은 feed 추가 호출 없음");
      assert.strictEqual(doc.getElementById("board-state").getAttribute("data-tone"), "stale");
      assert.ok(doc.getElementById("board-state-text").textContent.indexOf("3분 경과") !== -1, doc.getElementById("board-state-text").textContent);
      assert.ok(doc.getElementById("board-updated").textContent.indexOf("stale") !== -1);
      assert.ok(doc.getElementById("board-updated").textContent.indexOf("3분 경과") !== -1, "마지막 성공 경과 표시 갱신: " + doc.getElementById("board-updated").textContent);

      /* 탭 숨김 → UI-only clock 정지 */
      Object.defineProperty(doc, "hidden", { configurable: true, get: function () { return true; } });
      doc.dispatchEvent(new win.Event("visibilitychange"));
      assert.strictEqual(cleared.length, 1, "숨김 시 clearInterval 호출");
      assert.strictEqual(tb.isClockRunning(), false, "숨김 시 시계 정지");

      /* 재진입(visible) → 즉시 1회 갱신 후 재개 */
      fakeNow += 4 * 60 * 1000; /* 합계 7분 경과 */
      Object.defineProperty(doc, "hidden", { configurable: true, get: function () { return false; } });
      doc.dispatchEvent(new win.Event("visibilitychange"));
      assert.ok(doc.getElementById("board-state-text").textContent.indexOf("7분 경과") !== -1, "재진입 즉시 1회 갱신: " + doc.getElementById("board-state-text").textContent);
      assert.strictEqual(timers.length, 2, "재진입 시 시계 재개");
      assert.strictEqual(intervals[1], 30000);
      assert.strictEqual(tb.isClockRunning(), true);

      /* 재개된 시계도 네트워크 호출 없음 */
      const callsAfterResume = env.calls.length;
      fakeNow += 60 * 1000;
      timers[1].fn();
      assert.strictEqual(env.calls.length, callsAfterResume, "재개된 clock tick 도 네트워크 호출 0");

      /* 다른 탭으로 이동 → 정지, 다시 현황판 → 재개 */
      doc.getElementById("tab-dashboard").click();
      assert.strictEqual(tb.isClockRunning(), false, "탭 숨김 시 시계 정지");
      assert.strictEqual(cleared.length, 2);
      doc.getElementById("tab-board").click();
      await wait(30);
      assert.strictEqual(timers.length, 3, "현황판 탭 재진입 시 시계 재개");
      assert.strictEqual(tb.isClockRunning(), true);
    } finally {
      env.win.close();
    }

    /* 빈 데이터에서도 마지막 성공 이후 경과가 stale 로 표기 */
    const emptyEnv = await createEnv();
    try {
      const win = emptyEnv.win;
      const doc = emptyEnv.doc;
      const tb = win.PM.taskboard;
      let fakeNow = Date.now();
      const timers = [];
      tb.setClock({
        now: function () { return fakeNow; },
        setInterval: function (fn) { timers.push(fn); return timers.length; },
        clearInterval: function () {}
      });
      emptyEnv.server.feed = [];
      doc.getElementById("tab-board").click();
      await waitFor(function () {
        return doc.getElementById("board-state").getAttribute("data-tone") === "empty";
      }, 1500);
      const feedCount = feedCalls(emptyEnv.calls).length;
      assert.strictEqual(doc.getElementById("board-state-text").textContent.indexOf("stale"), -1, "최신 빈 데이터는 stale 아님");

      fakeNow += 3 * 60 * 1000;
      timers[0]();
      assert.strictEqual(feedCalls(emptyEnv.calls).length, feedCount, "빈 데이터 clock 도 feed 추가 호출 없음");
      assert.strictEqual(doc.getElementById("board-state").getAttribute("data-tone"), "stale");
      const text = doc.getElementById("board-state-text").textContent;
      assert.ok(text.indexOf("조회 0건") !== -1, "빈 데이터 유지: " + text);
      assert.ok(text.indexOf("stale") !== -1, "빈 데이터 stale 표기: " + text);
      assert.ok(text.indexOf("3분 경과") !== -1, "경과 표기: " + text);
      assert.ok(doc.getElementById("board-updated").textContent.indexOf("stale") !== -1);
    } finally {
      emptyEnv.win.close();
    }
  });

  await test("작업 현황판: 로그아웃/임시 기록 정리 시 초기화 · 구조/모바일 접근성(버튼·역할·텍스트 배지)", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({
          id: "msg_reset_item0000000001",
          message: "초기화 확인 항목",
          status: "pending",
          target: "dot",
          created_at: isoAgo(70),
          read_at: isoAgo(60),
          read_by: "dot",
          read_auth_kind: "dot_key"
        })
      ];

      /* HTML 구조: 탭/뷰/상세 역할 */
      assert.strictEqual(doc.getElementById("tab-board").getAttribute("role"), "tab");
      assert.strictEqual(doc.getElementById("view-board").getAttribute("role"), "tabpanel");
      assert.strictEqual(doc.getElementById("view-board").getAttribute("aria-labelledby"), "tab-board");
      assert.strictEqual(doc.getElementById("board-detail").getAttribute("role"), "dialog");
      assert.strictEqual(doc.getElementById("board-state").getAttribute("role"), "status");
      assert.strictEqual(doc.getElementById("board-list").getAttribute("role"), "list");
      assert.strictEqual(doc.getElementById("board-refresh").tagName, "BUTTON");

      await openBoard(env);
      /* 상호작용 요소는 모두 실제 button, 배지는 색과 함께 텍스트를 가짐 */
      const interactive = doc.querySelectorAll("#board-summary-tiles .board-tile, #board-cards .board-card-select, #board-cards .board-item, #board-list .board-row");
      assert.strictEqual(interactive.length > 0, true);
      Array.prototype.forEach.call(interactive, function (node) {
        assert.strictEqual(node.tagName, "BUTTON", "상호작용 요소는 button 이어야 합니다");
        assert.strictEqual(node.disabled, false);
      });
      const stateBadge = doc.querySelector("#board-list .board-row .board-badge");
      assert.ok(stateBadge && stateBadge.textContent.trim().length > 0, "배지는 텍스트를 함께 표시");
      assert.ok(doc.querySelector("#board-list .board-list-item").getAttribute("role") === "listitem");

      /* 상세 열고 임시 기록 정리 → 현황판 초기화 */
      doc.querySelector("#board-list .board-row").click();
      assert.strictEqual(doc.getElementById("board-detail").hidden, false);
      doc.getElementById("settings-clear").click();
      await wait(20);
      assert.strictEqual(doc.getElementById("board-detail").hidden, true, "정리 시 상세 닫힘");
      assert.strictEqual(boardRows(doc).length, 0, "정리 시 목록 비움");
      assert.strictEqual(doc.getElementById("board-scope").textContent.indexOf("아직 불러오지 않음") !== -1, true);
      assert.strictEqual(doc.getElementById("board-count-total").textContent, "0");

      /* 다시 열고 로그아웃 → 초기화 */
      doc.getElementById("tab-board").click();
      await waitFor(function () {
        return boardRows(doc).length === 1;
      }, 1500);
      doc.querySelector("#board-list .board-row").click();
      assert.strictEqual(doc.getElementById("board-detail").hidden, false);
      win.PM.app.signOut({});
      await wait(20);
      assert.strictEqual(doc.getElementById("board-detail").hidden, true, "로그아웃 시 상세 닫힘");
      assert.strictEqual(boardRows(doc).length, 0, "로그아웃 시 목록 비움");
      assert.strictEqual(doc.getElementById("auth-gate").hidden, false, "로그인 화면으로 이동");
    } finally {
      env.win.close();
    }
  });

  await test("작업 현황판 도우미: 상태 분류·주의 기준·응답 완료율·경과/발췌·명시 ID 추출 경계값", async function () {
    const env = await createEnv();
    try {
      const h = env.win.PM.taskboard.helpers;
      const now = Date.now();

      const pendingRead = h.normalize({
        id: "msg_p1",
        message: "읽음 대기",
        status: "pending",
        created_at: new Date(now - 5 * 60000).toISOString(),
        read_at: new Date(now - 4 * 60000).toISOString(),
        read_by: "sryan",
        read_auth_kind: "sryan_key"
      });
      const pendingUnread = h.normalize({
        id: "msg_p2",
        message: "미읽음 대기",
        status: "pending",
        created_at: new Date(now - 5 * 60000).toISOString()
      });
      const pendingInvalidRead = h.normalize({
        id: "msg_p3",
        message: "잘못된 read_at",
        status: "pending",
        created_at: new Date(now - 5 * 60000).toISOString(),
        read_at: "not-a-date"
      });
      const done = h.normalize({
        id: "msg_p4",
        message: "완료",
        status: "done",
        reply: "답변",
        acked: false,
        created_at: new Date(now - 5 * 60000).toISOString(),
        replied_at: new Date(now - 60000).toISOString()
      });
      const doneWithReplyOnly = h.normalize({ id: "msg_p5", message: "완료2", reply: "답변2", created_at: new Date().toISOString() });

      assert.strictEqual(h.classify(pendingRead), "pending-read");
      assert.strictEqual(h.classify(pendingUnread), "pending-unread");
      assert.strictEqual(h.classify(pendingInvalidRead), "pending-unread", "파싱 불가 read_at 은 읽음 기록 없음");
      assert.strictEqual(h.classify(done), "done", "status=done + reply → 답변 완료(acked=false 여도)");
      assert.strictEqual(h.classify(doneWithReplyOnly), "done", "reply 있으면 done");
      const doneNoReply = h.normalize({ id: "msg_p5b", message: "종료만", status: "done", reply: null, acked: true, created_at: new Date().toISOString() });
      const blankReply = h.normalize({ id: "msg_p5c", message: "공백 답변", status: "done", reply: "   ", created_at: new Date().toISOString() });
      assert.strictEqual(h.classify(doneNoReply), "done-no-reply", "status=done + reply 없음은 별도 상태");
      assert.strictEqual(h.isDone(doneNoReply), false, "status=done 만으로는 답변 완료가 아님");
      assert.strictEqual(h.isDoneNoReply(doneNoReply), true);
      assert.strictEqual(h.classify(blankReply), "done-no-reply", "공백뿐인 reply 는 답변 없음");
      assert.strictEqual(h.isAnswerTarget(doneNoReply), false, "target 없음은 답변 대상 아님");
      assert.strictEqual(h.isAnswerTarget(done), false);
      assert.strictEqual(h.isAnswerTarget(pendingRead), false);
      const withTarget = h.normalize({ id: "msg_p5d", message: "대상 있음", status: "pending", target: "dot" });
      assert.strictEqual(h.isAnswerTarget(withTarget), true);
      assert.strictEqual(h.isDone(pendingRead), false);
      assert.strictEqual(h.isDone(done), true);

      /* 주의 필요: 미읽음은 항상, 읽음은 30분 이상 대기부터 */
      assert.strictEqual(h.needsAttention(pendingUnread, now), true, "미읽음은 주의 필요");
      assert.strictEqual(h.needsAttention(pendingRead, now), false, "5분 대기는 주의 아님");
      const oldRead = h.normalize({
        id: "msg_p6",
        message: "오래 대기",
        status: "pending",
        read_at: new Date(now - 40 * 60000).toISOString(),
        read_by: "dot",
        read_auth_kind: "dot_key",
        created_at: new Date(now - 60 * 60000).toISOString()
      });
      assert.strictEqual(h.needsAttention(oldRead, now), true, "30분 이상 대기는 주의 필요");
      assert.strictEqual(h.needsAttention(done, now), false, "답변 완료는 주의 필요 아님");

      /* ACK 는 완료 추정 금지: 별도 배지 정보만 */
      assert.strictEqual(h.ackInfo(pendingRead), null, "대기 항목 ACK 없음");
      assert.strictEqual(h.ackInfo(done).key, "unacked");
      assert.strictEqual(h.ackInfo(done).text, "ACK 대기");
      const doneAcked = h.normalize({ id: "msg_p7", message: "완료", status: "done", reply: "답", acked: true });
      assert.strictEqual(h.ackInfo(doneAcked).key, "acked");
      assert.strictEqual(h.ackInfo(doneAcked).text, "ACK 확인");
      assert.strictEqual(h.classify(doneAcked), "done");

      /* 응답 완료율(답변 대상 N건 중 M건, 조회 전체 K건) */
      assert.strictEqual(h.rateInfo(42, 36, 48).text, "86% (36/42)");
      assert.strictEqual(h.rateInfo(42, 36, 48).label, "응답 완료율(답변 대상 42건 중 36건, 조회 전체 48건)");
      assert.ok(h.rateInfo(42, 36, 48).foot.indexOf("조회 전체 48건") !== -1);
      assert.strictEqual(h.rateInfo(0, 0, 0).text, "— (답변 대상 0건 · 조회 전체 0건)");
      assert.strictEqual(h.rateInfo(1, 0, 5).text, "0% (0/1)");
      assert.strictEqual(h.rateInfo(1, 0, 5).label, "응답 완료율(답변 대상 1건 중 0건, 조회 전체 5건)");

      /* 경과 시간 */
      assert.strictEqual(h.elapsedText(30 * 1000), "방금 전");
      assert.strictEqual(h.elapsedText(5 * 60000), "5분 경과");
      assert.strictEqual(h.elapsedText(125 * 60000), "2시간 경과");
      assert.strictEqual(h.elapsedText(49 * 60 * 60000), "2일 경과");

      /* 발췌: 머리말 제거 · 공백 정리 · URL 마스킹 · 최대 길이 */
      assert.strictEqual(h.excerpt("[발신: 뮤즈 → 수신: 닷] 짧은 요청"), "짧은 요청");
      assert.strictEqual(h.excerpt("https://example.com/a/b"), "(링크)");
      const long = h.excerpt("가".repeat(100));
      assert.strictEqual(long.length, 48);
      assert.strictEqual(long.slice(-1), "…");
      assert.strictEqual(h.excerpt("   "), "(내용 없음)");

      /* 명시 ID 상호참조: 본문에 정확히 적힌 ID만(자기 자신·중복 제외) */
      const item = h.normalize({
        id: "msg_self00000000000000001",
        message: "msg_aaaaaaaaaaaaaaaaaaaa 와 msg_bbbbbbbbbbbbbbbbbbbb, 자기 msg_self00000000000000001",
        reply: "다시 msg_aaaaaaaaaaaaaaaaaaaa"
      });
      assert.strictEqual(JSON.stringify(h.extractRefIds(item)), JSON.stringify(["msg_aaaaaaaaaaaaaaaaaaaa", "msg_bbbbbbbbbbbbbbbbbbbb"]));

      /* target 기준 그룹(대시보드 발신 → 뮤즈, 미기록 → __none__) */
      assert.strictEqual(h.groupKeyFor(h.normalize({ id: "msg_t1", message: "x", target: "dashboard" })), "muse");
      assert.strictEqual(h.groupKeyFor(h.normalize({ id: "msg_t2", message: "x", target: "dashboard-dot" })), "dot");
      assert.strictEqual(h.groupKeyFor(h.normalize({ id: "msg_t3", message: "x", target: "agent-room" })), "other:agent-room");
      assert.strictEqual(h.groupKeyFor(h.normalize({ id: "msg_t4", message: "x", target: null })), "__none__");

      /* 카드 정렬: 주의 필요 먼저 → 대기 시간 긴 순 */
      const cards = h.buildCards(
        [
          { id: "a", message: "x", target: "muse", status: "done", reply: "r", repliedAt: new Date(now - 1000).toISOString(), createdAt: new Date(now - 60000).toISOString() },
          { id: "b", message: "x", target: "dot", status: "pending", createdAt: new Date(now - 10 * 60000).toISOString(), readAt: new Date(now - 9 * 60000).toISOString(), readBy: "dot" },
          { id: "c", message: "x", target: "sryan", status: "pending", createdAt: new Date(now - 50 * 60000).toISOString(), readAt: new Date(now - 49 * 60000).toISOString(), readBy: "sryan" }
        ].map(h.normalize),
        { now: now, error: false }
      );
      const cardKeys = cards.map(function (card) { return card.key; });
      assert.strictEqual(cardKeys[0], "sryan", "오래 대기 주의 카드 먼저: " + cardKeys.join(","));
      assert.strictEqual(cardKeys[1], "dot", "그다음 대기 카드: " + cardKeys.join(","));
      assert.strictEqual(cards.find(function (c) { return c.key === "sryan"; }).attention, true);
      assert.strictEqual(cards.find(function (c) { return c.key === "muse"; }).attention, false);

      /* 조회 오류 시 모든 카드가 주의 필요(조회 오류 먼저) */
      const errCards = h.buildCards([], { now: now, error: true });
      assert.strictEqual(errCards.length, 5);
      errCards.forEach(function (card) {
        assert.strictEqual(card.attention, true, "조회 오류 시 카드 주의 필요");
      });
    } finally {
      env.win.close();
    }
  });

  await test("작업 상태 이벤트(합성 mock · 순수 리듀서): 스키마 검증 · 동일 stage 반복/중복/역전 no-op · 재시도/보류 복귀 · 동시 별도 작업 독립 · 전이 시에만 이력/알림", async function () {
    const env = await createEnv();
    try {
      const te = env.win.PM.taskEvents;
      assert.ok(te && typeof te.applyEvent === "function", "페이지에 PM.taskEvents 순수 리듀서가 로드되어야 합니다");
      assert.strictEqual(
        JSON.stringify(te.STAGES),
        JSON.stringify(["접수", "계획", "진행", "검수", "보류", "완료", "실패"]),
        "stage 화이트리스트 7종"
      );

      function mkEvent(overrides) {
        return Object.assign(
          {
            task_id: "task-A",
            stage: "접수",
            source_message_id: "msg_05b9535b32fc4d699ee5",
            updated_at: "2027-01-01T05:00:00.000Z",
            reason: "지시 접수",
            idempotency_key: "evt-A-1"
          },
          overrides || {}
        );
      }
      const noDoc = te.validateEvent(mkEvent());
      assert.strictEqual(noDoc.ok, true);
      assert.strictEqual(noDoc.event.updated_at, "2027-01-01T05:00:00.000Z", "UTC ISO 저장");
      assert.strictEqual(noDoc.event.updated_kst, "2027-01-01 14:00 KST", "KST 표시(UTC+9)");

      /* 스키마: 허용 외 stage · 필수 필드 누락 · 잘못된 시각 거부 */
      assert.strictEqual(te.validateEvent(mkEvent({ stage: "시작" })).ok, false, "허용 외 stage 거부");
      assert.strictEqual(te.validateEvent(mkEvent({ task_id: "" })).ok, false, "task_id 누락 거부");
      assert.strictEqual(te.validateEvent(mkEvent({ source_message_id: "" })).ok, false, "source_message_id 누락 거부");
      assert.strictEqual(te.validateEvent(mkEvent({ updated_at: "abc" })).ok, false, "잘못된 updated_at 거부");
      const rejected = te.applyEvent(te.createState(), mkEvent({ stage: "알수없음" }));
      assert.strictEqual(rejected.action, "rejected");
      assert.strictEqual(rejected.applied, false);
      assert.strictEqual(Object.keys(rejected.state.tasks).length, 0, "거부된 이벤트는 저장 0");

      /* (a) 동일 task_id + 동일 stage 반복 → 저장/알림 0 */
      const s0 = te.createState();
      const e1 = te.applyEvent(s0, mkEvent());
      assert.strictEqual(e1.action, "recorded");
      assert.strictEqual(e1.state.history.length, 1, "전이 시 이력 1줄");
      assert.ok(e1.notification && e1.notification.stage === "접수", "전이 시 알림 1건");
      const e2 = te.applyEvent(e1.state, mkEvent({ updated_at: "2027-01-01T05:01:00.000Z", idempotency_key: "evt-A-2" }));
      assert.strictEqual(e2.action, "noop-same-stage");
      assert.strictEqual(e2.state.tasks, e1.state.tasks, "동일 stage 반복은 tasks 변경 0");
      assert.strictEqual(e2.state.history, e1.state.history, "동일 stage 반복은 이력 변경 0");
      assert.strictEqual(e2.state.meta.watermarks["task-A"], "2027-01-01T05:01:00.000Z", "watermark meta 만 전진");
      assert.strictEqual(e2.notification, null, "동일 stage 반복은 알림 0");
      assert.strictEqual(e2.state.history.length, 1, "동일 stage 반복은 저장 0");

      /* (b) 같은 idempotency_key 중복 무시 */
      const e3 = te.applyEvent(e1.state, mkEvent({ stage: "계획", updated_at: "2027-01-01T05:02:00.000Z", idempotency_key: "evt-A-plan" }));
      const e4 = te.applyEvent(e3.state, mkEvent({ stage: "계획", updated_at: "2027-01-01T05:02:00.000Z", idempotency_key: "evt-A-plan" }));
      assert.strictEqual(e3.action, "recorded");
      assert.strictEqual(e4.action, "noop-duplicate");
      assert.strictEqual(e4.state, e3.state);
      assert.strictEqual(e4.notification, null);

      /* (c) 순서 역전: 늦게 도착한 이전 시각 이벤트는 더 최신 stage 가 있으면 무시(이력 0) */
      const e5 = te.applyEvent(e3.state, mkEvent({ stage: "진행", updated_at: "2027-01-01T05:10:00.000Z", idempotency_key: "evt-A-progress" }));
      const e6 = te.applyEvent(e5.state, mkEvent({ stage: "검수", updated_at: "2027-01-01T05:05:00.000Z", idempotency_key: "evt-A-late" }));
      assert.strictEqual(e5.action, "recorded");
      assert.strictEqual(e6.action, "noop-stale");
      assert.strictEqual(e6.state, e5.state, "순서 역전은 상태·이력 변경 0");
      assert.strictEqual(e6.notification, null);

      /* (d) 재시도(실패 → 진행) 허용 · (e) 보류 → 진행 복귀 허용 */      const eFail = te.applyEvent(e5.state, mkEvent({ stage: "실패", updated_at: "2027-01-01T05:20:00.000Z", idempotency_key: "evt-A-fail" }));
      const eRetry = te.applyEvent(eFail.state, mkEvent({ stage: "진행", updated_at: "2027-01-01T05:25:00.000Z", idempotency_key: "evt-A-retry" }));
      assert.strictEqual(eFail.action, "recorded");
      assert.strictEqual(eRetry.action, "recorded", "실패 → 진행 재시도 허용");
      assert.strictEqual(eRetry.state.tasks["task-A"].stage, "진행");
      const eHold = te.applyEvent(eRetry.state, mkEvent({ stage: "보류", updated_at: "2027-01-01T05:30:00.000Z", idempotency_key: "evt-A-hold" }));
      const eBack = te.applyEvent(eHold.state, mkEvent({ stage: "진행", updated_at: "2027-01-01T05:35:00.000Z", idempotency_key: "evt-A-back" }));
      assert.strictEqual(eHold.action, "recorded");
      assert.strictEqual(eBack.action, "recorded", "보류 → 진행 복귀 허용");
      assert.strictEqual(eBack.historyLine.previous_stage, "보류");

      /* (h) 완료는 종료 상태 */
      const eDone = te.applyEvent(eBack.state, mkEvent({ stage: "완료", updated_at: "2027-01-01T05:40:00.000Z", idempotency_key: "evt-A-done" }));
      const eAfter = te.applyEvent(eDone.state, mkEvent({ stage: "진행", updated_at: "2027-01-01T05:45:00.000Z", idempotency_key: "evt-A-after" }));
      assert.strictEqual(eDone.action, "recorded");
      assert.strictEqual(eAfter.action, "noop-terminal");
      assert.strictEqual(eAfter.state, eDone.state);

      /* (f) 동시 별도 task_id 독립 처리 */
      const taskABefore = eBack.state.tasks["task-A"];
      const b1 = te.applyEvent(eBack.state, mkEvent({ task_id: "task-B", stage: "계획", source_message_id: "msg_other_1", updated_at: "2027-01-01T05:05:00.000Z", idempotency_key: "evt-B-1" }));
      const b2 = te.applyEvent(b1.state, mkEvent({ task_id: "task-B", stage: "검수", source_message_id: "msg_other_1", updated_at: "2027-01-01T05:15:00.000Z", idempotency_key: "evt-B-2" }));
      assert.strictEqual(b1.action, "recorded");
      assert.strictEqual(b2.action, "recorded");
      assert.strictEqual(b2.state.tasks["task-A"], taskABefore, "task-B 이벤트가 task-A 상태를 바꾸지 않음(간섭 0)");
      assert.strictEqual(b2.state.tasks["task-B"].stage, "검수");
      assert.strictEqual(b2.state.tasks["task-A"].stage, "진행");
      assert.strictEqual(b1.state.history.length, eBack.state.history.length + 1, "task-B 첫 이력 1줄만 추가");
      assert.strictEqual(b2.state.history.length, b1.state.history.length + 1);

      /* (g) stage 전이 시에만 이력 1줄: 일괄 적용(반복·중복·역전 포함)에서 실제 전이만 기록 */
      const batch = te.applyBatch(te.createState(), [
        mkEvent({ task_id: "task-C", stage: "접수", source_message_id: "msg_c", idempotency_key: "c1" }),
        mkEvent({ task_id: "task-C", stage: "접수", source_message_id: "msg_c", updated_at: "2027-01-01T05:01:00.000Z", idempotency_key: "c2" }),
        mkEvent({ task_id: "task-C", stage: "계획", source_message_id: "msg_c", updated_at: "2027-01-01T05:02:00.000Z", idempotency_key: "c3" }),
        mkEvent({ task_id: "task-C", stage: "계획", source_message_id: "msg_c", updated_at: "2027-01-01T05:02:00.000Z", idempotency_key: "c3" }),
        mkEvent({ task_id: "task-C", stage: "검수", source_message_id: "msg_c", updated_at: "2027-01-01T05:01:30.000Z", idempotency_key: "c4" }),
        mkEvent({ task_id: "task-C", stage: "완료", source_message_id: "msg_c", updated_at: "2027-01-01T05:03:00.000Z", idempotency_key: "c5" })
      ]);
      assert.strictEqual(
        JSON.stringify(batch.results.map(function (r) { return r.action; })),
        JSON.stringify(["recorded", "noop-same-stage", "recorded", "noop-duplicate", "noop-stale", "recorded"])
      );
      assert.strictEqual(batch.state.history.length, 3, "전이 3건만 이력 1줄씩");
      assert.strictEqual(batch.state.notifiedCount, 3, "알림도 전이 3건만");

      /* 명시 기록만: 상태 이벤트가 없는 지시는 null, 있는 지시만 명시 stage 반환 */
      assert.strictEqual(te.explicitProgressFor(batch.state, "msg_없음"), null, "명시 기록 없는 지시는 null(진척 미보고)");
      const linked = te.explicitProgressFor(batch.state, "msg_c");
      assert.ok(linked && linked.length === 1 && linked[0].stage === "완료", "명시 기록이 있으면 그 기록만");

      /* 합성 mock 은 메모리 상태일 뿐 — 서버/저장으로 나가지 않음 */
      const writeCalls = env.calls.filter(function (call) {
        return call.method !== "GET" && call.pathname !== "/api/auth/google";
      });
      assert.strictEqual(writeCalls.length, 0, "상태 이벤트 mock 은 네트워크 호출 0");
    } finally {
      env.win.close();
    }
  });

  await test("작업 상태 이벤트(보완 4건): watermark 순서역전 · 중복 key 규칙 · 엄격 string/ID · 타임존 필수 ISO · task별 source_message_id 불일치 reject · 프로토타입 안전", async function () {
    const env = await createEnv();
    try {
      const te = env.win.PM.taskEvents;
      function mk(overrides) {
        return Object.assign(
          {
            task_id: "task-W",
            stage: "진행",
            source_message_id: "msg_05b9535b32fc4d699ee5",
            updated_at: "2027-01-01T10:00:00+09:00",
            reason: "시작",
            idempotency_key: "w-1"
          },
          overrides || {}
        );
      }

      /* ④-1 watermark: 진행 10:00 수용 → 진행 10:10 no-op(watermark 10:10) → 검수 10:05 거부 */
      const a = te.applyEvent(te.createState(), mk());
      const b = te.applyEvent(a.state, mk({ updated_at: "2027-01-01T10:10:00+09:00", idempotency_key: "w-2" }));
      const c = te.applyEvent(b.state, mk({ stage: "검수", updated_at: "2027-01-01T10:05:00+09:00", idempotency_key: "w-3" }));
      assert.strictEqual(a.action, "recorded");
      assert.strictEqual(b.action, "noop-same-stage");
      assert.strictEqual(b.state.tasks, a.state.tasks, "same-stage no-op 은 tasks 변경 0");
      assert.strictEqual(b.state.history.length, 1, "same-stage no-op 은 이력 0");
      assert.strictEqual(b.notification, null, "same-stage no-op 은 알림 0");
      assert.strictEqual(b.state.meta.watermarks["task-W"], "2027-01-01T01:10:00.000Z", "watermark 만 전진(UTC 정규화)");
      assert.strictEqual(te.watermarkFor(b.state, "task-W"), "2027-01-01T01:10:00.000Z");
      assert.strictEqual(c.action, "noop-stale", "사이에 끼어든 이전 stage(검수 10:05)는 watermark 로 거부");
      assert.strictEqual(c.applied, false);
      assert.strictEqual(c.state, b.state, "거부된 이벤트는 상태 변경 0");
      assert.strictEqual(c.notification, null);
      const d = te.applyEvent(b.state, mk({ stage: "검수", updated_at: "2027-01-01T10:15:00+09:00", idempotency_key: "w-4" }));
      assert.strictEqual(d.action, "recorded");
      assert.strictEqual(d.state.tasks["task-W"].stage, "검수");

      /* ④-2 idempotency_key: 이미 기록된 key 는 다른 내용이어도 무시, watermark 도 변경 0 */
      const dup = te.applyEvent(d.state, mk({ task_id: "task-W", stage: "진행", updated_at: "2027-01-01T11:00:00+09:00", idempotency_key: "w-1" }));
      assert.strictEqual(dup.action, "noop-duplicate");
      assert.strictEqual(dup.state, d.state);
      assert.strictEqual(te.watermarkFor(dup.state, "task-W"), "2027-01-01T01:15:00.000Z", "중복 key 는 watermark 변경 0");

      /* ④-3 엄격 string·ID 형식 검증 */
      assert.strictEqual(te.validateEvent(mk({ task_id: 123 })).ok, false, "task_id 숫자 거부");
      assert.strictEqual(te.validateEvent(mk({ task_id: "task bad" })).ok, false, "task_id 공백 거부");
      assert.strictEqual(te.validateEvent(mk({ task_id: "__proto__" })).ok, false, "task_id __proto__ 거부");
      assert.strictEqual(te.validateEvent(mk({ source_message_id: 42 })).ok, false, "source_message_id 숫자 거부");
      assert.strictEqual(te.validateEvent(mk({ source_message_id: "not-a-msg" })).ok, false, "source_message_id 형식 거부");

      /* ④-4 타임존 포함 ISO 만 허용 */
      assert.strictEqual(te.validateEvent(mk({ updated_at: "2027-01-01T10:00:00" })).ok, false, "타임존 없는 시각 거부");
      assert.strictEqual(te.validateEvent(mk({ updated_at: "2027-01-01" })).ok, false, "날짜만 거부");
      assert.strictEqual(te.validateEvent(mk({ updated_at: "2027-01-01T10:00:00Z" })).ok, true, "Z 허용");
      assert.strictEqual(te.validateEvent(mk({ updated_at: "2027-01-01T10:00:00.000+09:00" })).ok, true, "밀리초+타임존 허용");

      /* ④-5 기존 task 와 다른 source_message_id → reject(연관 왜곡 방지) */
      const mismatch = te.applyEvent(d.state, mk({ stage: "완료", source_message_id: "msg_other_0001", updated_at: "2027-01-01T12:00:00+09:00", idempotency_key: "w-5" }));
      assert.strictEqual(mismatch.action, "rejected");
      assert.strictEqual(mismatch.applied, false);
      assert.strictEqual(mismatch.state, d.state, "source 불일치 reject 는 상태 변경 0");
      assert.strictEqual(d.state.tasks["task-W"].stage, "검수");
      assert.strictEqual(d.state.tasks["task-W"].source_message_id, "msg_05b9535b32fc4d699ee5");

      /* ④-6 프로토타입 안전 */
      const proto = te.applyEvent(te.createState(), mk({ task_id: "constructor", source_message_id: "msg_proto", updated_at: "2027-01-01T10:00:00Z", idempotency_key: "__proto__" }));
      assert.strictEqual(proto.action, "recorded");
      assert.strictEqual(Object.getPrototypeOf(proto.state.tasks), null);
      assert.strictEqual(Object.getPrototypeOf(proto.state.seenKeys), null);
      assert.strictEqual(Object.getPrototypeOf(proto.state.meta.watermarks), null);
      assert.strictEqual(Object.prototype.hasOwnProperty.call({}, "stage"), false);
      assert.strictEqual({}.stage, undefined);

      /* mock 단위 테스트만 — 서버 쓰기 호출 없음 */
      const writes = env.calls.filter(function (call) {
        return call.method !== "GET" && call.pathname !== "/api/auth/google";
      });
      assert.strictEqual(writes.length, 0, "리듀서 mock 은 네트워크 쓰기 호출 0");
    } finally {
      env.win.close();
    }
  });

  await test("작업 상태 이벤트(명시 기록만): feed 지시/회신 본문에서 stage 를 추정하지 않음 — 이벤트 없는 지시는 '진척 미보고' 유지", async function () {
    const env = await createEnv();
    try {
      const doc = env.doc;
      env.server.feed = [
        boardFeedItem({
          id: "msg_no_status_events0001",
          /* 본문에 단계처럼 보이는 단어가 있어도 명시 상태 이벤트가 아니면 추정하지 않습니다. */
          message: "진행 중 완료 단계입니다 [계획][진행][완료] stage=done 100%",
          reply: "검수 완료했습니다",
          status: "done",
          target: "dot",
          replied_by: "dot",
          reply_auth_kind: "dot_key",
          acked: true,
          created_at: isoAgo(60),
          read_at: isoAgo(55),
          read_by: "dot",
          read_auth_kind: "dot_key",
          replied_at: isoAgo(50)
        })
      ];
      await openBoard(env);
      doc.querySelector("#board-list .board-row").click();
      const body = doc.getElementById("board-detail-body");
      const progress = body.querySelector('[data-detail-section="progress"]');
      assert.ok(progress.textContent.indexOf("진척 미보고") !== -1, "명시 상태 이벤트가 없으면 진척 미보고");
      assert.strictEqual(progress.querySelector('[data-progress="unreported"]') !== null, true);
      assert.ok(!/\d+\s*%/.test(progress.textContent), "본문의 % 문자열을 진행률로 표시하지 않음");
      /* 단계 목록(접수/계획/…)을 HTML 로 확정 표시하지 않음: 상태는 서버 read_at/reply 로만 분류 */
      assert.strictEqual(body.querySelectorAll("[data-stage-event], .board-stage-event").length, 0, "상태 이벤트 없이 단계 표시 없음");
      /* 상태 이벤트가 있어도 UI 는 명시 기록만 쓸 수 있도록 순수 조회 함수가 null */
      const explicit = env.win.PM.taskEvents.explicitProgressFor(env.win.PM.taskEvents.createState(), "msg_no_status_events0001");
      assert.strictEqual(explicit, null, "이벤트 저장소가 비어 있으면 명시 기록 null");
      /* taskboard 는 상태 이벤트 저장소를 자체 생성/추정하지 않음 */
      assert.strictEqual(typeof env.win.PM.taskboard.helpers.normalize({ id: "msg_x", message: "완료 단계 진행 %", stage: "완료" }).stage, "undefined", "feed 항목의 stage 필드를 상태로 채택하지 않음");
    } finally {
      env.win.close();
    }
  });

  console.log("");
  console.log("통과 " + passes + "건" + (failures ? ", 실패 " + failures + "건" : ""));
  if (failures) process.exit(1);
})();