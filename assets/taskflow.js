/*
 * 실제 업무 작업 단계(flow) 모델 + 뷰 — front-only · 읽기 전용 · 추정 금지.
 *
 * Ryan 정정(msg_1800e50575cb47f5b0b9): "작업 flow" 는 지시/읽음/답변 시간이 아니라
 * "어떻게 작업할지 정해진 실제 업무 단계"입니다.
 *
 * 이 파일이 다루는 것
 *  - 작업 계획(plan): 명시 task_id · source_message_id, 순서(order) · label · 담당(assignee) 단계 목록.
 *  - 단계별 실제 상태/변경 시간(KST)/근거: PR #10 순수 리듀서(PM.taskEvents)에 명시적으로 기록된
 *    단계 이벤트만 사용합니다. 이벤트가 없는 단계는 '미보고'로 남습니다(추정·가짜 stage·임의 % 없음).
 *  - 단계 전이 시에만 이벤트 기록 · idempotency · 순서 역전 무시 · 완료 종료는 PM.taskEvents 규칙을 그대로 씁니다.
 *  - 향후 상태 이벤트 도식(stage diagram) 자리: 보고된 단계 이벤트가 있으면 채우고, 없으면 placeholder 만 표시합니다.
 *  - 지시→읽음→답변 타임라인은 이 모듈이 다루지 않습니다(현황판 상세의 접힌 보조 기록).
 *
 * 연결 규칙(명시만)
 *  - 계획·이벤트는 source_message_id(지시 메시지 ID) 또는 task_id 로만 연결합니다.
 *  - 지시/회신 본문(message/reply) 텍스트에서 단계를 추정하는 코드는 없습니다.
 *
 * 네트워크·저장·타이머 없음. renderTaskFlow 는 DOM 뷰(textContent 만 사용).
 */
