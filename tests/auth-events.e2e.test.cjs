#!/usr/bin/env node
/*
 * 권위 상태 이벤트 UI e2e 테스트 — 실제 HTTP(loopback 127.0.0.1) + jsdom DOM
 *
 * 합성 fixture(tests/fixtures/authoritative-events-ui-synthetic.json)를 Node http 로 127.0.0.1 에서만
 * 서빙하고, jsdom 의 실제 index.html DOM + assets/auth-events.js 가 실제 fetch 경로로 응답을 읽어
 * 화면 상태를 그리는지 검증합니다. 외부 네트워크 호출 없음(loopback 외 URL 은 fetch 단계에서 거부).
 */
"use strict";

const fs = require("fs");
const path = require("path");
const http = require("http");
const assert = require("assert");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const HTML = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const AUTH_EVENTS_SRC = fs.readFileSync(path.join(ROOT, "assets/auth-events.js"), "utf8");
const FIXTURE = JSON.parse(
  fs.readFileSync(path.join(ROOT, "tests/fixtures/authoritative-events-ui-synthetic.json"), "utf8")
);
const E = FIXTURE.events;
const LINK = FIXTURE.canonical_link;

let passes = 0;
let failures = 0;

function wait(ms) {
  return new Promise(function (resolve) {
    setTimeout(resolve, ms || 0);
  });
}

async function test(name, fn) {
  try {
    await fn();
    passes += 1;
    console.log("  \u2713 " + name);
  } catch (err) {
    failures += 1;
    console.error("  \u2717 " + name);
    console.error("    " + String((err && err.stack) || err).split("\n").join("\n    "));
  }
}

function pad(n) {
  return n < 10 ? "0" + n : String(n);
}

/* cursor token: cur_<from hex>-<to hex>.<32 hex mac> — 계약 모양(합성 mac). */
function cursorFor(fromSeq, toSeq) {
  return "cur_" + fromSeq.toString(16) + "-" + toSeq.toString(16) + "." + "a".repeat(32);
}

