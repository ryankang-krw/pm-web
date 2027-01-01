/*
 * 작업 상태 이벤트 리듀서 (순수 함수 · DOM/네트워크 의존 없음 · front-only mock).
 *
 * 목적
 *  - "도식도는 단계가 바뀔 때만 기록" 설계를 실제 backend 없이 합성 이벤트로 검증합니다.
 *  - 이 파일은 화면을 그리지 않고, 서버 호출·모델 호출·저장을 하지 않습니다(메모리 상태만 반환).
 *  - 실제 운영 backend/Render/키/권한/기존 기록은 이 PR에서 변경하지 않습니다.
 *
 * 이벤트 스키마 (validateEvent)
 *   { task_id, stage, source_message_id, updated_at, reason?, idempotency_key? }
 *   - task_id           : 명시적 작업 ID (비어 있지 않은 문자열, 최대 128자)
 *   - stage             : 화이트리스트 중 하나 — STAGES = 접수 | 계획 | 진행 | 검수 | 보류 | 완료 | 실패
 *   - source_message_id : 원래 지시 메시지 ID (예: msg_..., 비어 있지 않은 문자열)
 *   - updated_at        : 갱신 시각(ISO 8601). 저장은 UTC ISO(canonical) · 표시는 KST(UTC+9)
 *   - reason            : 짧은 근거(선택, 최대 200자)
 *   - idempotency_key   : 중복 방지 키(선택, 최대 128자). 없으면 task_id|stage|updated_at 로 대체
 *
 * 리듀서 규칙 (applyEvent — 입력 상태를 변형하지 않고 새 상태를 반환)
 *   (a) 같은 task_id + 같은 stage 반복 수신 → 저장/알림 0 (noop-same-stage, 상태 객체 동일)
 *   (b) 이미 처리한 idempotency_key(또는 파생 키) 재수신 → 무시 (noop-duplicate, 저장 0)
 *   (c) 순서 역전: 이미 기록된 updated_at 보다 같거나 이전 시각의 다른 stage 이벤트 → 무시 (noop-stale, 이력에도 남기지 않음)
 *   (d) 재시도 허용: 실패 → 진행/계획/접수/검수 등 다른 stage 는 정상 전이로 기록
 *   (e) 보류 → 진행 등 복귀 전이 허용
 *   (f) 서로 다른 task_id 는 완전히 독립(한 작업의 이벤트가 다른 작업 상태를 바꾸지 않음)
 *   (g) stage 가 실제로 바뀐 전이에서만 이력 1줄 + 알림 1건 기록
 *   (h) 완료는 종료 상태 — 완료 이후의 다른 stage 이벤트는 기록하지 않음(noop-terminal)
 *   (i) 허용 외 stage·필수 필드 누락·잘못된 시각은 거부(rejected, 상태 변경 없음)
 *
 * 명시 기록만 사용
 *  - 이 모듈은 지시/회신 본문(text)에서 stage 를 추정하지 않습니다.
 *  - 상태 이벤트가 없는 지시는 UI 에서 그대로 '진척 미보고'입니다(explicitProgressFor → null).
 */
