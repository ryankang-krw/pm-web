/*
 * 2단계: 비서실 화면 — 지시 대상 선택과 대화 피드.
 * - 보내기: POST /api/muse-chat/send  ({ message, source, idempotency_key })
 *   · 단일 발송: 응답 id + target(요청 대상과 exact 일치) 검증을 통과할 때만 성공으로 발표하고,
 *     불일치·누락은 결과 미확인(unverified) + 입력 복구 + 같은 idempotency_key 재사용으로 처리합니다.
 *   · 다중 발송 모드: 활성 5명(메타 뮤즈·피클AI·서브 피클·Codex·닷 — Gemini·안티그래비티는 각 gate 활성 시 추가)을
 *     여러 명 선택하거나 ALL 로 전체 선택해 대상별로 기존 send API 를 따로 호출(fan-out)합니다. 대상별 독립 idempotency_key,
 *     독립 메시지 ID·큐, 부분 실패 시 실패 대상만 재시도(성공 대상 재발송 금지).
 *     gate-off 대상(Gemini·안티그래비티)은 disabled 이며 ALL·발송 대상에서 제외됩니다.
 * - 답변:   GET  /api/muse-chat/replies 25초 폴링 → 화면 표시 → POST /api/muse-chat/ack
 * - 기록:   현재 탭의 sessionStorage 에만 저장
 *
 * 지시 대상(활성 — 실제 릴레이 전송 가능, pm 릴레이 `canonical_source` 기준)
 *   ✨ 메타 뮤즈   source=dashboard         → target=dashboard(muse)
 *   🥒 피클AI      source=dashboard-pickle  → target=pickle
 *   🌿 서브 피클   source=dashboard-sryan   → target=sryan   (발신/수신 배지 이름은 피클(Sryan))
 *   🤖 Codex       source=dashboard-chatgpt → target=chatgpt
 *   🔵 닷          source=dashboard-dot     → target=dot
 *   ♊ Gemini       source=dashboard-gemini  → target=gemini  (GEMINI_TARGET_READY=true 일 때만 활성 — 아래 gate 참조)
 *   🛸 안티그래비티 source=dashboard-agy    → target=agy     (AGY_TARGET_READY=true 일 때만 활성 — 아래 gate 참조)
 *
 * 미연결 · 준비 대기 (선택지에는 보이지만 disabled — 릴레이로 보내지 않음)
 *   ♊ Gemini · 🛸 안티그래비티: 각각 GEMINI_TARGET_READY / AGY_TARGET_READY 가 false(기본값)인 동안에는
 *   '미연결 · 준비 대기' 로 disabled 이며 어떤 경로로도 POST 하지 않습니다(허위 릴레이 전송 금지).
 */