function createLoopbackServer() {
  const scenario = {
    tokenRoles: {},
    mode: "complete", /* complete | trimmed_all | partial | gap | forbidden | spoof_role | skip | repeat_cursor | same_cursor */
    addExtra: false,
    statefulCursor: false, /* true = 실서버처럼 cursor_token 수락 시 subscriber cursor_seq 전진 */
    cursorSeq: 0,
    feedHidden: [], /* /feed 에서 orphan 으로 숨길 event_ref 목록 */
    feedStatus: null, /* null | 403 | 500 */
    /* 실서버 계약 모사(realistic): subscriber 별 durable cursor·auto-register(cursor 0)·gap 409·
     * /feed limit 1..200(최근 window)·미허용 쿼리 422. */
    realistic: false,
    eventsList: null,
    trimmed: 0,
    subscribers: {},
    forceEvents: null,
    replayStatus: null,
    requests: []
  };
  scenario.tokenRoles[FIXTURE.tokens.dashboard] = "dashboard_internal";
  scenario.tokenRoles[FIXTURE.tokens.public] = "reader_public";
  scenario.tokenRoles[FIXTURE.tokens.telegram] = "telegram_summary";

  function eventsFor() {
    return scenario.addExtra ? E.concat([FIXTURE.extra_event]) : E.slice();
  }
  function shapeForRole(items, role) {
    if (role !== "dashboard_internal") {
      return items.map(function (item) {
        return {
          event_ref: item.event_ref,
          task_ref: item.task_ref,
          state: item.state,
          registered_at: item.registered_at,
          link: item.link
        };
      });
    }
    /* dashboard_internal 응답에는 내부 필드가 함께 온다(계약). UI 는 5키 밖의 값을 쓰지 않아야 한다. */
    return items.map(function (item) {
      return Object.assign({}, item, FIXTURE.internal_extras);
    });
  }

  function modeHistoryAndDisplay() {
    if (scenario.mode === "trimmed_all") {
      return { history: FIXTURE.history_trimmed_all, display: FIXTURE.display_trimmed_all };
    }
    if (scenario.mode === "partial") {
      return { history: FIXTURE.history_partial, display: FIXTURE.display_partial };
    }
    return { history: FIXTURE.history_complete, display: FIXTURE.display_complete };
  }
  function modeFeedItems() {
    if (scenario.mode === "trimmed_all") return [];
    if (scenario.mode === "partial") return [E[2]];
    return eventsFor();
  }

  const server = http.createServer(function (req, res) {
    const url = new URL(req.url, "http://127.0.0.1");
    scenario.requests.push({
      method: req.method,
      pathname: url.pathname,
      search: url.search,
      params: Object.fromEntries(url.searchParams.entries()),
      auth: req.headers.authorization || ""
    });
    function send(status, payload) {
      const body = JSON.stringify(payload);
      res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Length": Buffer.byteLength(body),
        "Cache-Control": "no-store"
      });
      res.end(body);
    }
    if (url.pathname !== "/api/authoritative-events/events" && url.pathname !== "/api/authoritative-events/feed") {
      send(404, { ok: false, error: "not_found" });
      return;
    }
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const role = scenario.tokenRoles[token];
    if (!role) {
      send(401, { ok: false, error: "unauthorized" });
      return;
    }
    if (role === "telegram_summary") {
      send(403, { ok: false, error: "permission_denied", detail: "telegram token cannot call the read API" });
      return;
    }
    if (scenario.realistic) {
      const list = scenario.eventsList || E;
      const trimmedCount = scenario.trimmed || 0;
      const floor = trimmedCount + 1;
      const high = trimmedCount + list.length;
      function toFive(item) {
        return {
          event_ref: item.event_ref,
          task_ref: item.task_ref,
          state: item.state,
          registered_at: item.registered_at,
          link: item.link
        };
      }
      function hist() {
        const retained = list.length;
        const st = trimmedCount === 0 ? "complete" : retained === 0 ? "trimmed_all" : "partial";
        return {
          state: st,
          retained_events: retained,
          trimmed_events: trimmedCount,
          floor_seq: floor,
          highwater_seq: high,
          last_cutoff: trimmedCount ? "2027-01-01T16:00:00.000Z" : null,
          last_trim_at: trimmedCount ? "2027-01-01T16:00:00.000Z" : null
        };
      }
      function disp() {
        const hs = hist();
        if (hs.state === "complete") {
          return { headline_mode: "normal", allow_completion_claim: true, allow_progress_claim: true, banner: null };
        }
        if (hs.state === "partial") {
          return {
            headline_mode: "partial_history",
            allow_completion_claim: false,
            allow_progress_claim: false,
            banner: "부분 이력 · 최근 " + hs.retained_events + "건만 보관, 이전 " + hs.trimmed_events + "건 정리됨"
          };
        }
        return {
          headline_mode: "trimmed_all_history",
          allow_completion_claim: false,
          allow_progress_claim: false,
          banner: "이력 정리됨(30일 경과)"
        };
      }
      const qkeys = Array.from(url.searchParams.keys());
      if (url.pathname === "/api/authoritative-events/feed") {
        if (qkeys.some(function (k) { return k !== "limit"; })) {
          send(422, { ok: false, error: "unknown_query_parameter" });
          return;
        }
        const lim = Number(url.searchParams.get("limit") || 50);
        if (!(lim >= 1 && lim <= 200)) {
          send(422, { ok: false, error: "validation_error", detail: "limit must be 1..200" });
          return;
        }
        const windowItems = list.slice(-lim);
        const hiddenSet = new Set(scenario.feedHidden || []);
        const hiddenCount = windowItems.filter(function (it) { return hiddenSet.has(it.event_ref); }).length;
        const cards = windowItems.filter(function (it) { return !hiddenSet.has(it.event_ref); }).map(toFive);
        send(200, {
          ok: true,
          projection: "minimal_5key",
          minimal_keys: ["event_ref", "link", "registered_at", "state", "task_ref"],
          contract: "pm-web/authoritative-events/1",
          source: "single_authoritative_record",
          history_status: hist(),
          display: disp(),
          cards: cards,
          count: cards.length,
          orphan_cards_hidden: hiddenCount
        });
        return;
      }
      /* /events — subscriber_id·limit·cursor_token 외 파라미터는 422(실서버 계약). */
      if (!url.searchParams.get("subscriber_id") || qkeys.some(function (k) { return ["subscriber_id", "limit", "cursor_token"].indexOf(k) === -1; })) {
        send(422, { ok: false, error: "unknown_query_parameter" });
        return;
      }
      if (scenario.forceEvents) {
        send(scenario.forceEvents.status, scenario.forceEvents.body);
        return;
      }
      const subId = url.searchParams.get("subscriber_id");
      if (scenario.replayStatus && /^api:dashboard:r/.test(subId)) {
        send(scenario.replayStatus.status, scenario.replayStatus.body);
        return;
      }
      const lim = Number(url.searchParams.get("limit") || 50);
      if (!(lim >= 1 && lim <= 200)) {
        send(422, { ok: false, error: "validation_error", detail: "limit must be 1..200" });
        return;
      }
      function gapBody(sub) {
        return {
          ok: false,
          error: "cursor_gap",
          off: true,
          subscriber_id: subId,
          cursor_seq: sub.cursorSeq,
          floor_seq: floor,
          highwater_seq: high,
          missed_undelivered_events: Math.max(0, floor - sub.cursorSeq - 1),
          undelivered_before_floor: true,
          last_cutoff: "2027-01-01T16:00:00.000Z",
          synthetic_backfill: false
        };
      }
      let sub = scenario.subscribers[subId];
      const cursorToken = url.searchParams.get("cursor_token");
      if (!sub) {
        if (cursorToken) {
          send(404, { ok: false, error: "subscriber_not_found" });
          return;
        }
        sub = { cursorSeq: 0, off: false, offReason: null };
        scenario.subscribers[subId] = sub;
      }
      if (sub.off) {
        send(409, { ok: false, error: "subscriber_off", off: true, off_reason: sub.offReason || "cursor_gap" });
        return;
      }
      if (cursorToken) {
        const m = /^cur_([0-9a-f]+)-([0-9a-f]+)\.([0-9a-f]{32})$/.exec(cursorToken);
        if (!m) {
          send(422, { ok: false, error: "invalid_cursor" });
          return;
        }
        const from = parseInt(m[1], 16);
        const to = parseInt(m[2], 16);
        if (from !== sub.cursorSeq) {
          send(422, { ok: false, error: "invalid_cursor", detail: "not anchored at current cursor" });
          return;
        }
        if (to > high) {
          send(409, { ok: false, error: "cursor_ahead" });
          return;
        }
        sub.cursorSeq = to;
      }
      if (sub.cursorSeq + 1 < floor) {
        sub.off = true;
        sub.offReason = "cursor_gap";
        send(409, gapBody(sub));
        return;
      }
      const start = sub.cursorSeq + 1;
      const end = Math.min(high, sub.cursorSeq + lim);
      const pageItems = end >= start ? list.slice(start - floor, end - floor + 1) : [];
      const hasMore = end < high;
      const nextSeq = end >= start ? end : sub.cursorSeq;
      send(200, {
        ok: true,
        subscriber_id: subId,
        role: role,
        items: shapeForRole(pageItems, role),
        count: pageItems.length,
        next_cursor: cursorFor(sub.cursorSeq, nextSeq),
        has_more: hasMore,
        cursor_seq: sub.cursorSeq,
        floor_seq: floor,
        highwater_seq: high,
        history_status: hist(),
        display: disp(),
        source: "single_authoritative_record"
      });
      return;
    }
    if (url.pathname === "/api/authoritative-events/feed") {
      if (scenario.feedStatus) {
        send(scenario.feedStatus, {
          ok: false,
          error: scenario.feedStatus === 403 ? "permission_denied" : "internal_error"
        });
        return;
      }
      const feedLimit = Number(url.searchParams.get("limit")) || 50;
      const { history, display } = modeHistoryAndDisplay();
      const windowItems = modeFeedItems().slice(-feedLimit);
      const hiddenSet = new Set(scenario.feedHidden || []);
      const hiddenCount = windowItems.filter(function (item) {
        return hiddenSet.has(item.event_ref);
      }).length;
      const cards = windowItems
        .filter(function (item) {
          return !hiddenSet.has(item.event_ref);
        })
        .map(function (item) {
          return {
            event_ref: item.event_ref,
            task_ref: item.task_ref,
            state: item.state,
            registered_at: item.registered_at,
            link: item.link
          };
        });
      send(200, {
        ok: true,
        projection: "minimal_5key",
        minimal_keys: ["event_ref", "link", "registered_at", "state", "task_ref"],
        contract: "pm-web/authoritative-events/1",
        source: "single_authoritative_record",
        history_status: history,
        display: display,
        cards: cards,
        count: cards.length,
        orphan_cards_hidden: hiddenCount
      });
      return;
    }
    if (scenario.mode === "forbidden") {
      send(403, { ok: false, error: "permission_denied", detail: "subscriber role mismatch" });
      return;
    }
    if (scenario.mode === "spoof_role") {
      send(200, {
        ok: true,
        subscriber_id: url.searchParams.get("subscriber_id"),
        role: "telegram_summary",
        items: eventsFor().map(function (item) {
          return Object.assign({}, item, FIXTURE.internal_extras);
        }),
        count: eventsFor().length,
        has_more: false,
        next_cursor: cursorFor(0, eventsFor().length),
        history_status: FIXTURE.history_complete,
        display: FIXTURE.display_complete,
        source: "single_authoritative_record"
      });
      return;
    }
    if (scenario.mode === "gap") {
      send(409, FIXTURE.gap_409);
      return;
    }

    const limit = Number(url.searchParams.get("limit")) || 50;
    const cursorToken = url.searchParams.get("cursor_token");
    let start = 0;
    if (cursorToken) {
      const m = /^cur_([0-9a-f]+)-([0-9a-f]+)\./.exec(cursorToken);
      if (!m) {
        send(422, { ok: false, error: "invalid_cursor" });
        return;
      }
      start = parseInt(m[2], 16);
      if (scenario.statefulCursor) scenario.cursorSeq = start;
    } else if (scenario.statefulCursor) {
      start = scenario.cursorSeq;
    } else if (scenario.mode === "same_cursor") {
      start = 0;
    }

    let itemsAll;
    let history;
    let display;
    if (scenario.mode === "trimmed_all") {
      itemsAll = [];
      history = FIXTURE.history_trimmed_all;
      display = FIXTURE.display_trimmed_all;
    } else if (scenario.mode === "partial") {
      itemsAll = [E[2]];
      history = FIXTURE.history_partial;
      display = FIXTURE.display_partial;
    } else if (scenario.mode === "skip") {
      itemsAll = FIXTURE.skip_items;
      history = FIXTURE.history_complete;
      display = FIXTURE.display_complete;
    } else {
      itemsAll = eventsFor();
      history = FIXTURE.history_complete;
      display = FIXTURE.display_complete;
    }

    if (scenario.mode === "repeat_cursor" || scenario.mode === "same_cursor") {
      const pageIndex = scenario.requests.filter(function (r) {
        return r.pathname === "/api/authoritative-events/events" && r.params.cursor_token !== undefined;
      }).length;
      const items = shapeForRole(itemsAll.slice(0, 2), role);
      let next;
      if (scenario.mode === "same_cursor") {
        next = cursorFor(0, 2);
      } else {
        /* 매 페이지 다른 커서를 계속 발급 → 클라이언트 maxPages 상한에서 멈춰야 함 */
        next = cursorFor(pageIndex * 2, pageIndex * 2 + 2);
      }
      send(200, {
        ok: true,
        subscriber_id: url.searchParams.get("subscriber_id"),
        role: role,
        items: items,
        count: items.length,
        next_cursor: next,
        has_more: true,
        /* 첫 페이지(무토큰)는 subscriber cursor 0 으로 — 누적 요청 수와 무관하게 일관된 스냅샷. */
        cursor_seq: url.searchParams.get("cursor_token") ? pageIndex * 2 : 0,
        floor_seq: 1,
        highwater_seq: 5,
        history_status: history,
        display: display,
        source: "single_authoritative_record"
      });
      return;
    }

    if (scenario.mode === "skip") {
      /* skip 모드 items 는 유효/무효가 섞여 있으므로 그대로 내려보냄 */
      const items = itemsAll;
      send(200, {
        ok: true,
        subscriber_id: url.searchParams.get("subscriber_id"),
        role: role,
        items: items,
        count: items.length,
        next_cursor: cursorFor(0, items.length),
        has_more: false,
        cursor_seq: 0,
        floor_seq: 1,
        highwater_seq: items.length,
        history_status: history,
        display: display,
        source: "single_authoritative_record"
      });
      return;
    }

    const total = itemsAll.length;
    const end = Math.min(total, start + limit);
    const pageItems = shapeForRole(itemsAll.slice(start, end), role);
    const hasMore = end < total;
    send(200, {
      ok: true,
      subscriber_id: url.searchParams.get("subscriber_id"),
      role: role,
      items: pageItems,
      count: pageItems.length,
      next_cursor: cursorFor(start, end),
      has_more: hasMore,
      cursor_seq: start,
      floor_seq: 1,
      highwater_seq: total,
      history_status: history,
      display: display,
      source: "single_authoritative_record"
    });
  });

  return new Promise(function (resolve) {
    server.listen(0, "127.0.0.1", function () {
      const port = server.address().port;
      resolve({
        server: server,
        port: port,
        baseUrl: "http://127.0.0.1:" + port,
        scenario: scenario,
        close: function () {
          return new Promise(function (done) {
            server.close(function () {
              done();
            });
          });
        }
      });
    });
  });
}