(function (root) {
  "use strict";

  var STAGES = ["접수", "계획", "진행", "검수", "보류", "완료", "실패"];
  var TERMINAL_STAGES = { "완료": true };
  var MAX_ID_LENGTH = 128;
  var MAX_REASON_LENGTH = 200;
  var KST_OFFSET_MS = 9 * 60 * 60 * 1000;

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function normalizeId(value) {
    return String(value == null ? "" : value).trim();
  }

  function pad(value) {
    return value < 10 ? "0" + value : String(value);
  }

  /* UTC ISO 저장 + KST 표시: "YYYY-MM-DD HH:mm KST" (브라우저 로컬 시간대와 무관) */
  function kstLabel(value) {
    if (!value) return "";
    var date = value instanceof Date ? value : new Date(value);
    var ms = date.getTime();
    if (!isFinite(ms)) return "";
    var kst = new Date(ms + KST_OFFSET_MS);
    return (
      kst.getUTCFullYear() +
      "-" +
      pad(kst.getUTCMonth() + 1) +
      "-" +
      pad(kst.getUTCDate()) +
      " " +
      pad(kst.getUTCHours()) +
      ":" +
      pad(kst.getUTCMinutes()) +
      " KST"
    );
  }

  /* UTC ISO 정규화. 파싱 불가·비문자열은 null. */
  function canonicalUtc(value) {
    if (typeof value !== "string" || !value.trim()) return null;
    var ms = Date.parse(value.trim());
    if (!isFinite(ms)) return null;
    return new Date(ms).toISOString();
  }

  function validateEvent(raw) {
    var errors = [];
    if (!raw || typeof raw !== "object") {
      return { ok: false, errors: ["event must be an object"] };
    }
    var taskId = normalizeId(raw.task_id);
    if (!taskId) errors.push("task_id is required");
    else if (taskId.length > MAX_ID_LENGTH) errors.push("task_id is too long");

    var stage = typeof raw.stage === "string" ? raw.stage.trim() : "";
    if (!stage) errors.push("stage is required");
    else if (STAGES.indexOf(stage) === -1) errors.push("stage is not allowed: " + stage);

    var sourceMessageId = normalizeId(raw.source_message_id);
    if (!sourceMessageId) errors.push("source_message_id is required");
    else if (sourceMessageId.length > MAX_ID_LENGTH) errors.push("source_message_id is too long");

    var updatedAt = canonicalUtc(raw.updated_at);
    if (!updatedAt) errors.push("updated_at must be a valid ISO 8601 datetime");

    var reason = raw.reason === undefined || raw.reason === null ? "" : raw.reason;
    if (typeof reason !== "string") errors.push("reason must be a string");
    else {
      reason = reason.replace(/\s+/g, " ").trim();
      if (reason.length > MAX_REASON_LENGTH) errors.push("reason is too long");
    }

    var key = raw.idempotency_key === undefined || raw.idempotency_key === null
      ? ""
      : raw.idempotency_key;
    if (typeof key !== "string") errors.push("idempotency_key must be a string");
    else {
      key = key.trim();
      if (key.length > MAX_ID_LENGTH) errors.push("idempotency_key is too long");
    }

    if (errors.length) return { ok: false, errors: errors };
    return {
      ok: true,
      event: {
        task_id: taskId,
        stage: stage,
        source_message_id: sourceMessageId,
        updated_at: updatedAt,
        updated_kst: kstLabel(updatedAt),
        reason: reason,
        idempotency_key: key || taskId + "|" + stage + "|" + updatedAt
      }
    };
  }

  function createState() {
    return { tasks: {}, seenKeys: {}, appliedCount: 0, notifiedCount: 0, history: [] };
  }

  function noopResult(state, action, checked, extra) {
    var out = {
      ok: true,
      applied: false,
      action: action,
      state: state,
      historyLine: null,
      notification: null
    };
    if (checked && checked.event) out.event = checked.event;
    if (extra) {
      Object.keys(extra).forEach(function (key) {
        out[key] = extra[key];
      });
    }
    return out;
  }

  /* 이벤트 1건 적용 — 순수 함수. state 는 절대 변형하지 않습니다. */
  function applyEvent(state, rawEvent) {
    var base = state && state.tasks ? state : createState();
    var checked = validateEvent(rawEvent);
    if (!checked.ok) {
      return {
        ok: false,
        applied: false,
        action: "rejected",
        errors: checked.errors,
        state: base,
        historyLine: null,
        notification: null
      };
    }
    var ev = checked.event;
    var key = ev.idempotency_key;

    /* (b) 같은 idempotency_key 중복 → 무시 */
    if (Object.prototype.hasOwnProperty.call(base.seenKeys, key)) {
      return noopResult(base, "noop-duplicate", checked, { duplicateOf: base.seenKeys[key] });
    }

    var existing = Object.prototype.hasOwnProperty.call(base.tasks, ev.task_id)
      ? base.tasks[ev.task_id]
      : null;

    if (existing) {
      /* (a) 같은 task_id + 같은 stage 반복 → 저장/알림 0 */
      if (existing.stage === ev.stage) {
        return noopResult(base, "noop-same-stage", checked);
      }
      /* (h) 완료(종료 상태) 이후 다른 stage → 무시 */
      if (TERMINAL_STAGES[existing.stage] === true) {
        return noopResult(base, "noop-terminal", checked);
      }
      /* (c) 순서 역전: 이미 더 최신(또는 같은) 시각의 기록이 있으면 이력 없이 무시 */
      var prevMs = Date.parse(existing.updated_at);
      var nextMs = Date.parse(ev.updated_at);
      if (isFinite(prevMs) && nextMs <= prevMs) {
        return noopResult(base, "noop-stale", checked);
      }
    }

    /* (g) stage 전이 → 이력 1줄 + 알림 1건 */
    var line = {
      task_id: ev.task_id,
      stage: ev.stage,
      previous_stage: existing ? existing.stage : null,
      from_stage: existing ? existing.stage : null,
      source_message_id: existing && existing.source_message_id
        ? existing.source_message_id
        : ev.source_message_id,
      event_source_message_id: ev.source_message_id,
      updated_at: ev.updated_at,
      updated_kst: ev.updated_kst,
      reason: ev.reason,
      idempotency_key: key
    };
    var history = existing ? existing.history.concat([line]) : [line];
    var task = {
      task_id: ev.task_id,
      source_message_id: line.source_message_id,
      stage: ev.stage,
      reason: ev.reason,
      updated_at: ev.updated_at,
      updated_kst: ev.updated_kst,
      first_recorded_at: existing ? existing.first_recorded_at : ev.updated_at,
      history: history
    };
    var nextTasks = {};
    Object.keys(base.tasks).forEach(function (taskId) {
      nextTasks[taskId] = base.tasks[taskId];
    });
    nextTasks[ev.task_id] = task;
    var nextSeen = {};
    Object.keys(base.seenKeys).forEach(function (seenKey) {
      nextSeen[seenKey] = base.seenKeys[seenKey];
    });
    nextSeen[key] = ev.task_id;
    var nextState = {
      tasks: nextTasks,
      seenKeys: nextSeen,
      appliedCount: base.appliedCount + 1,
      notifiedCount: base.notifiedCount + 1,
      history: base.history.concat([line])
    };
    var notification = {
      task_id: ev.task_id,
      stage: ev.stage,
      previous_stage: existing ? existing.stage : null,
      updated_at: ev.updated_at,
      updated_kst: ev.updated_kst,
      reason: ev.reason,
      source_message_id: line.source_message_id
    };
    return {
      ok: true,
      applied: true,
      action: "recorded",
      event: ev,
      state: nextState,
      historyLine: line,
      notification: notification
    };
  }

  /* 여러 이벤트를 순서대로 적용(각 결과 포함). */
  function applyBatch(state, events) {
    var current = state && state.tasks ? state : createState();
    var results = [];
    (events || []).forEach(function (event) {
      var result = applyEvent(current, event);
      results.push(result);
      current = result.state;
    });
    return { state: current, results: results };
  }

  /*
   * 명시 기록만 조회: 원래 지시 ID(source_message_id)에 연결된 명시적 상태 이벤트가 있으면 그 작업 상태를,
   * 없으면 null 을 돌려줍니다. 지시/회신 본문에서 stage 를 추정하지 않습니다(없으면 UI 는 '진척 미보고').
   */
  function explicitProgressFor(state, sourceMessageId) {
    if (!state || !state.tasks || !isNonEmptyString(sourceMessageId)) return null;
    var wanted = normalizeId(sourceMessageId);
    var matches = [];
    Object.keys(state.tasks).forEach(function (taskId) {
      var task = state.tasks[taskId];
      var linked = task.source_message_id === wanted;
      if (!linked && task.history) {
        linked = task.history.some(function (line) {
          return line.event_source_message_id === wanted;
        });
      }
      if (linked) matches.push(task);
    });
    if (!matches.length) return null;
    matches.sort(function (a, b) {
      var am = Date.parse(a.updated_at);
      var bm = Date.parse(b.updated_at);
      return (isFinite(bm) ? bm : 0) - (isFinite(am) ? am : 0);
    });
    return matches;
  }

  var api = {
    STAGES: STAGES.slice(),
    TERMINAL_STAGES: Object.keys(TERMINAL_STAGES),
    MAX_ID_LENGTH: MAX_ID_LENGTH,
    MAX_REASON_LENGTH: MAX_REASON_LENGTH,
    validateEvent: validateEvent,
    createState: createState,
    applyEvent: applyEvent,
    applyBatch: applyBatch,
    explicitProgressFor: explicitProgressFor,
    kstLabel: kstLabel,
    canonicalUtc: canonicalUtc
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  var globalObject = typeof window !== "undefined" ? window : root;
  if (globalObject) {
    var PM = (globalObject.PM = globalObject.PM || {});
    PM.taskEvents = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