(function () {
  "use strict";

  var PM = (window.PM = window.PM || {});
  var FEED_KEY = "pm.dash.feed.v1";
  var TARGET_KEY = "pm.dash.target.v1";
  /* 다중 발송 batch 최소 상태(같은 로그인 탭 sessionStorage 전용).
   * { v, account, batchId, text, createdAt, items: [{ target, source, idemKey, state, msgId, error, entryId }] }
   * 로그아웃/계정 전환 시 삭제되며, 저장된 account 가 현재 로그인 계정과 다르면 절대 재사용하지 않고 폐기합니다. */
  var MULTI_KEY = "pm.dash.multi.v1";
  /* 마지막 단일 발송의 결과 미확인/실패 항목(같은 로그인 탭 sessionStorage 전용).
   * { v, account, text, source, target, idemKey, entryId }
   * 다중 발송과 같은 정책: 미확인/실패 동안 같은 idempotency_key 를 유지해 재전송 시 중복 생성을 막습니다. */
  var SINGLE_KEY = "pm.dash.single.v1";
  var POLL_MS = 25000;
  var MAX_TEXT = 4000;

  /* ------------------------------------------------------ Gemini 활성화 gate
   * capability gate (fail-closed) — 기본값 false.
   * pm 서버의 AGENT_GEMINI_API_KEY 인증 + dashboard-gemini → gemini 카노니컬 정규화 배포와
   * Gemini worker 준비·실제 E2E 확인이 끝나기 전에는 Gemini 로 POST /api/muse-chat/send 를 호출하지 않습니다.
   * false 인 동안:
   *   - 지시 대상 선택지 · 다중 체크박스의 Gemini 는 disabled("미연결 · 준비 대기") — 선택 불가,
   *   - ACTIVE_KEYS(ALL 다중 발송)는 활성 5명(메타 뮤즈·피클AI·서브 피클·Codex·닷)만,
   *   - 스크립트로 선택 값을 강제해도 send() 가 호출 전에 차단합니다(오발송·대기 유령 방지).
   * 서버 배포 + Gemini worker 준비·E2E 확인 후 이 값을 true 로 올리는 후속 커밋에서 활성화합니다.
   * Gemini 발신/수신 배지·칩 렌더는 gate 와 무관하게 서버 기록(sender/auth_kind/target)만으로 그립니다. */
  var GEMINI_TARGET_READY = false;

  /* ------------------------------------------------------ 안티그래비티(AGY) 활성화 gate
   * capability gate (fail-closed) — 기본값 false. Gemini gate 와 같은 방식입니다.
   * pm 서버의 AGENT_AGY_API_KEY 인증 + dashboard-agy → agy 카노니컬 정규화 배포와
   * 안티그래비티(AGY) worker 준비·실제 E2E 확인이 끝나기 전에는 안티그래비티로 POST /api/muse-chat/send 를 호출하지 않습니다.
   * false 인 동안:
   *   - 지시 대상 선택지 · 다중 체크박스의 안티그래비티는 disabled("미연결 · 준비 대기") — 선택 불가,
   *   - ACTIVE_KEYS(ALL 다중 발송)에서 제외(활성 5명 + 다른 gate-on 대상),
   *   - 스크립트로 선택 값을 강제해도 send() 가 호출 전에 차단합니다(오발송·대기 유령 방지).
   * 서버 배포(AGY_RELAY_ENABLED 활성 포함) + AGY worker 준비·E2E 확인 후 이 값을 true 로 올리는 후속 커밋에서 활성화합니다.
   * 안티그래비티 발신/수신 배지·칩 렌더는 gate 와 무관하게 서버 기록(sender/auth_kind/target)만으로 그립니다. */
  var AGY_TARGET_READY = false;

  var TARGETS = {
    muse: {
      key: "muse",
      label: "메타 뮤즈",
      icon: "✨",
      source: "dashboard",
      target: "dashboard",
      placeholder: "메타 뮤즈에게 지시하기",
      hint: "✨ 메타 뮤즈 · 25초마다 답변을 확인해요"
    },
    pickle: {
      key: "pickle",
      label: "피클AI",
      icon: "🥒",
      source: "dashboard-pickle",
      target: "pickle",
      placeholder: "피클AI에게 지시하기",
      hint: "🥒 피클AI · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    },
    sryan: {
      key: "sryan",
      label: "서브 피클",
      icon: "🌿",
      source: "dashboard-sryan",
      target: "sryan",
      placeholder: "서브 피클에게 지시하기",
      hint: "🌿 서브 피클(피클(Sryan)) · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    },
    chatgpt: {
      key: "chatgpt",
      label: "Codex",
      icon: "🤖",
      source: "dashboard-chatgpt",
      target: "chatgpt",
      placeholder: "Codex에게 지시하기",
      hint: "🤖 Codex · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    },
    dot: {
      key: "dot",
      label: "닷",
      icon: "🔵",
      source: "dashboard-dot",
      target: "dot",
      placeholder: "닷에게 지시하기",
      hint: "🔵 닷 · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    },
    /* GEMINI_TARGET_READY=false 인 동안에는 unavailableTarget('gemini') 이 선택·전송을 차단합니다. */
    gemini: {
      key: "gemini",
      label: "Gemini",
      icon: "♊",
      source: "dashboard-gemini",
      target: "gemini",
      placeholder: "Gemini에게 지시하기",
      hint: "♊ Gemini · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    },
    /* AGY_TARGET_READY=false 인 동안에는 unavailableTarget('agy') 이 선택·전송을 차단합니다.
     * 기존 disabled '안티그래비티(antigravity)' 항목을 AGY 활성 대상(agy)으로 승격·정리했습니다(중복 노출 없음). */
    agy: {
      key: "agy",
      label: "안티그래비티",
      icon: "🛸",
      source: "dashboard-agy",
      target: "agy",
      placeholder: "안티그래비티에게 지시하기",
      hint: "🛸 안티그래비티 · 릴레이를 거쳐 전달되고, 답변은 25초마다 확인해요"
    }
  };

  /* 미연결 · 준비 대기(gate-off 기본): 선택지에는 노출하지만(disabled) 릴레이로 보낼 수 없는 대상.
   * 이 대상이 선택된 상태로 폼을 제출해도 POST /api/muse-chat/send 를 호출하지 않습니다. */
  var UNAVAILABLE_TARGETS = {
    gemini: { key: "gemini", label: "Gemini", icon: "♊", note: "미연결 · 준비 대기" },
    agy: { key: "agy", label: "안티그래비티", icon: "🛸", note: "미연결 · 준비 대기" }
  };

  /* 다중 체크박스를 가진 대상 전체(게이트 판정 포함). 순서는 지시 대상 선택지와 같습니다. */
  var ALL_TARGET_KEYS = ["muse", "pickle", "sryan", "chatgpt", "dot", "gemini", "agy"];
  /* 다중 수신 fan-out 대상 — 실제로 릴레이가 연결된 활성 5명. 순서는 지시 대상 선택지와 같습니다.
   * Gemini 는 GEMINI_TARGET_READY=true, 안티그래비티는 AGY_TARGET_READY=true 일 때만 여기에 추가됩니다. */
  var ACTIVE_KEYS = ["muse", "pickle", "sryan", "chatgpt", "dot"];
  if (GEMINI_TARGET_READY) ACTIVE_KEYS.push("gemini");
  if (AGY_TARGET_READY) ACTIVE_KEYS.push("agy");

  var els = {};
  var ctx = null;
  var feed = [];
  var targetKey = "muse";
  var poller = null;
  var mounted = false;
  var sending = false;
  var multiMode = false;
  /* 마지막 다중 발송 1회의 결과: { id, account, text, createdAt,
   *   items: [{ key, label, source, target, idemKey, entryId, msgId,
   *             state: "queued"|"sending"|"sent"|"failed"|"unverified", error, duplicate }] }
   * state "unverified" = 결과 미확인(새로고침/중단 후 queued·sending 복원, 응답 ID 없음, 응답 대상 불일치). */
  var multiBatch = null;
  /* 마지막 단일 발송의 미확인/실패 항목 — 같은 지시를 다시 보내면 같은 idemKey 로 재확인합니다. */
  var singlePending = null;
  /* batch 세대(generation) — 새 batch 복원·생성/폐기·reset 때마다 증가합니다.
   * in-flight 응답이 폐기된 batch(로그아웃·계정 변경·임시 기록 지우기·401 만료)에 반영되지 않도록
   * 계정 + multiBatch identity + epoch 를 함께 검증합니다. */
  var batchEpoch = 0;
  /* sessionStorage 쓰기 실패(용량 초과·차단 등) 감지 — 사용자 경고를 표시합니다. */
  var storageFailed = false;
  var lastCheckedAt = null;
  var refreshTimer = null;
  var firstRender = true;

  function byCreatedAt(a, b) {
    return String(a.createdAt).localeCompare(String(b.createdAt));
  }

  function target() {
    return TARGETS[targetKey] || TARGETS.muse;
  }

  function gatedOff(key) {
    return (key === "gemini" && !GEMINI_TARGET_READY) || (key === "agy" && !AGY_TARGET_READY);
  }

  function unavailableTarget(value) {
    /* Gemini · 안티그래비티는 각 gate 가 true 로 확인된 뒤에만 선택·전송할 수 있습니다. */
    if (value === "gemini" && GEMINI_TARGET_READY) return null;
    if (value === "agy" && AGY_TARGET_READY) return null;
    return UNAVAILABLE_TARGETS[value] || null;
  }

  /* --------------------------------------------------- 다중 발송 상태 보존 */

  /* 현재 로그인 계정 식별자(이메일, 소문자). 로그인 전이면 빈 문자열. */
  function accountKey() {
    if (!ctx || typeof ctx.accountId !== "function") return "";
    return String(ctx.accountId() || "").trim().toLowerCase();
  }

  function removeMultiStorage() {
    try {
      sessionStorage.removeItem(MULTI_KEY);
    } catch (err) {
      /* 무시 */
    }
  }

  function removeSingleStorage() {
    try {
      sessionStorage.removeItem(SINGLE_KEY);
    } catch (err) {
      /* 무시 */
    }
  }

  function clearSinglePending() {
    singlePending = null;
    removeSingleStorage();
  }

  /* 단일 발송 미확인/실패 항목을 최소 상태로 저장합니다. 계정이 다르면 절대 재사용하지 않습니다. */
  function persistSinglePending() {
    var account = accountKey();
    if (!singlePending || !account || singlePending.account !== account) {
      removeSingleStorage();
      return;
    }
    try {
      sessionStorage.setItem(
        SINGLE_KEY,
        JSON.stringify({
          v: 1,
          account: account,
          text: singlePending.text,
          source: singlePending.source,
          target: singlePending.target,
          idemKey: singlePending.idemKey,
          entryId: singlePending.entryId || null
        })
      );
    } catch (err) {
      markStorageFailure();
    }
  }

  function restoreSinglePending() {
    var rawText = null;
    try {
      rawText = sessionStorage.getItem(SINGLE_KEY);
    } catch (err) {
      rawText = null;
    }
    if (!rawText) return;
    var raw = null;
    try {
      raw = JSON.parse(rawText);
    } catch (err) {
      raw = null;
    }
    var account = accountKey();
    if (
      !raw ||
      typeof raw !== "object" ||
      raw.v !== 1 ||
      !account ||
      typeof raw.account !== "string" ||
      raw.account.trim().toLowerCase() !== account ||
      typeof raw.text !== "string" ||
      !raw.text ||
      typeof raw.source !== "string" ||
      typeof raw.target !== "string" ||
      typeof raw.idemKey !== "string" ||
      !raw.idemKey
    ) {
      removeSingleStorage();
      return;
    }
    /* gate 가 꺼져 있는 Gemini · 안티그래비티 대상은 복원하지 않습니다. */
    if ((raw.target === "gemini" && !GEMINI_TARGET_READY) || (raw.target === "agy" && !AGY_TARGET_READY)) {
      removeSingleStorage();
      return;
    }
    singlePending = {
      account: account,
      text: raw.text,
      source: raw.source,
      target: raw.target,
      idemKey: raw.idemKey,
      entryId: typeof raw.entryId === "string" && raw.entryId ? raw.entryId : null
    };
  }

  /* sessionStorage 쓰기 실패 시 경고를 표시합니다.
   * 쓰기 실패(용량 초과·차단 등)하면 새로고침 복구를 보장할 수 없으므로 전송 전에 안내합니다. */
  function updateStorageWarning() {
    if (!els.multiStorageWarning) return;
    els.multiStorageWarning.hidden = !storageFailed;
  }

  function markStorageFailure() {
    if (storageFailed) return;
    storageFailed = true;
    updateStorageWarning();
  }

  /* 다중 발송 시작 전에 임시 저장 가능 여부를 확인합니다. */
  function probeStorage() {
    try {
      var probeKey = "pm.dash.probe.v1";
      sessionStorage.setItem(probeKey, "1");
      sessionStorage.removeItem(probeKey);
      return true;
    } catch (err) {
      return false;
    }
  }

  /* 현재 multiBatch 를 최소 상태로 sessionStorage 에 저장합니다.
   * 계정 식별자가 없으면 저장하지 않고(다른 계정에서 재사용 금지), batch 가 없으면 키를 지웁니다. */
  function persistBatch() {
    if (!multiBatch) {
      removeMultiStorage();
      return;
    }
    var account = accountKey();
    if (!account || (multiBatch.account && multiBatch.account !== account)) {
      removeMultiStorage();
      return;
    }
    var items = [];
    (multiBatch.items || []).forEach(function (item) {
      items.push({
        target: item.key,
        source: item.source,
        idemKey: item.idemKey,
        state: item.state,
        msgId: item.msgId || null,
        error: item.error || null,
        entryId: item.entryId || null
      });
    });
    try {
      sessionStorage.setItem(
        MULTI_KEY,
        JSON.stringify({
          v: 1,
          account: account,
          batchId: multiBatch.id,
          text: multiBatch.text,
          createdAt: multiBatch.createdAt || null,
          items: items
        })
      );
    } catch (err) {
      /* 저장 공간이 가득 차거나 차단되면 새로고침 복구를 보장할 수 없어 사용자에게 경고합니다. */
      markStorageFailure();
    }
  }

  function hasUnfinishedItems(batch) {
    if (!batch || !Array.isArray(batch.items)) return false;
    return batch.items.some(function (item) {
      return item.state === "failed" || item.state === "unverified";
    });
  }

  function discardBatch() {
    multiBatch = null;
    batchEpoch += 1;
    removeMultiStorage();
    renderResult();
  }

  /* batch 가 현재 로그인 계정의 것인지 확인합니다. 다르면 폐기하고 false. */
  function ensureBatchAccount() {
    if (!multiBatch) return false;
    var account = accountKey();
    if (!account || (multiBatch.account && multiBatch.account !== account)) {
      discardBatch();
      return false;
    }
    return true;
  }

  /* batch 가 지금도 유효한지 검증합니다.
   * 현재 로그인 계정(startAccount · batch.account) 일치 + multiBatch === batch + batch epoch 일치.
   * 하나라도 어긋나면 폐기된 batch 로 보고 false — 남은 대상 발송 중단과 in-flight 결과 무시에 씁니다. */
  function isBatchActive(batch, startAccount) {
    if (!batch || !ctx) return false;
    if (typeof ctx.isSignedIn === "function" && !ctx.isSignedIn()) return false;
    var account = accountKey();
    if (!account) return false;
    if (startAccount && account !== startAccount) return false;
    if (!batch.account || batch.account !== account) return false;
    if (multiBatch !== batch) return false;
    if (batch.epoch !== batchEpoch) return false;
    return true;
  }

  /* 페이지 로드 시 sessionStorage 의 다중 batch 를 복원합니다.
   * - 저장된 account 가 현재 로그인 계정과 다르면 절대 재사용하지 않고 폐기합니다.
   * - queued/sending 이었던 항목은 "결과 미확인(unverified)"으로 분류합니다(전송 여부 불명).
   * - 실패/미확인 항목은 기존 idemKey 그대로 두어 해당 대상만 다시 확인할 수 있습니다. */
  function restoreBatch() {
    var rawText = null;
    try {
      rawText = sessionStorage.getItem(MULTI_KEY);
    } catch (err) {
      rawText = null;
    }
    if (!rawText) return;
    var raw = null;
    try {
      raw = JSON.parse(rawText);
    } catch (err) {
      raw = null;
    }
    if (!raw || typeof raw !== "object" || raw.v !== 1) {
      removeMultiStorage();
      return;
    }
    var account = accountKey();
    if (!account || typeof raw.account !== "string" || raw.account.trim().toLowerCase() !== account) {
      removeMultiStorage();
      return;
    }
    if (typeof raw.batchId !== "string" || !raw.batchId || typeof raw.text !== "string" || !Array.isArray(raw.items)) {
      removeMultiStorage();
      return;
    }
    var seen = {};
    var items = [];
    raw.items.forEach(function (saved) {
      if (!saved || typeof saved !== "object") return;
      var key = saved.target;
      if (typeof key !== "string" || ACTIVE_KEYS.indexOf(key) === -1 || seen[key]) return;
      if (typeof saved.idemKey !== "string" || !saved.idemKey) return;
      if (typeof saved.source !== "string" || saved.source !== TARGETS[key].source) return;
      var state = saved.state;
      var error = typeof saved.error === "string" ? saved.error : null;
      if (state === "queued" || state === "sending" || !state) {
        state = "unverified";
        error = "페이지를 다시 불러오거나 전송이 중단되어 결과를 확인하지 못했습니다";
      }
      if (state !== "sent" && state !== "failed" && state !== "unverified") {
        state = "unverified";
        error = error || "전송 결과를 확인하지 못했습니다";
      }
      var msgId = typeof saved.msgId === "string" && saved.msgId ? saved.msgId : null;
      if (state === "sent" && !msgId) {
        state = "unverified";
        error = error || "응답에 메시지 ID가 없어 성공 여부를 확인하지 못했습니다";
      }
      if (state !== "sent") msgId = null;
      seen[key] = true;
      items.push({
        key: key,
        label: TARGETS[key].label,
        source: TARGETS[key].source,
        target: TARGETS[key].target,
        idemKey: saved.idemKey,
        entryId: typeof saved.entryId === "string" && saved.entryId ? saved.entryId : null,
        msgId: msgId,
        state: state,
        error: error,
        duplicate: false
      });
    });
    if (!items.length) {
      removeMultiStorage();
      return;
    }
    multiBatch = {
      id: raw.batchId,
      account: account,
      epoch: ++batchEpoch,
      text: raw.text,
      createdAt: typeof raw.createdAt === "string" && raw.createdAt ? raw.createdAt : new Date().toISOString(),
      items: items
    };
    /* 피드의 optimistic 항목과 복원된 결과를 맞춥니다. */
    items.forEach(function (item) {
      var entry = findFeedEntryForBatchItem(item);
      if (!entry) {
        var chosen = TARGETS[item.key];
        entry = localEntry(chosen, raw.text);
        entry.status = item.state;
        entry.local = true;
        feed.push(entry);
      }
      item.entryId = entry.id;
      if (item.state === "sent" && item.msgId) {
        var merged = adoptServerEntry(entry, item.msgId, { status: entry.status });
        item.entryId = merged.id;
      } else if (item.state === "unverified") {
        entry.status = "unverified";
        entry.local = true;
      } else if (item.state === "failed") {
        entry.status = "failed";
        entry.local = true;
      }
    });
    persist();
    renderResult();
  }

  function findFeedEntryForBatchItem(item) {
    if (item.entryId) {
      var byEntry = findPair(item.entryId);
      if (byEntry) return byEntry;
    }
    if (item.msgId) {
      var byMsg = findPair(item.msgId);
      if (byMsg) return byMsg;
    }
    var expectedTarget = TARGETS[item.key].target;
    for (var i = feed.length - 1; i >= 0; i -= 1) {
      var entry = feed[i];
      if (
        String(entry.id).indexOf("local_") === 0 &&
        entry.message === multiBatch.text &&
        entry.target === expectedTarget &&
        (entry.status === "sending" || entry.status === "unverified")
      ) {
        return entry;
      }
    }
    return null;
  }

  /* POST /api/muse-chat/send 2xx 응답 검증 — 단일 발송과 다중 발송(fan-out) 공용.
   * pm 서버 계약: 성공 응답과 중복(duplicate:true) 응답 모두 item["target"](= canonical_source(source))을
   * 항상 포함합니다(pm server/app.py muse_chat_send payload). 따라서 응답에는 비어 있지 않은 문자열
   * target 이 반드시 있어야 하고, 요청 item.target 과 exact 일치해야만 성공으로 인정합니다.
   * (예: 서버가 dashboard-gemini → gemini · dashboard-agy → agy 정규화를 하지 않아 source 를 그대로 돌려주면 불일치)
   * target 누락·불일치(duplicate 응답 포함)는 결과 미확인(unverified)으로 남기고 idemKey 를 유지합니다. */
  function validateSendResponse(res, item) {
    if (!res || typeof res.id !== "string" || !res.id.trim()) {
      return { ok: false, reason: "응답에 메시지 ID가 없어 전송 성공을 확인하지 못했습니다" };
    }
    if (typeof res.target !== "string" || !res.target.trim()) {
      return { ok: false, reason: "응답에 수신 대상(target)이 없어 전송 성공을 확인하지 못했습니다" };
    }
    if (res.target !== String(item.target)) {
      return {
        ok: false,
        reason: "응답 대상이 요청 대상과 일치하지 않습니다 (" + String(res.target) + " ≠ " + item.target + ")"
      };
    }
    return { ok: true };
  }

  function findOtherById(id, except) {
    for (var i = 0; i < feed.length; i += 1) {
      if (feed[i] !== except && feed[i].id === id) return feed[i];
    }
    return null;
  }

  /* optimistic(로컬) 항목에 서버 ID를 반영합니다.
   * refresh() 가 먼저 같은 서버 ID 행을 삽입해 둔 경우 중복 행을 만들지 않고
   * 그 서버 행으로 병합하며, 서버의 read_at/read_by/reply/status 등 최신 필드는 보존합니다. */
  function adoptServerEntry(entry, serverId) {
    var server = findOtherById(serverId, entry);
    if (!server) {
      entry.id = serverId;
      entry.local = false;
      return entry;
    }
    if (!server.message && entry.message) server.message = entry.message;
    if (!server.source && entry.source) server.source = entry.source;
    if (!server.sender && entry.sender) server.sender = entry.sender;
    if (!server.authenticatedSource && entry.authenticatedSource) {
      server.authenticatedSource = entry.authenticatedSource;
    }
    if (!server.authKind && entry.authKind) server.authKind = entry.authKind;
    if (!server.target && entry.target) server.target = entry.target;
    if (!server.createdAt && entry.createdAt) server.createdAt = entry.createdAt;
    server.local = false;
    feed = feed.filter(function (item) {
      return item !== entry;
    });
    return server;
  }

  /* --------------------------------------------------- 다중 수신 · ALL */

  function selectedMultiKeys() {
    var keys = [];
    ACTIVE_KEYS.forEach(function (key) {
      var box = els.multiBoxes && els.multiBoxes[key];
      if (box && box.checked && !box.disabled) keys.push(key);
    });
    return keys;
  }

  /* 전송 전에 항상 전체 발송 대상 목록과 개수를 보여 줍니다. */
  function updateMultiControls() {
    if (!els.multiSummary) return;
    if (sending) {
      updateSendButton();
      return;
    }
    var keys = selectedMultiKeys();
    var allSelected = keys.length === ACTIVE_KEYS.length;
    if (!keys.length) {
      els.multiSummary.textContent = "발송 대상 0명 — 대상을 1명 이상 선택하세요";
    } else {
      var names = keys.map(function (key) {
        return TARGETS[key].label;
      });
      els.multiSummary.textContent = "발송 대상 " + keys.length + "명: " + names.join(" · ");
    }
    if (els.multiAll) {
      els.multiAll.setAttribute("aria-pressed", allSelected ? "true" : "false");
      els.multiAll.classList.toggle("is-active", allSelected);
    }
    updateSendButton();
  }

  /* 다중 모드에서 선택 대상이 0명이면 전송 버튼을 실제 disabled 로 막습니다. */
  function updateSendButton() {
    if (!els.send) return;
    var noTargets = multiMode && selectedMultiKeys().length === 0;
    els.send.disabled = sending || noTargets;
    els.send.textContent = sending ? "전송 중…" : "전송";
    els.send.classList.toggle("is-disabled-empty", !sending && noTargets);
  }

  function setMultiMode(value) {
    multiMode = !!value;
    if (els.targetField) els.targetField.hidden = multiMode;
    if (els.multiPanel) els.multiPanel.hidden = !multiMode;
    if (els.multiToggle) {
      els.multiToggle.setAttribute("aria-expanded", multiMode ? "true" : "false");
      els.multiToggle.setAttribute("aria-pressed", multiMode ? "true" : "false");
      els.multiToggle.classList.toggle("is-active", multiMode);
      els.multiToggle.textContent = multiMode ? "👥 다중 발송 사용 중" : "👥 다중 발송";
    }
    if (multiMode) {
      if (els.hint) els.hint.textContent = "👥 여러 대상 선택 · 대상별 독립 메시지 ID로 각각 전송해요";
      if (els.input) els.input.placeholder = "여러 대상에게 보낼 지시하기";
      /* 전송 전 임시 저장 가능 여부 확인 — 실패하면 새로고침 복구 불가 경고를 띄웁니다. */
      if (!probeStorage()) markStorageFailure();
      updateMultiControls();
    } else if (mounted) {
      onTargetChange();
      updateSendButton();
    }
  }

  /* ALL — 활성 대상(ACTIVE_KEYS)만 전체 선택/해제. gate-off 대상은 disabled 라 절대 포함되지 않습니다. */
  function toggleMultiAll() {
    if (sending) return;
    var allSelected = selectedMultiKeys().length === ACTIVE_KEYS.length;
    ACTIVE_KEYS.forEach(function (key) {
      var box = els.multiBoxes[key];
      if (box && !box.disabled) box.checked = !allSelected;
    });
    updateMultiControls();
  }

  /* 다중 발송 안내 문구 — gate-off 대상만 '미연결 …' 로 안내합니다. */
  function multiNoteText() {
    var blocked = [];
    if (!AGY_TARGET_READY) blocked.push("안티그래비티");
    if (!GEMINI_TARGET_READY) blocked.push("Gemini");
    var prefix =
      "다중 발송은 비서실 대시보드 전용입니다 — 에이전트 채팅방의 1회 질문·자동 회의는 기존 방식을 그대로 유지합니다. " +
      "대상별로 독립된 메시지 ID·큐로 각각 전송됩니다. ";
    if (!blocked.length) return prefix + "모든 지시 대상이 활성 상태입니다.";
    return prefix + "미연결 " + blocked.join(" · ") + "는 선택할 수 없고 발송 대상에서 제외됩니다.";
  }

  /* GEMINI_TARGET_READY · AGY_TARGET_READY 에 따라 Gemini·안티그래비티 선택지·다중 체크박스·ALL 라벨을
   * 활성/비활성으로 맞춥니다. 정적 HTML(index.html)은 gate-off(false) 기본 상태이며, 상수를 true 로 올리면
   * init 에서 이 함수가 런타임에 선택 가능 상태로 바꿉니다.
   * Gemini · 안티그래비티 배지·칩(서버 기록 렌더)은 gate 와 무관합니다. */
  function applyGate() {
    var gated = [
      { key: "gemini", ready: GEMINI_TARGET_READY, icon: "♊", label: "Gemini" },
      { key: "agy", ready: AGY_TARGET_READY, icon: "🛸", label: "안티그래비티" }
    ];
    gated.forEach(function (g) {
      if (els.select) {
        var option = els.select.querySelector('option[value="' + g.key + '"]');
        if (option) {
          option.disabled = !g.ready;
          option.textContent = g.ready
            ? g.icon + " " + g.label
            : g.icon + " " + g.label + " — 미연결 · 준비 대기";
          if (g.ready) option.removeAttribute("title");
        }
      }
      var box = els.multiBoxes && els.multiBoxes[g.key];
      if (box) {
        box.disabled = !g.ready;
        if (!g.ready) box.checked = false;
        var labelNode = typeof box.closest === "function" ? box.closest("label") : box.parentNode;
        if (labelNode) {
          labelNode.classList.toggle("is-unavailable", !g.ready);
          var span = labelNode.querySelector("span");
          if (span) {
            span.textContent = g.ready
              ? g.icon + " " + g.label
              : g.icon + " " + g.label + " — 미연결 · 준비 대기";
          }
        }
        if (g.ready) {
          box.removeAttribute("aria-disabled");
          box.removeAttribute("title");
        }
      }
    });
    if (els.multiAll) {
      var names = ["메타 뮤즈", "피클AI", "서브 피클", "Codex", "닷"];
      if (GEMINI_TARGET_READY) names.push("Gemini");
      if (AGY_TARGET_READY) names.push("안티그래비티");
      els.multiAll.textContent = "ALL · 활성 " + ACTIVE_KEYS.length + "명 전체 선택";
      els.multiAll.title = "활성 " + ACTIVE_KEYS.length + "명(" + names.join("·") + ") 전체 선택";
    }
    if (els.multiPanel) {
      var note = els.multiPanel.querySelector(".multi-note");
      if (note) note.textContent = multiNoteText();
    }
  }

  function localEntry(chosen, text) {
    return {
      id: "local_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      message: text,
      source: chosen.source,
      sender: "dashboard",
      authenticatedSource: "dashboard",
      authKind: "session",
      target: chosen.target,
      repliedBy: null,
      replyAuthKind: null,
      readAt: null,
      readBy: null,
      readAuthKind: null,
      createdAt: new Date().toISOString(),
      repliedAt: null,
      reply: null,
      status: "sending",
      acked: false,
      local: true
    };
  }

  function multiItemRow(item) {
    var li = document.createElement("li");
    var stateClass =
      item.state === "sent"
        ? "sent"
        : item.state === "failed"
        ? "failed"
        : item.state === "unverified"
        ? "unverified"
        : "sending";
    li.className = "multi-result-item is-" + stateClass;
    var mark =
      item.state === "sent" ? "✓" : item.state === "failed" ? "✗" : item.state === "unverified" ? "?" : "…";
    li.appendChild(document.createTextNode(mark + " " + item.label));
    if (item.state === "sent") {
      var idNode = document.createElement("span");
      idNode.className = "multi-result-id";
      idNode.textContent = (item.msgId || "") + (item.duplicate ? " (중복 방지 재확인)" : "");
      li.appendChild(idNode);
    } else if (item.state === "failed" || item.state === "unverified") {
      var reason = document.createElement("span");
      reason.className = "multi-result-reason";
      reason.textContent =
        (item.state === "unverified" ? "결과 미확인 — " : "") + (item.error || "전송 실패");
      li.appendChild(reason);
    }
    return li;
  }

  function renderResult() {
    if (!els.multiResult) return;
    if (!multiBatch) {
      els.multiResult.hidden = true;
      if (els.multiRetry) els.multiRetry.hidden = true;
      return;
    }
    var items = multiBatch.items || [];
    var sent = items.filter(function (it) { return it.state === "sent"; });
    var failed = items.filter(function (it) { return it.state === "failed"; });
    var unverified = items.filter(function (it) { return it.state === "unverified"; });
    var retryable = failed.length + unverified.length;
    var busy = sending;
    els.multiResult.hidden = false;
    var summary;
    if (busy) {
      var done = sent.length + failed.length + unverified.length;
      summary = "전송 중… (" + done + "/" + items.length + "명 완료)";
    } else if (retryable === 0 && sent.length === items.length) {
      summary = "발송 완료 · 성공 " + sent.length + "명 (대상별 독립 메시지 ID)";
    } else if (sent.length === 0) {
      summary = "발송 실패 · 성공 0명";
      if (failed.length) summary += " · 실패 " + failed.length + "명";
      if (unverified.length) summary += " · 결과 미확인 " + unverified.length + "명";
    } else {
      summary = "부분 실패 · 성공 " + sent.length + "명";
      if (failed.length) summary += " · 실패 " + failed.length + "명";
      if (unverified.length) summary += " · 결과 미확인 " + unverified.length + "명";
    }
    els.multiResultSummary.textContent = summary;
    if (els.multiResultList) {
      els.multiResultList.textContent = "";
      items.forEach(function (item) {
        els.multiResultList.appendChild(multiItemRow(item));
      });
    }
    if (els.multiRetry) {
      els.multiRetry.hidden = !(retryable > 0 && !busy);
      els.multiRetry.disabled = busy;
      var label = unverified.length ? "실패·미확인 대상만 재시도" : "실패 대상만 재시도";
      els.multiRetry.textContent = label + " (" + retryable + "명)";
    }
  }

  function findPair(id) {
    for (var i = 0; i < feed.length; i += 1) {
      if (feed[i].id === id) return feed[i];
    }
    return null;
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
       *  muse_key/sender=muse→✨ 뮤즈, gemini_key/sender=gemini→♊ Gemini, agy_key/sender=agy→🛸 안티그래비티, vishing_key/sender=vishing→vishing — source 로 발신자를 추정하지 않습니다. 표시 규칙은 chat.js actorFor) */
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
      createdAt: raw.created_at || raw.createdAt || new Date().toISOString(),
      repliedAt: raw.replied_at || raw.repliedAt || null,
      reply: reply,
      status: raw.status || (reply ? "done" : "pending"),
      acked: !!raw.acked,
      meetingId: raw.meeting_id || raw.meetingId || null,
      topic: typeof raw.topic === "string" && raw.topic ? raw.topic : null,
      turnIndex: turnIndex,
      maxTurns: maxTurns,
      turnsLeft: turnsLeft,
      local: false
    };
  }

  function isValidPair(item) {
    return item && typeof item.id === "string" && typeof item.message === "string";
  }

  function load() {
    try {
      var parsed = JSON.parse(sessionStorage.getItem(FEED_KEY) || "[]");
      if (Array.isArray(parsed)) {
        feed = parsed.filter(isValidPair).map(function (item) {
          item.status = item.status || (item.reply ? "done" : "pending");
          item.acked = !!item.acked;
          item.local = false;
          return item;
        });
      }
    } catch (err) {
      feed = [];
    }
    try {
      var savedTarget = sessionStorage.getItem(TARGET_KEY);
      if (TARGETS[savedTarget] && !unavailableTarget(savedTarget)) targetKey = savedTarget;
    } catch (err) {
      /* 저장소를 읽을 수 없으면 기본 대상(muse)을 유지합니다. */
    }
  }

  function persist() {
    try {
      sessionStorage.setItem(FEED_KEY, JSON.stringify(feed.slice(-200)));
    } catch (err) {
      /* 저장 공간이 가득 차거나 차단되면 새로고침 복구를 보장할 수 없어 사용자에게 경고합니다. */
      markStorageFailure();
    }
    persistBatch();
  }

  function chipFor(pair) {
    if (PM.chat.isMeeting(pair)) return null;
    /* 서버가 기록한 수신 통로(target)를 먼저 봅니다. target 이 없는 레거시 항목만 수신 대상을 source 로 추정합니다(발신자 판정에는 쓰지 않음). */
    var targetKey = PM.chat.targetKey(pair.target);
    if (targetKey === "pickle") return { text: "🥒 피클AI에게", tone: "pickle" };
    if (targetKey === "chatgpt") return { text: "🤖 Codex에게", tone: "chatgpt" };
    if (targetKey === "dot") return { text: "🔵 닷에게", tone: "dot" };
    if (targetKey === "gemini") return { text: "♊ Gemini에게", tone: "gemini" };
    if (targetKey === "agy") return { text: "🛸 안티그래비티에게", tone: "agy" };
    if (targetKey === "vishing") return { text: "📞 vishing에게", tone: "vishing" };
    if (targetKey === "sryan") return { text: "🌿 피클(Sryan)에게", tone: "sryan" };
    if (targetKey === "muse") return { text: "✨ 메타 뮤즈에게", tone: "muse" };
    if (pair.source === TARGETS.pickle.source) return { text: "🥒 피클AI에게", tone: "pickle" };
    if (pair.source === "pickle") return { text: "🥒 피클AI에게", tone: "pickle" };
    if (pair.source === "sryan" || pair.source === "dashboard-sryan") return { text: "🌿 피클(Sryan)에게", tone: "sryan" };
    if (PM.chat.isChatgptSource(pair.source)) return { text: "🤖 Codex에게", tone: "chatgpt" };
    if (pair.source === "dot" || pair.source === "dashboard-dot") return { text: "🔵 닷에게", tone: "dot" };
    if (pair.source === "gemini" || pair.source === "dashboard-gemini") return { text: "♊ Gemini에게", tone: "gemini" };
    if (pair.source === "agy" || pair.source === "dashboard-agy") return { text: "🛸 안티그래비티에게", tone: "agy" };
    if (pair.source === "vishing" || pair.source === "dashboard-vishing") return { text: "📞 vishing에게", tone: "vishing" };
    if (pair.source === "agent-room") return { text: "🤝 회의", tone: "room" };
    if (pair.source === "agent-chat") return { text: "💬 채팅방", tone: "room" };
    return { text: "✨ 메타 뮤즈에게", tone: "muse" };
  }

  function render() {
    if (!mounted) return;
    var scroller = els.scroll;
    var nearBottom = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
    var pairs = feed.slice().sort(byCreatedAt);
    PM.chat.renderPairs(els.feed, pairs, { chip: chipFor });
    els.empty.hidden = pairs.length > 0;
    if (scroller && (nearBottom || firstRender)) scroller.scrollTop = scroller.scrollHeight;
    firstRender = false;
    updateStats();
  }

  function updateStats() {
    if (!mounted) return;
    var pending = 0;
    var replies = 0;
    feed.forEach(function (pair) {
      if (pair.reply) replies += 1;
      else if (pair.status !== "failed" && pair.status !== "unverified") pending += 1;
    });
    els.pending.textContent = String(pending);
    els.replies.textContent = String(replies);
    els.updated.textContent = lastCheckedAt ? PM.chat.timeLabel(lastCheckedAt) : "—";
    if (ctx) ctx.setPendingBadge(pending);
    renderRelay();
  }

  function renderRelay() {
    if (!mounted || !ctx) return;
    var relay = ctx.getRelayStatus() || { status: "unknown" };
    var info;
    if (relay.status === "ok") {
      info = { label: "정상", foot: "응답 " + (relay.latency || 0) + "ms" + (relay.checkedAt ? " · " + PM.chat.timeLabel(relay.checkedAt) : "") };
    } else if (relay.status === "warn") {
      info = { label: "지연", foot: "응답이 느립니다" };
    } else if (relay.status === "down") {
      info = { label: "연결 안 됨", foot: "주소·네트워크를 확인하세요" };
    } else {
      info = { label: "확인 중", foot: "서버에 연결하는 중" };
    }
    els.statRelay.textContent = info.label;
    els.statRelay.classList.toggle("is-error", relay.status === "down");
    els.statRelayFoot.textContent = info.foot;
  }

  function setSending(value) {
    sending = !!value;
    /* 전송 중에는 다중 체크박스·ALL·모드 토글·전송 버튼을 실제 disabled 로 잠급니다.
     * gate 가 꺼진 Gemini · 안티그래비티 체크박스는 전송과 무관하게 항상 disabled 를 유지합니다. */
    if (els.multiToggle) els.multiToggle.disabled = sending;
    if (els.multiAll) els.multiAll.disabled = sending;
    ALL_TARGET_KEYS.forEach(function (key) {
      var box = els.multiBoxes && els.multiBoxes[key];
      if (box) box.disabled = sending || gatedOff(key);
    });
    updateSendButton();
    if (!sending) updateMultiControls();
  }

  function updateCount() {
    var length = (els.input.value || "").length;
    els.count.textContent = length + " / " + MAX_TEXT;
    els.count.classList.toggle("is-near-limit", length > MAX_TEXT * 0.9);
  }

  function scheduleRefresh(delay) {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () {
      refreshTimer = null;
      refresh();
    }, delay);
  }

  async function refresh(options) {
    if (!ctx || !ctx.isSignedIn()) return;
    var manual = !!(options && options.manual);
    if (manual) {
      els.refresh.disabled = true;
      els.refresh.textContent = "불러오는 중";
    }
    try {
      var data = await ctx.api.replies();
      var items = data && Array.isArray(data.items) ? data.items : [];
      var fresh = [];
      items.forEach(function (raw) {
        var pair = findPair(raw.id);
        if (pair) {
          /* 답변 주체(replied_by/reply_auth_kind)와 발신자 기록을 서버 값으로 채웁니다. */
          if (!pair.sender && raw.sender) pair.sender = raw.sender;
          if (!pair.authKind && raw.auth_kind) pair.authKind = raw.auth_kind;
          if (!pair.target && raw.target) pair.target = raw.target;
          /* 읽음 기록(read_at/read_by/read_auth_kind)은 서버가 첫 읽음을 고정하므로
           * 이미 화면에 있는 항목(방금 보낸 pending·완료된 항목)에도 서버 값을 반영합니다. */
          if (raw.read_at) pair.readAt = raw.read_at;
          if (raw.read_by) pair.readBy = raw.read_by;
          if (raw.read_auth_kind) pair.readAuthKind = raw.read_auth_kind;
          if (!pair.reply && raw.reply) {
            pair.reply = raw.reply;
            pair.repliedAt = raw.replied_at || new Date().toISOString();
            pair.repliedBy = raw.replied_by || null;
            pair.replyAuthKind = raw.reply_auth_kind || null;
            pair.status = "done";
          }
        } else {
          var entry = normalize(raw);
          feed.push(entry);
          fresh.push(entry);
        }
      });
      lastCheckedAt = new Date();
      if (fresh.length) {
        ctx.announce(fresh.length + "건의 새 답변이 도착했습니다");
      }
      persist();
      render();
      await ackAll(items);
    } catch (err) {
      ctx.handleApiError(err, "답변을 불러오지 못했습니다");
    } finally {
      if (manual) {
        els.refresh.disabled = false;
        els.refresh.textContent = "새로고침";
      }
      updateStats();
    }
  }

  /* 화면에 띄운 답변은 즉시 ack — 서버의 "미확인 답변" 목록에서 빠집니다. */
  async function ackAll(items) {
    for (var i = 0; i < items.length; i += 1) {
      var id = items[i].id;
      try {
        await ctx.api.ack(id);
        var pair = findPair(id);
        if (pair) pair.acked = true;
      } catch (err) {
        if (err && err.status === 401) {
          ctx.handleApiError(err, "");
          return;
        }
        /* 404/409/네트워크 오류는 다음 폴링에서 다시 시도합니다. */
      }
    }
    persist();
    render();
  }

  /* 다중 발송: 대상별로 기존 POST /api/muse-chat/send 를 독립 호출(fan-out)합니다.
   * 한 대상이 실패해도 나머지는 계속 보내고, 성공/실패/결과 미확인을 대상별로 결과에 남깁니다.
   * 성공은 res.id 가 문자열로 있고 응답 target 이 요청 대상과 exact 일치할 때만 인정합니다.
   * 매 호출 전·후 isBatchActive(batch, startAccount) 로 검증해 401 세션 만료·로그아웃·계정 변경·
   * 임시 기록 지우기(clearTempRecords)로 batch 가 폐기되면 남은 대상 발송을 즉시 중단하고,
   * 늦게 도착한 in-flight 응답을 새 세션의 피드·상태·sessionStorage 에 반영하지 않고 조용히 종료합니다. */
  async function runBatchItems(batch, pendingItems, startAccount) {
    var account = startAccount || batch.account;
    for (var i = 0; i < pendingItems.length; i += 1) {
      var item = pendingItems[i];
      /* 호출 전 검증 — 이미 폐기된 batch 면 남은 대상은 발송하지 않습니다. */
      if (!isBatchActive(batch, account)) {
        return { aborted: true, reason: "inactive_before_call", index: i };
      }
      var entry = item.entryId ? findPair(item.entryId) : null;
      item.state = "sending";
      item.error = null;
      if (entry) {
        entry.status = "sending";
        entry.local = true;
      }
      persist();
      render();
      renderResult();
      var res = null;
      var sendErr = null;
      try {
        res = await ctx.api.send(batch.text, item.source, undefined, undefined, item.idemKey);
      } catch (err) {
        sendErr = err;
      }
      /* 응답·오류 도착 후 재검증 — 이 사이 401 만료·로그아웃·계정 변경·기록 지우기로 batch 가
       * 폐기됐으면 결과를 새 세션 피드/상태/sessionStorage 에 반영하지 않고 조용히 중단합니다. */
      if (!isBatchActive(batch, account)) {
        return { aborted: true, reason: "inactive_after_call", index: i };
      }
      if (sendErr) {
        if (sendErr.status === 401) {
          /* 401 세션 만료: handleApiError → signOut → reset() 이 batch 를 폐기합니다.
           * 이 항목과 남은 대상은 더 이상 보내지 않고 결과도 새 세션 상태에 남기지 않습니다. */
          ctx.handleApiError(sendErr, "");
          if (isBatchActive(batch, account)) {
            /* handleApiError 가 batch 를 폐기하지 않은 환경에서도 남은 발송을 중단하고 정리합니다. */
            for (var k = i; k < pendingItems.length; k += 1) {
              var left = pendingItems[k];
              if (left.state === "failed" || left.state === "sent") continue;
              left.state = "failed";
              left.error = "로그인이 만료되었습니다";
              var leftEntry = left.entryId ? findPair(left.entryId) : null;
              if (leftEntry) leftEntry.status = "failed";
            }
            persist();
            render();
            renderResult();
          }
          return { aborted: true, reason: "auth_expired", index: i };
        }
        item.state = "failed";
        item.error = (sendErr && sendErr.message) || "전송 실패";
        if (entry) entry.status = "failed";
      } else {
        var check = validateSendResponse(res, item);
        if (check.ok) {
          /* 같은 응답 ID 가 다른 대상 항목에 이미 쓰였으면 성공으로 인정하지 않습니다. */
          var clash = (batch.items || []).some(function (other) {
            return other !== item && other.state === "sent" && other.msgId === res.id;
          });
          if (clash) check = { ok: false, reason: "다른 대상과 같은 메시지 ID가 응답되었습니다" };
        }
        if (!check.ok) {
          item.state = "unverified";
          item.error = check.reason;
          item.msgId = null;
          item.duplicate = false;
          if (entry) {
            entry.status = "unverified";
            entry.local = true;
          }
        } else {
          item.state = "sent";
          item.msgId = res.id;
          item.duplicate = !!res.duplicate;
          if (entry) {
            /* refresh() 가 먼저 같은 서버 ID 행을 삽입했을 수 있으므로 병합합니다(중복 행 금지).
             * 서버 행의 read_at/read_by/reply/status 등 최신 필드는 보존합니다. */
            var target = adoptServerEntry(entry, res.id);
            if (res.target) target.target = res.target;
            if (!target.reply && res.status && target.status !== "done") target.status = res.status;
            item.entryId = target.id;
          }
        }
      }
      /* 반영 직후 재검증 — 그 사이 batch 가 폐기됐으면 저장·렌더를 생략합니다. */
      if (!isBatchActive(batch, account)) {
        return { aborted: true, reason: "inactive_after_apply", index: i };
      }
      persist();
      render();
      renderResult();
    }
    return { aborted: false };
  }

  /* 중단된 batch 정리 — 이미 다른 세션/새 batch 로 대체됐으면(폐기됐으면) 아무것도 건드리지 않습니다. */
  function settleAbortedBatch(batch, account) {
    if (multiBatch !== batch) return;
    if (!isBatchActive(batch, account)) {
      sending = false;
      discardBatch();
      setSending(false);
      updateCount();
      render();
      return;
    }
    sending = false;
    setSending(false);
    updateCount();
    persist();
    render();
    renderResult();
  }

  function leftoverCount(batch) {
    if (!batch || !Array.isArray(batch.items)) return 0;
    return batch.items.filter(function (it) {
      return it.state === "failed" || it.state === "unverified";
    }).length;
  }

  async function sendMulti() {
    var keys = selectedMultiKeys();
    if (!keys.length) {
      ctx.toast("다중 발송 대상이 없습니다. 대상을 1명 이상 선택하세요.", "error");
      return;
    }
    var text = (els.input.value || "").trim();
    if (!text) {
      els.input.focus();
      return;
    }
    if (text.length > MAX_TEXT) {
      ctx.toast("지시는 4,000자까지 보낼 수 있습니다.", "error");
      return;
    }

    /* 이전 batch 에 실패/결과 미확인 건이 남아 있으면 새 발송으로 묵시적으로 덮지 않습니다.
     * 사용자 확인을 받아야만 대체합니다(취소하면 이전 batch 를 그대로 두고 재시도 가능). */
    if (multiBatch) {
      if (ensureBatchAccount() && hasUnfinishedItems(multiBatch)) {
        var left = leftoverCount(multiBatch);
        var proceed = window.confirm(
          "이전 다중 발송에 실패·결과 미확인 " +
            left +
            "명이 남아 있습니다. 새 다중 발송으로 대체할까요? 대체하면 이전 건은 이 화면에서 재시도할 수 없습니다. (취소하면 이전 결과에서 계속 재시도할 수 있습니다)"
        );
        if (!proceed) {
          ctx.announce("새 다중 발송을 취소했습니다. 이전 결과에서 재시도하거나 임시 기록을 지우세요.");
          return;
        }
        discardBatch();
      }
    }

    /* 저장된 account/session 식별자와 현재 로그인 계정이 다르면 재사용하지 않고 폐기합니다. */
    var account = accountKey();
    if (!account) {
      ctx.showGate("로그인이 필요합니다.");
      return;
    }

    var batchId = "dashmulti-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
    var batch = { id: batchId, account: account, epoch: ++batchEpoch, text: text, createdAt: new Date().toISOString(), items: [] };
    keys.forEach(function (key) {
      var chosen = TARGETS[key];
      var entry = localEntry(chosen, text);
      feed.push(entry);
      batch.items.push({
        key: key,
        label: chosen.label,
        source: chosen.source,
        target: chosen.target,
        /* 대상별 독립 idempotency key — 재시도해도 같은 키라 서버가 중복 생성을 막습니다. */
        idemKey: batchId + "-" + key,
        entryId: entry.id,
        msgId: null,
        state: "queued",
        error: null,
        duplicate: false
      });
    });
    multiBatch = batch;
    els.input.value = "";
    setSending(true);
    updateCount();
    persist();
    render();
    renderResult();

    var run = await runBatchItems(batch, batch.items.slice(), account);
    if (run && run.aborted) {
      /* 401 만료·로그아웃·계정 변경·기록 지우기로 batch 가 폐기되면 남은 대상 발송을 중단하고
       * 새 세션 상태를 건드리지 않습니다. */
      settleAbortedBatch(batch, account);
      return;
    }
    if (multiBatch !== batch) return;

    setSending(false);
    updateCount();
    persist();
    render();
    renderResult();

    var sent = batch.items.filter(function (it) { return it.state === "sent"; });
    var unfinished = batch.items.filter(function (it) {
      return it.state === "failed" || it.state === "unverified";
    });
    if (!unfinished.length) {
      ctx.announce(batch.items.length + "명에게 지시를 보냈습니다");
    } else {
      var failedCount = batch.items.filter(function (it) { return it.state === "failed"; }).length;
      var unverifiedCount = unfinished.length - failedCount;
      ctx.toast(
        "일부 대상의 전송 결과를 확인하지 못했습니다 (성공 " +
          sent.length +
          (failedCount ? " · 실패 " + failedCount : "") +
          (unverifiedCount ? " · 결과 미확인 " + unverifiedCount : "") +
          "). 실패·미확인 대상만 다시 시도할 수 있어요.",
        "error"
      );
      ctx.announce(batch.items.length + "명 중 " + sent.length + "명에게 지시를 보냈습니다");
    }
    if (sent.length) scheduleRefresh(3000);
  }

  /* 부분 실패 뒤 실패/결과 미확인 대상만 재시도합니다.
   * 성공한 대상은 다시 호출하지 않고(0건), 기존과 같은 idempotency key 로 해당 대상만 다시 확인합니다. */
  async function retryFailed() {
    if (!ctx || sending || !multiBatch) return;
    if (!ctx.isSignedIn()) {
      ctx.showGate("로그인이 필요합니다.");
      return;
    }
    if (!ensureBatchAccount()) return;
    /* 로컬 batch 참조 — await 중 401·로그아웃·계정 변경·기록 지우기로 multiBatch 가 null 이 돼도
     * multiBatch.items 접근으로 TypeError 가 나지 않습니다. */
    var batch = multiBatch;
    var account = batch.account || accountKey();
    var failedItems = batch.items.filter(function (it) {
      return it.state === "failed" || it.state === "unverified";
    });
    if (!failedItems.length) return;
    setSending(true);
    failedItems.forEach(function (it) {
      it.state = "queued";
      it.error = null;
    });
    persist();
    renderResult();

    var run = await runBatchItems(batch, failedItems, account);
    if (run && run.aborted) {
      settleAbortedBatch(batch, account);
      return;
    }
    if (multiBatch !== batch) return;

    setSending(false);
    updateCount();
    persist();
    render();
    renderResult();

    var sent = batch.items.filter(function (it) { return it.state === "sent"; });
    var stillUnfinished = batch.items.filter(function (it) {
      return it.state === "failed" || it.state === "unverified";
    });
    if (!stillUnfinished.length) {
      ctx.announce("실패했던 " + failedItems.length + "명에게 다시 보내 모두 발송했습니다");
      if (sent.length) scheduleRefresh(3000);
    } else {
      ctx.toast("재시도 후에도 " + stillUnfinished.length + "명의 결과를 확인하지 못했습니다. 성공한 대상은 다시 보내지 않았습니다.", "error");
    }
  }

  async function send(event) {
    if (event) event.preventDefault();
    if (!ctx || sending) return;
    if (!ctx.isSignedIn()) {
      ctx.showGate("로그인이 필요합니다.");
      return;
    }
    if (multiMode) {
      await sendMulti();
      return;
    }
    /* gate 미활성 Gemini · 안티그래비티는 선택지에만 있고 전송하지 않습니다. */
    var selected = els.select ? els.select.value : targetKey;
    var blocked = unavailableTarget(selected);
    if (blocked) {
      ctx.toast(blocked.label + "는 " + blocked.note + " 상태라 릴레이로 보낼 수 없어요.", "error");
      return;
    }
    var text = (els.input.value || "").trim();
    if (!text) {
      els.input.focus();
      return;
    }
    if (text.length > MAX_TEXT) {
      ctx.toast("지시는 4,000자까지 보낼 수 있습니다.", "error");
      return;
    }
    var chosen = TARGETS[selected] || target();
    /* 단일 발송도 다중 발송과 같은 idempotency_key 정책을 사용합니다.
     * 직전 같은 지시(같은 대상·본문)가 미확인/실패로 남아 있으면 그 때의 키를 그대로 재사용해
     * 재전송이 서버에 중복 큐 항목을 만들지 않게 합니다. 성공하면 키를 폐기합니다. */
    var account = accountKey();
    var idemKey = "";
    if (account) {
      if (
        singlePending &&
        singlePending.account === account &&
        singlePending.text === text &&
        singlePending.source === chosen.source &&
        singlePending.target === chosen.target
      ) {
        idemKey = singlePending.idemKey;
      }
      if (!idemKey) {
        idemKey = "dashsingle-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
      }
    }
    var entry = {
      id: "local_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      message: text,
      source: chosen.source,
      /* 로그인 세션으로 보낸 지시: 서버가 sender="dashboard", auth_kind="session" 으로 기록합니다. */
      sender: "dashboard",
      authenticatedSource: "dashboard",
      authKind: "session",
      target: chosen.target,
      repliedBy: null,
      replyAuthKind: null,
      createdAt: new Date().toISOString(),
      repliedAt: null,
      reply: null,
      status: "sending",
      acked: false,
      local: true
    };
    if (account) {
      singlePending = {
        account: account,
        text: text,
        source: chosen.source,
        target: chosen.target,
        idemKey: idemKey,
        entryId: entry.id
      };
      persistSinglePending();
    }
    feed.push(entry);
    els.input.value = "";
    sending = true;
    setSending(true);
    updateCount();
    persist();
    render();

    try {
      var res = await ctx.api.send(text, chosen.source, undefined, undefined, idemKey);
      /* 다중 발송과 동일한 검증: 비어 있지 않은 문자열 res.id + 응답 target 이 요청 대상과 exact 일치.
       * 불일치(예: legacy 서버가 dashboard-gemini · dashboard-agy 를 그대로 반환)·누락은 성공으로 발표하지 않고
       * 결과 미확인(unverified) + 입력 복구 + 같은 idemKey 유지로 처리합니다. */
      var check = validateSendResponse(res, chosen);
      if (!check.ok) {
        entry.status = "unverified";
        entry.local = true;
        if (!els.input.value) {
          els.input.value = text;
          updateCount();
        }
        ctx.toast(check.reason + ". 서버 피드를 확인하세요.", "error");
      } else {
        /* refresh() 가 먼저 같은 서버 ID 행을 삽입한 경우 중복 행을 만들지 않고 병합합니다. */
        var merged = adoptServerEntry(entry, res.id);
        if (res.target) merged.target = res.target;
        if (!merged.reply && merged.status !== "done") merged.status = (res && res.status) || "pending";
        entry = merged;
        clearSinglePending();
        ctx.announce(chosen.label + "에게 지시를 보냈습니다");
        scheduleRefresh(3000);
      }
    } catch (err) {
      entry.status = "failed";
      entry.local = true;
      if (!els.input.value) els.input.value = text;
      ctx.handleApiError(err, "지시를 보내지 못했습니다");
    } finally {
      sending = false;
      setSending(false);
      updateCount();
      persist();
      render();
    }
  }

  function onTargetChange() {
    var value = els.select.value;
    var blocked = unavailableTarget(value);
    if (blocked) {
      /* disabled 선택지는 클릭으로는 고를 수 없고, 스크립트로 값이 바뀌어도 릴레이로 보내지 않습니다. */
      els.hint.textContent =
        blocked.icon + " " + blocked.label + " · " + blocked.note + " — " +
        (value === "gemini"
          ? "pm 서버 Gemini 인증·통로 배포와 worker 준비·E2E 확인 후 활성화됩니다"
          : value === "agy"
          ? "pm 서버 안티그래비티 인증·통로 배포와 worker 준비·E2E 확인 후 활성화됩니다"
          : "릴레이가 연결되어 있지 않아 보낼 수 없어요");
      return;
    }
    if (!TARGETS[value]) value = "muse";
    targetKey = value;
    try {
      sessionStorage.setItem(TARGET_KEY, value);
    } catch (err) {
      /* 무시 */
    }
    var chosen = target();
    els.input.placeholder = chosen.placeholder;
    els.hint.textContent = chosen.hint;
  }

  function init(context) {
    ctx = context;
    els.input = document.getElementById("dash-input");
    els.send = document.getElementById("dash-send");
    els.count = document.getElementById("dash-count");
    els.select = document.getElementById("target-select");
    els.hint = document.getElementById("dash-hint");
    els.targetField = document.getElementById("target-field");
    els.multiToggle = document.getElementById("multi-toggle");
    els.multiPanel = document.getElementById("multi-panel");
    els.multiAll = document.getElementById("multi-all");
    els.multiSummary = document.getElementById("multi-summary");
    els.multiResult = document.getElementById("multi-result");
    els.multiResultSummary = document.getElementById("multi-result-summary");
    els.multiResultList = document.getElementById("multi-result-list");
    els.multiRetry = document.getElementById("multi-retry");
    els.multiStorageWarning = document.getElementById("multi-storage-warning");
    els.multiBoxes = {};
    ALL_TARGET_KEYS.forEach(function (key) {
      var box = document.getElementById("multi-target-" + key);
      if (box) els.multiBoxes[key] = box;
    });
    els.form = document.getElementById("dash-composer");
    els.feed = document.getElementById("dash-feed");
    els.scroll = document.getElementById("dash-scroll");
    els.empty = document.getElementById("dash-empty");
    els.refresh = document.getElementById("dash-refresh");
    els.statRelay = document.getElementById("stat-relay");
    els.statRelayFoot = document.getElementById("stat-relay-foot");
    els.pending = document.getElementById("stat-pending");
    els.replies = document.getElementById("stat-replies");
    els.updated = document.getElementById("stat-updated");

    load();
    restoreSinglePending();
    restoreBatch();
    mounted = true;
    /* gate-off 기본값이면 Gemini · 안티그래비티 선택지·체크박스를 disabled 로, gate-on 이면 활성으로 맞춥니다. */
    applyGate();

    els.form.addEventListener("submit", send);
    els.select.addEventListener("change", onTargetChange);
    if (els.multiToggle) {
      els.multiToggle.addEventListener("click", function () {
        setMultiMode(!multiMode);
      });
    }
    if (els.multiAll) els.multiAll.addEventListener("click", toggleMultiAll);
    ACTIVE_KEYS.forEach(function (key) {
      var box = els.multiBoxes[key];
      if (box) box.addEventListener("change", updateMultiControls);
    });
    if (els.multiRetry) els.multiRetry.addEventListener("click", retryFailed);
    els.input.addEventListener("input", function () {
      updateCount();
      PM.util.autoGrow(els.input);
    });
    els.input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) send(event);
    });
    els.refresh.addEventListener("click", function () {
      refresh({ manual: true });
    });

    onTargetChange();
    updateMultiControls();
    updateCount();
    updateStorageWarning();
    render();

    poller = PM.createPoller(refresh, POLL_MS);  }

  function onShow() {
    if (!mounted) return;
    render();
    poller.start();
    poller.touch();
  }

  function onHide() {
    if (poller) poller.stop();
  }

  function reset() {
    feed = [];
    lastCheckedAt = null;
    firstRender = true;
    multiBatch = null;
    singlePending = null;
    /* 폐기 세대 증가 — in-flight 응답이 새 세션 상태·sessionStorage 로 되살아나지 않게 합니다. */
    batchEpoch += 1;
    sending = false;
    clearSinglePending();
    removeMultiStorage();
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    try {
      sessionStorage.removeItem(FEED_KEY);
    } catch (err) {
      /* 무시 */
    }
    if (mounted) {
      setSending(false);
      renderResult();
      render();
    } else {
      renderResult();
    }
  }

  PM.dashboard = {
    init: init,
    onShow: onShow,
    onHide: onHide,
    reset: reset,
    refresh: refresh,
    updateStats: updateStats,
    /* 읽기 전용 gate 상태 노출(테스트·진단용). 값 변경은 소스 상수 GEMINI_TARGET_READY · AGY_TARGET_READY 로만 합니다. */
    geminiTargetReady: function () {
      return GEMINI_TARGET_READY;
    },
    agyTargetReady: function () {
      return AGY_TARGET_READY;
    }
  };
})();