function createPanel(baseUrl, token, extraOptions) {
  const dom = new JSDOM(HTML, {
    url: "https://example.github.io/pm-web/",
    runScripts: "outside-only",
    pretendToBeVisual: true
  });
  const win = dom.window;
  win.eval(AUTH_EVENTS_SRC);
  const counters = { fetches: 0 };
  /* 브리지 fetch — loopback(127.0.0.1) 외의 요청은 즉시 거부해 외부 네트워크 호출을 막는다. */
  const fetchImpl = function (url, init) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\//.test(url)) {
      return Promise.reject(new Error("non-loopback fetch blocked: " + url));
    }
    counters.fetches += 1;
    return globalThis.fetch(url, init);
  };
  win.PM.authEvents.init({
    isSignedIn: function () {
      return true;
    }
  });
  win.PM.authEvents.configure(
    Object.assign(
      {
        baseUrl: baseUrl,
        token: token,
        fetchImpl: fetchImpl,
        subscriberId: "api:dashboard",
        limit: 2,
        maxPages: 10
      },
      extraOptions || {}
    )
  );
  const doc = win.document;
  return {
    dom: dom,
    win: win,
    doc: doc,
    api: win.PM.authEvents,
    panel: doc.getElementById("auth-events-panel"),
    counters: counters,
    text: function (id) {
      const el = doc.getElementById(id);
      return el ? el.textContent : "";
    },
    close: function () {
      win.close();
    }
  };
}

function historyRefs(doc) {
  return Array.prototype.map.call(
    doc.querySelectorAll("#auth-events-history .auth-events-item"),
    function (el) {
      return el.getAttribute("data-event-ref");
    }
  );
}

function currentRefs(doc) {
  return Array.prototype.map.call(
    doc.querySelectorAll("#auth-events-current .auth-events-item"),
    function (el) {
      return el.getAttribute("data-event-ref");
    }
  );
}

function buildSyntheticEvents(count) {
  const states = ["completed", "blocked", "approval_required", "due_overdue"];
  const out = [];
  for (let i = 0; i < count; i += 1) {
    out.push({
      event_ref: "e_" + (i + 1).toString(16).padStart(20, "0"),
      task_ref: "t_" + ((i % 12) + 1).toString(16).padStart(20, "0"),
      state: states[i % 4],
      registered_at: new Date(Date.UTC(2027, 0, 1) + i * 60000).toISOString(),
      link: LINK
    });
  }
  return out;
}