(function (root) {
  "use strict";

  var TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
  var MESSAGE_ID_PATTERN = /^msg_[A-Za-z0-9_-]{1,124}$/;
  var MAX_LABEL_LENGTH = 80;
  var MAX_ASSIGNEE_LENGTH = 40;
  var MAX_PLAN_STEPS = 20;
  var UNREPORTED = "미보고";
  var UNREPORTED_HEADLINE = "계획/작업 단계 미보고";
  var PLAN_REPORTED_STAGE_UNREPORTED = "계획 보고됨 · 작업 단계 미보고";
  var DIAGRAM_PLACEHOLDER =
    "상태 이벤트 도식 자리 — 아직 보고된 작업 단계 이벤트가 없습니다.";

  function taskEventsApi() {
    if (typeof module === "object" && module.exports && typeof require === "function") {
      return require("./taskevents.js");
    }
    return root.PM && root.PM.taskEvents ? root.PM.taskEvents : null;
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

  function isNonEmptyString(value) {
    return typeof value === "string" && value.trim().length > 0;
  }

  /* ------------------------------------------------------------ 계획 검증 */

  function validateStep(raw) {
    var errors = [];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, errors: ["step must be an object"] };
    }
    var order = raw.order;
    if (
      typeof order !== "number" ||
      !isFinite(order) ||
      Math.floor(order) !== order ||
      order < 1 ||
      order > 999
    ) {
      errors.push("step.order must be a positive integer (1-999)");
    }
    var label = typeof raw.label === "string" ? raw.label.replace(/\s+/g, " ").trim() : "";
    if (!label) errors.push("step.label is required");
    else if (label.length > MAX_LABEL_LENGTH) errors.push("step.label is too long");
    var assignee =
      typeof raw.assignee === "string" ? raw.assignee.replace(/\s+/g, " ").trim() : "";
    if (!assignee) errors.push("step.assignee is required");
    else if (assignee.length > MAX_ASSIGNEE_LENGTH) errors.push("step.assignee is too long");
    if (errors.length) return { ok: false, errors: errors };
    return { ok: true, step: { order: order, label: label, assignee: assignee } };
  }

  function validatePlan(raw) {
    var errors = [];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, errors: ["plan must be an object"] };
    }
    var taskId = raw.task_id;
    if (typeof taskId !== "string" || !TASK_ID_PATTERN.test(taskId)) {
      errors.push("plan.task_id is required and must have valid format");
    }
    var sourceMessageId = raw.source_message_id;
    if (typeof sourceMessageId !== "string" || !MESSAGE_ID_PATTERN.test(sourceMessageId)) {
      errors.push("plan.source_message_id is required and must be msg_...");
    }
    var steps = raw.steps;
    if (!Array.isArray(steps) || steps.length === 0) {
      errors.push("plan.steps must be a non-empty array");
    } else if (steps.length > MAX_PLAN_STEPS) {
      errors.push("plan.steps is too long");
    } else {
      var seenOrders = {};
      steps.forEach(function (step) {
        var checked = validateStep(step);
        if (!checked.ok) {
          checked.errors.forEach(function (message) {
            errors.push(message);
          });
        } else if (seenOrders[checked.step.order]) {
          errors.push("plan step order is duplicated: " + checked.step.order);
        } else {
          seenOrders[checked.step.order] = true;
        }
      });
    }
    if (errors.length) return { ok: false, errors: errors };
    var clean = steps
      .map(function (step) {
        return validateStep(step).step;
      })
      .sort(function (a, b) {
        return a.order - b.order;
      });
    return {
      ok: true,
      plan: {
        task_id: taskId,
        source_message_id: sourceMessageId,
        steps: clean
      }
    };
  }

  /* ------------------------------------------------------------ 상태 */

  function createFlowState() {
    var te = taskEventsApi();
    return {
      plans: createMap(),
      events: te ? te.createState() : null
    };
  }

  function isFlowState(value) {
    return !!value && typeof value === "object" && value.plans && value.events;
  }

  function findPlanByTaskId(state, taskId) {
    if (!state || !state.plans || typeof taskId !== "string") return null;
    if (hasOwn(state.plans, taskId)) return state.plans[taskId];
    return null;
  }

  function findPlanBySourceMessageId(state, sourceMessageId) {
    if (!state || !state.plans || typeof sourceMessageId !== "string") return null;
    var found = null;
    Object.keys(state.plans).forEach(function (taskId) {
      var plan = state.plans[taskId];
      if (!found && plan && plan.source_message_id === sourceMessageId) found = plan;
    });
    return found;
  }

  /* 계획 등록 — 명시 task_id / source_message_id 1:1. 입력 상태를 변형하지 않습니다. */
  function registerPlan(state, rawPlan) {
    var base = isFlowState(state) ? state : createFlowState();
    var checked = validatePlan(rawPlan);
    if (!checked.ok) {
      return { ok: false, applied: false, action: "rejected", errors: checked.errors, state: base };
    }
    var plan = checked.plan;
    if (hasOwn(base.plans, plan.task_id)) {
      return {
        ok: false,
        applied: false,
        action: "rejected",
        errors: ["plan for task_id already exists: " + plan.task_id],
        state: base
      };
    }
    var existingForSource = findPlanBySourceMessageId(base, plan.source_message_id);
    if (existingForSource) {
      return {
        ok: false,
        applied: false,
        action: "rejected",
        errors: [
          "plan for source_message_id already exists: " + existingForSource.task_id
        ],
        state: base
      };
    }
    var nextPlans = copyMap(base.plans);
    nextPlans[plan.task_id] = plan;
    var nextState = { plans: nextPlans, events: base.events };
    return {
      ok: true,
      applied: true,
      action: "plan-recorded",
      plan: plan,
      state: nextState
    };
  }

  /*
   * 단계 이벤트 기록 — PM.taskEvents.applyEvent 규칙(전이 시에만 기록 · idempotency · 순서 역전 무시 ·
   * 완료 종료 · source_message_id 불일치 reject)을 그대로 적용하고, 계획과의 명시 연결만 추가로 검증합니다.
   *  - step_order 가 있으면 그 task 계획이 먼저 등록돼 있고, 그 순서의 단계가 있어야 합니다(없으면 reject).
   *  - 이미 계획이 있는 source_message_id 에 다른 task_id 이벤트가 오면 reject.
   */
  function recordStageEvent(state, rawEvent) {
    var base = isFlowState(state) ? state : createFlowState();
    var te = taskEventsApi();
    if (!te) {
      return {
        ok: false,
        applied: false,
        action: "rejected",
        errors: ["PM.taskEvents is not loaded"],
        state: base
      };
    }
    var checked = te.validateEvent(rawEvent);
    if (!checked.ok) {
      return { ok: false, applied: false, action: "rejected", errors: checked.errors, state: base };
    }
    var ev = checked.event;
    var planBySource = findPlanBySourceMessageId(base, ev.source_message_id);
    var planByTask = findPlanByTaskId(base, ev.task_id);
    if (planBySource && planBySource.task_id !== ev.task_id) {
      return {
        ok: false,
        applied: false,
        action: "rejected",
        errors: ["task_id does not match plan for source_message_id"],
        state: base
      };
    }
    if (planByTask && planByTask.source_message_id !== ev.source_message_id) {
      return {
        ok: false,
        applied: false,
        action: "rejected",
        errors: ["source_message_id does not match plan for task_id"],
        state: base
      };
    }
    if (ev.step_order !== null) {
      var plan = planByTask || planBySource;
      if (!plan) {
        return {
          ok: false,
          applied: false,
          action: "rejected",
          errors: ["step_order requires a registered plan"],
          state: base
        };
      }
      var hasStep = plan.steps.some(function (step) {
        return step.order === ev.step_order;
      });
      if (!hasStep) {
        return {
          ok: false,
          applied: false,
          action: "rejected",
          errors: ["step_order is not in plan: " + ev.step_order],
          state: base
        };
      }
    }
    var result = te.applyEvent(base.events, rawEvent);
    if (result.action === "rejected") {
      return {
        ok: false,
        applied: false,
        action: "rejected",
        errors: result.errors || ["rejected"],
        state: base
      };
    }
    var nextState = result.state === base.events ? base : { plans: base.plans, events: result.state };
    var out = {};
    Object.keys(result).forEach(function (key) {
      out[key] = result[key];
    });
    out.state = nextState;
    return out;
  }

  /* ------------------------------------------------------------ flow 뷰 모델 */

  /*
   * buildTaskFlowView(flowState, item, now)
   *  - item 은 정규화된 feed 항목(또는 { id }) — item.id(source_message_id) 로만 계획·이벤트를 찾습니다.
   *  - 반환: reported / headline / planReported / stageReported / plan / steps / history / currentStage /
   *          currentStageKst / taskStage / taskStageReported / taskCompleted / diagram / emptyReason
   *  - task 전체 상태(task-level, step_order 없음)와 단계별 상태(task.steps[step_order])를 분리해서 읽습니다.
   *    단계 완료만으로는 task 완료(taskCompleted)가 되지 않습니다(step 완료 ≠ task 완료).
   */
  function buildTaskFlowView(flowState, item, now) {
    var te = taskEventsApi();
    var state = isFlowState(flowState) ? flowState : createFlowState();
    var sourceMessageId =
      item && typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
    var plan = sourceMessageId ? findPlanBySourceMessageId(state, sourceMessageId) : null;
    var tasks = sourceMessageId && te ? te.explicitProgressFor(state.events, sourceMessageId) : null;
    var task = tasks && tasks.length ? tasks[0] : null;
    var history = task && task.history ? task.history.slice() : [];
    var stageReported = history.length > 0;
    var planReported = !!plan;
    var reported = planReported || stageReported;

    /* task 전체 상태(task-level) vs 단계별 상태(step_order) 분리 */
    var taskStage = task && typeof task.stage === "string" && task.stage ? task.stage : null;
    var taskStageKst = taskStage ? task.stage_updated_kst || task.updated_kst || null : null;
    var stepStates = task && task.steps ? task.steps : null;
    var lastLine = history.length ? history[history.length - 1] : null;
    var currentStepOrder =
      task && task.current_step_order !== undefined && task.current_step_order !== null
        ? task.current_step_order
        : lastLine && lastLine.step_order !== undefined
          ? lastLine.step_order
          : null;
    var currentStage = taskStage
      ? taskStage
      : task && typeof task.current_stage === "string" && task.current_stage
        ? task.current_stage
        : task && typeof task.stage === "string" && task.stage
          ? task.stage
          : null;
    var currentStageKst = taskStage
      ? taskStageKst
      : task
        ? task.updated_kst || null
        : null;
    var currentStageScope = taskStage
      ? "task"
      : task && currentStage
        ? currentStepOrder === null
          ? "task"
          : "step"
        : null;
    var terminalStages = te && te.TERMINAL_STAGES ? te.TERMINAL_STAGES : ["완료"];
    var currentStageTerminal =
      !!currentStage && terminalStages.indexOf(currentStage) !== -1;
    var taskCompleted = taskStage === "완료";

    var steps = [];
    if (plan) {
      steps = plan.steps.map(function (step) {
        var direct =
          stepStates && Object.prototype.hasOwnProperty.call(stepStates, String(step.order))
            ? stepStates[String(step.order)]
            : null;
        var match = null;
        history.forEach(function (line) {
          if (line.step_order === step.order) match = line;
        });
        var stateSource = direct || match;
        return {
          order: step.order,
          label: step.label,
          assignee: step.assignee,
          reported: !!stateSource,
          state: stateSource ? stateSource.stage : UNREPORTED,
          changedAtKst: stateSource ? stateSource.updated_kst : null,
          changedAt: stateSource ? stateSource.updated_at : null,
          evidence: stateSource ? stateSource.reason || "" : "",
          sourceMessageId: stateSource
            ? stateSource.event_source_message_id || sourceMessageId
            : null
        };
      });
    }

    var stages = te ? te.STAGES.slice() : [];
    var diagramStages = stages.map(function (stage) {
      var reachedLine = null;
      history.forEach(function (line) {
        if (line.stage === stage) reachedLine = line;
      });
      return {
        stage: stage,
        reached: !!reachedLine,
        changedAtKst: reachedLine ? reachedLine.updated_kst : null,
        evidence: reachedLine ? reachedLine.reason || "" : "",
        stepOrder: reachedLine ? reachedLine.step_order : null
      };
    });

    var headline;
    if (!reported) headline = UNREPORTED_HEADLINE;
    else if (planReported && !stageReported) headline = PLAN_REPORTED_STAGE_UNREPORTED;
    else if (taskStage) headline = taskStage + " · " + (taskStageKst || task.updated_kst);
    else if (lastLine && lastLine.step_order !== null && lastLine.step_order !== undefined) {
      /* 단계 상태만 보고됨 — 단계 완료를 전체 작업 완료로 읽지 않도록 전체 작업 상태 미보고를 병기 */
      headline =
        "단계 " +
        lastLine.step_order +
        " " +
        lastLine.stage +
        " · " +
        lastLine.updated_kst +
        (terminalStages.indexOf(lastLine.stage) !== -1 ? " (전체 작업 상태 미보고)" : "");
    } else headline = currentStage + " · " + currentStageKst;

    return {
      sourceMessageId: sourceMessageId,
      reported: reported,
      planReported: planReported,
      stageReported: stageReported,
      headline: headline,
      emptyReason: reported ? null : UNREPORTED_HEADLINE,
      plan: plan
        ? {
            task_id: plan.task_id,
            source_message_id: plan.source_message_id,
            steps: plan.steps.map(function (step) {
              return { order: step.order, label: step.label, assignee: step.assignee };
            })
          }
        : null,
      steps: steps,
      history: history.map(function (line) {
        return {
          stage: line.stage,
          previousStage: line.previous_stage === undefined ? null : line.previous_stage,
          stepOrder: line.step_order === undefined ? null : line.step_order,
          scope: line.scope || (line.step_order === null || line.step_order === undefined ? "task" : "step"),
          updatedAt: line.updated_at,
          updatedAtKst: line.updated_kst,
          evidence: line.reason || "",
          sourceMessageId: line.event_source_message_id || line.source_message_id || null
        };
      }),
      currentStage: currentStage,
      currentStageKst: currentStageKst,
      currentStageScope: currentStageScope,
      currentStepOrder: currentStepOrder,
      currentStageTerminal: currentStageTerminal,
      taskStage: taskStage,
      taskStageReported: !!taskStage,
      taskStageKst: taskStageKst,
      taskCompleted: taskCompleted,
      diagram: {
        reported: stageReported,
        placeholder: !stageReported,
        placeholderText: stageReported ? "" : DIAGRAM_PLACEHOLDER,
        stages: diagramStages
      }
    };
  }

  /*
   * 업무 상태 우선순위 계약(정확도 보완 msg_620867cf43f84b5abdd3):
   *  - 명시 단계 이벤트(stage)가 있으면 그 명시 업무 상태가 항상 우선합니다.
   *  - 없을 때만 호출자가 넘긴 fallback(예: 정확한 접두사 '[보류/미실행]' 로 판별한 주의 배지)을 씁니다.
   *  - fallback 은 작업 단계(stage)가 아니라 주의 배지이며, 작업 단계 흐름·진행률로 매핑하지 않습니다.
   *  - task 전체 상태(task-level, step_order 없음)가 있으면 그것이 우선하고, 단계 상태만 있으면
   *    단계 완료를 전체 작업 완료로 표기하지 않습니다(step 완료 ≠ task 완료).
   */
  function resolveWorkState(flowView, fallback) {
    if (flowView && flowView.stageReported && flowView.currentStage) {
      if (flowView.taskStageReported && flowView.taskStage) {
        return {
          key: "explicit",
          text: flowView.taskStage === "완료" ? "전체 작업 완료" : flowView.taskStage,
          source: "explicit",
          stage: flowView.taskStage,
          scope: "task"
        };
      }
      var stepOnlyTerminal =
        flowView.currentStageScope === "step" && flowView.currentStageTerminal;
      return {
        key: "explicit",
        text: stepOnlyTerminal
          ? "단계 " + flowView.currentStepOrder + " 완료 · 전체 작업 상태 미보고"
          : flowView.currentStage,
        source: "explicit",
        stage: flowView.currentStage,
        scope: flowView.currentStageScope || "step"
      };
    }
    if (fallback && typeof fallback === "object" && fallback.key) {
      return { key: fallback.key, text: fallback.text, source: "fallback" };
    }
    return null;
  }

  /* ------------------------------------------------------------ DOM 뷰 */

  function makeNode(doc, tag, className, text) {
    var node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function stageBadgeClass(state) {
    if (state === UNREPORTED) return "flow-badge flow-badge--unreported";
    if (state === "완료") return "flow-badge flow-badge--done";
    if (state === "실패") return "flow-badge flow-badge--failed";
    if (state === "보류") return "flow-badge flow-badge--hold";
    if (state === "검수") return "flow-badge flow-badge--review";
    return "flow-badge flow-badge--active";
  }

  /*
   * renderTaskFlow(container, view) — view 는 buildTaskFlowView 반환값.
   * DOM 은 textContent 로만 만듭니다(HTML 이스케이프). 네트워크/저장/타이머 없음.
   */
  function renderTaskFlow(container, view) {
    if (!container) return null;
    var doc = container.ownerDocument || (typeof document !== "undefined" ? document : null);
    if (!doc) return null;
    var v = view || {};

    var section = makeNode(doc, "section", "board-detail-section flow-section");
    section.setAttribute("data-detail-section", "taskflow");
    section.setAttribute("data-flow-reported", v.reported ? "true" : "false");

    section.appendChild(makeNode(doc, "h3", "board-detail-section-title", "작업 단계 (실제 업무 flow)"));

    var headline = makeNode(doc, "p", "flow-headline", v.headline || UNREPORTED_HEADLINE);
    headline.setAttribute("data-flow-headline", v.reported ? "reported" : "unreported");
    section.appendChild(headline);

    if (!v.reported) {
      var unreported = makeNode(
        doc,
        "p",
        "board-detail-limit flow-unreported",
        UNREPORTED_HEADLINE +
          " — 서버에 보고된 작업 계획·단계 이벤트가 없습니다. 지시·회신 본문으로 단계를 추정하지 않으며, 가짜 단계나 임의 진행률을 표시하지 않습니다."
      );
      unreported.setAttribute("data-flow-unreported", "true");
      section.appendChild(unreported);
    } else {
      var note = makeNode(
        doc,
        "p",
        "board-detail-note flow-note",
        "명시적으로 보고된 계획 단계와 단계 이벤트만 표시합니다(추정 없음). 단계 전이 시에만 기록됩니다."
      );
      section.appendChild(note);
    }

    /* 계획 단계(순서 · label · 담당) + 각 단계의 실제 상태/변경 KST/근거 */
    if (v.plan && v.steps && v.steps.length) {
      section.appendChild(makeNode(doc, "h4", "board-detail-subtitle", "계획 단계 · 실제 상태"));
      var stepList = makeNode(doc, "ol", "flow-steps");
      stepList.setAttribute("data-flow-steps", "true");
      v.steps.forEach(function (step) {
        var li = makeNode(doc, "li", "flow-step");
        li.setAttribute("data-step-order", String(step.order));
        li.setAttribute("data-step-state", step.reported ? step.state : UNREPORTED);
        li.setAttribute("data-reported", step.reported ? "true" : "false");

        var head = makeNode(doc, "div", "flow-step-head");
        head.appendChild(makeNode(doc, "span", "flow-step-order", String(step.order)));
        head.appendChild(makeNode(doc, "span", "flow-step-label", step.label));
        head.appendChild(makeNode(doc, "span", "flow-step-assignee", "담당 " + step.assignee));
        head.appendChild(makeNode(doc, "span", stageBadgeClass(step.state), step.state));
        li.appendChild(head);

        var detail = makeNode(
          doc,
          "div",
          "flow-step-detail",
          step.reported
            ? step.changedAtKst + (step.evidence ? " · 근거: " + step.evidence : " · 근거 미보고")
            : "상태·변경 시각·근거 미보고"
        );
        li.appendChild(detail);
        stepList.appendChild(li);
      });
      section.appendChild(stepList);
    } else if (v.reported) {
      var noPlan = makeNode(
        doc,
        "p",
        "board-detail-note flow-no-plan",
        "계획 단계 미보고 — 작업 계획(순서·label·담당)이 서버에 보고되지 않았습니다."
      );
      noPlan.setAttribute("data-flow-plan", "none");
      section.appendChild(noPlan);
    }

    /* 기록된 단계 전이 이력 */
    if (v.history && v.history.length) {
      section.appendChild(makeNode(doc, "h4", "board-detail-subtitle", "기록된 단계 전이"));
      var historyList = makeNode(doc, "ol", "flow-history");
      historyList.setAttribute("data-flow-history", "true");
      v.history.forEach(function (line) {
        var item = makeNode(doc, "li", "flow-history-item");
        item.setAttribute("data-stage", line.stage);
        if (line.stepOrder !== null && line.stepOrder !== undefined) {
          item.setAttribute("data-step-order", String(line.stepOrder));
        }
        var text =
          line.stage +
          (line.stepOrder !== null && line.stepOrder !== undefined
            ? " (단계 " + line.stepOrder + ")"
            : "") +
          " · " +
          line.updatedAtKst +
          (line.evidence ? " · 근거: " + line.evidence : " · 근거 미보고");
        item.textContent = text;
        historyList.appendChild(item);
      });
      section.appendChild(historyList);
    }

    /* 향후 상태 이벤트 도식 자리 — 보고된 이벤트가 있을 때만 채웁니다. */
    var diagram = makeNode(doc, "section", "flow-diagram");
    diagram.setAttribute("data-flow-diagram", v.diagram && v.diagram.reported ? "reported" : "placeholder");
    diagram.appendChild(makeNode(doc, "h4", "board-detail-subtitle", "상태 이벤트 도식"));
    if (v.diagram && v.diagram.reported) {
      var stageList = makeNode(doc, "ol", "flow-diagram-stages");
      v.diagram.stages.forEach(function (entry) {
        var li = makeNode(doc, "li", "flow-diagram-stage");
        li.setAttribute("data-stage", entry.stage);
        li.setAttribute("data-reached", entry.reached ? "true" : "false");
        li.textContent =
          entry.stage +
          " · " +
          (entry.reached
            ? entry.changedAtKst + (entry.evidence ? " · " + entry.evidence : "")
            : "기록 없음");
        stageList.appendChild(li);
      });
      diagram.appendChild(stageList);
    } else {
      var placeholder = makeNode(
        doc,
        "p",
        "flow-diagram-placeholder",
        DIAGRAM_PLACEHOLDER
      );
      placeholder.setAttribute("data-diagram-placeholder", "true");
      diagram.appendChild(placeholder);
    }
    section.appendChild(diagram);

    container.appendChild(section);
    return section;
  }

  var api = {
    UNREPORTED: UNREPORTED,
    UNREPORTED_HEADLINE: UNREPORTED_HEADLINE,
    PLAN_REPORTED_STAGE_UNREPORTED: PLAN_REPORTED_STAGE_UNREPORTED,
    DIAGRAM_PLACEHOLDER: DIAGRAM_PLACEHOLDER,
    MAX_LABEL_LENGTH: MAX_LABEL_LENGTH,
    MAX_ASSIGNEE_LENGTH: MAX_ASSIGNEE_LENGTH,
    MAX_PLAN_STEPS: MAX_PLAN_STEPS,
    validateStep: validateStep,
    validatePlan: validatePlan,
    createFlowState: createFlowState,
    registerPlan: registerPlan,
    recordStageEvent: recordStageEvent,
    buildTaskFlowView: buildTaskFlowView,
    resolveWorkState: resolveWorkState,
    renderTaskFlow: renderTaskFlow
  };

  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  var globalObject = typeof window !== "undefined" ? window : root;
  if (globalObject) {
    var PM = (globalObject.PM = globalObject.PM || {});
    PM.taskflow = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
