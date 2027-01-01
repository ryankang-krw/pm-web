/*
 * 권위 상태 이벤트 UI (읽기 전용) — 계약 pm-web/authoritative-events/1
 *
 * 계약 근거: pm `candidate/auth-cutover-rehearsal` 2dba447 (④ engine_events_b 8b80acf vendoring)
 *  - 4종 이벤트: completed(완료) / blocked(차단) / approval_required(승인 필요) / due_overdue(기한 초과)
 *  - 서버 발급 불변 event_id 파생 `event_ref`(e_+20hex)·`task_ref`(t_+20hex) 로만 안정 렌더합니다.
 *  - 최소 공개 projection 5키(event_ref · task_ref · state · registered_at · link)만 사용·표시합니다.
 *    dashboard_internal 응답에 내부 필드(event_id·seq·task_id·source_message_id·reason_code·actor·
 *    deadline_at·idempotency_key 등)가 섞여 와도 UI 는 5키 밖의 어떤 값도 읽거나 표시하지 않습니다.
 *    telegram_summary 역할 응답은 읽기 API 권한이 없으므로(403) 아무것도 표시하지 않고 상태를 바꾸지 않습니다.
 *  - 누락/불일치/모르는 state 는 항목 단위로 건너뛰고(skip) '미보고'로 표시합니다. 추정·합성 없음.
 *  - history_status 로 current_state(현재 상태)와 retained_history(보관 이력)를 구분합니다.
 *    display.allow_completion_claim === true 일 때만 완료를 단정하고, 아니면 완료 단정을 보류하며
 *    display.banner(예: '이력 정리됨(30일 경과)')를 표시합니다.
 *  - cursor 페이지네이션: has_more 일 때 next_cursor 로 다음 페이지를 이어 읽되 최대 maxPages 로 제한하고,
 *    같은 커서가 반복되면 무한 루프 없이 멈춥니다.
 *  - 409 cursor_gap / subscriber_off → OFF/정지 표시. 자동 backfill·재조회 없음(이후 refresh 는 no-op,
 *    초기화 후에만 다시 읽습니다).
 *  - 403(role/권한 오류) → 상태·DOM 변경 없음.
 *  - 표시 텍스트는 textContent 로만 넣습니다(HTML 문자열 직접 삽입 미사용).
 *  - 자동 폴링·쓰기 호출 없음. 작업 현황판을 열 때 1회, 새로고침 버튼 1회.
 *  - 초기 상태 복원: 리로드·새 탭·로그아웃 후 재로그인처럼 클라이언트 상태가 비어 있는데 서버
 *    subscriber cursor 가 이미 floor 뒤(highwater 등)면, 새 subscriber_id(api:dashboard:r…,
 *    서버 auto-register cursor 0)로 /events 를 1페이지부터 재조회해 보관 이력 전체를 복원합니다.
 *    부분/정리 이력(floor_seq > 1)은 새 subscriber 가 409 cursor_gap 이므로 /feed 최근 window 로 대체.
 *  - /feed 200건 초과: 최근 window 안에서만 orphan 을 판정해 숨기고(서버 orphan_cards_hidden 과
 *    일치할 때만), window 밖 이전 이벤트는 orphan 미판정으로 그대로 표시 + partial 배너.
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});

  var CONTRACT = "pm-web/authoritative-events/1";
  var EVENT_LABELS = {
    completed: "완료",
    blocked: "차단",
    approval_required: "승인 필요",
    due_overdue: "기한 초과"
  };
  var EVENT_KEYS = ["event_ref", "task_ref", "state", "registered_at", "link"];
  var EVENT_REF_RE = /^e_[0-9a-f]{20}$/;
  var TASK_REF_RE = /^t_[0-9a-f]{20}$/;
  var LINK_PREFIX = "https://ryankang-krw.github.io/pm-web/";
  var HISTORY_STATES = { complete: true, partial: true, trimmed_all: true };
  var DEFAULT_LIMIT = 50;
  var DEFAULT_MAX_PAGES = 10;
  var DEFAULT_SUBSCRIBER = "api:dashboard";
  var DEFAULT_FEED_LIMIT = 200;
  var FEED_ENDPOINT = "/api/authoritative-events/feed";

  function isPlainObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
  }

  function isBoundedString(value, max) {
    return (
      typeof value === "string" &&
      value.length > 0 &&
      value.length <= (max || 200) &&
      !/[\u0000-\u001f\u007f]/.test(value)
    );
  }

  function hasTimezone(iso) {
    return typeof iso === "string" && /(Z|[+-]\d{2}:\d{2})$/.test(iso.trim());
  }

  function isValidTimestamp(value) {
    if (!isBoundedString(value, 64) || !hasTimezone(value)) return false;
    var ms = Date.parse(value);
    return isFinite(ms);
  }

  function isValidLink(value) {
    return isBoundedString(value, 300) && value.indexOf(LINK_PREFIX) === 0;
  }

  /* 카드 1건 검증 — 5키만 뽑아 새 객체로 반환. 실패 사유는 '모르는 유형' | '누락' | '불일치'. */
  function validateCard(raw) {
    if (!isPlainObject(raw)) {
      return { ok: false, reason: "불일치" };
    }
    if (raw.state !== undefined && !Object.prototype.hasOwnProperty.call(EVENT_LABELS, raw.state)) {
      return { ok: false, reason: "모르는 유형" };
    }
    for (var i = 0; i < EVENT_KEYS.length; i += 1) {
      var key = EVENT_KEYS[i];
      if (!isBoundedString(raw[key], key === "link" ? 300 : 128)) {
        return { ok: false, reason: raw[key] === undefined || raw[key] === "" ? "누락" : "불일치" };
      }
    }
    if (!Object.prototype.hasOwnProperty.call(EVENT_LABELS, raw.state)) {
      return { ok: false, reason: "모르는 유형" };
    }
    if (!EVENT_REF_RE.test(raw.event_ref)) return { ok: false, reason: "불일치" };
    if (!TASK_REF_RE.test(raw.task_ref)) return { ok: false, reason: "불일치" };
    if (!isValidTimestamp(raw.registered_at)) return { ok: false, reason: "불일치" };
    if (!isValidLink(raw.link)) return { ok: false, reason: "불일치" };
    /* 공개 5키만 새 객체로 복사 — 내부 필드(event_id·seq·task_id·source_message_id·reason_code·
     * actor·deadline_at·idempotency_key 등)는 여기서 전부 버립니다. */
    return {
      ok: true,
      card: {
        event_ref: raw.event_ref,
        task_ref: raw.task_ref,
        state: raw.state,
        registered_at: raw.registered_at,
        link: raw.link
      }
    };
  }

  function sanitizeCard(raw) {
    var checked = validateCard(raw);
    return checked.ok ? checked.card : null;
  }

  /* 이력/표시 계약 정규화. 불완전하면 보수적으로 완료 단정 금지. */
  function normalizeDisplay(historyStatus, display) {
    var hs = isPlainObject(historyStatus) ? historyStatus : null;
    var historyState =
      hs && Object.prototype.hasOwnProperty.call(HISTORY_STATES, hs.state) ? hs.state : "unknown";
    var allowed =
      isPlainObject(display) && display.allow_completion_claim === true && historyState === "complete";
    var banner = null;
    if (isPlainObject(display) && isBoundedString(display.banner, 300)) {
      banner = display.banner;
    } else if (historyState === "trimmed_all") {
      banner = "이력 정리됨(30일 경과)";
    } else if (historyState === "partial") {
      var kept = hs && typeof hs.retained_events === "number" ? hs.retained_events : null;
      var trimmed = hs && typeof hs.trimmed_events === "number" ? hs.trimmed_events : null;
      banner =
        kept !== null && trimmed !== null
          ? "부분 이력 · 최근 " + kept + "건만 보관, 이전 " + trimmed + "건 정리됨"
          : "부분 이력 — 이력이 정리되어 현재 상태가 불완전할 수 있음";
    } else if (historyState === "unknown") {
      banner = "이력 상태 미보고 — 완료 단정 보류";
    }
    return {
      history: {
        state: historyState,
        retained_events: hs && typeof hs.retained_events === "number" ? hs.retained_events : null,
        trimmed_events: hs && typeof hs.trimmed_events === "number" ? hs.trimmed_events : null,
        floor_seq: hs && typeof hs.floor_seq === "number" ? hs.floor_seq : null,
        highwater_seq: hs && typeof hs.highwater_seq === "number" ? hs.highwater_seq : null,
        last_cutoff: hs && typeof hs.last_cutoff === "string" ? hs.last_cutoff : null,
        last_trim_at: hs && typeof hs.last_trim_at === "string" ? hs.last_trim_at : null
      },
      display: {
        allow_completion_claim: allowed,
        allow_progress_claim: isPlainObject(display) && display.allow_progress_claim === true,
        banner: banner,
        headline_mode: isPlainObject(display) && isBoundedString(display.headline_mode, 60)
          ? display.headline_mode
          : historyState === "complete"
            ? "normal"
            : "partial_history"
      }
    };
  }

  /* 응답 1페이지 파싱 — items 를 건별 검증해 유효 카드/건너뜀을 분리합니다. */
  function parsePage(body) {
    if (!isPlainObject(body) || body.ok !== true || !Array.isArray(body.items)) {
      return { ok: false, error: "malformed" };
    }
    if (body.role === "telegram_summary") {
      /* telegram_summary 토큰은 읽기 API 권한이 없습니다. 어떤 데이터도 받지 않습니다. */
      return { ok: false, error: "permission_denied" };
    }
    var cards = [];
    var skipped = [];
    for (var i = 0; i < body.items.length; i += 1) {
      var checked = validateCard(body.items[i]);
      if (checked.ok) cards.push(checked.card);
      else skipped.push({ index: i, reason: checked.reason });
    }
    var view = normalizeDisplay(body.history_status, body.display);
    return {
      ok: true,
      cards: cards,
      skipped: skipped,
      history: view.history,
      display: view.display,
      has_more: body.has_more === true,
      next_cursor: typeof body.next_cursor === "string" ? body.next_cursor : null,
      cursor_seq: typeof body.cursor_seq === "number" ? body.cursor_seq : null,
      floor_seq: typeof body.floor_seq === "number" ? body.floor_seq : null,
      highwater_seq: typeof body.highwater_seq === "number" ? body.highwater_seq : null
    };
  }

  /* /feed(최소 5키 투영 + orphan 제거) 응답 파싱 — fail-closed: 모양 오류는 거부합니다. */
  function parseFeed(body) {
    if (!isPlainObject(body) || body.ok !== true || !Array.isArray(body.cards)) {
      return { ok: false, error: "malformed" };
    }
    if (body.role === "telegram_summary") {
      return { ok: false, error: "permission_denied" };
    }
    var cards = [];
    var skipped = [];
    for (var i = 0; i < body.cards.length; i += 1) {
      var checked = validateCard(body.cards[i]);
      if (checked.ok) cards.push(checked.card);
      else skipped.push({ index: i, reason: checked.reason });
    }
    var view = normalizeDisplay(body.history_status, body.display);
    return {
      ok: true,
      cards: cards,
      skipped: skipped,
      history: view.history,
      display: view.display,
      orphan_cards_hidden:
        typeof body.orphan_cards_hidden === "number" ? body.orphan_cards_hidden : null
    };
  }

  /* 같은 event_ref 중복 제거·순서 유지 병합. 내용이 다르면 reduceCards 가 불일치로 셉니다. */
  function mergeCards(prev, next) {
    var out = (Array.isArray(prev) ? prev : []).slice();
    var byRef = Object.create(null);
    out.forEach(function (card) {
      if (card && typeof card.event_ref === "string" && !byRef[card.event_ref]) {
        byRef[card.event_ref] = card;
      }
    });
    (Array.isArray(next) ? next : []).forEach(function (card) {
      if (!card || typeof card.event_ref !== "string") return;
      var prevCard = byRef[card.event_ref];
      if (prevCard) {
        if (prevCard.state !== card.state || prevCard.task_ref !== card.task_ref) out.push(card);
        return;
      }
      out.push(card);
      byRef[card.event_ref] = card;
    });
    return out;
  }

  function stateLabel(state, allowCompletion) {
    var label = Object.prototype.hasOwnProperty.call(EVENT_LABELS, state) ? EVENT_LABELS[state] : null;
    if (!label) return "미보고";
    if (state === "completed" && allowCompletion !== true) return "완료(단정 보류)";
    return label;
  }

  /* 이벤트 목록을 서버 순서(seq 순) 기준으로 정리 — 같은 event_ref 는 첫 항목만 유지(안정 key),
   * 같은 event_ref 인데 내용이 다르면 불일치로 건너뜁니다. */
  function reduceCards(cards, allowCompletion) {
    var seen = Object.create(null);
    var clean = [];
    var conflicts = 0;
    (Array.isArray(cards) ? cards : []).forEach(function (card) {
      if (!card || typeof card.event_ref !== "string") return;
      if (seen[card.event_ref]) {
        var prev = seen[card.event_ref];
        if (prev.state !== card.state || prev.task_ref !== card.task_ref) conflicts += 1;
        return;
      }
      seen[card.event_ref] = card;
      clean.push(card);
    });
    var counts = { completed: 0, blocked: 0, approval_required: 0, due_overdue: 0 };
    var latestByTask = Object.create(null);
    clean.forEach(function (card) {
      if (Object.prototype.hasOwnProperty.call(counts, card.state)) counts[card.state] += 1;
      latestByTask[card.task_ref] = card;
    });
    var current = Object.keys(latestByTask)
      .sort()
      .map(function (taskRef) {
        return latestByTask[taskRef];
      });
    return {
      cards: clean,
      current: current,
      history: clean,
      counts: counts,
      conflicts: conflicts,
      allowCompletion: allowCompletion === true
    };
  }

  function pad2(value) {
    return value < 10 ? "0" + value : String(value);
  }

  /* 표시용 KST 시각 — 타임존과 무관하게 UTC+9 로 계산합니다. */
  function formatKst(iso) {
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return "시각 미상";
    var kst = new Date(ms + 9 * 60 * 60 * 1000);
    return (
      kst.getUTCFullYear() +
      "-" +
      pad2(kst.getUTCMonth() + 1) +
      "-" +
      pad2(kst.getUTCDate()) +
      " " +
      pad2(kst.getUTCHours()) +
      ":" +
      pad2(kst.getUTCMinutes()) +
      " KST"
    );
  }

  function skippedLabel(skipped) {
    var byReason = { "모르는 유형": 0, "누락": 0, "불일치": 0 };
    skipped.forEach(function (entry) {
      var reason = entry && byReason[entry.reason] !== undefined ? entry.reason : "불일치";
      byReason[reason] += 1;
    });
    return (
      "미보고 — 건너뜀 " +
      skipped.length +
      "건 (모르는 유형 " +
      byReason["모르는 유형"] +
      " · 누락 " +
      byReason["누락"] +
      " · 불일치 " +
      byReason["불일치"] +
      ")"
    );
  }

  /* ---------------------------------------------------------- 화면 부착 패널 */

  var ctx = null;
  var options = {};
  var els = {};
  var mounted = false;
  var requestSeq = 0;
  var state = createEmptyState();
  var inflight = null;

  function createEmptyState() {
    return {
      loaded: false,
      loading: false,
      off: false,
      offReason: null,
      gap: null,
      truncated: false,
      unreported: false,
      cards: [],
      skipped: [],
      current: [],
      history: [],
      counts: { completed: 0, blocked: 0, approval_required: 0, due_overdue: 0 },
      historyStatus: { state: "unknown" },
      display: { allow_completion_claim: false, allow_progress_claim: false, banner: null, headline_mode: "partial_history" },
      pages: 0,
      allCards: [],
      orphans: [],
      orphanHidden: 0,
      feedChecked: false,
      feedPartial: false,
      feedPartialReason: null,
      feedWindowSize: null,
      retainedCount: null,
      fullHistory: false,
      restored: false,
      restoreMode: null,
      lastError: null
    };
  }

  function optionValue(name) {
    var value = options[name];
    return typeof value === "function" ? value() : value;
  }

  function getToken() {
    if (typeof options.token === "function") return options.token();
    if (typeof options.token === "string") return options.token;
    if (ctx && typeof ctx.sessionToken === "function") return ctx.sessionToken();
    return "";
  }

  function getBaseUrl() {
    if (typeof options.baseUrl === "function") return options.baseUrl() || "";
    if (typeof options.baseUrl === "string") return options.baseUrl;
    if (ctx && typeof ctx.relayUrl === "function") return ctx.relayUrl() || "";
    return "";
  }

  /* 실제 HTTP GET — fetch 응답을 {status, body} 로 정규화합니다. */
  function httpGetJson(endpoint, query) {
    var token = getToken();
    if (!isBoundedString(token, 4096)) {
      return Promise.resolve({ status: 401, body: null, networkError: false });
    }
    var fetchFn =
      typeof options.fetchImpl === "function"
        ? options.fetchImpl
        : typeof fetch === "function"
          ? fetch
          : null;
    if (!fetchFn) return Promise.resolve({ status: 0, body: null, networkError: true });
    var base = String(getBaseUrl() || "").replace(/\/+$/, "");
    var url = base + endpoint + query;
    var headers = { Accept: "application/json", Authorization: "Bearer " + token };
    return Promise.resolve()
      .then(function () {
        return fetchFn(url, {
          method: "GET",
          headers: headers,
          cache: "no-store",
          credentials: "omit"
        });
      })
      .then(function (response) {
        var status = response && typeof response.status === "number" ? response.status : 0;
        return Promise.resolve()
          .then(function () {
            return response.text();
          })
          .then(function (text) {
            var body = null;
            if (typeof text === "string" && text) {
              try {
                body = JSON.parse(text);
              } catch (err) {
                body = null;
              }
            }
            return { status: status, body: body, networkError: false };
          });
      })
      .catch(function () {
        return { status: 0, body: null, networkError: true };
      });
  }

  /* /events 1페이지 요청 — 쿼리는 subscriber_id·limit·cursor_token 만 사용합니다. */
  function requestPage(query) {
    if (typeof options.fetchPage === "function") {
      return Promise.resolve(options.fetchPage(query));
    }
    return httpGetJson(options.endpoint || "/api/authoritative-events/events", query);
  }

  /* /feed 최소 5키 투영(or orphan 제거) 요청 — 쿼리는 limit 만 사용합니다. */
  function requestFeed(query) {
    if (typeof options.fetchFeed === "function") {
      return Promise.resolve(options.fetchFeed(query));
    }
    return httpGetJson(options.feedEndpoint || FEED_ENDPOINT, query);
  }

  /* 상태를 바꾸지 않고 오류만 기록합니다(403 등). DOM 도 건드리지 않습니다. */
  function recordError(error) {
    state.lastError = error;
  }

  /* 초기 상태 복원용 임시 subscriber_id — 서버 계약상 /events 는 subscriber_id·limit·cursor_token 만
   * 허용하고, 미등록 subscriber 는 cursor_seq 0 으로 auto-register(fetch)됩니다.
   * 그래서 클라이언트 상태가 비어 있고 기존 subscriber cursor 가 이미 highwater 일 때,
   * 새 subscriber_id(api: 네임스페이스, 64자 이내)로 1페이지부터 다시 읽으면 보관 이력 전체를
   * 복원할 수 있습니다(서버 cursor 되돌리기·비허용 파라미터 없음). */
  function makeRestoreSubscriberId() {
    var rand = "";
    try {
      if (window.crypto && typeof window.crypto.getRandomValues === "function") {
        var arr = new Uint32Array(2);
        window.crypto.getRandomValues(arr);
        rand = arr[0].toString(36) + arr[1].toString(36);
      }
    } catch (err) {
      rand = "";
    }
    if (!rand) {
      rand = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
    }
    rand = rand.replace(/[^a-z0-9]/g, "").slice(0, 12);
    var stamp = Date.now().toString(36).replace(/[^a-z0-9]/g, "");
    var id = "api:dashboard:r" + stamp + rand;
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(id)) id = id.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 64);
    return id;
  }

  /* cursor 페이지네이션으로 전 페이지를 읽어 한 번에 반영합니다.
   * - 클라이언트 초기 상태(리로드·새 탭·로그아웃 후 재로그인)에서 서버 subscriber cursor 가 이미
   *   highwater 라 델타가 비면, 새 subscriber_id 로 /events 를 1페이지부터 재조회(restore)해
   *   보관 이력 전체를 복원합니다. floor_seq > 1(부분/정리 이력)이면 새 subscriber 는 서버가
   *   409 cursor_gap(OFF)로 거부하므로 재조회를 시도하지 않고 /feed 최근 window 로 안전 대체합니다.
   * - orphan 판정은 /feed 가 덮는 최근 window(최대 200건) 안에서만 정확히 하고, 200건을 넘는
   *   이전 이벤트는 서버가 orphan 여부를 줄 수 없으므로 숨기지 않고 '미판정' 부분 배너로 표시합니다.
   * - /events 와 /feed 의 orphan 건수가 어긋나면(스냅샷 불일치) 숨김 없이 fail-closed 표시합니다. */
  function load(options) {
    var opts = options || {};
    if (state.off && opts.force !== true) {
      return Promise.resolve({ status: "off", off: true, offReason: state.offReason });
    }
    if (inflight) return inflight;
    var maxPages = Number(optionValue("maxPages") || DEFAULT_MAX_PAGES);
    if (!isFinite(maxPages) || maxPages < 1) maxPages = DEFAULT_MAX_PAGES;
    maxPages = Math.floor(maxPages);
    var limit = Number(optionValue("limit") || DEFAULT_LIMIT);
    if (!isFinite(limit) || limit < 1) limit = DEFAULT_LIMIT;
    var subscriberId = String(optionValue("subscriberId") || DEFAULT_SUBSCRIBER);
    var feedLimit = Number(optionValue("feedLimit") || DEFAULT_FEED_LIMIT);
    if (!isFinite(feedLimit) || feedLimit < 1) feedLimit = DEFAULT_FEED_LIMIT;
    feedLimit = Math.floor(feedLimit);

    state.loading = true;
    /* 로딩 중 표시로 기존 DOM 을 바꾸지 않습니다 — 403/오류 시 '상태 변경 없음'을 지키기 위함. */
    var seq = (requestSeq += 1);
    var freshClient = !state.loaded && (!state.allCards || state.allCards.length === 0);

    var cursor = null;
    var seenCursors = Object.create(null);
    var cards = [];
    var skipped = [];
    var pageCount = 0;
    var history = null;
    var display = null;
    var truncated = false;
    var feed = null;
    var restore = null; /* null | { mode: "events" | "feed", subscriberId } */

    function finish(result) {
      if (seq === requestSeq) state.loading = false;
      inflight = null;
      return result;
    }

    function pageQuery(sub, cur) {
      var query =
        "?subscriber_id=" +
        encodeURIComponent(sub) +
        "&limit=" +
        encodeURIComponent(String(limit));
      if (cur) query += "&cursor_token=" + encodeURIComponent(cur);
      return query;
    }

    /* 공통 실패 처리 — 기존 fail-closed 계약 그대로: 403/401 무변경 · 409 gap OFF · 그 외 오류만 기록. */
    function failed(result, fromFeed) {
      if (result.status === 403 || result.status === 401) {
        recordError({
          status: result.status,
          code: (result.body && result.body.error) || "permission_denied",
          endpoint: fromFeed ? "feed" : undefined
        });
        return finish({ status: "forbidden", httpStatus: result.status });
      }
      if (result.status === 409) {
        var code = result.body && result.body.error;
        if (code === "cursor_gap" || code === "subscriber_off") {
          state.off = true;
          state.offReason = code;
          state.gap = {
            missed_undelivered_events:
              result.body && typeof result.body.missed_undelivered_events === "number"
                ? result.body.missed_undelivered_events
                : null,
            undelivered_before_floor: !!(result.body && result.body.undelivered_before_floor === true),
            synthetic_backfill: !!(result.body && result.body.synthetic_backfill === true),
            floor_seq: result.body && typeof result.body.floor_seq === "number" ? result.body.floor_seq : null,
            cursor_seq: result.body && typeof result.body.cursor_seq === "number" ? result.body.cursor_seq : null,
            error: code
          };
          state.lastError = { status: 409, code: code };
          state.loading = false;
          render();
          return finish({ status: "off", off: true, offReason: code });
        }
        recordError({
          status: 409,
          code: code || "conflict",
          endpoint: fromFeed ? "feed" : undefined
        });
        return finish({ status: "error", httpStatus: 409 });
      }
      if (result.networkError || result.status !== 200) {
        recordError({
          status: result.status || 0,
          code: fromFeed ? "feed_network_or_http" : "network_or_http",
          endpoint: fromFeed ? "feed" : undefined
        });
        return finish({
          status: "error",
          httpStatus: result.status || 0,
          endpoint: fromFeed ? "feed" : undefined
        });
      }
      return null;
    }

    function pageOf(result) {
      var page = parsePage(result.body);
      if (page.ok) return { page: page };
      if (page.error === "permission_denied") {
        recordError({ status: 403, code: "permission_denied" });
        return { done: finish({ status: "forbidden", httpStatus: 403 }) };
      }
      recordError({ status: 200, code: "malformed" });
      return { done: finish({ status: "error", httpStatus: 200, code: "malformed" }) };
    }

    function stepPrimary() {
      pageCount += 1;
      return requestPage(pageQuery(subscriberId, cursor)).then(function (result) {
        if (seq !== requestSeq) return finish({ status: "stale" });
        var fail = failed(result, false);
        if (fail) return fail;
        var parsed = pageOf(result);
        if (!parsed.page) return parsed.done;
        var page = parsed.page;
        if (pageCount === 1 && freshClient) {
          var floorSeq =
            typeof page.floor_seq === "number"
              ? page.floor_seq
              : page.history && typeof page.history.floor_seq === "number"
                ? page.history.floor_seq
                : null;
          /* 기존 subscriber cursor 가 보관 floor 보다 뒤(highwater 등)라 델타가 전체 이력을 못 덮음 → 복원. */
          if (page.cursor_seq !== null && floorSeq !== null && page.cursor_seq + 1 > floorSeq) {
            return beginRestore(floorSeq, page);
          }
        }
        cards = cards.concat(page.cards);
        skipped = skipped.concat(page.skipped);
        history = page.history;
        display = page.display;
        if (page.has_more === true) {
          var next = page.next_cursor;
          if (!next || next === cursor || seenCursors[next]) {
            /* 같은 커서 반복/누락 → 무한 루프 없이 정지 */
            truncated = true;
          } else if (pageCount >= maxPages) {
            truncated = true;
          } else {
            seenCursors[cursor || ""] = true;
            cursor = next;
            return stepPrimary();
          }
        }
        return fetchFeedAndCommit();
      });
    }

    function beginRestore(floorSeq, firstPage) {
      if (floorSeq <= 1) {
        /* 보관 이력 전체(trim 없음): 새 subscriber_id 로 /events 1페이지부터 전체 재조회. */
        restore = { mode: "events", subscriberId: makeRestoreSubscriberId() };
        cards = [];
        skipped = [];
        pageCount = 0;
        cursor = null;
        seenCursors = Object.create(null);
        return stepRestore();
      }
      /* 부분/정리 이력: 새 subscriber 는 서버가 409 cursor_gap 으로 거부(OFF)하므로 시도하지 않는다.
       * /feed 최근 window(orphan 제거됨)를 기준선으로 쓰고 이번 델타만 합쳐 판정한다. */
      restore = { mode: "feed", subscriberId: null };
      cards = firstPage.cards.slice();
      skipped = firstPage.skipped.slice();
      history = firstPage.history;
      display = firstPage.display;
      return fetchFeedAndCommit();
    }

    function stepRestore() {
      pageCount += 1;
      return requestPage(pageQuery(restore.subscriberId, cursor)).then(function (result) {
        if (seq !== requestSeq) return finish({ status: "stale" });
        var fail = failed(result, false);
        if (fail) return fail;
        var parsed = pageOf(result);
        if (!parsed.page) return parsed.done;
        var page = parsed.page;
        cards = cards.concat(page.cards);
        skipped = skipped.concat(page.skipped);
        history = page.history;
        display = page.display;
        if (page.has_more === true) {
          var next = page.next_cursor;
          if (!next || next === cursor || seenCursors[next]) {
            truncated = true;
          } else if (pageCount >= maxPages) {
            truncated = true;
          } else {
            seenCursors[cursor || ""] = true;
            cursor = next;
            return stepRestore();
          }
        }
        return fetchFeedAndCommit();
      });
    }

    /* /events 페이지를 모두 읽은 뒤 /feed 를 fail-closed 로 조회해 orphan 을 판정합니다.
     * /feed 403/오류/malformed → 상태·DOM 변경 없음(이전 화면 유지). */
    function fetchFeedAndCommit() {
      var feedQuery = "?limit=" + encodeURIComponent(String(feedLimit));
      return requestFeed(feedQuery).then(function (result) {
        if (seq !== requestSeq) return finish({ status: "stale" });
        var fail = failed(result, true);
        if (fail) return fail;
        var parsed = parseFeed(result.body);
        if (!parsed.ok) {
          if (parsed.error === "permission_denied") {
            recordError({ status: 403, code: "permission_denied", endpoint: "feed" });
            return finish({ status: "forbidden", httpStatus: 403 });
          }
          recordError({ status: 200, code: "feed_malformed", endpoint: "feed" });
          return finish({ status: "error", httpStatus: 200, code: "feed_malformed" });
        }
        feed = parsed;
        return commit();
      });
    }

    function commit() {
      var historyStatus = history || (feed && feed.history) || { state: "unknown" };
      var viewDisplay = display || (feed && feed.display);
      var prevHs = state.historyStatus || { state: "unknown" };
      var prevTrim = typeof prevHs.trimmed_events === "number" ? prevHs.trimmed_events : 0;
      var newTrim = typeof historyStatus.trimmed_events === "number" ? historyStatus.trimmed_events : 0;
      var trimChanged = newTrim > prevTrim;

      /* 새로고침 시 서버 cursor 는 이미 highwater 에 있어 델타만 내려옵니다.
       * 이전에 읽은 페이지(state.allCards)와 event_ref 기준으로 중복 제거·순서 유지 병합합니다.
       * trim 이 새로 발생했거나 trimmed_all 이면 이전 누적은 보관 이력에서 빠진 것이므로
       * 서버 보관 투영(feed.cards)과 이번 델타만으로 다시 세웁니다. */
      var base;
      if (historyStatus.state === "trimmed_all") {
        base = [];
      } else if (trimChanged) {
        base = feed ? feed.cards.slice() : [];
      } else {
        base = (state.allCards || []).slice();
      }
      var merged = mergeCards(base, cards);

      /* 이번 로드의 /events 목록이 보관 이력(floor..highwater) 전체를 순서대로 덮는지. */
      var wholeList;
      if (historyStatus.state === "trimmed_all") wholeList = false;
      else if (restore && restore.mode === "feed") wholeList = false;
      else if (restore && restore.mode === "events") wholeList = !truncated;
      else if (freshClient) wholeList = !truncated;
      else wholeList = state.fullHistory === true && !truncated && !trimChanged;

      /* 전체 목록이 아니면(부분 이력 재조회·trim·페이지 상한) /feed 가 보여주는 최근 window 도 합칩니다. */
      if (!wholeList && feed) merged = mergeCards(merged, feed.cards);

      /* orphan 판정: /feed 는 살아있는 item 에 anchor 된 최신 window(최대 feedLimit=200) 카드만
       * 5키로 투영합니다. 전체 목록을 덮을 때는 '최근 window 밖'과 'window 안 orphan'을 구분하고,
       * /events 와 /feed 의 orphan 건수가 정확히 맞을 때만 숨깁니다(불일치 시 숨김 보류·안전 표시). */
      var feedRefs = Object.create(null);
      if (feed) {
        feed.cards.forEach(function (card) {
          feedRefs[card.event_ref] = true;
        });
      }
      function inFeed(card) {
        return Object.prototype.hasOwnProperty.call(feedRefs, card.event_ref);
      }
      var retained = typeof historyStatus.retained_events === "number" ? historyStatus.retained_events : null;
      var windowSize = retained === null ? null : Math.min(feedLimit, retained);
      var reported = feed && typeof feed.orphan_cards_hidden === "number" ? feed.orphan_cards_hidden : null;

      var visible = [];
      var orphans = [];
      var feedPartial = false;
      var feedPartialReason = null;

      if (wholeList) {
        var older = [];
        var windowCards = merged;
        if (windowSize !== null && merged.length > windowSize) {
          older = merged.slice(0, merged.length - windowSize);
          windowCards = merged.slice(merged.length - windowSize);
          /* 200건 초과: 최근 window 밖 이벤트는 서버가 orphan 여부를 줄 수 없음 → 숨기지 않고 미판정 표시. */
          feedPartial = true;
          feedPartialReason = "retained_gt_feed_limit";
        }
        var windowOrphans = windowCards.filter(function (card) {
          return !inFeed(card);
        });
        if (reported !== null && windowOrphans.length !== reported) {
          /* /events 와 /feed 스냅샷 불일치 — 숨김 없이 그대로 두고 안전 표시. */
          feedPartial = true;
          feedPartialReason = "orphan_count_mismatch";
          visible = merged.slice();
        } else {
          visible = older.slice();
          windowCards.forEach(function (card) {
            if (inFeed(card)) visible.push(card);
            else orphans.push(card);
          });
        }
      } else {
        var candidates = merged.filter(function (card) {
          return !inFeed(card);
        });
        if (reported !== null && candidates.length === reported) {
          orphans = candidates;
          visible = merged.filter(inFeed);
        } else {
          feedPartial = true;
          feedPartialReason = "orphan_unverified";
          visible = merged.slice();
        }
        if (retained !== null && retained > feedLimit) {
          feedPartial = true;
          if (!feedPartialReason) feedPartialReason = "retained_gt_feed_limit";
        }
      }

      var allow = !!(viewDisplay && viewDisplay.allow_completion_claim === true);
      var reduced = reduceCards(visible, allow);
      if (reduced.conflicts > 0) {
        for (var c = 0; c < reduced.conflicts; c += 1) {
          skipped.push({ index: -1, reason: "불일치" });
        }
      }
      state.cards = reduced.cards;
      state.current = reduced.current;
      state.history = reduced.history;
      state.counts = reduced.counts;
      state.skipped = skipped;
      state.allCards = merged;
      state.orphans = orphans;
      state.orphanHidden = reported !== null ? reported : 0;
      state.feedChecked = !!feed;
      state.feedPartial = !!feed && feedPartial;
      state.feedPartialReason = feed ? feedPartialReason : null;
      state.feedWindowSize = windowSize;
      state.retainedCount = retained;
      state.fullHistory = !!wholeList;
      state.restored = !!restore;
      state.restoreMode = restore ? restore.mode : null;
      state.historyStatus = historyStatus;
      state.display = viewDisplay || {
        allow_completion_claim: false,
        allow_progress_claim: false,
        banner: "이력 상태 미보고 — 완료 단정 보류",
        headline_mode: "partial_history"
      };
      state.truncated = truncated;
      state.unreported = skipped.length > 0 || orphans.length > 0;
      state.loaded = true;
      state.pages = pageCount;
      state.loading = false;
      state.lastError = null;
      render();
      return finish({
        status: "ok",
        pages: pageCount,
        count: state.cards.length,
        skipped: state.skipped.length,
        orphans: state.orphans.length,
        restored: !!restore,
        restoreMode: restore ? restore.mode : null,
        feedPartial: !!feed && feedPartial
      });
    }

    inflight = Promise.resolve()
      .then(stepPrimary)
      .catch(function () {
        recordError({ status: 0, code: "network_error" });
        return finish({ status: "error", httpStatus: 0 });
      });
    return inflight;
  }
  /* --------------------------------------------------------------- 렌더 */

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function clearChildren(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function renderStatus() {
    if (!mounted || !els.status) return;
    if (state.off) {
      els.status.textContent = "구독 OFF — 재조회 안 함";
      return;
    }
    if (state.loading) {
      els.status.textContent = "불러오는 중…";
      return;
    }
    if (state.loaded) {
      els.status.textContent =
        "이벤트 " +
        state.cards.length +
        "건 · 이력 " +
        (state.historyStatus && state.historyStatus.state ? state.historyStatus.state : "unknown") +
        (state.truncated ? " · 페이지 상한에서 중지" : "");
      return;
    }
    els.status.textContent = state.lastError ? "조회 오류 — 이전 상태 유지" : "아직 불러오지 않음";
  }

  /* keyed 렌더 — data-event-ref 가 같은 노드는 재사용(같은 DOM 노드 유지)하고
   * 서버 순서(seq 순)대로 재배치합니다. */
  function renderKeyedList(container, cards, mode) {
    if (!container) return;
    var existing = Object.create(null);
    Array.prototype.forEach.call(container.children, function (node) {
      var ref = node.getAttribute && node.getAttribute("data-event-ref");
      if (ref) existing[ref] = node;
    });
    var desired = Object.create(null);
    cards.forEach(function (card) {
      var node = existing[card.event_ref];
      if (!node) {
        node = make("li", "auth-events-item");
        node.setAttribute("data-event-ref", card.event_ref);
        node.setAttribute("data-task-ref", card.task_ref);
        node.setAttribute("data-event-state", card.state);
        node.setAttribute("data-event-mode", mode);
        node.appendChild(make("span", "auth-events-badge"));
        node.appendChild(make("span", "auth-events-task"));
        node.appendChild(make("span", "auth-events-time"));
        node.appendChild(make("span", "auth-events-link"));
      }
      node.setAttribute("data-event-state", card.state);
      node.setAttribute("data-event-mode", mode);
      var badge = node.children[0];
      var task = node.children[1];
      var time = node.children[2];
      var link = node.children[3];
      var label = stateLabel(card.state, state.display.allow_completion_claim === true);
      if (badge.textContent !== label) badge.textContent = label;
      var taskText = task.textContent;
      var wantTask = "task " + card.task_ref;
      if (taskText !== wantTask) task.textContent = wantTask;
      var timeText = formatKst(card.registered_at);
      if (time.textContent !== timeText) time.textContent = timeText;
      if (link.tagName !== "A") {
        link = make("a", "auth-events-link", "이벤트 링크");
        link.setAttribute("target", "_blank");
        link.setAttribute("rel", "noopener noreferrer");
        node.replaceChild(link, node.children[3]);
      }
      if (link.getAttribute("href") !== card.link) link.setAttribute("href", card.link);
      desired[card.event_ref] = true;
      container.appendChild(node);
    });
    Array.prototype.slice.call(container.children).forEach(function (node) {
      var ref = node.getAttribute && node.getAttribute("data-event-ref");
      if (ref && !desired[ref]) container.removeChild(node);
    });
  }

  function summaryText() {
    var allow = state.display && state.display.allow_completion_claim === true;
    var c = state.counts || {};
    var unreported = state.skipped.length;
    var orphanNote = state.orphans && state.orphans.length ? " · 미보고(orphan) " + state.orphans.length : "";
    if (state.off) {
      return "구독 OFF — cursor gap/정지 상태 · 자동 backfill 없음";
    }
    if (!state.loaded) return "아직 불러오지 않음 — 계획/작업 단계 미보고";
    if (!allow) {
      return (
        "완료 단정 보류 — 이력 부분이라 완료 여부를 단정하지 않습니다 · 기록된 이벤트: " +
        "완료 이벤트 " +
        (c.completed || 0) +
        "건(단정 보류) · 차단 " +
        (c.blocked || 0) +
        " · 승인 필요 " +
        (c.approval_required || 0) +
        " · 기한 초과 " +
        (c.due_overdue || 0) +
        " · 미보고(건너뜀) " +
        unreported +
        orphanNote
      );
    }
    return (
      "완료 " +
      (c.completed || 0) +
      " · 차단 " +
      (c.blocked || 0) +
      " · 승인 필요 " +
      (c.approval_required || 0) +
      " · 기한 초과 " +
      (c.due_overdue || 0) +
      " · 미보고(건너뜀) " +
      unreported +
      orphanNote
    );
  }

  function feedPartialText() {
    var retained = typeof state.retainedCount === "number" ? state.retainedCount : null;
    var win = typeof state.feedWindowSize === "number" ? state.feedWindowSize : null;
    if (state.feedPartialReason === "orphan_count_mismatch") {
      return (
        "orphan 판정 보류 — /feed 와 이벤트 목록 불일치(서버 보고 " +
        state.orphanHidden +
        "건) · 숨김 없이 그대로 표시"
      );
    }
    if (state.feedPartialReason === "orphan_unverified") {
      return "orphan 판정 보류 — /feed 목록과 정합성 미확인 · 숨김 없이 그대로 표시";
    }
    if (state.feedPartialReason === "retained_gt_feed_limit") {
      return (
        "orphan 판정 부분 범위 — 보관 " +
        (retained === null ? "?" : retained) +
        "건 중 최근 " +
        (win === null ? "?" : win) +
        "건만 /feed 확인 가능(서버 한도) · 이전 " +
        (retained !== null && win !== null ? Math.max(0, retained - win) : "?") +
        "건은 orphan 여부 미판정으로 그대로 표시"
      );
    }
    return "orphan 판정 부분 범위 — 일부 이벤트는 제거 여부 미판정";
  }

  function render() {
    if (!mounted) return;
    renderStatus();

    var banner = state.display && state.display.banner ? state.display.banner : null;
    if (els.banner) {
      if (banner) {
        els.banner.textContent = banner;
        els.banner.hidden = false;
        els.banner.setAttribute("data-history-state", state.historyStatus.state || "unknown");
      } else {
        els.banner.textContent = "";
        els.banner.hidden = true;
        els.banner.setAttribute("data-history-state", state.historyStatus.state || "unknown");
      }
    }

    if (els.feednote) {
      if (state.loaded && state.feedPartial) {
        els.feednote.textContent = feedPartialText();
        els.feednote.hidden = false;
        els.feednote.setAttribute("data-feed-partial", "true");
        els.feednote.setAttribute("data-feed-partial-reason", state.feedPartialReason || "partial");
      } else {
        els.feednote.textContent = "";
        els.feednote.hidden = true;
        els.feednote.removeAttribute("data-feed-partial");
        els.feednote.removeAttribute("data-feed-partial-reason");
      }
    }

    if (els.off) {
      if (state.off) {
        var missed =
          state.gap && typeof state.gap.missed_undelivered_events === "number"
            ? " · 누락 미배송 " + state.gap.missed_undelivered_events + "건"
            : "";
        els.off.textContent =
          "구독 OFF — " +
          (state.offReason === "cursor_gap" ? "cursor gap" : state.offReason || "정지") +
          missed +
          " · 자동 backfill·재조회 없음 (초기화 후에만 다시 읽음)";
        els.off.hidden = false;
        els.off.setAttribute("data-off-reason", state.offReason || "off");
      } else {
        els.off.textContent = "";
        els.off.hidden = true;
        els.off.removeAttribute("data-off-reason");
      }
    }

    if (els.summary) {
      els.summary.textContent = summaryText();
      els.summary.setAttribute(
        "data-allow-completion-claim",
        state.display && state.display.allow_completion_claim === true ? "true" : "false"
      );
    }

    if (els.current) {
      renderKeyedList(els.current, state.current, "current");
      var emptyCurrent = els.current.querySelector
        ? els.current.querySelector('[data-auth-events-empty="true"]')
        : null;
      if (!state.current.length) {
        if (!emptyCurrent) {
          emptyCurrent = make("li", "auth-events-unreported", "계획/작업 단계 미보고 — 보고된 권위 이벤트 없음");
          emptyCurrent.setAttribute("data-auth-events-empty", "true");
          els.current.appendChild(emptyCurrent);
        }
      } else if (emptyCurrent) {
        els.current.removeChild(emptyCurrent);
      }
    }

    if (els.history) {
      renderKeyedList(els.history, state.history, "history");
    }

    if (els.skipped) {
      clearChildren(els.skipped);
      var orphanCount = state.orphans ? state.orphans.length : 0;
      if (state.skipped.length || orphanCount) {
        els.skipped.hidden = false;
        if (state.skipped.length) {
          var head = make("li", "auth-events-skipped-head", skippedLabel(state.skipped));
          head.setAttribute("data-unreported", "true");
          els.skipped.appendChild(head);
        }
        if (orphanCount) {
          var orphanHead = make(
            "li",
            "auth-events-skipped-head",
            "미보고(orphan) — feed에서 제거/trim됨 " + orphanCount + "건"
          );
          orphanHead.setAttribute("data-unreported", "true");
          orphanHead.setAttribute("data-orphan", "true");
          els.skipped.appendChild(orphanHead);
        }
        state.skipped.forEach(function (entry, idx) {
          var li = make(
            "li",
            "auth-events-skipped-item",
            "이벤트 #" +
              (entry.index >= 0 ? entry.index + 1 : idx + 1) +
              " 미보고 — " +
              (entry.reason || "불일치")
          );
          li.setAttribute("data-unreported", "true");
          els.skipped.appendChild(li);
        });
      } else {
        els.skipped.hidden = true;
      }
    }

    if (els.refresh) {
      els.refresh.disabled = !!state.loading || !!state.off;
      els.refresh.textContent = state.off ? "OFF" : "이벤트 새로고침";
    }
  }

  /* --------------------------------------------------------------- 공개 */

  var authEvents = {};

  authEvents.CONTRACT = CONTRACT;
  authEvents.EVENT_LABELS = EVENT_LABELS;
  authEvents.EVENT_KEYS = EVENT_KEYS;
  authEvents.DEFAULT_LIMIT = DEFAULT_LIMIT;
  authEvents.DEFAULT_MAX_PAGES = DEFAULT_MAX_PAGES;

  authEvents.init = function (context) {
    ctx = context || {};
    els = {
      root: document.getElementById("auth-events-panel"),
      status: document.getElementById("auth-events-status"),
      refresh: document.getElementById("auth-events-refresh"),
      banner: document.getElementById("auth-events-banner"),
      feednote: document.getElementById("auth-events-feednote"),
      off: document.getElementById("auth-events-off"),
      summary: document.getElementById("auth-events-summary"),
      current: document.getElementById("auth-events-current"),
      history: document.getElementById("auth-events-history"),
      skipped: document.getElementById("auth-events-skipped"),
      boardRefresh: document.getElementById("board-refresh")
    };
    if (els.refresh) {
      els.refresh.addEventListener("click", function () {
        load({ manual: true });
      });
    }
    if (els.boardRefresh && !els.boardRefresh.__authEventsHooked) {
      els.boardRefresh.__authEventsHooked = true;
      els.boardRefresh.addEventListener("click", function () {
        if (ctx && typeof ctx.isSignedIn === "function" && !ctx.isSignedIn()) return;
        load({ manual: true });
      });
    }
    mounted = true;
    render();
  };

  /* 테스트·직접 사용용 옵션: { baseUrl, token, fetchImpl, fetchPage, endpoint, subscriberId, limit, maxPages } */
  authEvents.configure = function (next) {
    options = Object.assign({}, options, next || {});
    if (!mounted) authEvents.init(ctx || {});
    render();
    return options;
  };

  authEvents.onShow = function () {
    if (!mounted) return Promise.resolve({ status: "idle" });
    if (ctx && typeof ctx.isSignedIn === "function" && !ctx.isSignedIn()) {
      return Promise.resolve({ status: "signed_out" });
    }
    if (state.off) return Promise.resolve({ status: "off", off: true, offReason: state.offReason });
    /* 탭을 열 때 1회만 — 이미 불러온 뒤에는 수동 새로고침으로만 갱신합니다. */
    if (state.loaded || state.loading) return Promise.resolve({ status: "ready" });
    return load({});
  };

  authEvents.onHide = function () {
    /* 자동 폴링 없음 — 숨길 때 할 일 없음. */
  };

  authEvents.refresh = function (opts) {
    if (!mounted) authEvents.init(ctx || {});
    return load(opts || {});
  };

  authEvents.reset = function () {
    requestSeq += 1;
    inflight = null;
    state = createEmptyState();
    if (mounted) render();
  };

  authEvents.getState = function () {
    return {
      loaded: state.loaded,
      loading: state.loading,
      off: state.off,
      offReason: state.offReason,
      gap: state.gap,
      truncated: state.truncated,
      cards: state.cards.slice(),
      current: state.current.slice(),
      history: state.history.slice(),
      counts: Object.assign({}, state.counts),
      skipped: state.skipped.slice(),
      historyStatus: Object.assign({}, state.historyStatus),
      display: Object.assign({}, state.display),
      pages: state.pages,
      allCards: state.allCards.slice(),
      orphans: state.orphans.slice(),
      orphanHidden: state.orphanHidden,
      feedChecked: state.feedChecked,
      feedPartial: state.feedPartial,
      feedPartialReason: state.feedPartialReason,
      feedWindowSize: state.feedWindowSize,
      retainedCount: state.retainedCount,
      fullHistory: state.fullHistory,
      restored: state.restored,
      restoreMode: state.restoreMode,
      lastError: state.lastError
    };
  };

  authEvents.helpers = {
    validateCard: validateCard,
    sanitizeCard: sanitizeCard,
    normalizeDisplay: normalizeDisplay,
    parsePage: parsePage,
    parseFeed: parseFeed,
    mergeCards: mergeCards,
    stateLabel: stateLabel,
    reduceCards: reduceCards,
    formatKst: formatKst,
    skippedLabel: skippedLabel
  };

  PM.authEvents = authEvents;
})();