(async function () {
  console.log("[auth-events e2e] loopback HTTP + jsdom DOM");

  await test("실제 HTTP(loopback) · cursor 페이지네이션 · 5키만 표시 · 4종 이벤트 렌더", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
    try {
      const result = await p.api.refresh();
      assert.strictEqual(result.status, "ok");
      assert.strictEqual(result.pages, 3, "5건을 limit 2 로 3페이지에 걸쳐 읽어야 합니다");
      assert.strictEqual(result.count, 5);

      /* 실제 HTTP 요청 경로·쿼리·Authorization 확인 (이벤트 3페이지 + feed 1회) */
      assert.strictEqual(srv.scenario.requests.length, 4, "실 HTTP 요청 4회(이벤트 3 + feed 1)");
      assert.strictEqual(srv.scenario.requests[0].pathname, "/api/authoritative-events/events");
      assert.strictEqual(srv.scenario.requests[0].params.subscriber_id, "api:dashboard");
      assert.strictEqual(srv.scenario.requests[0].params.limit, "2");
      assert.strictEqual(srv.scenario.requests[0].params.cursor_token, undefined, "첫 페이지는 cursor 없음");
      assert.strictEqual(srv.scenario.requests[0].auth, "Bearer " + FIXTURE.tokens.dashboard);
      assert.ok(/^cur_0-2\./.test(srv.scenario.requests[1].params.cursor_token), srv.scenario.requests[1].params.cursor_token);
      assert.ok(/^cur_2-4\./.test(srv.scenario.requests[2].params.cursor_token), srv.scenario.requests[2].params.cursor_token);
      assert.strictEqual(srv.scenario.requests[3].pathname, "/api/authoritative-events/feed");
      assert.deepStrictEqual(Object.keys(srv.scenario.requests[3].params).sort(), ["limit"], "feed 는 limit 만");
      assert.strictEqual(srv.scenario.requests.every(function (r) { return r.method === "GET"; }), true, "읽기 GET 만");
      /* /events 쿼리는 subscriber_id·limit·cursor_token 뿐(cursor 등 미지원 파라미터 없음) */
      srv.scenario.requests.filter(function (r) { return r.pathname === "/api/authoritative-events/events"; }).forEach(function (r) {
        Object.keys(r.params).forEach(function (k) {
          assert.ok(["subscriber_id", "limit", "cursor_token"].indexOf(k) !== -1, "허용 외 쿼리 파라미터: " + k);
        });
      });

      /* 보관 이력: 서버 순서(seq 순) 5건, event_ref 기준 key */
      assert.deepStrictEqual(
        historyRefs(p.doc),
        E.map(function (e) { return e.event_ref; })
      );
      /* 현재 상태(current_state): task 별 최신 이벤트 4건 (t_a 는 approval_required → blocked) */
      assert.deepStrictEqual(currentRefs(p.doc), [
        "e_44444444444444444444",
        "e_22222222222222222222",
        "e_33333333333333333333",
        "e_55555555555555555555"
      ]);
      assert.strictEqual(p.text("auth-events-summary").indexOf("완료 1") !== -1, true, p.text("auth-events-summary"));
      assert.strictEqual(p.text("auth-events-summary").indexOf("차단 2") !== -1, true);
      assert.strictEqual(p.text("auth-events-summary").indexOf("승인 필요 1") !== -1, true);
      assert.strictEqual(p.text("auth-events-summary").indexOf("기한 초과 1") !== -1, true);
      assert.strictEqual(p.text("auth-events-summary").indexOf("미보고(건너뜀) 0") !== -1, true);
      assert.strictEqual(
        p.doc.getElementById("auth-events-summary").getAttribute("data-allow-completion-claim"),
        "true"
      );
      assert.strictEqual(p.doc.getElementById("auth-events-banner").hidden, true, "이력 complete → 배너 없음");
      assert.strictEqual(p.doc.getElementById("auth-events-off").hidden, true);

      /* 이벤트별 표시(완료/차단/승인 필요/기한 초과) */
      function badgeOf(ref) {
        return p.doc.querySelector('#auth-events-history [data-event-ref="' + ref + '"] .auth-events-badge').textContent;
      }
      assert.strictEqual(badgeOf("e_33333333333333333333"), "완료");
      assert.strictEqual(badgeOf("e_22222222222222222222"), "차단");
      assert.strictEqual(badgeOf("e_11111111111111111111"), "승인 필요");
      assert.strictEqual(badgeOf("e_55555555555555555555"), "기한 초과");

      /* 등록 시각 KST · canonical 링크 */
      const first = p.doc.querySelector('#auth-events-history [data-event-ref="e_11111111111111111111"]');
      assert.strictEqual(first.querySelector(".auth-events-time").textContent, "2027-01-02 00:00 KST");
      assert.strictEqual(first.querySelector("a.auth-events-link").getAttribute("href"), LINK);

      /* 5키 public projection 만 사용 — dashboard_internal 로 온 내부 필드 값이 DOM/DOM속성/state 어디에도 없음 */
      const serialized = p.panel.innerHTML;
      const stateJson = JSON.stringify(p.api.getState());
      [
        FIXTURE.internal_extras.event_id,
        FIXTURE.internal_extras.task_id,
        FIXTURE.internal_extras.source_message_id,
        FIXTURE.internal_extras.owner_scope,
        FIXTURE.internal_extras.actor_id,
        FIXTURE.internal_extras.actor_namespace,
        FIXTURE.internal_extras.occurred_at,
        FIXTURE.internal_extras.reason_code,
        FIXTURE.internal_extras.approval_state,
        FIXTURE.internal_extras.waiting_on,
        FIXTURE.internal_extras.deadline_at,
        FIXTURE.internal_extras.payload_digest,
        FIXTURE.internal_extras.idempotency_key
      ].forEach(function (internalValue) {
        assert.strictEqual(serialized.indexOf(internalValue), -1, "내부 필드 노출: " + internalValue);
        assert.strictEqual(stateJson.indexOf(internalValue), -1, "내부 필드 state 보관: " + internalValue);
      });
      p.api.getState().cards.forEach(function (card) {
        assert.deepStrictEqual(Object.keys(card).sort(), [
          "event_ref",
          "link",
          "registered_at",
          "state",
          "task_ref"
        ]);
      });
      const historyItem = p.doc.querySelector("#auth-events-history .auth-events-item");
      assert.strictEqual(historyItem.hasAttribute("data-event-id"), false);
      assert.strictEqual(historyItem.hasAttribute("data-seq"), false);
    } finally {
      p.close();
      await srv.close();
    }
  });

  await test("reader_public 토큰(최소 5키 응답)도 같은 경로로 렌더", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.public, { limit: 10 });
    try {
      const result = await p.api.refresh();
      assert.strictEqual(result.status, "ok");
      assert.strictEqual(result.count, 5);
      assert.strictEqual(historyRefs(p.doc).length, 5);
      assert.strictEqual(srv.scenario.requests.length, 2, "이벤트 1 + feed 1");
      assert.strictEqual(srv.scenario.requests[0].auth, "Bearer " + FIXTURE.tokens.public);
      assert.strictEqual(srv.scenario.requests[1].pathname, "/api/authoritative-events/feed");
      assert.strictEqual(srv.scenario.requests[1].auth, "Bearer " + FIXTURE.tokens.public);
    } finally {
      p.close();
      await srv.close();
    }
  });

  await test("누락·불일치·모르는 유형은 건별 skip → '미보고' 로 표시(합성·추정 없음)", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 10 });
    srv.scenario.mode = "skip";
    try {
      const result = await p.api.refresh();
      assert.strictEqual(result.status, "ok");
      assert.strictEqual(result.count, 1, "유효 카드 1건만 렌더");
      assert.strictEqual(result.skipped, 5, "무효 4건 + event_ref 내용 충돌 1건");
      assert.deepStrictEqual(historyRefs(p.doc), ["e_11111111111111111111"]);

      const skippedEl = p.doc.getElementById("auth-events-skipped");
      assert.strictEqual(skippedEl.hidden, false);
      const skippedText = skippedEl.textContent;
      assert.ok(skippedText.indexOf("미보고 — 건너뜀 5건") !== -1, skippedText);
      assert.ok(skippedText.indexOf("모르는 유형 1") !== -1, skippedText);
      assert.ok(skippedText.indexOf("누락 1") !== -1, skippedText);
      assert.ok(skippedText.indexOf("불일치 3") !== -1, skippedText);
      assert.strictEqual(skippedEl.querySelectorAll('[data-unreported="true"]').length, 6, "헤드 1 + 건별 5");
      assert.ok(p.text("auth-events-summary").indexOf("미보고(건너뜀) 5") !== -1, p.text("auth-events-summary"));

      /* 무효 항목의 원문 값은 화면 어디에도 표시하지 않는다 */
      const serialized = p.panel.innerHTML;
      assert.strictEqual(serialized.indexOf("secret_unknown_state"), -1);
      assert.strictEqual(serialized.indexOf("e_bad_ref_secret_mismatch"), -1);
      assert.strictEqual(serialized.indexOf("not-a-card-secret-value"), -1);
    } finally {
      p.close();
      await srv.close();
    }
  });

  await test("retained_history 부분 이력 배너 · allow_completion_claim=false → 완료 단정 보류", async function () {
    const srv = await createLoopbackServer();
    const p1 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 10 });
    srv.scenario.mode = "partial";
    try {
      const res = await p1.api.refresh();
      assert.strictEqual(res.status, "ok");
      const banner = p1.doc.getElementById("auth-events-banner");
      assert.strictEqual(banner.hidden, false);
      assert.strictEqual(banner.textContent, "부분 이력 · 최근 1건만 보관, 이전 4건 정리됨");
      assert.strictEqual(banner.getAttribute("data-history-state"), "partial");
      const summary = p1.doc.getElementById("auth-events-summary");
      assert.strictEqual(summary.getAttribute("data-allow-completion-claim"), "false");
      assert.ok(summary.textContent.indexOf("완료 단정 보류") === 0, summary.textContent);
      assert.ok(summary.textContent.indexOf("완료 이벤트 1건(단정 보류)") !== -1, summary.textContent);
      const badge = p1.doc.querySelector("#auth-events-history .auth-events-badge").textContent;
      assert.strictEqual(badge, "완료(단정 보류)", "이력 부분에서는 완료를 단정하지 않음");
      assert.strictEqual(p1.api.getState().historyStatus.state, "partial");
    } finally {
      p1.close();
    }

    const p2 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 10 });
    srv.scenario.mode = "trimmed_all";
    try {
      const res = await p2.api.refresh();
      assert.strictEqual(res.status, "ok");
      assert.strictEqual(p2.doc.getElementById("auth-events-banner").textContent, "이력 정리됨(30일 경과)");
      assert.strictEqual(
        p2.doc.getElementById("auth-events-banner").getAttribute("data-history-state"),
        "trimmed_all"
      );
      assert.strictEqual(historyRefs(p2.doc).length, 0);
      assert.ok(p2.text("auth-events-current").indexOf("계획/작업 단계 미보고") !== -1);
      assert.ok(p2.text("auth-events-summary").indexOf("완료 단정 보류") === 0);
    } finally {
      p2.close();
      await srv.close();
    }
  });

  await test("409 cursor_gap → OFF 표시 · 자동 재조회/backfill 없음 · reset 후에만 재개", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 10 });
    srv.scenario.mode = "gap";
    try {
      const res = await p.api.refresh();
      assert.strictEqual(res.status, "off");
      assert.strictEqual(res.offReason, "cursor_gap");
      assert.strictEqual(srv.scenario.requests.length, 1);

      const off = p.doc.getElementById("auth-events-off");
      assert.strictEqual(off.hidden, false);
      assert.strictEqual(off.getAttribute("data-off-reason"), "cursor_gap");
      assert.ok(off.textContent.indexOf("구독 OFF") !== -1, off.textContent);
      assert.ok(off.textContent.indexOf("cursor gap") !== -1, off.textContent);
      assert.ok(off.textContent.indexOf("누락 미배송 3건") !== -1, off.textContent);
      assert.ok(off.textContent.indexOf("자동 backfill") !== -1, off.textContent);
      assert.ok(p.text("auth-events-status").indexOf("OFF") !== -1);
      const btn = p.doc.getElementById("auth-events-refresh");
      assert.strictEqual(btn.disabled, true, "OFF 상태에서는 버튼 비활성");
      assert.strictEqual(btn.textContent, "OFF");

      /* 반복 refresh·onShow 는 no-op — 재조회/backfill 무한 루프 없음 */
      for (let i = 0; i < 3; i += 1) {
        const again = await p.api.refresh();
        assert.strictEqual(again.status, "off");
      }
      const show = await p.api.onShow();
      assert.strictEqual(show.status, "off");
      await wait(120);
      assert.strictEqual(srv.scenario.requests.length, 1, "OFF 뒤 추가 HTTP 요청 없음");
      assert.strictEqual(p.api.getState().off, true);

      /* 명시적 reset 후에만 다시 읽는다(자동 backfill 아님) */
      p.api.reset();
      assert.strictEqual(p.api.getState().off, false);
      assert.strictEqual(p.doc.getElementById("auth-events-off").hidden, true);
      srv.scenario.mode = "complete";
      const resumed = await p.api.refresh();
      assert.strictEqual(resumed.status, "ok");
      assert.strictEqual(srv.scenario.requests.length, 3, "reset 후 수동 refresh 1회(이벤트+feed)만");
    } finally {
      p.close();
      await srv.close();
    }
  });

  await test("403 권한 오류 → 상태·DOM 변경 없음 · telegram_summary 토큰/위장 응답은 주입 금지", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 10 });
    try {
      await p.api.refresh();
      const domBefore = p.panel.innerHTML;
      const stateBefore = JSON.stringify(p.api.getState());
      srv.scenario.mode = "forbidden";
      const res = await p.api.refresh();
      assert.strictEqual(res.status, "forbidden");
      assert.strictEqual(res.httpStatus, 403);
      assert.strictEqual(srv.scenario.requests.length, 3, "403 요청 1회만(재시도 루프 없음)");
      await wait(80);
      assert.strictEqual(srv.scenario.requests.length, 3, "403 뒤 자동 재요청 없음");
      assert.strictEqual(p.panel.innerHTML, domBefore, "403 시 DOM 그대로");
      const after = p.api.getState();
      assert.strictEqual(after.lastError && after.lastError.status, 403, "403 오류만 기록");
      delete after.lastError;
      const beforeState = JSON.parse(stateBefore);
      delete beforeState.lastError;
      assert.strictEqual(JSON.stringify(after), JSON.stringify(beforeState), "403 시 표시 상태 그대로");
    } finally {
      p.close();
    }

    /* telegram_summary 토큰은 읽기 API 403 → 아무것도 표시하지 않고 상태 초기 그대로 */
    const pTg = createPanel(srv.baseUrl, FIXTURE.tokens.telegram, { limit: 10 });
    srv.scenario.mode = "complete";
    try {
      const res = await pTg.api.refresh();
      assert.strictEqual(res.status, "forbidden");
      assert.strictEqual(srv.scenario.requests.length, 4);
      assert.strictEqual(historyRefs(pTg.doc).length, 0);
      assert.strictEqual(pTg.text("auth-events-status"), "아직 불러오지 않음");
      assert.strictEqual(pTg.api.getState().loaded, false);
      assert.ok(pTg.panel.innerHTML.indexOf("e_11111111111111111111") === -1);
    } finally {
      pTg.close();
    }

    /* role=telegram_summary 로 위장한 200 응답(내부 필드 포함)도 거부 — dashboard internal 데이터 주입 금지 */
    const pSpoof = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 10 });
    srv.scenario.mode = "spoof_role";
    try {
      const res = await pSpoof.api.refresh();
      assert.strictEqual(res.status, "forbidden");
      assert.strictEqual(pSpoof.api.getState().loaded, false);
      assert.strictEqual(historyRefs(pSpoof.doc).length, 0);
      const serialized = pSpoof.panel.innerHTML;
      assert.strictEqual(serialized.indexOf("e_11111111111111111111"), -1);
      assert.strictEqual(serialized.indexOf(FIXTURE.internal_extras.source_message_id), -1);
      assert.strictEqual(serialized.indexOf(FIXTURE.internal_extras.task_id), -1);
    } finally {
      pSpoof.close();
      await srv.close();
    }
  });

  await test("event_ref 기준 안정 keyed 렌더(같은 노드 유지·새 이벤트 추가) · 커서 반복/상한에서 정지", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2, maxPages: 10 });
    try {
      await p.api.refresh();
      const node111 = p.doc.querySelector('#auth-events-history [data-event-ref="e_11111111111111111111"]');
      const node333 = p.doc.querySelector('#auth-events-history [data-event-ref="e_33333333333333333333"]');
      assert.ok(node111 && node333);

      /* 같은 데이터 재조회 → 기존 DOM 노드 재사용(재생성 없음), 중복 없음 */
      const again = await p.api.refresh();
      assert.strictEqual(again.count, 5);
      assert.strictEqual(
        p.doc.querySelector('#auth-events-history [data-event-ref="e_11111111111111111111"]'),
        node111,
        "같은 event_ref 노드는 재사용"
      );
      assert.strictEqual(
        p.doc.querySelector('#auth-events-history [data-event-ref="e_33333333333333333333"]'),
        node333
      );
      assert.strictEqual(historyRefs(p.doc).length, 5, "중복 카드 없음");

      /* 새 이벤트(seq 6) 추가 → 기존 노드 그대로, 새 노드는 마지막에 추가 */
      srv.scenario.addExtra = true;
      const added = await p.api.refresh();
      assert.strictEqual(added.count, 6);
      assert.strictEqual(
        p.doc.querySelector('#auth-events-history [data-event-ref="e_11111111111111111111"]'),
        node111,
        "기존 노드 유지"
      );
      assert.deepStrictEqual(historyRefs(p.doc), E.concat([FIXTURE.extra_event]).map(function (e) {
        return e.event_ref;
      }));
    } finally {
      p.close();
    }

    /* 커서가 매번 달라져도 maxPages 상한에서 정지(무한 루프 없음) */
    const pLimit = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2, maxPages: 3 });
    srv.scenario.addExtra = false;
    srv.scenario.mode = "repeat_cursor";
    const before = srv.scenario.requests.length;
    try {
      const res = await pLimit.api.refresh();
      assert.strictEqual(res.status, "ok");
      assert.strictEqual(res.pages, 3, "maxPages 3 에서 정지");
      assert.strictEqual(srv.scenario.requests.length - before, 4, "HTTP 요청 4회(이벤트 3 + feed 1)");
      assert.strictEqual(pLimit.api.getState().truncated, true);
      assert.ok(pLimit.text("auth-events-status").indexOf("페이지 상한에서 중지") !== -1);
      await wait(100);
      assert.strictEqual(srv.scenario.requests.length - before, 4, "정지 후 추가 요청 없음");
    } finally {
      pLimit.close();
    }

    /* 같은 next_cursor 반복 → 즉시 정지(같은 커서 재요청 없음) */
    const pSame = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2, maxPages: 10 });
    srv.scenario.mode = "same_cursor";
    const before2 = srv.scenario.requests.length;
    try {
      const res = await pSame.api.refresh();
      assert.strictEqual(res.status, "ok");
      assert.strictEqual(srv.scenario.requests.length - before2, 3, "같은 커서 반복 시 2페이지 + feed 1 에서 정지");
      assert.strictEqual(pSame.api.getState().truncated, true);
    } finally {
      pSame.close();
      await srv.close();
    }
  });

  await test("P0③ 새로고침 시 이전 페이지 이벤트 누락 0건 — cursor_token 규약·병합·중복 제거·순서 유지", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
    try {
      srv.scenario.statefulCursor = true; /* 실제 서버처럼 cursor_token 수락 시 subscriber cursor_seq 전진 */
      const first = await p.api.refresh();
      assert.strictEqual(first.status, "ok");
      assert.strictEqual(first.pages, 3);
      assert.strictEqual(first.count, 5);
      assert.strictEqual(srv.scenario.cursorSeq, 4, "마지막 페이지 cursor_token 으로 서버 cursor 전진");
      assert.deepStrictEqual(historyRefs(p.doc), E.map(function (e) { return e.event_ref; }));

      /* 새로고침: 서버 cursor 이후 델타만 내려와도 이전 페이지 이벤트가 사라지면 안 됨 */
      const again = await p.api.refresh();
      assert.strictEqual(again.status, "ok");
      assert.strictEqual(again.count, 5, "새로고침 후 이전 페이지 이벤트 누락 0건");
      assert.deepStrictEqual(historyRefs(p.doc), E.map(function (e) { return e.event_ref; }));
      assert.strictEqual(new Set(historyRefs(p.doc)).size, 5, "event_ref 중복 없음");

      /* 새 이벤트 추가 후 새로고침 — 기존 순서 유지 + 새 이벤트는 끝에 */
      srv.scenario.addExtra = true;
      const added = await p.api.refresh();
      assert.strictEqual(added.status, "ok");
      assert.strictEqual(added.count, 6);
      assert.deepStrictEqual(
        historyRefs(p.doc),
        E.concat([FIXTURE.extra_event]).map(function (e) { return e.event_ref; })
      );
      assert.strictEqual(p.api.getState().orphans.length, 0);
    } finally {
      p.close();
      await srv.close();
    }
  });

  await test("P0③ /events 에 있고 /feed 에 없는 orphan 은 노출 카드에서 숨김·미보고(orphan) · current_state/retained_history 구분", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
    srv.scenario.feedHidden = ["e_22222222222222222222"];
    try {
      const res = await p.api.refresh();
      assert.strictEqual(res.status, "ok");
      assert.strictEqual(res.count, 4, "feed 가 숨긴 orphan 은 노출 카드에서 제외");
      assert.strictEqual(res.orphans, 1);
      assert.deepStrictEqual(historyRefs(p.doc), [
        "e_11111111111111111111",
        "e_33333333333333333333",
        "e_44444444444444444444",
        "e_55555555555555555555"
      ]);
      assert.strictEqual(p.panel.innerHTML.indexOf("e_22222222222222222222"), -1, "orphan 카드는 화면에 노출되지 않음");
      /* 감사 기록은 state 에만 보존, 화면은 미보고(orphan)로 표시 */
      const st = p.api.getState();
      assert.strictEqual(st.orphans.length, 1);
      assert.strictEqual(st.orphans[0].event_ref, "e_22222222222222222222");
      assert.strictEqual(st.allCards.length, 5, "권위 기록 자체는 보존(감사)");
      assert.strictEqual(st.feedChecked, true);
      assert.strictEqual(st.feedPartial, false);
      const skippedEl = p.doc.getElementById("auth-events-skipped");
      assert.strictEqual(skippedEl.hidden, false);
      assert.ok(skippedEl.textContent.indexOf("미보고(orphan) — feed에서 제거/trim됨 1건") !== -1, skippedEl.textContent);
      assert.strictEqual(skippedEl.querySelectorAll('[data-orphan="true"]').length, 1);
      assert.ok(p.text("auth-events-summary").indexOf("미보고(orphan) 1") !== -1, p.text("auth-events-summary"));
      /* current_state: t_b 의 최신 이벤트였던 orphan 이 빠져 t_b 는 current 에 없음(3건) vs retained_history 4건 */
      assert.deepStrictEqual(currentRefs(p.doc), [
        "e_44444444444444444444",
        "e_33333333333333333333",
        "e_55555555555555555555"
      ]);
      assert.strictEqual(p.doc.querySelectorAll("#auth-events-history .auth-events-item").length, 4);
      assert.strictEqual(p.doc.querySelectorAll("#auth-events-current .auth-events-item").length, 3);
    } finally {
      p.close();
      await srv.close();
    }
  });

  await test("P0③ /feed 403·오류 시 fail-closed — 기존 상태·DOM 안전 유지, 첫 로드면 아무것도 표시 안 함", async function () {
    const srv = await createLoopbackServer();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 10 });
    try {
      await p.api.refresh();
      const domBefore = p.panel.innerHTML;
      const stateBefore = JSON.stringify(p.api.getState());
      srv.scenario.feedStatus = 403;
      const forb = await p.api.refresh();
      assert.strictEqual(forb.status, "forbidden");
      assert.strictEqual(p.panel.innerHTML, domBefore, "feed 403 → DOM 그대로");
      let after = p.api.getState();
      assert.strictEqual(after.lastError && after.lastError.status, 403, "403 오류만 기록");
      delete after.lastError;
      let before = JSON.parse(stateBefore);
      delete before.lastError;
      assert.strictEqual(JSON.stringify(after), JSON.stringify(before), "feed 403 → 표시 상태 그대로");
      srv.scenario.feedStatus = 500;
      const err = await p.api.refresh();
      assert.strictEqual(err.status, "error");
      assert.strictEqual(p.panel.innerHTML, domBefore, "feed 500 → DOM 그대로");
    } finally {
      p.close();
      await srv.close();
    }

    /* 첫 로드부터 feed 실패 → 이벤트만으로 부분 표시하지 않음(fail-closed) */
    const srv2 = await createLoopbackServer();
    srv2.scenario.feedStatus = 403;
    const p2 = createPanel(srv2.baseUrl, FIXTURE.tokens.dashboard, { limit: 10 });
    try {
      const res = await p2.api.refresh();
      assert.strictEqual(res.status, "forbidden");
      assert.strictEqual(p2.api.getState().loaded, false);
      assert.strictEqual(historyRefs(p2.doc).length, 0);
      assert.strictEqual(p2.text("auth-events-status"), "아직 불러오지 않음");
    } finally {
      p2.close();
      await srv2.close();
    }
  });

  await test("P0③(v2) 리로드·새 탭 — 모듈 재초기화(서버 cursor 유지) 후 보관 이력 전체·4종 카드 복원", async function () {
    const srv = await createLoopbackServer();
    srv.scenario.realistic = true;
    srv.scenario.eventsList = E.slice();
    let p1 = null;
    let p2 = null;
    let p3 = null;
    try {
      p1 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
      const first = await p1.api.refresh();
      assert.strictEqual(first.status, "ok");
      assert.strictEqual(first.count, 5);
      assert.strictEqual(first.pages, 3);
      assert.strictEqual(first.restored, false, "최초 로드(cursor 0)는 델타가 floor 부터라 복원 경로 불필요");
      assert.strictEqual(srv.scenario.subscribers["api:dashboard"].cursorSeq, 4, "첫 로드 후 서버 subscriber cursor 전진");
      p1.close();
      p1 = null;

      /* 리로드·새 탭 모사: 새 jsdom + 새 모듈 인스턴스(클라이언트 상태 0), 서버는 같은 api:dashboard cursor 유지 */
      const before = srv.scenario.requests.length;
      p2 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
      const second = await p2.api.refresh();
      assert.strictEqual(second.status, "ok");
      assert.strictEqual(second.restored, true, "클라이언트 초기 상태 → 전체 이력 복원 경로");
      assert.strictEqual(second.restoreMode, "events");
      assert.strictEqual(second.count, 5);
      assert.strictEqual(second.pages, 3);
      assert.deepStrictEqual(
        historyRefs(p2.doc),
        E.map(function (e) { return e.event_ref; })
      );
      assert.deepStrictEqual(currentRefs(p2.doc), [
        "e_44444444444444444444",
        "e_22222222222222222222",
        "e_33333333333333333333",
        "e_55555555555555555555"
      ]);
      function badgeOf(ref) {
        return p2.doc.querySelector('#auth-events-history [data-event-ref="' + ref + '"] .auth-events-badge').textContent;
      }
      assert.strictEqual(badgeOf("e_33333333333333333333"), "완료");
      assert.strictEqual(badgeOf("e_22222222222222222222"), "차단");
      assert.strictEqual(badgeOf("e_11111111111111111111"), "승인 필요");
      assert.strictEqual(badgeOf("e_55555555555555555555"), "기한 초과");
      assert.strictEqual(p2.api.getState().orphans.length, 0);
      assert.strictEqual(p2.api.getState().feedPartial, false);
      assert.strictEqual(p2.api.getState().fullHistory, true);
      assert.strictEqual(p2.doc.getElementById("auth-events-feednote").hidden, true);

      /* 요청 검증: 첫 요청은 기존 subscriber(잔여 델타), 이어서 새 subscriber_id 로 /events 1페이지부터 재조회 */
      const reqs = srv.scenario.requests.slice(before);
      assert.strictEqual(reqs[0].pathname, "/api/authoritative-events/events");
      assert.strictEqual(reqs[0].params.subscriber_id, "api:dashboard");
      assert.strictEqual(reqs[0].params.cursor_token, undefined);
      const replay = reqs.filter(function (r) {
        return r.pathname === "/api/authoritative-events/events" && r.params.subscriber_id !== "api:dashboard";
      });
      assert.strictEqual(replay.length, 3, "복원 재조회 3페이지");
      replay.forEach(function (r) {
        assert.ok(/^api:dashboard:r[a-z0-9]+$/.test(r.params.subscriber_id), r.params.subscriber_id);
        assert.ok(r.params.subscriber_id.length <= 64, "subscriber_id 64자 이내");
        Object.keys(r.params).forEach(function (k) {
          assert.ok(["subscriber_id", "limit", "cursor_token"].indexOf(k) !== -1, "허용 외 쿼리: " + k);
        });
        assert.strictEqual(r.method, "GET");
      });
      assert.strictEqual(replay[0].params.cursor_token, undefined, "복원 첫 페이지는 cursor_token 없음(처음부터)");
      assert.ok(/^cur_0-2\./.test(replay[1].params.cursor_token), replay[1].params.cursor_token);
      assert.ok(/^cur_2-4\./.test(replay[2].params.cursor_token), replay[2].params.cursor_token);
      const feedReq = reqs.filter(function (r) { return r.pathname === "/api/authoritative-events/feed"; });
      assert.strictEqual(feedReq.length, 1);
      assert.deepStrictEqual(Object.keys(feedReq[0].params), ["limit"]);
      assert.strictEqual(feedReq[0].params.limit, "200");
      assert.strictEqual(srv.scenario.subscribers["api:dashboard"].cursorSeq, 4, "복원이 기존 subscriber cursor 를 바꾸지 않음");

      /* 새 탭 하나 더 — 역시 초기 상태에서 전체 복원 */
      p3 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
      const third = await p3.api.refresh();
      assert.strictEqual(third.status, "ok");
      assert.strictEqual(third.restored, true);
      assert.deepStrictEqual(
        historyRefs(p3.doc),
        E.map(function (e) { return e.event_ref; })
      );
      assert.strictEqual(p3.panel.innerHTML.indexOf("e_11111111111111111111") !== -1, true);
    } finally {
      if (p1) p1.close();
      if (p2) p2.close();
      if (p3) p3.close();
      await srv.close();
    }
  });

  await test("P0③(v2) 로그아웃(reset) 상태 초기화 확인 + 재로그인 후 서버 보관 이력 전체 복원", async function () {
    const srv = await createLoopbackServer();
    srv.scenario.realistic = true;
    srv.scenario.eventsList = E.slice();
    const p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
    try {
      const first = await p.api.refresh();
      assert.strictEqual(first.status, "ok");
      assert.strictEqual(first.count, 5);
      assert.strictEqual(srv.scenario.subscribers["api:dashboard"].cursorSeq, 4);

      /* 로그아웃: app.js signOut 이 호출하는 PM.authEvents.reset() */
      p.api.reset();
      const st = p.api.getState();
      assert.strictEqual(st.loaded, false);
      assert.strictEqual(st.allCards.length, 0);
      assert.strictEqual(st.cards.length, 0);
      assert.strictEqual(st.off, false);
      assert.strictEqual(st.orphans.length, 0);
      assert.strictEqual(st.feedPartial, false);
      assert.strictEqual(historyRefs(p.doc).length, 0, "reset 이 보관 이력 DOM 비움");
      assert.strictEqual(currentRefs(p.doc).length, 0, "reset 이 현재 상태 DOM 비움");
      assert.strictEqual(p.text("auth-events-status"), "아직 불러오지 않음");
      const afterResetReqs = srv.scenario.requests.length;
      await wait(80);
      assert.strictEqual(srv.scenario.requests.length, afterResetReqs, "reset 은 서버 호출 없음");

      /* 재로그인 후 작업 현황판 다시 열기 — 서버 cursor 는 그대로인데 전체 이력이 복원돼야 함 */
      const again = await p.api.refresh();
      assert.strictEqual(again.status, "ok");
      assert.strictEqual(again.restored, true);
      assert.strictEqual(again.restoreMode, "events");
      assert.strictEqual(again.count, 5);
      assert.deepStrictEqual(
        historyRefs(p.doc),
        E.map(function (e) { return e.event_ref; })
      );
      assert.deepStrictEqual(currentRefs(p.doc), [
        "e_44444444444444444444",
        "e_22222222222222222222",
        "e_33333333333333333333",
        "e_55555555555555555555"
      ]);
      assert.strictEqual(p.api.getState().orphans.length, 0);
    } finally {
      p.close();
      await srv.close();
    }
  });

  await test("P0③(v2) 보관 200건 초과(230건) — 최근 window orphan 판정·이전 미판정 유지·current/history/카운트 정합성", async function () {
    const evs = buildSyntheticEvents(230);
    const hiddenWindowIdx = [40, 130, 225]; /* 최근 200건 window(인덱스 30..229) 안 orphan */
    const hiddenOlderIdx = [5]; /* window 밖(인덱스 0..29) — 서버 /feed 가 판정할 수 없음 */
    const feedHidden = hiddenWindowIdx.concat(hiddenOlderIdx).map(function (i) { return evs[i].event_ref; });
    const visibleExpected = evs.filter(function (e, i) { return hiddenWindowIdx.indexOf(i) === -1; });
    const byTask = {};
    visibleExpected.forEach(function (e) { byTask[e.task_ref] = e; });
    const expectedCurrentRefs = Object.keys(byTask).sort().map(function (t) { return byTask[t].event_ref; });
    const expectedCounts = { completed: 0, blocked: 0, approval_required: 0, due_overdue: 0 };
    visibleExpected.forEach(function (e) { expectedCounts[e.state] += 1; });

    const srv = await createLoopbackServer();
    srv.scenario.realistic = true;
    srv.scenario.eventsList = evs;
    srv.scenario.feedHidden = feedHidden;
    let p1 = null;
    const p2 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 50, maxPages: 10 });
    try {
      /* 첫 로드(50건×5페이지) 후 새로고침(리로드)도 같은 정합성 유지 */
      p1 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 50, maxPages: 10 });
      const r1 = await p1.api.refresh();
      assert.strictEqual(r1.status, "ok");
      assert.strictEqual(r1.pages, 5);
      assert.strictEqual(r1.count, 227);
      assert.strictEqual(r1.orphans, 3);
      assert.strictEqual(r1.feedPartial, true);
      p1.close();
      p1 = null;

      const r2 = await p2.api.refresh();
      assert.strictEqual(r2.status, "ok");
      assert.strictEqual(r2.restored, true, "리로드 후 230건 전체 재조회 복원");
      assert.strictEqual(r2.restoreMode, "events");
      assert.strictEqual(r2.pages, 5);
      assert.strictEqual(r2.count, 227);
      assert.strictEqual(r2.orphans, 3);

      /* retained_history: seq 순서 유지, window 안 orphan 3건만 숨김, window 밖 이벤트는 미판정으로 유지 */
      assert.deepStrictEqual(
        historyRefs(p2.doc),
        visibleExpected.map(function (e) { return e.event_ref; })
      );
      assert.strictEqual(historyRefs(p2.doc).length, 227);
      assert.ok(historyRefs(p2.doc).indexOf(evs[5].event_ref) !== -1, "window 밖 이벤트는 orphan 미판정으로 표시 유지");
      assert.ok(historyRefs(p2.doc).indexOf(evs[0].event_ref) !== -1);
      assert.strictEqual(p2.panel.innerHTML.indexOf(evs[40].event_ref), -1, "window 안 orphan 은 카드 숨김");
      assert.strictEqual(p2.panel.innerHTML.indexOf(evs[130].event_ref), -1);
      assert.strictEqual(p2.panel.innerHTML.indexOf(evs[225].event_ref), -1);

      /* current_state: task 별 최신 '노출' 이벤트 — window 안 orphan 이 최신이던 task 는 빠지고, task_ref 정렬 유지 */
      assert.deepStrictEqual(currentRefs(p2.doc), expectedCurrentRefs);
      assert.strictEqual(currentRefs(p2.doc).length, 12);
      /* orphan 은 최신 카드만 숨기고, 그 task 의 이전 노출 이벤트가 current 로 남는다(추정 없음) */
      assert.strictEqual(byTask[evs[225].task_ref].event_ref, evs[213].event_ref);
      assert.strictEqual(expectedCurrentRefs.indexOf(evs[225].event_ref), -1, "orphan 카드는 current 에 없음");
      assert.ok(expectedCurrentRefs.indexOf(evs[213].event_ref) !== -1, "task 10 의 최신 노출 이벤트가 current");

      /* 카운트·정렬 정합성: 노출 카드 기준 reduce 와 summary 가 일치 */
      const st = p2.api.getState();
      assert.strictEqual(JSON.stringify(st.counts), JSON.stringify(expectedCounts));
      assert.strictEqual(st.history.length, 227);
      assert.strictEqual(st.orphans.length, 3);
      assert.deepStrictEqual(
        Array.from(st.orphans, function (c) { return c.event_ref; }),
        hiddenWindowIdx.map(function (i) { return evs[i].event_ref; })
      );
      assert.strictEqual(st.orphanHidden, 3, "서버 보고 orphan_cards_hidden 과 계산 일치");
      assert.strictEqual(st.allCards.length, 230, "권위 기록 230건은 감사용 state 에 보존");
      assert.strictEqual(st.feedChecked, true);
      assert.strictEqual(st.feedPartial, true);
      assert.strictEqual(st.feedPartialReason, "retained_gt_feed_limit");
      assert.strictEqual(st.retainedCount, 230);
      assert.strictEqual(st.feedWindowSize, 200);
      assert.strictEqual(st.fullHistory, true);
      const summary = p2.text("auth-events-summary");
      assert.ok(summary.indexOf("완료 " + expectedCounts.completed) !== -1, summary);
      assert.ok(summary.indexOf("차단 " + expectedCounts.blocked) !== -1, summary);
      assert.ok(summary.indexOf("승인 필요 " + expectedCounts.approval_required) !== -1, summary);
      assert.ok(summary.indexOf("기한 초과 " + expectedCounts.due_overdue) !== -1, summary);
      assert.ok(summary.indexOf("미보고(건너뜀) 0") !== -1, summary);
      assert.ok(summary.indexOf("미보고(orphan) 3") !== -1, summary);
      const skippedEl = p2.doc.getElementById("auth-events-skipped");
      assert.strictEqual(skippedEl.hidden, false);
      assert.ok(skippedEl.textContent.indexOf("미보고(orphan) — feed에서 제거/trim됨 3건") !== -1, skippedEl.textContent);
      assert.strictEqual(skippedEl.querySelectorAll('[data-orphan="true"]').length, 1);

      /* 200건 초과 partial 배너 — 왜 orphan 판정이 부분 범위인지 명시 */
      const note = p2.doc.getElementById("auth-events-feednote");
      assert.strictEqual(note.hidden, false);
      assert.strictEqual(note.getAttribute("data-feed-partial"), "true");
      assert.strictEqual(note.getAttribute("data-feed-partial-reason"), "retained_gt_feed_limit");
      assert.ok(note.textContent.indexOf("보관 230건 중 최근 200건") !== -1, note.textContent);
      assert.ok(note.textContent.indexOf("이전 30건은 orphan 여부 미판정") !== -1, note.textContent);

      /* 마지막 /feed 요청은 limit=200 만 사용 */
      const lastFeed = srv.scenario.requests.filter(function (r) {
        return r.pathname === "/api/authoritative-events/feed";
      }).pop();
      assert.deepStrictEqual(Object.keys(lastFeed.params), ["limit"]);
      assert.strictEqual(lastFeed.params.limit, "200");
    } finally {
      if (p1) p1.close();
      p2.close();
      await srv.close();
    }
  });

  await test("P0③(v2) 403/409 fail-closed — 로드 후 상태·DOM 무변경 · 복원 재조회 403/409 시 부분 반영 없음", async function () {
    const srv = await createLoopbackServer();
    srv.scenario.realistic = true;
    srv.scenario.eventsList = E.slice();
    let p = null;
    let p2 = null;
    try {
      p = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
      const ok = await p.api.refresh();
      assert.strictEqual(ok.status, "ok");
      assert.strictEqual(ok.count, 5);
      assert.strictEqual(srv.scenario.subscribers["api:dashboard"].cursorSeq, 4);
      const domBefore = p.panel.innerHTML;
      const stateBefore = JSON.stringify(p.api.getState());

      /* 409 non-gap 충돌 → 상태·DOM 무변경 */
      srv.scenario.forceEvents = { status: 409, body: { ok: false, error: "cursor_ahead" } };
      const conflict = await p.api.refresh();
      assert.strictEqual(conflict.status, "error");
      assert.strictEqual(conflict.httpStatus, 409);
      assert.strictEqual(p.panel.innerHTML, domBefore, "409 충돌 → DOM 그대로");
      let after = p.api.getState();
      assert.strictEqual(after.lastError && after.lastError.status, 409);
      delete after.lastError;
      const before = JSON.parse(stateBefore);
      delete before.lastError;
      assert.strictEqual(JSON.stringify(after), JSON.stringify(before), "409 충돌 → 표시 상태 그대로");

      /* 403 → 상태·DOM 무변경 */
      srv.scenario.forceEvents = { status: 403, body: { ok: false, error: "permission_denied" } };
      const forb = await p.api.refresh();
      assert.strictEqual(forb.status, "forbidden");
      assert.strictEqual(forb.httpStatus, 403);
      assert.strictEqual(p.panel.innerHTML, domBefore, "403 → DOM 그대로");
      after = p.api.getState();
      assert.strictEqual(after.lastError && after.lastError.status, 403);
      delete after.lastError;
      assert.strictEqual(JSON.stringify(after), JSON.stringify(before), "403 → 표시 상태 그대로");
      await wait(60);
      assert.strictEqual(p.panel.innerHTML, domBefore, "403/409 뒤 자동 재시도 없음");
      p.close();
      p = null;

      /* 복원 재조회 중 403 — 초기 클라이언트·서버 cursor 유지 상태에서 부분 카드 반영 없음(원 델타 카드도 미반영) */
      srv.scenario.forceEvents = null;
      srv.scenario.replayStatus = { status: 403, body: { ok: false, error: "permission_denied" } };
      p2 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
      const rf = await p2.api.refresh();
      assert.strictEqual(rf.status, "forbidden");
      let st = p2.api.getState();
      assert.strictEqual(st.loaded, false);
      assert.strictEqual(st.allCards.length, 0);
      assert.strictEqual(historyRefs(p2.doc).length, 0);
      assert.strictEqual(p2.text("auth-events-status"), "아직 불러오지 않음");
      assert.strictEqual(p2.panel.innerHTML.indexOf("e_11111111111111111111"), -1, "부분 복원 카드 없음");
      assert.strictEqual(p2.panel.innerHTML.indexOf("e_55555555555555555555"), -1, "원 델타 카드도 미반영");
      p2.close();
      p2 = null;

      /* 복원 재조회 중 409 cursor_gap — OFF 표시만, 부분 카드 반영 없음 */
      srv.scenario.replayStatus = {
        status: 409,
        body: {
          ok: false,
          error: "cursor_gap",
          off: true,
          subscriber_id: "api:dashboard:r",
          cursor_seq: 0,
          floor_seq: 4,
          highwater_seq: 3,
          missed_undelivered_events: 3,
          undelivered_before_floor: true,
          last_cutoff: "2027-01-01T16:00:00.000Z",
          synthetic_backfill: false
        }
      };
      p2 = createPanel(srv.baseUrl, FIXTURE.tokens.dashboard, { limit: 2 });
      const rg = await p2.api.refresh();
      assert.strictEqual(rg.status, "off");
      st = p2.api.getState();
      assert.strictEqual(st.loaded, false);
      assert.strictEqual(st.allCards.length, 0);
      assert.strictEqual(historyRefs(p2.doc).length, 0);
      assert.strictEqual(p2.doc.getElementById("auth-events-off").hidden, false);
      assert.strictEqual(p2.doc.getElementById("auth-events-off").getAttribute("data-off-reason"), "cursor_gap");
      assert.strictEqual(p2.panel.innerHTML.indexOf("e_11111111111111111111"), -1, "gap OFF 시 부분 카드 없음");
      assert.strictEqual(p2.panel.innerHTML.indexOf("e_55555555555555555555"), -1);
      p2.close();
      p2 = null;
    } finally {
      if (p) p.close();
      if (p2) p2.close();
      await srv.close();
    }
  });

  await test("계약 helper: 5키만 복사 · 기본값 보수적 · malformed/telegram 거부 · KST 변환", async function () {
    const dom = new JSDOM(HTML, { url: "https://example.github.io/pm-web/", runScripts: "outside-only" });
    const win = dom.window;
    win.eval(AUTH_EVENTS_SRC);
    const H = win.PM.authEvents.helpers;
    try {
      assert.strictEqual(win.PM.authEvents.CONTRACT, "pm-web/authoritative-events/1");
      assert.strictEqual(
        JSON.stringify(Array.prototype.slice.call(win.PM.authEvents.EVENT_KEYS)),
        JSON.stringify(["event_ref", "task_ref", "state", "registered_at", "link"])
      );

      const withExtras = Object.assign({}, E[0], FIXTURE.internal_extras);
      const card = H.sanitizeCard(withExtras);
      assert.deepStrictEqual(Object.keys(card).sort(), ["event_ref", "link", "registered_at", "state", "task_ref"]);
      assert.strictEqual(H.sanitizeCard({ event_ref: "e_11111111111111111111", task_ref: "t_aaaaaaaaaaaaaaaaaaaa", state: "done", registered_at: E[0].registered_at, link: LINK }), null);
      assert.strictEqual(H.validateCard({ event_ref: "e_11111111111111111111", task_ref: "t_aaaaaaaaaaaaaaaaaaaa", state: "blocked", registered_at: "2027-01-01 15:00:00", link: LINK }).reason, "불일치", "타임존 누락 거부");
      assert.strictEqual(H.validateCard({ event_ref: "e_11111111111111111111", task_ref: "t_aaaaaaaaaaaaaaaaaaaa", state: "blocked", registered_at: E[0].registered_at, link: "javascript:alert(1)" }).reason, "불일치");
      assert.strictEqual(H.validateCard({ event_ref: "e_11111111111111111111", task_ref: "t_aaaaaaaaaaaaaaaaaaaa", state: "blocked", registered_at: E[0].registered_at }).reason, "누락");

      const malformed = H.parsePage({ ok: true, items: "x" });
      assert.strictEqual(malformed.ok, false);
      assert.strictEqual(malformed.error, "malformed");
      assert.strictEqual(H.parsePage({ ok: true, role: "telegram_summary", items: [E[0]] }).error, "permission_denied");
      assert.strictEqual(H.parsePage(null).error, "malformed");

      const conservative = H.normalizeDisplay(null, null);
      assert.strictEqual(conservative.display.allow_completion_claim, false, "이력 신호 없으면 완료 단정 금지");
      assert.ok(conservative.display.banner.indexOf("이력 상태 미보고") !== -1);
      assert.strictEqual(
        H.normalizeDisplay(FIXTURE.history_complete, { allow_completion_claim: false, banner: "x" }).display.allow_completion_claim,
        false
      );
      assert.strictEqual(H.stateLabel("completed", false), "완료(단정 보류)");
      assert.strictEqual(H.stateLabel("completed", true), "완료");
      assert.strictEqual(H.stateLabel("unknown", true), "미보고");
      assert.strictEqual(H.formatKst("2027-01-01T15:00:00.000Z"), "2027-01-02 00:00 KST");

      const reduced = H.reduceCards(
        [
          E[0],
          Object.assign({}, E[0], { task_ref: "t_dddddddddddddddddddd" }),
          E[1]
        ],
        true
      );
      assert.strictEqual(reduced.cards.length, 2, "중복 event_ref(내용 불일치)는 첫 항목만");
      assert.strictEqual(reduced.conflicts, 1);
      assert.strictEqual(reduced.counts.approval_required, 1);
    } finally {
      win.close();
    }
  });

  console.log("");
  console.log("통과 " + passes + "건" + (failures ? ", 실패 " + failures + "건" : ""));
  if (failures) process.exit(1);
})();
