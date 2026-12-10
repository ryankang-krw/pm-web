#!/usr/bin/env node
/*
 * UI 동작 테스트 (jsdom)
 * 실제 index.html 과 assets/*.js 를 그대로 불러와, 네트워크(fetch)만 가짜 릴레이로 바꿔 실행합니다.
 *
 * 확인 항목
 *  - 클라이언트 ID가 없을 때 설정 안내 배너/입력칸이 뜨는지
 *  - 지시 대상(메타 뮤즈/피클AI)에 따라 source 가 바뀌는지, 세션 토큰으로만 호출하는지
 *  - 답변 폴링 결과가 말풍선으로 표시되고 곧바로 ack 되는지
 *  - 에이전트 채팅방: 내 말풍선/상대 말풍선/날짜 구분선/대기 표시
 *  - "정리"가 화면에서만 비우고 서버 데이터를 건드리지 않는지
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
  "assets/dashboard.js",
  "assets/agent-chat.js",
  "assets/app.js"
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

async function createEnv(config) {
  const cfg = config || {};
  const dom = new JSDOM(HTML, {
    url: "https://example.github.io/pm-web/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const win = dom.window;
  const calls = [];
  const server = { replies: [], feed: [], failNext: null, sendCount: 0 };

  win.fetch = async function (input, init) {
    const url = typeof input === "string" ? input : input.url;
    const method = (init && init.method) || "GET";
    const pathname = new URL(url).pathname;
    const headers = Object.assign({}, (init && init.headers) || {});
    let body = null;
    if (init && init.body) {
      try {
        body = JSON.parse(init.body);
      } catch (err) {
        body = init.body;
      }
    }
    calls.push({ pathname: pathname, method: method, headers: headers, body: body });

    function reply(status, payload) {
      return {
        ok: status >= 200 && status < 300,
        status: status,
        headers: { get: function () { return null; } },
        text: async function () { return JSON.stringify(payload); },
        json: async function () { return payload; }
      };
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
      case "/api/muse-chat/send":
        server.sendCount += 1;
        return reply(200, { ok: true, id: "msg_sent_" + server.sendCount, status: "pending" });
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
      case "/api/agent-chat/feed":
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

  if (cfg.session !== false) {
    win.sessionStorage.setItem(
      SESSION_KEY,
      JSON.stringify({
        token: "session-test-token",
        tokenType: "Bearer",
        expiresAt: futureIso(120),
        email: "demo@example.com",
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

  await test("설정 저장: 릴레이 주소를 정규화해 저장한다", async function () {
    const env = await createEnv();
    try {
      const win = env.win;
      env.doc.getElementById("settings-button").click();
      await wait(10);
      const relay = env.doc.getElementById("settings-relay");
      relay.value = "relay.example.com";
      submit(win, env.doc.getElementById("settings-form"));
      await wait(20);
      const stored = JSON.parse(win.localStorage.getItem(SETTINGS_KEY) || "{}");
      assert.strictEqual(stored.relayUrl, "https://relay.example.com", "https:// 가 붙고 끝 슬래시가 정리되어야 합니다");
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

  await test("공용 렌더러: 답장·대기 상대는 source 와 무관하게 ✨ 메타 뮤즈", async function () {
    const env = await createEnv();
    try {
      const chat = env.win.PM.chat;
      assert.strictEqual(chat.partnerForSource("dashboard").name, "메타 뮤즈");
      assert.strictEqual(chat.partnerForSource("pickle").name, "메타 뮤즈", "pickle 통로도 답장은 메타 뮤즈입니다");
      assert.strictEqual(chat.partnerForSource("dashboard-pickle").name, "메타 뮤즈");
      assert.strictEqual(chat.senderLabel({ source: "pickle" }).text, "🥒 피클AI → ✨ 메타 뮤즈");
      assert.strictEqual(chat.senderLabel({ source: "pickle" }).tone, "pickle");
      assert.strictEqual(chat.senderLabel({ source: "agent-chat" }), null, "내가 쓴 메시지에는 라벨이 없어야 합니다");
    } finally {
      env.win.close();
    }
  });

  await test("에이전트 채팅방: source=pickle 답장·대기 표시는 ✨ 메타 뮤즈, 내 말풍선에는 🥒 피클AI 라벨", async function () {
    const env = await createEnv();
    try {
      env.server.feed = [
        {
          id: "msg_pickle_done",
          message: "상태 점검해줘",
          reply: "점검을 마쳤습니다.",
          source: "pickle",
          status: "done",
          acked: true,
          created_at: isoAgo(5),
          replied_at: isoAgo(4)
        },
        {
          id: "msg_pickle_pending",
          message: "다음 작업 알려줘",
          reply: null,
          source: "pickle",
          status: "pending",
          acked: false,
          created_at: isoAgo(1),
          replied_at: null
        }
      ];
      env.doc.getElementById("tab-agent").click();
      await wait(100);

      const list = env.doc.getElementById("agent-list");
      const replies = list.querySelectorAll(".msg--theirs:not(.msg--typing)");
      assert.strictEqual(replies.length, 1, "답장 말풍선이 1개여야 합니다");
      assert.strictEqual(replies[0].querySelector(".msg-name").textContent, "메타 뮤즈", "답장 작성자는 메타 뮤즈입니다");
      assert.strictEqual(replies[0].querySelector(".msg-avatar").textContent, "✨");

      const typing = list.querySelector(".msg--typing");
      assert.ok(typing, "답변 대기 표시가 없습니다");
      assert.strictEqual(typing.querySelector(".msg-name").textContent, "메타 뮤즈", "대기 표시도 메타 뮤즈여야 합니다");
      assert.strictEqual(typing.querySelector(".msg-avatar").textContent, "✨");

      Array.prototype.forEach.call(list.querySelectorAll(".msg-name"), function (node) {
        assert.ok(node.textContent.indexOf("피클AI") === -1, "상대 이름에 피클AI가 나오면 안 됩니다");
      });

      const senders = list.querySelectorAll(".msg--mine .msg-sender");
      assert.strictEqual(senders.length, 2, "피클AI가 보낸 메시지에는 보낸이 라벨이 붙어야 합니다");
      assert.strictEqual(senders[0].textContent, "🥒 피클AI → ✨ 메타 뮤즈");
      const firstBubble = list.querySelector(".msg--mine .bubble--mine");
      assert.strictEqual(firstBubble.textContent, "상태 점검해줘");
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

  console.log("");
  console.log("통과 " + passes + "건" + (failures ? ", 실패 " + failures + "건" : ""));
  if (failures) process.exit(1);
})();
