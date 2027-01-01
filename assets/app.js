/*
 * 비서실 대시보드 코어: 설정 · Google 로그인 · 세션 토큰 · 릴레이 API · 화면 전환.
 *
 * 보안 원칙
 * - 공용 API 키(MUSE_BRIDGE_API_KEY)는 이 코드 어디에도 넣지 않습니다.
 *   모든 요청은 Google 로그인으로 발급받은 세션 토큰(Authorization: Bearer)만 사용합니다.
 * - 세션 토큰은 sessionStorage 에만 저장합니다(탭을 닫으면 사라짐).
 * - 설정(릴레이 주소 · 공개 클라이언트 ID)은 localStorage 에만 저장합니다.
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});
  var DEFAULTS = window.PM_CONFIG || {};
  var SETTINGS_KEY = "pm.settings.v1";
  var SESSION_KEY = "pm.session.v1";
  var DEFAULT_RELAY = "https://pm-4zqv.onrender.com";
  // 이 대시보드가 말을 걸 수 있는 릴레이 출처는 여기 있는 것뿐입니다.
  // ?relay= 파라미터나 저장된 설정으로 다른 주소를 넣어도 무시됩니다.
  var ALLOWED_RELAY_ORIGINS = ["https://pm-4zqv.onrender.com"];
  var SESSION_SKEW_MS = 30000;
  var DEFAULT_AUTH_NOTE =
    "Google 계정으로 로그인하면 릴레이 서버가 세션 토큰을 발급하고, 그 토큰은 이 탭(sessionStorage)에만 보관됩니다.";

  var state = {
    settings: null,
    session: null,
    view: "dashboard",
    relay: { status: "unknown", latency: null, checkedAt: null }
  };

  var els = {};
  var banner = null;
  var ctx = null;
  var mountedViews = false;
  var healthPoller = null;
  var authBusy = false;

  function byId(id) {
    return document.getElementById(id);
  }

  function readJSON(storage, key) {
    try {
      var raw = storage.getItem(key);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  function isValidUrl(value) {
    try {
      var url = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch (err) {
      return false;
    }
  }

  function normalizeRelay(value) {
    var raw = String(value == null ? "" : value).trim();
    if (!raw) return DEFAULT_RELAY;
    if (!/^https?:\/\//i.test(raw)) raw = "https://" + raw;
    return raw.replace(/\/+$/, "");
  }

  /**
   * 허용 목록의 출처와 정확히 같은 주소인지 확인합니다.
   * 경로·쿼리·해시·사용자 정보가 붙은 주소는 거부합니다(프록시 우회 방지).
   */
  function isAllowedRelay(value) {
    var raw = String(value == null ? "" : value).trim();
    if (!raw) return false;
    var text = /^https?:\/\//i.test(raw) ? raw : "https://" + raw;
    var parsed;
    try {
      parsed = new URL(text);
    } catch (err) {
      return false;
    }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.search || parsed.hash) return false;
    if (parsed.pathname !== "/" && parsed.pathname !== "") return false;
    return ALLOWED_RELAY_ORIGINS.indexOf(parsed.origin) !== -1;
  }

  function maskEmail(email) {
    var value = String(email || "");
    var at = value.indexOf("@");
    if (at <= 0) return value;
    var name = value.slice(0, at);
    return name.slice(0, Math.min(2, name.length)) + "***" + value.slice(at);
  }

  /* --------------------------------------------------------------- 설정 */

  function loadSettings() {
    var defaultRelay = normalizeRelay(DEFAULTS.RELAY_URL || DEFAULT_RELAY);
    if (!isAllowedRelay(defaultRelay)) defaultRelay = DEFAULT_RELAY;
    var settings = {
      relayUrl: defaultRelay,
      googleClientId: String(DEFAULTS.GOOGLE_CLIENT_ID || "").trim()
    };
    var blockedRelay = "";
    var stored = readJSON(localStorage, SETTINGS_KEY);
    if (stored && typeof stored === "object") {
      if (stored.relayUrl) {
        var storedRelay = normalizeRelay(stored.relayUrl);
        if (isAllowedRelay(storedRelay)) settings.relayUrl = storedRelay;
        else blockedRelay = "stored";
      }
      if (typeof stored.googleClientId === "string" && stored.googleClientId.trim()) {
        settings.googleClientId = stored.googleClientId.trim();
      }
    }
    var params = new URLSearchParams(window.location.search);
    var fromUrl = false;
    if (params.get("relay")) {
      var paramRelay = normalizeRelay(params.get("relay"));
      if (isAllowedRelay(paramRelay)) {
        settings.relayUrl = paramRelay;
        fromUrl = true;
      } else {
        blockedRelay = "url";
      }
    }
    if (params.get("client_id")) {
      settings.googleClientId = params.get("client_id").trim();
      fromUrl = true;
    }
    return { settings: settings, fromUrl: fromUrl, blockedRelay: blockedRelay };
  }

  function persistSettings() {
    try {
      localStorage.setItem(
        SETTINGS_KEY,
        JSON.stringify({ relayUrl: state.settings.relayUrl, googleClientId: state.settings.googleClientId })
      );
    } catch (err) {
      /* 저장할 수 없으면 이번 탭에서만 적용됩니다. */
    }
  }

  /* -------------------------------------------------------------- 세션 */

  function loadSession() {
    var saved = readJSON(sessionStorage, SESSION_KEY);
    if (!saved || typeof saved.token !== "string" || !saved.token) return null;
    var expires = Date.parse(saved.expiresAt || "");
    if (isFinite(expires) && expires - Date.now() < SESSION_SKEW_MS) return null;
    return saved;
  }

  /* --------------------------------------------------------------- API */

  function ApiError(message, options) {
    var opts = options || {};
    var error = new Error(message || "요청을 처리하지 못했습니다");
    error.name = "ApiError";
    error.status = opts.status || 0;
    error.code = opts.code || "error";
    error.retryAfter = opts.retryAfter || 0;
    return error;
  }

  function defaultMessageFor(code, status) {
    switch (code) {
      case "unauthorized":
        return "로그인이 필요합니다.";
      case "session_not_configured":
        return "릴레이 서버에 GOOGLE_CLIENT_ID·SESSION_SECRET이 설정되지 않았습니다.";
      case "invalid_google_token":
        return "Google 로그인 토큰이 올바르지 않습니다.";
      case "email_not_allowed":
        return "허용되지 않은 계정입니다.";
      case "allowlist_not_configured":
        return "릴레이 서버에 ALLOWED_EMAILS가 설정되지 않아 로그인을 잠갔습니다.";
      case "rate_limited":
        return "요청이 너무 잦습니다.";
      case "not_found":
        return "해당 항목을 찾을 수 없습니다.";
      case "not_replied":
        return "아직 답변이 없는 항목입니다.";
      case "validation_error":
        return "입력값을 확인해 주세요.";
      default:
        return "요청을 처리하지 못했습니다 (HTTP " + status + ").";
    }
  }

  async function apiFetch(path, options) {
    var opts = options || {};
    var timeoutMs = opts.timeout || 15000;
    var headers = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (opts.auth !== false && state.session && state.session.token) {
      headers.Authorization = "Bearer " + state.session.token;
    }

    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, timeoutMs) : null;
    var response;
    try {
      response = await fetch(state.settings.relayUrl + path, {
        method: opts.method || "GET",
        headers: headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        cache: "no-store",
        credentials: "omit",
        mode: "cors",
        signal: controller ? controller.signal : undefined
      });
    } catch (err) {
      throw ApiError(
        "릴레이 서버에 연결할 수 없습니다. 주소·네트워크를 확인하거나 잠시 후 다시 시도해 주세요(무료 플랜은 첫 요청이 느릴 수 있습니다).",
        { code: "network_error" }
      );
    } finally {
      if (timer) clearTimeout(timer);
    }

    var data = null;
    try {
      var text = await response.text();
      data = text ? JSON.parse(text) : null;
    } catch (err) {
      data = null;
    }

    var retryAfter = Number(response.headers.get("Retry-After")) || 0;
    if (!response.ok || (data && data.ok === false)) {
      var code = (data && data.error) || "http_" + response.status;
      var detail = data && data.detail;
      var message = typeof detail === "string" && detail ? detail : defaultMessageFor(code, response.status);
      throw ApiError(message, { status: response.status, code: code, retryAfter: retryAfter });
    }
    return data || {};
  }

  var api = {
    health: function () {
      return apiFetch("/health", { auth: false, timeout: 45000 });
    },
    authGoogle: function (idToken) {
      return apiFetch("/api/auth/google", { method: "POST", auth: false, body: { id_token: idToken } });
    },
    send: function (message, source, meetingTurns, participants, idempotencyKey) {
      var payload = { message: message, source: source };
      var turns = Number(meetingTurns || 0);
      if (isFinite(turns) && turns > 1) {
        payload.meeting_turns = turns;
        if (Array.isArray(participants) && participants.length > 1) {
          payload.meeting_participants = participants;
        }
      }
      /* 릴레이 서버(pm)는 sender+send 범위로 네임스페이스된 idempotency_key 를 지원합니다.
       * 같은 키로 다시 보내면 새 큐 항목을 만들지 않고 기존 항목(id)을 duplicate=true 로 돌려줍니다. */
      var dedupe = typeof idempotencyKey === "string" ? idempotencyKey.trim().slice(0, 128) : "";
      if (dedupe) payload.idempotency_key = dedupe;
      return apiFetch("/api/muse-chat/send", { method: "POST", body: payload });
    },
    replies: function () {
      return apiFetch("/api/muse-chat/replies");
    },
    ack: function (id) {
      return apiFetch("/api/muse-chat/ack", { method: "POST", body: { id: id } });
    },
    feed: function (limit) {
      return apiFetch("/api/agent-chat/feed?limit=" + encodeURIComponent(limit || 200));
    },
    // 완료된 릴레이 서버 기록을 모두 삭제합니다(진행 중 pending 항목은 서버에 유지).
    purgeFeed: function () {
      return apiFetch("/api/agent-chat/feed?include_pending=false", { method: "DELETE", timeout: 30000 });
    },
    // 이미 끝난 보고·답변을 피드에 바로 남깁니다(폴링 대기열에 들어가지 않음).
    post: function (payload) {
      return apiFetch("/api/agent-chat/post", { method: "POST", body: payload || {} });
    },
    // 답변 대기(pending) 항목 하나에 답을 붙입니다.
    reply: function (id, reply) {
      return apiFetch("/api/muse-chat/reply", { method: "POST", body: { id: id, reply: reply } });
    }
  };

  /* ------------------------------------------------------------- 공통 UI */

  function toast(message, tone) {
    if (!message || !els.toasts) return;
    var node = document.createElement("div");
    node.className = "toast" + (tone ? " toast--" + tone : "");
    node.setAttribute("role", "status");
    node.textContent = message;
    els.toasts.appendChild(node);
    while (els.toasts.children.length > 3) els.toasts.removeChild(els.toasts.firstChild);
    setTimeout(function () {
      node.classList.add("is-leaving");
      setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 280);
    }, 4200);
  }

  function announce(text) {
    if (els.liveStatus) els.liveStatus.textContent = text || "";
  }

  function setPendingBadge(count) {
    if (!els.badge) return;
    if (count > 0) {
      els.badge.textContent = String(count);
      els.badge.hidden = false;
    } else {
      els.badge.hidden = true;
    }
  }

  PM.util = {
    autoGrow: function (element) {
      if (!element) return;
      element.style.height = "auto";
      var max = 160;
      element.style.height = Math.min(element.scrollHeight, max) + "px";
      element.style.overflowY = element.scrollHeight > max ? "auto" : "hidden";
    },
    isAllowedRelay: isAllowedRelay,
    allowedRelayOrigins: ALLOWED_RELAY_ORIGINS.slice()
  };

  PM.createPoller = function (task, intervalMs) {
    var timer = null;
    var stopped = true;
    var running = false;

    function schedule(delay) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(tick, Math.max(0, delay || 0));
    }

    async function tick() {
      timer = null;
      if (stopped || running) return;
      running = true;
      var wait = intervalMs;
      try {
        await task();
      } catch (err) {
        wait = err && err.status === 429 ? Math.max(5000, (err.retryAfter || 60) * 1000) : Math.min(intervalMs, 8000);
      } finally {
        running = false;
        if (!stopped) schedule(wait);
      }
    }

    return {
      start: function () {
        if (stopped) {
          stopped = false;
          schedule(0);
        } else {
          schedule(0);
        }
      },
      stop: function () {
        stopped = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      },
      touch: function () {
        if (!stopped) schedule(0);
      },
      isRunning: function () {
        return !stopped;
      }
    };
  };

  /* ------------------------------------------------------------ 설정 화면 */

  function buildBanner() {
    var wrap = document.createElement("div");
    wrap.className = "config-banner";
    wrap.setAttribute("role", "note");

    var title = document.createElement("p");
    title.className = "config-banner-title";
    title.textContent = "Google 클라이언트 ID가 아직 설정되지 않았습니다.";

    var text = document.createElement("p");
    text.className = "config-banner-text";
    text.textContent =
      "Google Cloud에서 OAuth 웹 클라이언트 ID를 만들어 아래에 입력하거나, assets/config.js 의 GOOGLE_CLIENT_ID 를 채워 주세요. " +
      "클라이언트 ID는 공개 값입니다. API 키·비밀번호는 절대 넣지 마세요.";

    var form = document.createElement("form");
    form.className = "config-banner-form";
    var input = document.createElement("input");
    input.type = "text";
    input.id = "banner-client-id";
    input.placeholder = "000000000000-xxxxxxxx.apps.googleusercontent.com";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("aria-label", "Google 클라이언트 ID");
    var button = document.createElement("button");
    button.type = "submit";
    button.className = "solid-button";
    button.textContent = "저장";
    form.appendChild(input);
    form.appendChild(button);

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var value = input.value.trim();
      if (!value) {
        toast("클라이언트 ID를 입력해 주세요.", "error");
        input.focus();
        return;
      }
      state.settings.googleClientId = value;
      persistSettings();
      toast("클라이언트 ID를 저장했습니다. 로그인 버튼이 나타납니다.");
      renderGoogleButton();
      renderSessionInfo();
    });

    var help = document.createElement("div");
    help.className = "config-banner-help";
    var originLine = document.createElement("p");
    originLine.appendChild(document.createTextNode("승인된 JavaScript 출처: "));
    var origin = document.createElement("code");
    origin.textContent = window.location.origin;
    originLine.appendChild(origin);
    var relayLine = document.createElement("p");
    relayLine.appendChild(document.createTextNode("릴레이: "));
    var relay = document.createElement("code");
    relay.textContent = state.settings.relayUrl;
    relayLine.appendChild(relay);
    help.appendChild(originLine);
    help.appendChild(relayLine);

    wrap.appendChild(title);
    wrap.appendChild(text);
    wrap.appendChild(form);
    wrap.appendChild(help);
    return wrap;
  }

  function renderConfigBanner() {
    if (!state.settings) return;
    if (state.settings.googleClientId) {
      if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
      return;
    }
    if (!banner) banner = buildBanner();
    var slot = state.session ? els.bannerSlotApp : els.bannerSlotGate;
    if (slot && banner.parentNode !== slot) slot.appendChild(banner);
  }

  function openSettings() {
    if (!els.dialog) return;
    els.settingsRelay.value = state.settings.relayUrl;
    els.settingsClientId.value = state.settings.googleClientId || "";
    renderSessionInfo();
    if (typeof els.dialog.showModal === "function") els.dialog.showModal();
    else els.dialog.setAttribute("open", "open");
  }

  function closeSettings() {
    if (!els.dialog) return;
    if (typeof els.dialog.close === "function" && els.dialog.open) els.dialog.close();
    else els.dialog.removeAttribute("open");
  }

  function renderSessionInfo() {
    if (!els.settingsSession) return;
    if (!state.session) {
      els.settingsSession.textContent = "로그인하지 않았습니다.";
      if (els.settingsSignout) els.settingsSignout.disabled = true;
    } else {
      var parts = [];
      if (state.session.email) parts.push(maskEmail(state.session.email));
      var expires = Date.parse(state.session.expiresAt || "");
      if (isFinite(expires)) {
        parts.push("만료 " + new Date(expires).toLocaleString("ko-KR", { hour12: false }));
      }
      els.settingsSession.textContent = parts.length ? parts.join(" · ") : "로그인 상태입니다.";
      if (els.settingsSignout) els.settingsSignout.disabled = false;
    }
    if (els.settingsOrigin) els.settingsOrigin.textContent = window.location.origin;
  }

  function saveSettings(event) {
    if (event) event.preventDefault();
    var relay = normalizeRelay(els.settingsRelay.value);
    if (!isValidUrl(relay)) {
      toast("릴레이 주소 형식을 확인해 주세요.", "error");
      els.settingsRelay.focus();
      return;
    }
    if (!isAllowedRelay(relay)) {
      toast(
        "허용된 릴레이 주소가 아닙니다. " + ALLOWED_RELAY_ORIGINS.join(", ") + " 만 사용할 수 있습니다.",
        "error"
      );
      els.settingsRelay.focus();
      return;
    }
    var clientId = els.settingsClientId.value.trim();
    var relayChanged = relay !== state.settings.relayUrl;
    var clientChanged = clientId !== state.settings.googleClientId;

    state.settings.relayUrl = relay;
    state.settings.googleClientId = clientId;
    persistSettings();

    if (banner && banner.parentNode) banner.parentNode.removeChild(banner);
    banner = null;
    renderConfigBanner();
    renderSessionInfo();
    closeSettings();
    toast("설정을 저장했습니다");

    if (!state.session) {
      renderGoogleButton();
      return;
    }
    if (relayChanged) {
      checkHealth();
      if (state.view === "agent") PM.agentChat.refresh();
      else PM.dashboard.refresh();
    }
    if (clientChanged) renderGoogleButton();
  }

  function resetSettings() {
    els.settingsRelay.value = normalizeRelay(DEFAULTS.RELAY_URL || DEFAULT_RELAY);
    els.settingsClientId.value = String(DEFAULTS.GOOGLE_CLIENT_ID || "").trim();
    toast("기본값을 채웠습니다. 저장을 누르면 적용됩니다.");
  }

  function clearTempRecords() {
    try {
      sessionStorage.removeItem("pm.dash.feed.v1");
      sessionStorage.removeItem("pm.dash.multi.v1");
      sessionStorage.removeItem("pm.agent.feed.v1");
      sessionStorage.removeItem("pm.agent.hiddenBefore.v1");
    } catch (err) {
      /* 무시 */
    }
    if (mountedViews) {
      PM.dashboard.reset();
      PM.agentChat.reset();
      if (PM.taskboard) PM.taskboard.reset();
      if (PM.authEvents) PM.authEvents.reset();
    }
    toast("이 탭의 임시 기록을 지웠습니다. 서버 기록은 그대로입니다.");
  }

  /* --------------------------------------------------------------- 인증 */

  var gisPromise = null;

  function loadGis() {
    if (window.google && window.google.accounts && window.google.accounts.id) {
      return Promise.resolve();
    }
    if (gisPromise) return gisPromise;
    gisPromise = new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.onload = function () {
        resolve();
      };
      script.onerror = function () {
        gisPromise = null;
        reject(new Error("google identity services load failed"));
      };
      document.head.appendChild(script);
    });
    return gisPromise;
  }

  function showGateMessage(text) {
    if (!els.authNote) return;
    els.authNote.textContent = text || DEFAULT_AUTH_NOTE;
    els.authNote.classList.toggle("is-error", !!text);
  }

  function renderGoogleButton() {
    var container = els.googleSignin;
    if (!container) return;
    container.textContent = "";
    showGateMessage("");

    if (!state.settings.googleClientId) {
      renderConfigBanner();
      return;
    }

    renderConfigBanner();
    loadGis()
      .then(function () {
        window.google.accounts.id.initialize({
          client_id: state.settings.googleClientId,
          callback: onGoogleCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: "popup",
          context: "signin"
        });
        window.google.accounts.id.renderButton(container, {
          type: "standard",
          theme: "outline",
          size: "large",
          text: "signin_with",
          shape: "pill",
          logo_alignment: "left",
          locale: "ko"
        });
      })
      .catch(function () {
        showGateMessage("Google 로그인 스크립트를 불러오지 못했습니다. 네트워크를 확인하고 새로고침해 주세요.");
      });
  }

  async function onGoogleCredential(response) {
    if (authBusy) return;
    if (!response || !response.credential) {
      showGateMessage("Google 로그인 응답을 받지 못했습니다. 다시 시도해 주세요.");
      return;
    }
    authBusy = true;
    els.authNote.textContent = "로그인 확인 중…";
    els.authNote.classList.remove("is-error");
    try {
      var data = await api.authGoogle(response.credential);
      if (!data || !data.token) {
        throw ApiError("세션 토큰을 받지 못했습니다.", { code: "no_token" });
      }
      state.session = {
        token: data.token,
        tokenType: data.token_type || "Bearer",
        expiresAt: data.expires_at || "",
        email: data.email || "",
        issuedAt: new Date().toISOString()
      };
      try {
        sessionStorage.setItem(SESSION_KEY, JSON.stringify(state.session));
      } catch (err) {
        /* 저장할 수 없으면 이번 탭 메모리에만 유지됩니다. */
      }
      showGateMessage("");
      enterApp();
      toast("로그인했습니다");
    } catch (err) {
      var message = (err && err.message) || "로그인하지 못했습니다.";
      if (err && err.code === "session_not_configured") {
        message = "릴레이 서버에 GOOGLE_CLIENT_ID·SESSION_SECRET이 아직 설정되지 않았습니다. Render 환경변수를 확인해 주세요.";
      } else if (err && err.code === "email_not_allowed") {
        message = "이 계정은 허용 목록에 없습니다.";
      }
      showGateMessage(message);
    } finally {
      authBusy = false;
    }
  }

  var lastNetworkToastAt = 0;

  function handleApiError(err, contextLabel) {
    if (!err) return;
    if (err.status === 401) {
      signOut({ silent: true, message: "세션이 만료되었습니다. 다시 로그인해 주세요." });
      return;
    }
    if (err.status === 429) {
      var seconds = Math.max(1, Math.round(err.retryAfter || 60));
      toast("요청이 너무 잦습니다. " + seconds + "초 후에 다시 시도할게요.", "warn");
      return;
    }
    if (err.code === "network_error") {
      var now = Date.now();
      if (now - lastNetworkToastAt < 25000) return;
      lastNetworkToastAt = now;
    }
    toast((contextLabel ? contextLabel + ": " : "") + err.message, "error");
  }

  function signOut(options) {
    var opts = options || {};
    try {
      if (window.google && window.google.accounts && window.google.accounts.id) {
        window.google.accounts.id.disableAutoSelect();
      }
    } catch (err) {
      /* 무시 */
    }
    state.session = null;
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (err) {
      /* 무시 */
    }
    if (healthPoller) {
      healthPoller.stop();
      healthPoller = null;
    }
    if (mountedViews) {
      PM.dashboard.onHide();
      PM.agentChat.onHide();
      if (PM.taskboard) PM.taskboard.onHide();
      if (PM.authEvents) PM.authEvents.onHide();
      PM.dashboard.reset();
      PM.agentChat.reset();
      if (PM.taskboard) PM.taskboard.reset();
      if (PM.authEvents) PM.authEvents.reset();
    }
    setPendingBadge(0);
    closeSettings();
    if (els.app) els.app.hidden = true;
    if (els.gate) els.gate.hidden = false;
    if (els.accountLabel) els.accountLabel.textContent = "로그인";
    state.relay = { status: "unknown", latency: null, checkedAt: null };
    if (els.relayPill) els.relayPill.className = "pill pill--unknown";
    if (els.relayPillText) els.relayPillText.textContent = "확인 중";
    renderSessionInfo();
    renderConfigBanner();
    renderGoogleButton();
    showGateMessage(opts.message || "");
    if (!opts.silent) {
      toast("로그아웃했습니다");
      announce("로그아웃했습니다");
    }
  }

  /* --------------------------------------------------------------- 화면 */

  function startHealth() {
    if (!healthPoller) healthPoller = PM.createPoller(checkHealth, 60000);
    healthPoller.start();
  }

  async function checkHealth() {
    var started = window.performance && performance.now ? performance.now() : Date.now();
    try {
      await api.health();
      var elapsed = (window.performance && performance.now ? performance.now() : Date.now()) - started;
      setRelay("ok", Math.round(elapsed));
    } catch (err) {
      setRelay("down", null);
    }
  }

  function setRelay(status, latency) {
    state.relay = { status: status, latency: latency, checkedAt: new Date() };
    if (els.relayPill) els.relayPill.className = "pill pill--" + status;
    if (els.relayPillText) {
      els.relayPillText.textContent =
        status === "ok" ? "정상" : status === "down" ? "연결 안 됨" : "확인 중";
    }
    if (mountedViews && PM.dashboard) PM.dashboard.updateStats();
  }

  function switchView(name, options) {
    var next = name === "agent" ? "agent" : name === "board" ? "board" : "dashboard";
    state.view = next;

    [
      { key: "dashboard", panel: els.viewDashboard, tab: els.tabDashboard },
      { key: "agent", panel: els.viewAgent, tab: els.tabAgent },
      { key: "board", panel: els.viewBoard, tab: els.tabBoard }
    ].forEach(function (item) {
      var active = item.key === next;
      if (item.panel) {
        item.panel.hidden = !active;
        if (active) item.panel.removeAttribute("aria-hidden");
        else item.panel.setAttribute("aria-hidden", "true");
      }
      if (item.tab) {
        item.tab.classList.toggle("is-active", active);
        item.tab.setAttribute("aria-selected", active ? "true" : "false");
        item.tab.tabIndex = active ? 0 : -1;
      }
    });

    if (mountedViews) {
      if (next === "agent") {
        PM.agentChat.onShow();
        PM.dashboard.onHide();
        if (PM.taskboard) PM.taskboard.onHide();
      } else if (next === "board") {
        if (PM.taskboard) PM.taskboard.onShow();
        if (PM.authEvents) PM.authEvents.onShow();
        PM.dashboard.onHide();
        PM.agentChat.onHide();
      } else {
        PM.dashboard.onShow();
        PM.agentChat.onHide();
        if (PM.taskboard) PM.taskboard.onHide();
        if (PM.authEvents) PM.authEvents.onHide();
      }
    }

    document.title =
      next === "agent"
        ? "에이전트 채팅방 · 비서실"
        : next === "board"
          ? "작업 현황판 · 비서실"
          : "비서실 · 피클AI × 메타 뮤즈";
    if (!options || !options.silent) {
      announce(
        next === "agent" ? "에이전트 채팅방" : next === "board" ? "작업 현황판" : "비서실"
      );
    }
  }

  function enterApp() {
    els.gate.hidden = true;
    els.app.hidden = false;
    if (els.accountLabel) {
      els.accountLabel.textContent =
        state.session && state.session.email ? maskEmail(state.session.email) : "로그인";
    }
    renderSessionInfo();
    renderConfigBanner();

    if (!mountedViews) {
      PM.dashboard.init(ctx);
      PM.agentChat.init(ctx);
      if (PM.taskboard) PM.taskboard.init(ctx);
      if (PM.authEvents) PM.authEvents.init(ctx);
      mountedViews = true;
    }
    startHealth();
    switchView(state.view || "dashboard", { silent: true });
  }

  /* --------------------------------------------------------------- 시작 */

  ctx = {
    api: api,
    toast: toast,
    announce: announce,
    handleApiError: handleApiError,
    isSignedIn: function () {
      return !!state.session;
    },
    /* 현재 로그인 계정 식별자(이메일). 다중 발송 batch 저장이 다른 계정으로 재사용되지 않도록 합니다. */
    accountId: function () {
      return state.session && state.session.email ? String(state.session.email) : "";
    },
    showGate: function (message) {
      if (els.app) els.app.hidden = true;
      if (els.gate) els.gate.hidden = false;
      renderConfigBanner();
      renderGoogleButton();
      showGateMessage(message || "");
    },
    setPendingBadge: setPendingBadge,
    getRelayStatus: function () {
      return state.relay;
    },
    relayUrl: function () {
      return state.settings.relayUrl;
    },
    sessionToken: function () {
      return state.session && state.session.token ? state.session.token : "";
    },
    openSettings: openSettings
  };

  function wireEvents() {
    if (els.accountButton) els.accountButton.addEventListener("click", openSettings);
    if (els.settingsButton) els.settingsButton.addEventListener("click", openSettings);

    if (els.settingsClose) els.settingsClose.addEventListener("click", closeSettings);
    if (els.settingsForm) els.settingsForm.addEventListener("submit", saveSettings);
    if (els.settingsReset) els.settingsReset.addEventListener("click", resetSettings);
    if (els.settingsSignout) {
      els.settingsSignout.addEventListener("click", function () {
        signOut({});
      });
    }
    if (els.settingsClear) els.settingsClear.addEventListener("click", clearTempRecords);
    if (els.dialog) {
      els.dialog.addEventListener("click", function (event) {
        if (event.target === els.dialog) closeSettings();
      });
    }

    if (els.tabDashboard) {
      els.tabDashboard.addEventListener("click", function () {
        switchView("dashboard");
      });
    }
    if (els.tabAgent) {
      els.tabAgent.addEventListener("click", function () {
        switchView("agent");
      });
    }
    if (els.tabBoard) {
      els.tabBoard.addEventListener("click", function () {
        switchView("board");
      });
    }

    document.addEventListener("visibilitychange", function () {
      if (document.hidden || !state.session) return;
      checkHealth();
      if (!mountedViews) return;
      if (state.view === "agent") PM.agentChat.refresh();
      else if (state.view === "board") {
        if (PM.taskboard) PM.taskboard.refresh();
        if (PM.authEvents) PM.authEvents.refresh({ auto: true });
      } else PM.dashboard.refresh();
    });
  }

  function boot() {
    els.toasts = byId("toasts");
    els.liveStatus = byId("live-status");
    els.gate = byId("auth-gate");
    els.app = byId("app");
    els.authNote = byId("auth-note");
    els.googleSignin = byId("google-signin");
    els.bannerSlotGate = byId("banner-slot-gate");
    els.bannerSlotApp = byId("banner-slot-app");
    els.relayPill = byId("relay-pill");
    els.relayPillText = byId("relay-pill-text");
    els.accountButton = byId("account-button");
    els.accountLabel = byId("account-label");
    els.settingsButton = byId("settings-button");
    els.tabDashboard = byId("tab-dashboard");
    els.tabAgent = byId("tab-agent");
    els.tabBoard = byId("tab-board");
    els.viewDashboard = byId("view-dashboard");
    els.viewAgent = byId("view-agent");
    els.viewBoard = byId("view-board");
    els.badge = byId("badge-replies");
    els.dashDate = byId("dash-date");

    els.dialog = byId("settings-dialog");
    els.settingsForm = byId("settings-form");
    els.settingsRelay = byId("settings-relay");
    els.settingsClientId = byId("settings-client-id");
    els.settingsClose = byId("settings-close");
    els.settingsReset = byId("settings-reset");
    els.settingsSignout = byId("settings-signout");
    els.settingsClear = byId("settings-clear");
    els.settingsSession = byId("settings-session");
    els.settingsOrigin = byId("settings-origin");

    var loaded = loadSettings();
    state.settings = loaded.settings;
    if (loaded.blockedRelay) {
      toast(
        "허용되지 않은 릴레이 주소라 기본값(" + state.settings.relayUrl + ")을 사용합니다.",
        "warn"
      );
    }
    if (loaded.fromUrl) {
      persistSettings();
      toast("주소 파라미터의 설정을 적용했습니다");
    }
    state.session = loadSession();

    banner = buildBanner();
    wireEvents();

    if (els.dashDate) els.dashDate.textContent = PM.chat.dateLabel(new Date());

    if (state.session) {
      enterApp();
    } else {
      showGateMessage("");
      renderGoogleButton();
    }
    renderSessionInfo();
    if (state.settings.googleClientId) renderConfigBanner();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }

  PM.app = {
    state: state,
    api: api,
    switchView: switchView,
    signOut: signOut,
    openSettings: openSettings,
    isAllowedRelay: isAllowedRelay,
    allowedRelayOrigins: ALLOWED_RELAY_ORIGINS.slice()
  };
})();
