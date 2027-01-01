/*
 * 작업 상태 이벤트 리듀서 (순수 함수 · DOM/네트워크 의존 없음 · front-only mock).
 *
 * 목적
 *  - "도식도는 단계가 바뀔 때만 기록" 설계를 실제 backend 없이 합성 이벤트로 검증합니다.
 *  - 이 파일은 화면을 그리지 않고, 서버 호출·모델 호출·저장을 하지 않습니다(메모리 상태만 반환).
 *  - 실제 운영 backend/Render/키/권한/기존 기록은 이 PR에서 변경하지 않습니다.
 *
 * 이벤트 스키마 (validateEvent — 엄격 검증)
 *   { task_id, stage, source_message_id, updated_at, reason?, idempotency_key? }
 *   - task_id           : string 필수(숫자·객체 등 타입 강제 변환 금지). 형식 ^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$
 *   - stage             : 화이트리스트 중 하나 — STAGES = 접수 | 계획 | 진행 | 검수 | 보류 | 완료 | 실패
 *   - source_message_id : string 필수. 메시지 ID 형식 ^msg_[A-Za-z0-9_-]{1,124}$ (최대 128자)
 *   - updated_at        : ISO 8601 + 타임존 필수(Z 또는 ±HH:MM). 타임존 없는 문자열은 거부.
 *                         저장은 UTC ISO(canonical) · 표시는 KST(UTC+9)
 *   - reason            : 짧은 근거(선택, 최대 200자)
 *   - idempotency_key   : 중복 방지 키(선택, 최대 128자). 없으면 task_id|stage|updated_at 로 대체
 *   - step_order        : 작업 계획 단계 번호(선택, 1 이상 정수). 있으면 그 계획 단계의 실제 상태·근거로만 쓰이고
 *                         task.steps[step_order] 별도 맵에 유지됩니다(task.stage 는 task-level 이벤트만 갱신).
 *                         (계획 단계 정의는 assets/taskflow.js — 여기서는 명시 값 통과·기록만)
 *
 * 리듀서 규칙 (applyEvent — 입력 상태를 변형하지 않고 새 상태를 반환)
 *   (a) 같은 task_id + 같은 stage 반복 수신 → 이력/알림/기록 0 (noop-same-stage).
 *       비교 범위는 상태 수준별로 분리합니다: task-level(step_order 없음)은 task 전체 stage 끼리,
 *       단계(step_order 숫자)는 그 단계의 현재 상태 끼리 비교합니다(다른 단계의 같은 stage 는 전이로 기록).
 *       단, 별도 watermark meta(state.meta.watermarks[task_id] = 최대 관측 updated_at)만 전진시킵니다.
 *       예: 진행 10:00 수용 → 진행 10:10 no-op(watermark 10:10) → 검수 10:05 도착 시 더 오래된
 *       이벤트로 거부(noop-stale, 이력/알림 0).
 *   (b) 이미 기록된(recorded) 이벤트의 idempotency_key 와 같은 key 가 오면 내용(task_id/stage/시각)이
 *       달라도 무시합니다(noop-duplicate, 저장·watermark 변경 0).
 *       중복 판정은 "기록된 이벤트의 key 집합" 기준입니다. no-op 또는 rejected 로 끝난 이벤트의 key 는
 *       집합에 넣지 않으므로, 같은 key 라도 기록된 적이 없으면 이후 조건에서 다시 평가됩니다.
 *   (c) 순서 역전: watermark(최대 관측 updated_at) 와 같거나 이전 시각의 다른 stage 이벤트 →
 *       무시(noop-stale, 이력에도 남기지 않음)
 *   (d) 재시도 허용: 실패 → 진행/계획/접수/검수 등 다른 stage 는 정상 전이로 기록
 *   (e) 보류 → 진행 등 복귀 전이 허용
 *   (f) 서로 다른 task_id 는 완전히 독립(한 작업의 이벤트가 다른 작업 상태를 바꾸지 않음)
 *   (g) stage 가 실제로 바뀐 전이에서만 이력 1줄 + 알림 1건 기록(recorded)
 *   (h) 완료(종료 상태)는 범위별로 분리합니다.
 *       - task-level(step_order 없음) stage 가 완료면 모든 후속 전이를 차단(noop-terminal, terminalScope "task").
 *       - 단계(step_order 숫자)의 완료는 그 단계만 terminal — 같은 단계의 다른 stage 만 차단(terminalScope "step").
 *         다른 단계(step_order=2 등)나 task-level 완료(step_order null) 전이는 막지 않습니다.
 *       - 단계 완료만으로 task 전체 stage(task.stage)는 완료가 되지 않습니다(step 완료 ≠ task 완료).
 *   (i) 허용 외 stage·필수 필드 누락·형식 오류·타임존 없는 시각은 거부(rejected, 상태 변경 없음)
 *   (j) 기존 task 에 다른 source_message_id 가 오면 rejected(명시적 연관 왜곡 방지, 상태 변경 없음)
 *
 * 프로토타입 오염 안전
 *  - tasks / seenKeys / meta.watermarks 는 모두 Object.create(null) 맵으로만 만들고
 *    모든 조회는 Object.prototype.hasOwnProperty.call 로 합니다. "__proto__" 같은 키는 ID 형식에서도 거부됩니다.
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

  /* 엄격한 ID 형식: task_id 는 영숫자로 시작, 영숫자/._:- 만 허용(공백·__proto__ 등 거부) */
  var TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  /* 지시 메시지 ID 형식: msg_ + 영숫자/_/- (최대 128자) */
  var MESSAGE_ID_PATTERN = /^msg_[A-Za-z0-9_-]{1,124}$/;
  /* ISO 8601 시각 + 타임존(Z 또는 ±HH:MM) 필수 */
  var TIMESTAMP_PATTERN =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/;

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  function hasOwn(map, key) {
    return !!map && Object.prototype.hasOwnProperty.call(map, key);
  }

  function createMap() {
    return Object.create(null);
  }

  function copyMap(map) {
    var next = createMap();
    if (map) {
      Object.keys(map).forEach(function (key) {
        next[key] = map[key];
      });
    }
    return next;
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

  /* UTC ISO 정규화. 타임존이 포함된 ISO 8601 문자열만 허용, 그 외는 null. */
  function canonicalUtc(value) {
    if (typeof value !== "string") return null;
    if (!TIMESTAMP_PATTERN.test(value)) return null;
    var ms = Date.parse(value);
    if (!isFinite(ms)) return null;
    return new Date(ms).toISOString();
  }

  function validateEvent(raw) {
    var errors = [];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, errors: ["event must be an object"] };
    }

    var taskId = raw.task_id;
    if (typeof taskId !== "string") errors.push("task_id must be a string");
    else if (taskId.length > MAX_ID_LENGTH) errors.push("task_id is too long");
    else if (!TASK_ID_PATTERN.test(taskId)) errors.push("task_id has invalid format");

    var stage = typeof raw.stage === "string" ? raw.stage : "";
    if (!stage.trim()) errors.push("stage is required");
    else if (stage !== stage.trim()) errors.push("stage has leading/trailing whitespace");
    else if (STAGES.indexOf(stage) === -1) errors.push("stage is not allowed: " + stage);

    var sourceMessageId = raw.source_message_id;
    if (typeof sourceMessageId !== "string") {
      errors.push("source_message_id must be a string");
    } else if (sourceMessageId.length > MAX_ID_LENGTH) {
      errors.push("source_message_id is too long");
    } else if (!MESSAGE_ID_PATTERN.test(sourceMessageId)) {
      errors.push("source_message_id has invalid format (must be msg_...)");
    }

    var updatedAt = canonicalUtc(raw.updated_at);
    if (!updatedAt) {
      errors.push("updated_at must be ISO 8601 with timezone (Z or ±HH:MM)");
    }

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

    var rawStepOrder = raw.step_order;
    var stepOrder = null;
    if (rawStepOrder !== undefined && rawStepOrder !== null) {
      if (
        typeof rawStepOrder !== "number" ||
        !isFinite(rawStepOrder) ||
        Math.floor(rawStepOrder) !== rawStepOrder ||
        rawStepOrder < 1 ||
        rawStepOrder > 999
      ) {
        errors.push("step_order must be a positive integer (1-999)");
      } else {
        stepOrder = rawStepOrder;
      }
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
        step_order: stepOrder,
        idempotency_key:
          key ||
          taskId +
            "|" +
            stage +
            "|" +
            (stepOrder === null ? "" : "step" + stepOrder + "|") +
            updatedAt
      }
    };
  }

  function createState() {
    return {
      /* 프로토타입 없는 맵(__proto__ 등 오염 안전) */
      tasks: createMap(),
      seenKeys: createMap(),
      meta: { watermarks: createMap() },
      appliedCount: 0,
      notifiedCount: 0,
      history: []
    };
  }

  function watermarksOf(state) {
    if (!state || !state.meta || !state.meta.watermarks) return createMap();
    return state.meta.watermarks;
  }

  /* task 별 최대 관측 updated_at(watermark). 없으면 null. */
  function watermarkFor(state, taskId) {
    if (!state || typeof taskId !== "string") return null;
    var watermarks = watermarksOf(state);
    if (!hasOwn(watermarks, taskId)) return null;
    var value = watermarks[taskId];
    return typeof value === "string" ? value : null;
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

  function rejectedResult(state, errors) {
    return {
      ok: false,
      applied: false,
      action: "rejected",
      errors: errors,
      state: state,
      historyLine: null,
      notification: null
    };
  }

  /* 이벤트 1건 적용 — 순수 함수. state 는 절대 변형하지 않습니다. */
  function applyEvent(state, rawEvent) {
    var base = state && state.tasks ? state : createState();
    var checked = validateEvent(rawEvent);
    if (!checked.ok) {
      return rejectedResult(base, checked.errors);
    }
    var ev = checked.event;
    var key = ev.idempotency_key;
    var nextMs = Date.parse(ev.updated_at);

    /* (b) 이미 기록된 idempotency_key 와 같은 key → 내용이 달라도 무시(상태 변경 0) */
    var seenKeys = base.seenKeys || createMap();
    if (hasOwn(seenKeys, key)) {
      return noopResult(base, "noop-duplicate", checked, { duplicateOf: seenKeys[key] });
    }

    var tasks = base.tasks || createMap();
    var existing = hasOwn(tasks, ev.task_id) ? tasks[ev.task_id] : null;
    var previousWatermark = watermarkFor(base, ev.task_id);
    var wmMs = previousWatermark
      ? Date.parse(previousWatermark)
      : existing
        ? Date.parse(existing.updated_at)
        : NaN;

    if (existing) {
      /* (j) 기존 task 에 다른 source_message_id → 명시적 연관 왜곡 방지: reject(상태 변경 0) */
      if (existing.source_message_id !== ev.source_message_id) {
        return rejectedResult(base, [
          "source_message_id does not match existing task " + ev.task_id
        ]);
      }
    }

    /* 상태 수준 분리: step_order 없음 = task-level(전체 작업 상태), step_order 숫자 = 그 단계 상태 */
    var evStep = ev.step_order === undefined ? null : ev.step_order;
    var existingTaskStage =
      existing && typeof existing.stage === "string" ? existing.stage : null;
    var existingSteps = existing && existing.steps ? existing.steps : createMap();
    var existingStepState =
      existing && evStep !== null && hasOwn(existingSteps, String(evStep))
        ? existingSteps[String(evStep)]
        : null;
    var previousStage =
      evStep === null
        ? existingTaskStage
        : existingStepState
          ? existingStepState.stage
          : null;

    if (existing) {
      /* (a) 같은 수준 안에서 같은 stage 반복 → 이력/알림 0. watermark(최대 관측 시각)만 전진.
       *     task-level 은 task 전체 stage 끼리, 단계는 그 단계 상태 끼리 비교합니다. */
      var sameStage =
        evStep === null
          ? existingTaskStage === ev.stage
          : !!(existingStepState && existingStepState.stage === ev.stage);
      if (sameStage) {
        if (isFinite(nextMs) && (!isFinite(wmMs) || nextMs > wmMs)) {
          var advanced = copyMap(watermarksOf(base));
          advanced[ev.task_id] = ev.updated_at;
          var watermarkState = {
            tasks: base.tasks,
            seenKeys: base.seenKeys,
            meta: { watermarks: advanced },
            appliedCount: base.appliedCount,
            notifiedCount: base.notifiedCount,
            history: base.history
          };
          return noopResult(watermarkState, "noop-same-stage", checked, {
            watermark: ev.updated_at
          });
        }
        return noopResult(base, "noop-same-stage", checked, {
          watermark: previousWatermark || existing.updated_at
        });
      }

      /* (h) 종료(완료) 가드 — task-level 완료만 전체 차단, 단계 완료는 그 단계에만 적용 */
      if (existingTaskStage !== null && TERMINAL_STAGES[existingTaskStage] === true) {
        return noopResult(base, "noop-terminal", checked, { terminalScope: "task" });
      }
      if (
        evStep !== null &&
        existingStepState &&
        TERMINAL_STAGES[existingStepState.stage] === true
      ) {
        return noopResult(base, "noop-terminal", checked, {
          terminalScope: "step",
          step_order: evStep
        });
      }

      /* (c) 순서 역전: watermark(최대 관측 시각)와 같거나 이전이면 이력 없이 무시 */
      if (isFinite(wmMs) && nextMs <= wmMs) {
        return noopResult(base, "noop-stale", checked);
      }
    }

    /* (g) stage 전이 → 이력 1줄 + 알림 1건 */
    var line = {
      task_id: ev.task_id,
      stage: ev.stage,
      previous_stage: previousStage,
      from_stage: previousStage,
      scope: evStep === null ? "task" : "step",
      source_message_id: existing && existing.source_message_id
        ? existing.source_message_id
        : ev.source_message_id,
      event_source_message_id: ev.source_message_id,
      updated_at: ev.updated_at,
      updated_kst: ev.updated_kst,
      reason: ev.reason,
      step_order: evStep,
      idempotency_key: key
    };
    var history = existing ? existing.history.concat([line]) : [line];

    /* 단계별 상태 맵(step_order 숫자) — task-level stage 와 별도 유지 */
    var nextSteps = existingSteps;
    if (evStep !== null) {
      nextSteps = copyMap(existingSteps);
      nextSteps[String(evStep)] = {
        step_order: evStep,
        stage: ev.stage,
        reason: ev.reason,
        updated_at: ev.updated_at,
        updated_kst: ev.updated_kst,
        event_source_message_id: ev.source_message_id,
        first_recorded_at: existingStepState
          ? existingStepState.first_recorded_at
          : ev.updated_at,
        terminal: TERMINAL_STAGES[ev.stage] === true
      };
    }

    /* task 전체 stage 는 step_order 없는 task-level 이벤트만 갱신 — 단계 완료로 task 완료가 되지 않음 */
    var task = {
      task_id: ev.task_id,
      source_message_id: line.source_message_id,
      stage: evStep === null ? ev.stage : existingTaskStage,
      stage_updated_at:
        evStep === null
          ? ev.updated_at
          : existing && existing.stage_updated_at
            ? existing.stage_updated_at
            : null,
      stage_updated_kst:
        evStep === null
          ? ev.updated_kst
          : existing && existing.stage_updated_kst
            ? existing.stage_updated_kst
            : null,
      stage_reason:
        evStep === null
          ? ev.reason
          : existing && typeof existing.stage_reason === "string"
            ? existing.stage_reason
            : "",
      current_stage: ev.stage,
      current_step_order: evStep,
      reason: ev.reason,
      updated_at: ev.updated_at,
      updated_kst: ev.updated_kst,
      last_step_order: evStep,
      steps: nextSteps,
      first_recorded_at: existing ? existing.first_recorded_at : ev.updated_at,
      history: history
    };
    var nextTasks = copyMap(tasks);
    nextTasks[ev.task_id] = task;
    var nextSeen = copyMap(seenKeys);
    nextSeen[key] = ev.task_id;
    var nextWatermarks = copyMap(watermarksOf(base));
    if (!isFinite(wmMs) || nextMs > wmMs) {
      nextWatermarks[ev.task_id] = ev.updated_at;
    }
    var nextState = {
      tasks: nextTasks,
      seenKeys: nextSeen,
      meta: { watermarks: nextWatermarks },
      appliedCount: base.appliedCount + 1,
      notifiedCount: base.notifiedCount + 1,
      history: base.history.concat([line])
    };
    var notification = {
      task_id: ev.task_id,
      stage: ev.stage,
      previous_stage: previousStage,
      scope: evStep === null ? "task" : "step",
      updated_at: ev.updated_at,
      updated_kst: ev.updated_kst,
      reason: ev.reason,
      step_order: evStep,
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
    var wanted = sourceMessageId.trim();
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
    watermarkFor: watermarkFor,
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
