#!/usr/bin/env node
/*
 * 정적 검사
 *  1) JavaScript 문법 (node --check)
 *  2) index.html 구조 · 중복 id · JS가 참조하는 id 존재 여부 · 로컬 파일 경로
 *  3) 비밀값 · 개인정보 스캔 (공용 API 키, OAuth 시크릿, 토큰, 전화번호, 이메일, 실명)
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { JSDOM } = require("jsdom");

const ROOT = path.resolve(__dirname, "..");
const SCRIPTS = [
  "assets/config.js",
  "assets/chat.js",
  "assets/taskevents.js",
  "assets/taskflow.js",
  "assets/auth-events.js",
  "assets/dashboard.js",
  "assets/taskboard.js",
  "assets/agent-chat.js",
  "assets/app.js",
  "assets/webmcp.js"
];

let failures = 0;

function pass(message) {
  console.log("  \u2713 " + message);
}
function fail(message) {
  console.error("  \u2717 " + message);
  failures += 1;
}
function section(title) {
  console.log("\n" + title);
}

/* ---------------------------------------------------------- 1. 문법 검사 */
section("[1] JavaScript 문법 검사 (node --check)");
SCRIPTS.forEach(function (file) {
  const full = path.join(ROOT, file);
  try {
    execFileSync(process.execPath, ["--check", full], { stdio: "pipe" });
    pass(file);
  } catch (err) {
    fail(file + " — " + String(err.stderr || err.message).trim());
  }
});

/* --------------------------------------------------------- 2. HTML 구조 */
section("[2] HTML 구조 검사");
const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const dom = new JSDOM(html);
const doc = dom.window.document;

if (doc.documentElement.getAttribute("lang") === "ko") pass("html lang=ko");
else fail("html lang 이 ko 가 아닙니다");

if (doc.querySelector('meta[charset="utf-8"]')) pass("UTF-8 선언");
else fail("charset 선언이 없습니다");

if (doc.querySelector('meta[name="viewport"]')) pass("viewport 메타 태그");
else fail("viewport 메타 태그가 없습니다");

if (doc.title && doc.title.trim()) pass("title: " + doc.title);
else fail("title 이 비어 있습니다");

const ids = new Map();
doc.querySelectorAll("[id]").forEach(function (el) {
  ids.set(el.id, (ids.get(el.id) || 0) + 1);
});
const duplicates = [];
ids.forEach(function (count, id) {
  if (count > 1) duplicates.push(id);
});
if (!duplicates.length) pass("중복 id 없음 (" + ids.size + "개)");
else fail("중복 id: " + duplicates.join(", "));

const REQUIRED_IDS = [
  "auth-gate", "auth-title", "google-signin", "auth-note", "banner-slot-gate",
  "app", "relay-pill", "relay-pill-text", "account-button", "account-label", "settings-button",
  "tab-dashboard", "tab-agent", "tab-board", "badge-replies", "view-dashboard", "view-agent", "view-board",
  "board-updated", "board-refresh", "board-scope", "board-state", "board-state-text",
  "board-summary-line", "board-count-total", "board-count-done", "board-count-done-no-reply", "board-count-pending-read",
  "board-count-pending-unread", "board-count-pending", "board-count-attention", "board-count-held", "board-held-summary",
  "board-count-acked", "board-rate-label", "board-rate-value", "board-rate-foot",
  "board-filter-toggle", "board-filter-panel", "board-status-select",
  "board-target-select", "board-filter-reset",
  "board-list", "board-empty", "board-filter-summary", "board-detail", "board-detail-title",
  "board-detail-body", "board-detail-close",
  "auth-events-panel", "auth-events-title", "auth-events-status", "auth-events-refresh",
  "auth-events-banner", "auth-events-feednote", "auth-events-off", "auth-events-summary", "auth-events-current",
  "auth-events-history", "auth-events-skipped",
  "dash-date", "stat-relay", "stat-relay-foot", "stat-pending", "stat-replies", "stat-updated",
  "dash-feed", "dash-empty", "dash-refresh", "dash-composer", "target-select", "dash-input",
  "dash-send", "dash-count", "dash-hint", "dash-status", "banner-slot-app",
  "agent-sub", "agent-updated", "agent-refresh", "agent-clear", "agent-clear-server", "agent-hidden-notice",
  "agent-hidden-text", "agent-restore", "agent-list", "agent-empty", "agent-composer",
  "agent-input", "agent-send", "agent-count", "agent-hint",
  "settings-dialog", "settings-form", "settings-relay", "settings-client-id", "settings-close",
  "settings-reset", "settings-signout", "settings-clear", "settings-session", "settings-origin",
  "toasts", "live-status"
];
const missingRequired = REQUIRED_IDS.filter(function (id) {
  return !doc.getElementById(id);
});
if (!missingRequired.length) pass("필수 화면 요소 " + REQUIRED_IDS.length + "개 확인");
else fail("필수 요소 누락: " + missingRequired.join(", "));

const referenced = new Set();
SCRIPTS.forEach(function (file) {
  const source = fs.readFileSync(path.join(ROOT, file), "utf8");
  const pattern = /\b(?:byId|getElementById)\(\s*["']([^"']+)["']\s*\)/g;
  let match;
  while ((match = pattern.exec(source)) !== null) referenced.add(match[1]);
});
const missingRefs = [];
referenced.forEach(function (id) {
  if (!doc.getElementById(id)) missingRefs.push(id);
});
if (!missingRefs.length) pass("JS가 참조하는 id " + referenced.size + "개 모두 HTML에 존재");
else fail("JS가 참조하지만 HTML에 없는 id: " + missingRefs.join(", "));

const assetProblems = [];
// 캐시 무효화용 ?v= 쿼리는 파일 경로와 별개로 봅니다.
function withoutQuery(ref) {
  return String(ref || "").split("?")[0];
}
doc.querySelectorAll("script[src], link[href]").forEach(function (el) {
  const ref = el.getAttribute("src") || el.getAttribute("href");
  if (!ref || /^(https?:|data:)/.test(ref)) return;
  if (!fs.existsSync(path.join(ROOT, withoutQuery(ref)))) assetProblems.push(ref);
});
if (!assetProblems.length) pass("로컬 스크립트/스타일 경로 확인");
else fail("없는 로컬 파일 참조: " + assetProblems.join(", "));

const scriptOrder = Array.prototype.map.call(doc.querySelectorAll("script[src]"), function (el) {
  return withoutQuery(el.getAttribute("src"));
});
const expectedOrder = SCRIPTS.slice();
if (JSON.stringify(scriptOrder) === JSON.stringify(expectedOrder)) pass("스크립트 로드 순서 정상");
else fail("스크립트 순서가 다릅니다: " + scriptOrder.join(" → "));

const pageText = doc.body.textContent || "";
if (
  pageText.indexOf("피클AI") !== -1 &&
  pageText.indexOf("메타 뮤즈") !== -1 &&
  pageText.indexOf("Codex") !== -1 &&
  pageText.indexOf("서브 피클") !== -1 &&
  pageText.indexOf("닷") !== -1 &&
  pageText.indexOf("안티그래비티") !== -1 &&
  pageText.indexOf("Gemini") !== -1
) {
  pass("지시 대상 이름 7개(피클AI · 서브 피클 · 메타 뮤즈 · Codex · 닷 · 안티그래비티 · Gemini)이 화면에 표시됨");
} else {
  fail("지시 대상 이름이 화면에 없습니다");
}

const targets = Array.prototype.map.call(
  doc.querySelectorAll("#target-select option"),
  function (option) {
    return {
      value: option.getAttribute("value"),
      label: option.textContent.trim(),
      disabled: option.disabled === true
    };
  }
);
const expectedTargets = [
  { value: "muse", label: "✨ 메타 뮤즈", disabled: false },
  { value: "pickle", label: "🥒 피클AI", disabled: false },
  { value: "sryan", label: "🌿 서브 피클", disabled: false },
  { value: "chatgpt", label: "🤖 Codex", disabled: false },
  { value: "dot", label: "🔵 닷", disabled: false },
  { value: "gemini", label: "♊ Gemini — 미연결 · 준비 대기", disabled: true },
  { value: "agy", label: "🛸 안티그래비티 — 미연결 · 준비 대기", disabled: true }
];
if (JSON.stringify(targets) === JSON.stringify(expectedTargets)) {
  pass("지시 대상 선택지 7개(기본 gate-off: 활성 5명 + 미연결/준비 대기 disabled 2: Gemini·안티그래비티)");
} else {
  fail("지시 대상 선택지가 다릅니다: " + JSON.stringify(targets));
}

/* 미연결·준비 대기 대상은 disabled 선택지로만 남고, 대시보드 스크립트가 릴레이로 보내지 않아야 합니다.
 * 안티그래비티는 기존 disabled antigravity 항목을 AGY 대상(agy)으로 승격·정리했습니다(중복 노출 없음). */
const unconnected = targets.filter(function (target) {
  return target.value === "agy" || target.value === "gemini" || target.disabled === true || target.label.indexOf("미연결") !== -1;
});
if (
  unconnected.length === 2 &&
  unconnected.every(function (target) {
    return target.disabled === true && target.label.indexOf("미연결 · 준비 대기") !== -1;
  }) &&
  targets.filter(function (t) { return t.value === "gemini"; })[0].label.indexOf("미연결 · 준비 대기") !== -1 &&
  targets.filter(function (t) { return t.value === "agy"; })[0].label.indexOf("미연결 · 준비 대기") !== -1 &&
  targets.filter(function (t) { return t.value === "antigravity"; }).length === 0
) {
  pass("미연결 대상(Gemini — 미연결 · 준비 대기 / 안티그래비티(agy) — 미연결 · 준비 대기)은 disabled · 정적 HTML 기본 gate-off · antigravity 중복 없음");
} else {
  fail("미연결 대상 표시가 잘못되었습니다: " + JSON.stringify(unconnected));
}

const versions = [];
doc.querySelectorAll('script[src], link[href]').forEach(function (el) {
  const ref = el.getAttribute("src") || el.getAttribute("href");
  if (!ref || /^(https?:|data:)/.test(ref)) return;
  versions.push(ref);
});
const staleAsset = versions.filter(function (ref) {
  return ref.indexOf("?v=") === -1;
});
if (!staleAsset.length) pass("모든 로컬 스크립트/스타일에 ?v= 캐시 무효화 값이 있음");
else fail("?v= 없는 로컬 자산: " + staleAsset.join(", "));

const versionValues = versions.map(function (ref) {
  const match = /\?v=([^&]+)/.exec(ref);
  return match ? match[1] : null;
});
const uniqueVersions = Array.from(new Set(versionValues));
if (uniqueVersions.length === 1 && uniqueVersions[0] === "20270101-26") {
  pass("캐시 무효화 값이 로컬 자산 모두 20270101-26 로 일치");
} else {
  fail("캐시 무효화 값이 다르거나 갱신되지 않았습니다: " + JSON.stringify(uniqueVersions));
}
if (versions.length === 11) pass("로컬 스타일/스크립트 11곳 모두 ?v= 캐시 무효화 적용(신규 auth-events.js 포함)");
else fail("로컬 스타일/스크립트 개수가 11곳이 아닙니다: " + versions.length);

/* 상태 이벤트 모듈(순수 함수 · front-only mock): DOM/네트워크/모델 호출 없음 · 화이트리스트 stage */
const taskEventsSource = fs.readFileSync(path.join(ROOT, "assets/taskevents.js"), "utf8");
if (
  taskEventsSource.indexOf('var STAGES = ["접수", "계획", "진행", "검수", "보류", "완료", "실패"]') !== -1 &&
  taskEventsSource.indexOf("document.") === -1 &&
  taskEventsSource.indexOf("window.document") === -1 &&
  taskEventsSource.indexOf("fetch(") === -1 &&
  taskEventsSource.indexOf("XMLHttpRequest") === -1 &&
  taskEventsSource.indexOf("/api/") === -1 &&
  taskEventsSource.indexOf("setInterval") === -1 &&
  taskEventsSource.indexOf("setTimeout") === -1 &&
  taskEventsSource.indexOf("localStorage") === -1 &&
  taskEventsSource.indexOf("sessionStorage") === -1
) {
  pass("taskevents.js: DOM·네트워크·저장·타이머 의존 없는 순수 리듀서 · stage 화이트리스트(접수/계획/진행/검수/보류/완료/실패)");
} else {
  fail("taskevents.js 가 순수 함수 모듈이 아니거나 stage 화이트리스트가 다릅니다");
}
if (
  taskEventsSource.indexOf("function validateEvent") !== -1 &&
  taskEventsSource.indexOf("function applyEvent") !== -1 &&
  taskEventsSource.indexOf("noop-same-stage") !== -1 &&
  taskEventsSource.indexOf("noop-duplicate") !== -1 &&
  taskEventsSource.indexOf("noop-stale") !== -1 &&
  taskEventsSource.indexOf("noop-terminal") !== -1 &&
  taskEventsSource.indexOf("function explicitProgressFor") !== -1 &&
  taskEventsSource.indexOf("kstLabel") !== -1
) {
  pass("taskevents.js: 스키마 검증 · 동일 stage 반복 no-op · idempotency 중복 · 순서 역전 · 완료 종료 · 명시 기록 조회 정의");
} else {
  fail("taskevents.js 리듀서 규칙이 빠졌습니다");
}
if (
  taskEventsSource.indexOf("Object.create(null)") !== -1 &&
  taskEventsSource.indexOf("meta: { watermarks:") !== -1 &&
  taskEventsSource.indexOf("function watermarkFor") !== -1 &&
  taskEventsSource.indexOf("TASK_ID_PATTERN") !== -1 &&
  taskEventsSource.indexOf("MESSAGE_ID_PATTERN") !== -1 &&
  taskEventsSource.indexOf("TIMESTAMP_PATTERN") !== -1 &&
  taskEventsSource.indexOf("source_message_id does not match existing task") !== -1
) {
  pass("taskevents.js: watermark meta · 엄격 string/ID 형식 · 타임존 필수 시각 · task별 source_message_id 불일치 reject · Object.create(null) 프로토타입 안전 정의");
} else {
  fail("taskevents.js 보완 규칙(watermark/ID/타임존/source 불일치/proto 안전)이 빠졌습니다");
}

/* 작업 현황판(UX 2차): 읽기 전용 · 기존 feed 1회 재사용 · 새 API/폴링/모델 호출/진행률 % 없음 */
const taskboardSource = fs.readFileSync(path.join(ROOT, "assets/taskboard.js"), "utf8");
const taskflowSource = fs.readFileSync(path.join(ROOT, "assets/taskflow.js"), "utf8");
if (
  doc.getElementById("tab-board") &&
  doc.getElementById("view-board") &&
  taskboardSource.indexOf("ctx.api.feed(board.FEED_LIMIT)") !== -1 &&
  taskboardSource.indexOf("/api/agent-chat/feed") !== -1 &&
  taskboardSource.indexOf("GET /api/agent-chat/feed?limit=") !== -1 &&
  taskboardSource.indexOf("/api/muse-chat/send") === -1 &&
  taskboardSource.indexOf("/api/muse-chat/reply") === -1 &&
  taskboardSource.indexOf("/api/muse-chat/ack") === -1 &&
  taskboardSource.indexOf("/api/muse-chat/replies") === -1 &&
  taskboardSource.indexOf("createPoller") === -1 &&
  taskboardSource.indexOf("innerHTML") === -1 &&
  taskboardSource.indexOf("outerHTML") === -1 &&
  taskboardSource.indexOf("insertAdjacentHTML") === -1 &&
  taskboardSource.indexOf("document.write") === -1 &&
  taskflowSource.indexOf("innerHTML") === -1 &&
  taskflowSource.indexOf("outerHTML") === -1 &&
  taskflowSource.indexOf("insertAdjacentHTML") === -1 &&
  taskflowSource.indexOf("fetch(") === -1 &&
  taskflowSource.indexOf("XMLHttpRequest") === -1 &&
  taskflowSource.indexOf("localStorage") === -1 &&
  taskflowSource.indexOf("sessionStorage") === -1 &&
  taskflowSource.indexOf("setInterval") === -1 &&
  taskflowSource.indexOf("setTimeout") === -1 &&
  taskflowSource.indexOf("/api/") === -1 &&
  taskflowSource.indexOf("createPoller") === -1
) {
  pass("taskboard.js/taskflow.js: 기존 feed 1회 읽기만 사용(새 send/reply/ack/폴링 없음 · setInterval 은 UI-only 표시 시계만) · innerHTML 미사용(textContent만) · taskflow 는 네트워크/저장/타이머 없음");
} else {
  fail("taskboard.js/taskflow.js 가 읽기 전용/안전 렌더링 규칙을 벗어났습니다");
}
if (
  taskboardSource.indexOf('"답변 완료"') !== -1 &&
  taskboardSource.indexOf('"종료 기록만 있음(답변 없음)"') !== -1 &&
  taskboardSource.indexOf('"읽음 · 답변 대기"') !== -1 &&
  taskboardSource.indexOf('"읽음 기록 없음 · 대기"') !== -1 &&
  taskboardSource.indexOf('"응답 완료율(답변 대상 "') !== -1 &&
  taskboardSource.indexOf("\"건 중 \"") !== -1 &&
  taskboardSource.indexOf('"진척 미보고') !== -1 &&
  taskboardSource.indexOf('"보류/미실행"') !== -1 &&
  taskboardSource.indexOf("HELD_PREFIX = \"[보류/미실행]\"") !== -1 &&
  taskboardSource.indexOf("function hasExactHeldPrefix") !== -1 &&
  taskboardSource.indexOf("function isHeldNotRun") !== -1 &&
  taskboardSource.indexOf("function workStateInfo") !== -1 &&
  taskboardSource.indexOf("resolveWorkState") !== -1 &&
  taskboardSource.indexOf('"수신 확인"') === -1 &&
  /ACK 확인/.test(taskboardSource) &&
  taskboardSource.indexOf('badge("board-badge--shared", "공용 키")') !== -1 &&
  taskboardSource.indexOf('{ key: "vishing", icon: "📞", label: "vishing" }') !== -1 &&
  /state === "pending-read"|cls === "pending-read"/.test(taskboardSource) &&
  taskboardSource.indexOf("needsAttention") !== -1 &&
  taskboardSource.indexOf("extractRefIds") !== -1 &&
  taskboardSource.indexOf("function isDoneNoReply") !== -1 &&
  taskboardSource.indexOf("function isAnswerTarget") !== -1 &&
  taskboardSource.indexOf("function parseFeedData") !== -1 &&
  taskboardSource.indexOf("function startClock") !== -1 &&
  taskboardSource.indexOf("visibilitychange") !== -1 &&
  taskboardSource.indexOf("function onVisibilityChange") !== -1 &&
  taskboardSource.indexOf("function taskCardNode") !== -1 &&
  taskboardSource.indexOf("function renderSummary") !== -1 &&
  taskboardSource.indexOf("function renderFilter") !== -1 &&
  taskboardSource.indexOf("board-record-toggle") !== -1 &&
  taskboardSource.indexOf("lastTrigger") !== -1
) {
  pass("taskboard.js: 상태 분류(답변 완료=reply 존재/종료 기록만 있음(답변 없음)/읽음·답변 대기/읽음 기록 없음·대기) · 응답 완료율 · ACK 별도 배지 · 정확한 [보류/미실행] 접두사 주의 배지 · malformed feed 오류 · UI-only clock · 진척 미보고 · 공용 키 표시 이름·vishing 그룹(표시 전용) · 명시 ID 상호참조 · 간결 리스트/접힌 보조 기록/포커스 복귀 정의");
} else {
  fail("taskboard.js 상태 분류/라벨 정의가 빠졌습니다");
}
if (
  taskflowSource.indexOf('UNREPORTED_HEADLINE = "계획/작업 단계 미보고"') !== -1 &&
  taskflowSource.indexOf("function validatePlan") !== -1 &&
  taskflowSource.indexOf("function registerPlan") !== -1 &&
  taskflowSource.indexOf("function recordStageEvent") !== -1 &&
  taskflowSource.indexOf("function buildTaskFlowView") !== -1 &&
  taskflowSource.indexOf("function resolveWorkState") !== -1 &&
  taskflowSource.indexOf("function renderTaskFlow") !== -1 &&
  taskflowSource.indexOf('"data-flow-diagram"') !== -1 &&
  taskflowSource.indexOf("data-step-order") !== -1 &&
  taskflowSource.indexOf("data-flow-unreported") !== -1 &&
  taskflowSource.indexOf("PM.taskEvents") !== -1 &&
  /* 추정 금지: 지시·회신 본문 텍스트에서 단계를 추정하는 접근 없음 */
  taskflowSource.indexOf(".message") === -1 &&
  taskflowSource.indexOf(".reply") === -1
) {
  pass("taskflow.js: 실제 업무 flow 모델(계획 단계 순서·label·담당 · 명시 단계 이벤트 연결 · 계획/작업 단계 미보고 · 상태 이벤트 도식 자리 · 본문 추정 없음)");
} else {
  fail("taskflow.js 실제 업무 flow 모델/뷰 정의가 빠졌습니다");
}
/* feed taskflow 투영 실소비: item.taskflow(계약 pm-web/taskflow/1) → PM.taskflow.registerPlan/recordStageEvent */
if (
  taskboardSource.indexOf('TASKFLOW_CONTRACT = "pm-web/taskflow/1"') !== -1 &&
  taskboardSource.indexOf("function buildFlowStateFromFeed") !== -1 &&
  taskboardSource.indexOf("item.taskflow") !== -1 &&
  taskboardSource.indexOf("PM.taskflow.registerPlan(state, plan)") !== -1 &&
  taskboardSource.indexOf("PM.taskflow.recordStageEvent(state, ev)") !== -1 &&
  taskboardSource.indexOf("buildFlowStateFromFeed(parsed.items)") !== -1 &&
  taskboardSource.indexOf("taskflow: raw.taskflow === undefined ? null : raw.taskflow") !== -1 &&
  taskboardSource.indexOf("getFlowIngestStats") !== -1 &&
  taskboardSource.indexOf("board.setFlowState") !== -1
) {
  pass("taskboard.js: feed 항목의 taskflow 투영(contract pm-web/taskflow/1)을 PM.taskflow.registerPlan → recordStageEvent 로 실제 재구성(누락/깨진 투영은 건별 skip · 기존 setFlowState 유지)");
} else {
  fail("taskboard.js 에 feed taskflow 투영의 실제 registerPlan/recordStageEvent 연결이 없습니다");
}
/* 항목 단위 atomic 검증: 격리 후보 상태에서 전부 검증 후 성공 항목만 커밋(부분 적용 금지 · collision 폐기) */
if (
  taskboardSource.indexOf("function applyProjectionItem") !== -1 &&
  taskboardSource.indexOf("function projectionCollides") !== -1 &&
  taskboardSource.indexOf("isPlainObject(projection.steps)") !== -1 &&
  taskboardSource.indexOf("!Array.isArray(events)") !== -1 &&
  taskboardSource.indexOf("if (projectionCollides(state, taskId, messageId)) return { ok: false }") !== -1 &&
  taskboardSource.indexOf("applyProjectionItem(state, projection, taskId, messageId, stats)") !== -1
) {
  pass("taskboard.js: buildFlowStateFromFeed 항목 단위 atomic 검증(잘못된 plan/event · 비배열 steps/events · source/task collision 이면 해당 항목 전체 폐기 · 부분 적용 없음)");
} else {
  fail("taskboard.js 에 buildFlowStateFromFeed 항목 단위 atomic 검증이 없습니다");
}
/* 권위 4종 상태 이벤트 UI(계약 pm-web/authoritative-events/1) — 최소 5키 public projection 만 사용 */
const authEventsSource = fs.readFileSync(path.join(ROOT, "assets/auth-events.js"), "utf8");
if (
  authEventsSource.indexOf('CONTRACT = "pm-web/authoritative-events/1"') !== -1 &&
  authEventsSource.indexOf('var EVENT_KEYS = ["event_ref", "task_ref", "state", "registered_at", "link"]') !== -1 &&
  authEventsSource.indexOf('completed: "완료"') !== -1 &&
  authEventsSource.indexOf('blocked: "차단"') !== -1 &&
  authEventsSource.indexOf('approval_required: "승인 필요"') !== -1 &&
  authEventsSource.indexOf('due_overdue: "기한 초과"') !== -1 &&
  authEventsSource.indexOf("allow_completion_claim") !== -1 &&
  authEventsSource.indexOf("이력 정리됨(30일 경과)") !== -1 &&
  authEventsSource.indexOf("cursor_gap") !== -1 &&
  authEventsSource.indexOf("subscriber_off") !== -1 &&
  authEventsSource.indexOf("telegram_summary") !== -1 &&
  authEventsSource.indexOf("미보고") !== -1 &&
  authEventsSource.indexOf("계획/작업 단계 미보고") !== -1
) {
  pass("auth-events.js: 권위 4종 이벤트(완료/차단/승인 필요/기한 초과) · 5키 public projection · 이력 배너 · cursor gap/403/telegram 경계 정의");
} else {
  fail("auth-events.js 의 권위 이벤트 계약 정의가 빠졌습니다");
}
if (
  authEventsSource.indexOf('"api:dashboard:r"') !== -1 &&
  authEventsSource.indexOf("makeRestoreSubscriberId") !== -1 &&
  authEventsSource.indexOf('"retained_gt_feed_limit"') !== -1 &&
  authEventsSource.indexOf('"orphan_count_mismatch"') !== -1 &&
  authEventsSource.indexOf('"orphan_unverified"') !== -1 &&
  authEventsSource.indexOf("auth-events-feednote") !== -1 &&
  authEventsSource.indexOf("floor_seq") !== -1
) {
  pass("auth-events.js: 초기 상태 복원(새 subscriber_id 로 처음부터 재조회) · /feed 200건 초과 window orphan 판정 · 불일치 fail-closed · partial 배너 정의");
} else {
  fail("auth-events.js 의 초기 상태 복원/200건 초과 정합성 처리가 빠졌습니다");
}
const appJsForAuthEvents = fs.readFileSync(path.join(ROOT, "assets/app.js"), "utf8");
if (
  /function signOut\([\s\S]{0,2500}?PM\.authEvents\.reset\(\)/.test(appJsForAuthEvents) &&
  /function clearTempRecords\([\s\S]{0,1500}?PM\.authEvents\.reset\(\)/.test(appJsForAuthEvents)
) {
  pass("app.js: 로그아웃(signOut)·임시기록 정리 시 authEvents.reset() 호출 확인");
} else {
  fail("app.js 로그아웃 경로에서 authEvents.reset() 이 빠졌습니다");
}
if (
  authEventsSource.indexOf("innerHTML") === -1 &&
  authEventsSource.indexOf("outerHTML") === -1 &&
  authEventsSource.indexOf("insertAdjacentHTML") === -1 &&
  authEventsSource.indexOf("eval(") === -1 &&
  authEventsSource.indexOf("setInterval") === -1 &&
  !/fetch\(\s*["'`]https?:/.test(authEventsSource) &&
  authEventsSource.indexOf("/api/muse-chat/") === -1 &&
  authEventsSource.indexOf("/api/agent-chat/") === -1
) {
  pass("auth-events.js: innerHTML 미사용(textContent만) · 자동 폴링 없음 · 외부 절대 URL 직접 fetch 없음 · 기존 send/feed API 미사용");
} else {
  fail("auth-events.js 가 안전 렌더/읽기 전용 규칙을 벗어났습니다");
}

/* backend 4fa7f158 실제 _taskflow_projection fixture(로컬 TestClient 합성 데이터) 검증 자산 */
const projectionFixturePath = path.join(ROOT, "tests/fixtures/taskflow-projection-4fa7f158.json");
if (fs.existsSync(projectionFixturePath)) {
  const projectionFixture = JSON.parse(fs.readFileSync(projectionFixturePath, "utf8"));
  const scenarioKeys = Object.keys(projectionFixture.scenarios || {}).sort();
  if (
    projectionFixture.source &&
    projectionFixture.source.commit === "4fa7f1582de518ad72ada89ada9c393ed4b45381" &&
    projectionFixture.source.contract === "pm-web/taskflow/1" &&
    JSON.stringify(scenarioKeys) === JSON.stringify(["late_plan", "noop", "planless", "terminal_plan"]) &&
    projectionFixture.scenarios.terminal_plan.taskflow.task_completed === true &&
    projectionFixture.scenarios.terminal_plan.taskflow.stage === "완료"
  ) {
    pass("tests/fixtures/taskflow-projection-4fa7f158.json: backend 4fa7f158 실제 projection fixture(terminal_plan/planless/late_plan/noop) 포함");
  } else {
    fail("backend projection fixture 내용이 기대와 다릅니다: " + JSON.stringify(projectionFixture.source));
  }
} else {
  fail("backend 4fa7f158 projection fixture 파일이 없습니다: " + projectionFixturePath);
}
if (
  !/진행률\s*[:=]?\s*%|%\s*[)（]?\s*(진행|완료)/.test(taskboardSource) &&
  !/진행률\s*[:=]?\s*%|%\s*[)（]?\s*(진행|완료)/.test(taskflowSource) &&
  taskboardSource.indexOf('title="') === -1 &&
  taskflowSource.indexOf('title="') === -1 &&
  taskboardSource.indexOf("추정 %") === -1
) {
  pass("taskboard.js/taskflow.js: 작업 진행률 % · 완료 추정 표기 없음(응답 완료율만 사용)");
} else {
  fail("taskboard.js/taskflow.js 에 진행률 % 추정 표현이 있습니다");
}

/* 다중 수신 fan-out: 기본 gate-off 활성 5명 체크박스 + 미연결/준비 대기 2명 disabled + ALL 전체 선택 버튼 + 발송 전 대상/개수 요약 */
const multiBoxes = Array.prototype.map.call(
  doc.querySelectorAll('#multi-targets input[type="checkbox"]'),
  function (box) {
    const label = box.closest("label");
    return {
      id: box.id,
      value: box.value,
      disabled: box.disabled === true,
      label: label ? label.textContent.trim() : ""
    };
  }
);
const activeMultiValues = multiBoxes.filter(function (b) { return !b.disabled; }).map(function (b) { return b.value; });
const disabledMulti = multiBoxes.filter(function (b) { return b.disabled; });
if (
  JSON.stringify(activeMultiValues) === JSON.stringify(["muse", "pickle", "sryan", "chatgpt", "dot"]) &&
  disabledMulti.length === 2 &&
  disabledMulti.every(function (b) {
    return b.disabled === true && b.label.indexOf("미연결") !== -1;
  }) &&
  disabledMulti.filter(function (b) { return b.value === "gemini"; })[0].label.indexOf("미연결 · 준비 대기") !== -1 &&
  disabledMulti.filter(function (b) { return b.value === "agy"; })[0].label.indexOf("미연결 · 준비 대기") !== -1 &&
  multiBoxes.filter(function (b) { return b.value === "antigravity"; }).length === 0
) {
  pass("다중 발송 대상 체크박스 7개(기본 gate-off: 활성 5명 + Gemini·안티그래비티(agy) 미연결 · 준비 대기 disabled)");
} else {
  fail("다중 발송 대상 체크박스가 잘못되었습니다: " + JSON.stringify(multiBoxes));
}
const multiAllButton = doc.getElementById("multi-all");
const multiSummaryEl = doc.getElementById("multi-summary");
if (
  multiAllButton &&
  multiAllButton.getAttribute("aria-pressed") === "false" &&
  /\bALL\b/.test(multiAllButton.textContent) &&
  multiSummaryEl &&
  /발송 대상 0명/.test(multiSummaryEl.textContent) &&
  doc.getElementById("multi-toggle") &&
  doc.getElementById("multi-panel").hidden === true
) {
  pass("ALL 전체 선택 버튼과 전송 전 발송 대상/개수 요약 요소 확인(기본 단일 발송 모드)");
} else {
  fail("ALL 버튼 또는 발송 대상 요약이 없습니다");
}
if (
  doc.getElementById("multi-result") &&
  doc.getElementById("multi-result-summary") &&
  doc.getElementById("multi-result-list") &&
  doc.getElementById("multi-retry") &&
  doc.getElementById("multi-retry").hidden === true
) {
  pass("다중 발송 결과(성공/실패) · '실패 대상만 재시도' 요소 확인");
} else {
  fail("다중 발송 결과/재시도 요소가 없습니다");
}

/* 뮤즈 인증 키(MUSE_API_KEY) 전용 배지: 서버 인증 뮤즈만 ✨ 뮤즈, 공용 키는 계속 공용 키 표시 */
const chatSource = fs.readFileSync(path.join(ROOT, "assets/chat.js"), "utf8");
if (
  chatSource.indexOf('muse_key: { key: "muse_key", name: "✨ 뮤즈"') !== -1 &&
  /k === "muse_key" \|\| r === "muse"/.test(chatSource)
) {
  pass("chat.js: muse_key/sender=muse → ✨ 뮤즈 전용 발신자 해석");
} else {
  fail("chat.js 에 muse_key → ✨ 뮤즈 발신자 규칙이 없습니다");
}
if (chatSource.indexOf('bridge: { key: "bridge", name: "공용 키"') !== -1) {
  pass("chat.js: 공용 키(api_key/bridge)는 '공용 키' 배지로 표시");
} else {
  fail("공용 키 배지가 사라졌습니다");
}
/* vishing 전용 키(VISHING_API_KEY) 배지: vishing_key 와 sender=vishing 이 둘 다 일치할 때만 vishing */
if (
  chatSource.indexOf('vishing: { key: "vishing", name: "vishing"') !== -1 &&
  /k === "vishing_key" && r === "vishing"/.test(chatSource) &&
  /"dashboard-vishing": "vishing"/.test(chatSource) &&
  /TARGET_NAMES = \{[^}]*vishing: "vishing"/.test(chatSource) &&
  /chat\.VISHING_SOURCES = \{ vishing: true, "dashboard-vishing": true \}/.test(chatSource) &&
  /if \(k === "vishing_key" \|\| r === "vishing"\) \{[\s\S]*?return "unknown";/.test(chatSource) &&
  /kind === "vishing_key" \|\| sender === "vishing"/.test(chatSource) &&
  /vishing_key: "vishing"/.test(chatSource)
) {
  pass("chat.js: vishing_key + sender=vishing 둘 다 일치할 때만 vishing(무자격·불일치·충돌은 unknown/bridge/확인 불가) · dashboard-vishing→vishing 정규화 · → vishing 배지");
} else {
  fail("chat.js 에 vishing 발신자/통로 정규화/배지 규칙이 없습니다");
}
/* Gemini 인증 키(AGENT_GEMINI_API_KEY) 전용 배지: gemini_key 와 sender=gemini 가 둘 다 일치할 때만 ♊ Gemini */
if (
  chatSource.indexOf('gemini: { key: "gemini", name: "♊ Gemini"') !== -1 &&
  /k === "gemini_key" && r === "gemini"/.test(chatSource) &&
  /"dashboard-gemini": "gemini"/.test(chatSource) &&
  /TARGET_NAMES = \{[^}]*gemini: "Gemini"/.test(chatSource) &&
  /chat\.GEMINI_SOURCES = \{ gemini: true, "dashboard-gemini": true \}/.test(chatSource) &&
  /if \(k === "gemini_key" \|\| r === "gemini"\) \{[\s\S]*?return "unknown";/.test(chatSource) &&
  /kind === "gemini_key" \|\| sender === "gemini"/.test(chatSource)
) {
  pass("chat.js: gemini_key + sender=gemini 둘 다 일치할 때만 ♊ Gemini(무자격·불일치·충돌은 unknown/확인 불가) · dashboard-gemini→gemini 정규화 · → Gemini 배지");
} else {
  fail("chat.js 에 Gemini 발신자/통로 정규화/배지 규칙이 없습니다");
}
/* 안티그래비티 전용 키(AGENT_AGY_API_KEY) 배지: agy_key 와 sender=agy 가 둘 다 일치할 때만 🛸 안티그래비티 */
if (
  chatSource.indexOf('agy: { key: "agy", name: "🛸 안티그래비티"') !== -1 &&
  /k === "agy_key" && r === "agy"/.test(chatSource) &&
  /"dashboard-agy": "agy"/.test(chatSource) &&
  /TARGET_NAMES = \{[^}]*agy: "안티그래비티"/.test(chatSource) &&
  /chat\.AGY_SOURCES = \{ agy: true, "dashboard-agy": true \}/.test(chatSource) &&
  /if \(k === "agy_key" \|\| r === "agy"\) \{[\s\S]*?return "unknown";/.test(chatSource) &&
  /kind === "agy_key" \|\| sender === "agy"/.test(chatSource)
) {
  pass("chat.js: agy_key + sender=agy 둘 다 일치할 때만 🛸 안티그래비티(무자격·불일치·충돌은 unknown/확인 불가) · dashboard-agy→agy 정규화 · → 안티그래비티 배지");
} else {
  fail("chat.js 에 안티그래비티 발신자/통로 정규화/배지 규칙이 없습니다");
}
if (
  html.indexOf('<option value="gemini" disabled') !== -1 &&
  html.indexOf('♊ Gemini — 미연결 · 준비 대기</option>') !== -1 &&
  html.indexOf('id="multi-target-gemini" name="multi-target" value="gemini" disabled') !== -1 &&
  html.indexOf('ALL · 활성 5명 전체 선택') !== -1 &&
  html.indexOf('<option value="gemini">♊ Gemini</option>') !== -1 &&
  html.indexOf('<option value="gemini">♊ Gemini</option>') === html.lastIndexOf('<option value="gemini">♊ Gemini</option>')
) {
  pass("index.html: 기본 gate-off — Gemini 는 비서실 선택지·다중 체크박스에서 disabled(미연결 · 준비 대기), ALL 활성 5명, 현황판 필터에만 활성 option");
} else {
  fail("index.html 의 Gemini gate-off 기본 상태가 잘못되었습니다");
}
if (
  html.indexOf('<option value="agy" disabled') !== -1 &&
  html.indexOf('🛸 안티그래비티 — 미연결 · 준비 대기</option>') !== -1 &&
  html.indexOf('id="multi-target-agy" name="multi-target" value="agy" disabled') !== -1 &&
  html.indexOf('<option value="agy">🛸 안티그래비티</option>') !== -1 &&
  html.indexOf('<option value="agy">🛸 안티그래비티</option>') === html.lastIndexOf('<option value="agy">🛸 안티그래비티</option>') &&
  html.indexOf('value="antigravity"') === -1 &&
  html.indexOf('id="multi-target-antigravity"') === -1
) {
  pass("index.html: 안티그래비티는 agy 선택지로 승격(기본 gate-off — 비서실 선택지·다중 체크박스 disabled '미연결 · 준비 대기', 현황판 필터에만 활성 option) · antigravity 중복 없음");
} else {
  fail("index.html 의 안티그래비티(agy) gate-off 기본 상태가 잘못되었습니다");
}
const cssSource = fs.readFileSync(path.join(ROOT, "assets/styles.css"), "utf8");
if (
  /\.task-card\s*\{/.test(cssSource) &&
  /\.task-card-title\s*\{[^}]*text-overflow:\s*ellipsis/.test(cssSource) &&
  /\.board-detail\s*\{/.test(cssSource) &&
  /\.board-badge--attention\s*\{/.test(cssSource) &&
  /\.board-badge--held\s*\{/.test(cssSource) &&
  /\.flow-steps,/.test(cssSource) &&
  /\.flow-diagram\s*\{/.test(cssSource) &&
  /\.board-record-toggle\s*\{/.test(cssSource) &&
  /\.board-state--stale\s*\{/.test(cssSource) &&
  /\.board-state--error\s*\{/.test(cssSource) &&
  /\.board-state--empty\s*\{/.test(cssSource) &&
  /@media \(max-width: 720px\)[\s\S]*?\.task-list\s*\{[^}]*flex-direction:\s*column/.test(cssSource) &&
  /@media \(max-width: 720px\)[\s\S]*?\.task-card\s*\{[^}]*min-height:\s*64px/.test(cssSource) &&
  /@media \(max-width: 720px\)[\s\S]*?\.board-detail\s*\{[^}]*border-radius:\s*18px 18px 0 0/.test(cssSource) &&
  /@media \(max-width: 720px\)[\s\S]*?\.board-filter-toggle\s*\{[^}]*min-height:\s*48px/.test(cssSource)
) {
  pass("styles.css: 작업 현황판 간결 리스트/flow/보조 기록/보류 배지/상태(오류·빈·stale) 스타일 · 모바일 1열·하단 시트·터치 영역 48px");
} else {
  fail("styles.css 에 작업 현황판 UX 2차 스타일/모바일 규칙이 없습니다");
}
if (
  /\.bubble--theirs\.bubble--muse_key\s*\{[^}]*var\(--muse-soft\)/.test(cssSource) &&
  /\.msg-name--muse_key\s*\{/.test(cssSource) &&
  /\.msg-avatar--muse_key\s*\{/.test(cssSource)
) {
  pass("styles.css: ✨ 뮤즈 전용 배지 스타일(muse_key) 정의");
} else {
  fail("styles.css 에 muse_key 전용 스타일이 없습니다");
}
if (
  /\.bubble--theirs\.bubble--gemini\s*\{[^}]*var\(--gemini-soft\)/.test(cssSource) &&
  /\.msg-name--gemini\s*\{/.test(cssSource) &&
  /\.msg-avatar--gemini\s*\{/.test(cssSource) &&
  /\.chip--gemini\s*\{/.test(cssSource) &&
  /--gemini-soft:\s*#[0-9a-fA-F]{6}/.test(cssSource)
) {
  pass("styles.css: ♊ Gemini 전용 배지 스타일(gemini · 칩 · 색 변수) 정의");
} else {
  fail("styles.css 에 gemini 전용 스타일이 없습니다");
}
if (
  /\.bubble--theirs\.bubble--agy\s*\{[^}]*var\(--agy-soft\)/.test(cssSource) &&
  /\.msg-name--agy\s*\{/.test(cssSource) &&
  /\.msg-avatar--agy\s*\{/.test(cssSource) &&
  /\.chip--agy\s*\{/.test(cssSource) &&
  /--agy-soft:\s*#[0-9a-fA-F]{6}/.test(cssSource)
) {
  pass("styles.css: 🛸 안티그래비티 전용 배지 스타일(agy · 칩 · 색 변수) 정의");
} else {
  fail("styles.css 에 agy 전용 스타일이 없습니다");
}
if (/\.bubble--theirs\.bubble--bridge\s*\{/.test(cssSource)) {
  pass("styles.css: 공용 키(bridge) 스타일 유지");
} else {
  fail("styles.css 에 공용 키(bridge) 스타일이 없습니다");
}
if (
  /\.bubble--theirs\.bubble--vishing\s*\{[^}]*var\(--vishing-soft\)/.test(cssSource) &&
  /\.msg-name--vishing\s*\{/.test(cssSource) &&
  /\.msg-avatar--vishing\s*\{/.test(cssSource) &&
  /\.msg-sender--vishing\s*\{/.test(cssSource) &&
  /\.chip--vishing\s*\{/.test(cssSource) &&
  /--vishing-soft:\s*#[0-9a-fA-F]{6}/.test(cssSource)
) {
  pass("styles.css: vishing 전용 배지 스타일(vishing · 칩 · 이름표 · 색 변수) 정의");
} else {
  fail("styles.css 에 vishing 전용 스타일이 없습니다");
}

/* 읽음 표시(read_at/read_by): 상태 3종(완료 · 읽음 · {표시명} · KST 시각 (처리 대기) · 읽음 기록 없음), UI 자동 읽음 금지 */
const READ_NONE_TEXT = "\uC77D\uC74C \uAE30\uB85D \uC5C6\uC74C";
const READ_WAIT_TEXT = "(\uCC98\uB9AC \uB300\uAE30)";
if (
  chatSource.indexOf("readReceiptState") !== -1 &&
  chatSource.indexOf(READ_NONE_TEXT) !== -1 &&
  chatSource.indexOf("\uC77D\uC74C \u00B7 ") !== -1 &&
  chatSource.indexOf(READ_WAIT_TEXT) !== -1 &&
  chatSource.indexOf("kstShortLabel") !== -1 &&
  chatSource.indexOf("readElapsedLabel") !== -1
) {
  pass("chat.js: 읽음 상태 배지(읽음 · {표시명} · KST 시각 (처리 대기) · 읽음 기록 없음) · 경과 시간 규칙 정의");
} else {
  fail("chat.js 에 읽음 상태 배지 규칙이 없습니다");
}
if (
  /\.msg-read-receipt\s*\{/.test(cssSource) &&
  /\.msg-read-receipt--read\s*\{/.test(cssSource) &&
  /\.msg-read-receipt--none\s*\{/.test(cssSource) &&
  !/\.msg-read-receipt--unread\s*\{/.test(cssSource) &&
  !/\.msg-read-receipt--unknown\s*\{/.test(cssSource)
) {
  pass("styles.css: 읽음 상태 배지 스타일(읽음 · 읽음 기록 없음) 정의");
} else {
  fail("styles.css 에 읽음 상태 배지 스타일이 없습니다");
}
/* 읽음 배지는 pending 전용이 아닙니다 — pending · done · sending · failed 모든 상태의 메시지에 표시합니다.
 * 서버 read_at/read_by 는 원 지시 수신자의 첫 읽음이므로 원 지시 · 답변 · 회의 중계를 구분합니다. */
if (
  chatSource.indexOf('pair.status !== "pending"') === -1 &&
  chatSource.indexOf("readReceiptBadge(pair)") !== -1 &&
  chatSource.indexOf("\uB2F5\uBCC0 \uC77D\uC74C \uAE30\uB85D \uC5C6\uC74C") !== -1 &&
  chatSource.indexOf('role === "reply"') !== -1 &&
  chatSource.indexOf("\uC911\uACC4 \uC77D\uC74C") !== -1 &&
  /function relayRow\(pair\)[\s\S]*?readReceiptBadge\(pair, "relay"\)/.test(chatSource)
) {
  pass("chat.js: 읽음 배지를 pending 전용 조건 없이 모든 상태의 메시지(중계 줄 포함)에 표시하고 원 지시 · 답변 · 중계를 구분");
} else {
  fail("chat.js 읽음 배지가 아직 pending 전용이거나 원 지시/답변/중계 구분이 없습니다");
}
/* 답변 완료 표시(stateLabel)는 읽음(read_at)과 분리: pair.reply && acked → "답변 완료", 미확인 → "답변 도착" */
if (
  chatSource.indexOf('pair.acked ? "\uB2F5\uBCC0 \uC644\uB8CC" : "\uB2F5\uBCC0 \uB3C4\uCC29"') !== -1 &&
  chatSource.indexOf('pair.acked ? "\uC77D\uC74C"') === -1
) {
  pass("chat.js: stateLabel 의 답변 완료를 읽음(read_at)과 분리(답변 완료 / 답변 도착)");
} else {
  fail("chat.js stateLabel 이 아직 답변 완료를 '읽음'으로 표시합니다");
}
/* invalid read_at 은 읽음 기록 없음, 주체 없음은 확인 불가 */
if (
  /if \(pair\.readAt && kstParts\(pair\.readAt\)\)/.test(chatSource) &&
  chatSource.indexOf("\uD655\uC778 \uBD88\uAC00") !== -1
) {
  pass("chat.js: invalid read_at 은 읽음 기록 없음, 읽은 주체 없음은 확인 불가로 처리");
} else {
  fail("chat.js 에 read_at 파싱/주체 검증이 없습니다");
}
/* 대시보드 갱신 때 이미 화면에 있는 항목에도 서버의 read_at/read_by 를 반영합니다. */
const dashboardSource = fs.readFileSync(path.join(ROOT, "assets/dashboard.js"), "utf8");
if (
  dashboardSource.indexOf("var GEMINI_TARGET_READY = false;") !== -1 &&
  dashboardSource.indexOf('source: "dashboard-gemini"') !== -1 &&
  dashboardSource.indexOf('target: "gemini"') !== -1 &&
  dashboardSource.indexOf('var ALL_TARGET_KEYS = ["muse", "pickle", "sryan", "chatgpt", "dot", "gemini", "agy"]') !== -1 &&
  dashboardSource.indexOf('var ACTIVE_KEYS = ["muse", "pickle", "sryan", "chatgpt", "dot"]') !== -1 &&
  dashboardSource.indexOf('if (GEMINI_TARGET_READY) ACTIVE_KEYS.push("gemini")') !== -1 &&
  /if \(targetKey === "gemini"\) return \{ text: "♊ Gemini에게", tone: "gemini" \}/.test(dashboardSource) &&
  /UNAVAILABLE_TARGETS = \{[\s\S]*?gemini: \{[^}]*note: "미연결 · 준비 대기"/.test(dashboardSource) &&
  dashboardSource.indexOf('if (value === "gemini" && GEMINI_TARGET_READY) return null;') !== -1 &&
  dashboardSource.indexOf("function applyGate()") !== -1
) {
  pass("dashboard.js: Gemini 활성화 gate(GEMINI_TARGET_READY=false 기본) · dashboard-gemini → gemini · gate-on 시 ACTIVE_KEYS 6명 · ♊ Gemini에게 칩 · gate-off 선택/전송 차단");
} else {
  fail("dashboard.js 에 Gemini gate/활성 대상 정의가 없습니다");
}
/* 안티그래비티(AGY) 활성화 gate — Gemini gate 와 대칭 · 기본 fail-closed */
if (
  dashboardSource.indexOf("var AGY_TARGET_READY = false;") !== -1 &&
  dashboardSource.indexOf('source: "dashboard-agy"') !== -1 &&
  dashboardSource.indexOf('target: "agy"') !== -1 &&
  dashboardSource.indexOf('var ALL_TARGET_KEYS = ["muse", "pickle", "sryan", "chatgpt", "dot", "gemini", "agy"]') !== -1 &&
  dashboardSource.indexOf('if (AGY_TARGET_READY) ACTIVE_KEYS.push("agy")') !== -1 &&
  /if \(targetKey === "agy"\) return \{ text: "🛸 안티그래비티에게", tone: "agy" \}/.test(dashboardSource) &&
  /UNAVAILABLE_TARGETS = \{[\s\S]*?agy: \{[^}]*note: "미연결 · 준비 대기"/.test(dashboardSource) &&
  dashboardSource.indexOf('if (value === "agy" && AGY_TARGET_READY) return null;') !== -1 &&
  dashboardSource.indexOf('antigravity: { key: "antigravity"') === -1 &&
  dashboardSource.indexOf("agyTargetReady: function ()") !== -1
) {
  pass("dashboard.js: 안티그래비티 활성화 gate(AGY_TARGET_READY=false 기본) · dashboard-agy → agy · gate-on 시 ACTIVE_KEYS 6명 · 🛸 안티그래비티에게 칩 · gate-off 선택/전송 차단 · antigravity 승격 정리");
} else {
  fail("dashboard.js 에 안티그래비티(AGY) gate/활성 대상 정의가 없습니다");
}
/* 단일 발송도 다중과 동일한 응답 검증(validateSendResponse) + 결과 미확인·입력 복구·idemKey 유지 */
if (
  dashboardSource.indexOf("var check = validateSendResponse(res, chosen);") !== -1 &&
  dashboardSource.indexOf('idemKey = "dashsingle-"') !== -1 &&
  dashboardSource.indexOf('var SINGLE_KEY = "pm.dash.single.v1"') !== -1 &&
  dashboardSource.indexOf("function clearSinglePending()") !== -1 &&
  dashboardSource.indexOf("ctx.api.send(text, chosen.source, undefined, undefined, idemKey)") !== -1 &&
  dashboardSource.indexOf("clearSinglePending();") !== -1
) {
  pass("dashboard.js: 단일 발송도 validateSendResponse(target exact 일치·id 존재) 통과 시만 성공 발표 · 불일치/누락은 unverified·입력 복구·같은 idempotency_key 재사용");
} else {
  fail("단일 발송의 응답 검증/idempotency_key 유지 정책이 없습니다");
}
if (
  dashboardSource.indexOf("if (raw.read_at) pair.readAt = raw.read_at;") !== -1 &&
  dashboardSource.indexOf("if (raw.read_by) pair.readBy = raw.read_by;") !== -1 &&
  dashboardSource.indexOf("if (raw.read_auth_kind) pair.readAuthKind = raw.read_auth_kind;") !== -1
) {
  pass("dashboard.js: 기존 항목 갱신 때도 서버 read_at/read_by/read_auth_kind 반영(완료 포함)");
} else {
  fail("dashboard.js 가 기존 항목의 읽음 기록을 서버 값으로 갱신하지 않습니다");
}
/* 부정확한 단정 문구 금지: 자산 어디에도 "미열람"·"읽음 미확인" 문구가 없어야 합니다. */
const FORBIDDEN_WORDING = ["\uBBF8\uC5F4\uB78C", "\uC77D\uC74C \uBBF8\uD655\uC778"];
const wordingFiles = SCRIPTS.concat(["assets/styles.css", "index.html"]);
const forbiddenHits = [];
wordingFiles.forEach(function (file) {
  const source = fs.readFileSync(path.join(ROOT, file), "utf8");
  FORBIDDEN_WORDING.forEach(function (word) {
    if (source.indexOf(word) !== -1) forbiddenHits.push(file + ":" + word);
  });
});
if (!forbiddenHits.length) {
  pass("UI 자산에 \"미열람\" · \"읽음 미확인\" 문구 없음 — 읽음 기록 없음으로 통일");
} else {
  fail("UI 자산에 금지 문구가 있습니다: " + forbiddenHits.join(", "));
}
/* UI 자동 새로고침은 읽음 API(POST /api/muse-chat/read, pending?mark_read=true)를 절대 부르지 않습니다. */
const readApiCalls = SCRIPTS.filter(function (file) {
  const source = fs.readFileSync(path.join(ROOT, file), "utf8");
  return source.indexOf("/api/muse-chat/read") !== -1 || source.indexOf("mark_read") !== -1;
});
if (!readApiCalls.length) {
  pass("UI 자산은 읽음 API(/api/muse-chat/read, mark_read)를 호출하지 않음 — 자동 읽음 처리 금지");
} else {
  fail("UI 자산이 읽음 API를 호출합니다: " + readApiCalls.join(", "));
}

/* ------------------------------------------------- 3. 비밀값 · 개인정보 */
section("[3] 비밀값 · 개인정보 스캔");

const SKIP_DIRS = new Set(["node_modules", ".git"]);
const TEXT_FILE = /\.(js|mjs|cjs|html|css|md|json|ya?ml|txt)$/i;
const skippedFiles = new Set(["package-lock.json"]);

function walk(dir, out) {
  fs.readdirSync(dir, { withFileTypes: true }).forEach(function (entry) {
    if (SKIP_DIRS.has(entry.name)) return;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (TEXT_FILE.test(entry.name)) out.push(full);
  });
  return out;
}

const files = walk(ROOT, []);

const RULES = [
  { name: "공용 API 키 값", re: /MUSE_BRIDGE_API_KEY\s*[:=]\s*["'][^"'\s]+["']/ },
  { name: "Google API 키", re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: "OAuth 클라이언트 시크릿", re: /GOCSPX-[0-9A-Za-z_-]{10,}/ },
  { name: "GitHub 토큰", re: /(gh[pousr]_[0-9A-Za-z]{20,}|github_pat_[0-9A-Za-z_]{20,})/ },
  { name: "비밀키 PEM", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "JWT 형식 토큰", re: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { name: "휴대전화 번호", re: /01[016789][-\s]?\d{3,4}[-\s]?\d{4}/ },
  // 이메일 주소: example.com·invalid·localhost·릴레이 호스트는 제외
  { name: "이메일 주소", re: /[A-Za-z0-9._%+-]+@(?!(?:example\.(?:com|invalid)|localhost|.*googleusercontent\.com|.*onrender\.com))[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: "실명(사용자)", re: new RegExp("\\uAC15\\uB828\\uC6B0|kang" + "lyeonu") },
  { name: "Bearer 토큰 값", re: /Bearer\s+[A-Za-z0-9._-]{20,}/ }
];

let findings = 0;
files.forEach(function (file) {
  const rel = path.relative(ROOT, file);
  if (skippedFiles.has(path.basename(file))) return;
  const text = fs.readFileSync(file, "utf8");
  RULES.forEach(function (rule) {
    if (rule.re.test(text)) {
      fail(rel + " — " + rule.name + " 의심 패턴");
      findings += 1;
    }
  });
});
if (!findings) pass("스캔한 " + files.length + "개 파일에서 비밀값·개인정보 패턴 없음");

const configSource = fs.readFileSync(path.join(ROOT, "assets/config.js"), "utf8");
if (/GOOGLE_CLIENT_ID:\s*""/.test(configSource)) pass("config.js 의 GOOGLE_CLIENT_ID 기본값은 빈 문자열");
else console.warn("  ! config.js 에 클라이언트 ID가 들어 있습니다(공개 값이면 문제 없음)");

const appSource = fs.readFileSync(path.join(ROOT, "assets/app.js"), "utf8");
if (/localStorage\.setItem\(\s*SETTINGS_KEY/.test(appSource) && !/localStorage\.setItem\(\s*SESSION_KEY/.test(appSource)) {
  pass("세션 토큰은 sessionStorage 전용, 설정만 localStorage");
} else {
  fail("세션 토큰이 localStorage 에 저장될 수 있습니다");
}
if (/sessionStorage\.setItem\(\s*SESSION_KEY/.test(appSource)) pass("세션 토큰 sessionStorage 저장 확인");
else fail("세션 토큰 저장 코드를 찾지 못했습니다");

const htmlSource = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
if (htmlSource.indexOf("accounts.google.com/gsi/client") === -1) {
  pass("GIS 스크립트는 필요할 때만 동적으로 로드");
} else {
  fail("GIS 스크립트가 HTML에 고정 삽입되어 있습니다");
}

/* 채팅방 최신 말풍선 자동 스크롤: 최초 진입·탭 활성화·첫 feed 완료에만 강제 이동,
 * 자동 갱신은 최하단 근처(80px)일 때만 따라가고 위로 스크롤한 상태에서는 위치를 유지합니다. */
const agentChatSource = fs.readFileSync(path.join(ROOT, "assets/agent-chat.js"), "utf8");
if (
  /BOTTOM_THRESHOLD\s*=\s*80/.test(agentChatSource) &&
  agentChatSource.indexOf("function scrollToLatest") !== -1 &&
  agentChatSource.indexOf("requestAnimationFrame") !== -1 &&
  agentChatSource.indexOf("forceScroll") !== -1 &&
  agentChatSource.indexOf("firstFeedPending") !== -1 &&
  agentChatSource.indexOf("isNearBottom") !== -1
) {
  pass("agent-chat.js: 최신 말풍선 자동 스크롤(80px 추종·강제 이동 플래그·rAF 보정) 정의");
} else {
  fail("agent-chat.js 에 최신 말풍선 자동 스크롤 로직이 없습니다");
}

/* 다중 수신 · ALL fan-out: 대상별 독립 send + idempotency_key + 실패 대상만 재시도 + 가짜 source=all 금지 */
if (
  dashboardSource.indexOf('var ACTIVE_KEYS = ["muse", "pickle", "sryan", "chatgpt", "dot"]') !== -1 &&
  dashboardSource.indexOf('if (GEMINI_TARGET_READY) ACTIVE_KEYS.push("gemini")') !== -1 &&
  dashboardSource.indexOf('if (AGY_TARGET_READY) ACTIVE_KEYS.push("agy")') !== -1 &&
  dashboardSource.indexOf("function sendMulti") !== -1 &&
  dashboardSource.indexOf("function retryFailed") !== -1 &&
  dashboardSource.indexOf("function toggleMultiAll") !== -1 &&
  dashboardSource.indexOf("source: chosen.source") !== -1 &&
  dashboardSource.indexOf("idemKey: batchId + \"-\" + key") !== -1 &&
  dashboardSource.indexOf("ctx.api.send(batch.text, item.source, undefined, undefined, item.idemKey)") !== -1 &&
  !/source:\s*["']all["']/.test(dashboardSource) &&
  /function retryFailed\(\)[\s\S]*?var batch = multiBatch;[\s\S]*?return it\.state === "failed" \|\| it\.state === "unverified";[\s\S]*?runBatchItems\(batch, failedItems/.test(dashboardSource) &&
  appSource.indexOf("payload.idempotency_key = dedupe") !== -1
) {
  pass("dashboard.js/app.js: 다중 수신 대상별 독립 fan-out + 대상별 idempotency_key + 실패·미확인 대상만 재시도(가짜 source=all 없음)");
} else {
  fail("다중 수신 fan-out/재시도/idempotency 규칙이 없습니다");
}

/* PR #9 검수 보완 3건: sessionStorage 최소 batch 보존·계정 분리, res.id 검증, refresh race 병합, 전송 중/0명 disabled, 범위 명시 */
if (
  dashboardSource.indexOf('var MULTI_KEY = "pm.dash.multi.v1"') !== -1 &&
  dashboardSource.indexOf("sessionStorage.setItem(") !== -1 &&
  dashboardSource.indexOf("MULTI_KEY") !== -1 &&
  dashboardSource.indexOf("function restoreBatch") !== -1 &&
  dashboardSource.indexOf("raw.account.trim().toLowerCase() !== account") !== -1 &&
  dashboardSource.indexOf("state = \"unverified\"") !== -1 &&
  dashboardSource.indexOf("it.state === \"failed\" || it.state === \"unverified\"") !== -1 &&
  dashboardSource.indexOf("window.confirm(") !== -1 &&
  dashboardSource.indexOf("function hasUnfinishedItems") !== -1
) {
  pass("dashboard.js: 다중 batch sessionStorage 최소 보존 · 계정 식별자 불일치 폐기 · queued/sending→결과 미확인(unverified) · 잔존 실패/미확인 batch 확인(confirm)");
} else {
  fail("sessionStorage batch 보존/계정 분리/결과 미확인/잔존 batch 확인 로직이 없습니다");
}
if (
  appSource.indexOf('sessionStorage.removeItem("pm.dash.multi.v1")') !== -1 &&
  appSource.indexOf("accountId: function ()") !== -1 &&
  dashboardSource.indexOf("function reset()") !== -1 &&
  /function reset\(\)[\s\S]*?removeMultiStorage\(\)/.test(dashboardSource)
) {
  pass("app.js/dashboard.js: 로그아웃·임시 기록 지우기 시 pm.dash.multi.v1 즉시 삭제 · 계정 식별자(accountId) 노출");
} else {
  fail("로그아웃/임시 기록 지우기 시 다중 batch 삭제 또는 계정 식별자 연결이 없습니다");
}
if (
  dashboardSource.indexOf("function validateSendResponse(res, item)") !== -1 &&
  dashboardSource.indexOf('typeof res.id !== "string"') !== -1 &&
  dashboardSource.indexOf('typeof res.target !== "string" || !res.target.trim()') !== -1 &&
  dashboardSource.indexOf('res.target !== String(item.target)') !== -1 &&
  dashboardSource.indexOf("응답에 메시지 ID가 없어") !== -1 &&
  dashboardSource.indexOf("응답에 수신 대상(target)이 없어") !== -1 &&
  dashboardSource.indexOf("응답 대상이 요청 대상과 일치하지 않습니다") !== -1 &&
  dashboardSource.indexOf("item.msgId = res.id") !== -1
) {
  pass("dashboard.js: res.id 없는 2xx · target 누락/불일치는 성공으로 세지 않고 결과 미확인(사유 표시) · 같은 idemKey 재시도 유지");
} else {
  fail("res.id/target 검증 및 결과 미확인 분류가 없습니다");
}
if (
  dashboardSource.indexOf("function adoptServerEntry(entry, serverId)") !== -1 &&
  /function adoptServerEntry\(entry, serverId\)[\s\S]*?findOtherById\(serverId, entry\)[\s\S]*?feed = feed\.filter\(function \(item\) \{[\s\S]*?return item !== entry;/.test(dashboardSource) &&
  dashboardSource.indexOf("if (raw.read_at) pair.readAt = raw.read_at;") !== -1
) {
  pass("dashboard.js: refresh() 가 먼저 삽입한 동일 server ID 행으로 optimistic 항목을 병합(중복 행 0) · 서버 read/reply/status 필드 보존");
} else {
  fail("refresh() vs optimistic 동일 server ID 병합 로직이 없습니다");
}
if (
  /function setSending\(value\)[\s\S]*?els\.multiAll\.disabled = sending;[\s\S]*?if \(box\) box\.disabled = sending \|\| gatedOff\(key\);/.test(dashboardSource) &&
  /function gatedOff\(key\) \{[\s\S]*?key === "gemini" && !GEMINI_TARGET_READY[\s\S]*?key === "agy" && !AGY_TARGET_READY/.test(dashboardSource) &&
  dashboardSource.indexOf("function updateSendButton()") !== -1 &&
  dashboardSource.indexOf("els.send.disabled = sending || noTargets;") !== -1 &&
  dashboardSource.indexOf("var noTargets = multiMode && selectedMultiKeys().length === 0;") !== -1
) {
  pass("dashboard.js: 전송 중 다중 체크박스·ALL·토글·전송 버튼 실제 disabled · 다중 모드 선택 0명이면 전송 버튼 disabled");
} else {
  fail("전송 중 checkbox/ALL disabled 또는 0명 전송 버튼 제어가 없습니다");
}
if (pageText.indexOf("비서실 대시보드 전용") !== -1 && pageText.indexOf("에이전트 채팅방의 1회 질문") !== -1) {
  pass("index.html: 다중 발송은 '비서실 대시보드 전용' — 에이전트 채팅방 1회 질문·자동 회의는 기존 유지 명시");
} else {
  fail("다중 발송 UI 범위(비서실 대시보드 전용 · 에이전트 채팅방 기존 유지) 명시가 없습니다");
}

/* PR #9 최종 보안 보완 3건: mid-batch 세션 종료 안전 처리 · target 존재+exact 일치 필수 · sessionStorage 실패 경고 */
if (
  dashboardSource.indexOf("function isBatchActive(batch, startAccount)") !== -1 &&
  dashboardSource.indexOf("var batchEpoch = 0;") !== -1 &&
  dashboardSource.indexOf("batch.epoch !== batchEpoch") !== -1 &&
  dashboardSource.indexOf("multiBatch !== batch") !== -1 &&
  /function runBatchItems\(batch, pendingItems, startAccount\)[\s\S]*?isBatchActive\(batch, account\)[\s\S]*?await ctx\.api\.send\(batch\.text, item\.source, undefined, undefined, item\.idemKey\)[\s\S]*?isBatchActive\(batch, account\)/.test(dashboardSource) &&
  dashboardSource.indexOf("settleAbortedBatch(batch, account)") !== -1 &&
  dashboardSource.indexOf("if (run && run.aborted)") !== -1
) {
  pass("dashboard.js: 매 호출 전·후 isBatchActive(계정+multiBatch identity+epoch) 검증 — 401·로그아웃·계정 변경·기록 지우기 시 남은 발송 중단·in-flight 결과 무시");
} else {
  fail("mid-batch 세션 종료 안전 처리(isBatchActive/epoch/abort)가 없습니다");
}
if (
  dashboardSource.indexOf("if (res.target !== String(item.target))") !== -1 &&
  dashboardSource.indexOf("typeof res.target !== \"string\" || !res.target.trim()") !== -1 &&
  dashboardSource.indexOf("item.duplicate = !!res.duplicate;") !== -1 &&
  /function validateSendResponse\(res, item\)[\s\S]*?item\.msgId = res\.id/.test(dashboardSource)
) {
  pass("dashboard.js: 다중 응답은 target 존재(비어 있지 않은 문자열)+exact 일치 필수 — duplicate:true 응답도 같은 검증 통과 시에만 성공");
} else {
  fail("target 존재/exact 일치 검증이 없습니다");
}
const multiWarningEl = doc.getElementById("multi-storage-warning");
if (
  multiWarningEl &&
  multiWarningEl.hidden === true &&
  multiWarningEl.textContent.indexOf("새로고침") !== -1 &&
  multiWarningEl.textContent.indexOf("복구") !== -1 &&
  multiWarningEl.textContent.indexOf("중복 방지") !== -1 &&
  dashboardSource.indexOf('getElementById("multi-storage-warning")') !== -1 &&
  dashboardSource.indexOf("function markStorageFailure()") !== -1 &&
  dashboardSource.indexOf("function probeStorage()") !== -1
) {
  pass("index.html/dashboard.js: sessionStorage 쓰기 실패 감지 · 새로고침 복구 불가 경고 문구 표시(전송 전 확인)");
} else {
  fail("sessionStorage 쓰기 실패 경고 UI/감지가 없습니다");
}

/* ------------------------------------------- 4. 상태 이벤트 리듀서 단위 검증 (순수 함수) */
section("[4] 상태 이벤트 리듀서 단위 검증 (합성 이벤트 · front-only mock)");

const taskEvents = require(path.join(ROOT, "assets/taskevents.js"));
function check(bool, message) {
  if (bool) pass(message);
  else fail(message);
}
function ev(overrides) {
  return Object.assign(
    {
      task_id: "task-1",
      stage: "접수",
      source_message_id: "msg_source_1",
      updated_at: "2027-01-01T05:00:00.000Z",
      reason: "지시 접수",
      idempotency_key: "evt-1"
    },
    overrides || {}
  );
}

/* 스키마 검증: 허용 stage 7종 · 허용 외 stage/필수 필드 누락/잘못된 시각 거부 */
check(
  JSON.stringify(taskEvents.STAGES) === JSON.stringify(["접수", "계획", "진행", "검수", "보류", "완료", "실패"]),
  "stage 화이트리스트 7종(접수/계획/진행/검수/보류/완료/실패)"
);
check(taskEvents.STAGES.every(function (stage) { return taskEvents.validateEvent(ev({ stage: stage })).ok; }), "허용된 7개 stage 모두 검증 통과");
check(taskEvents.validateEvent(ev({ stage: "완료됨" })).ok === false, "허용 외 stage('완료됨') 거부");
check(taskEvents.validateEvent(ev({ stage: "" })).ok === false, "빈 stage 거부");
check(taskEvents.validateEvent(ev({ task_id: "" })).ok === false, "필수 필드 누락(task_id) 거부");
check(taskEvents.validateEvent(ev({ source_message_id: "" })).ok === false, "필수 필드 누락(source_message_id) 거부");
check(taskEvents.validateEvent(ev({ updated_at: "" })).ok === false, "필수 필드 누락(updated_at) 거부");
check(taskEvents.validateEvent(ev({ updated_at: "not-a-date" })).ok === false, "파싱 불가 updated_at 거부");
check(taskEvents.validateEvent(ev({ reason: "가".repeat(201) })).ok === false, "reason 길이 상한(200자) 초과 거부");
check(taskEvents.validateEvent(null).ok === false, "이벤트가 객체가 아니면 거부");
const normalized = taskEvents.validateEvent(ev({ updated_at: "2027-01-01T14:00:00+09:00", reason: "  근거   정리  " }));
check(
  normalized.ok &&
    normalized.event.updated_at === "2027-01-01T05:00:00.000Z" &&
    normalized.event.updated_kst === "2027-01-01 14:00 KST" &&
    normalized.event.reason === "근거 정리",
  "저장은 UTC ISO 정규화 · 표시는 KST(UTC+9) · reason 공백 정리"
);
check(taskEvents.kstLabel("2027-01-01T16:30:00.000Z") === "2027-01-02 01:30 KST", "KST 날짜 경계 표시");
check(taskEvents.validateEvent(ev({ idempotency_key: "" })).event.idempotency_key === "task-1|접수|2027-01-01T05:00:00.000Z", "idempotency_key 없으면 task_id|stage|updated_at 파생");

/* (g) stage 전이 시에만 이력 1줄 + 알림 1건 · (f) 다른 task_id 독립 */
const s0 = taskEvents.createState();
const r1 = taskEvents.applyEvent(s0, ev());
check(r1.ok && r1.applied && r1.action === "recorded", "(g) 첫 이벤트는 기록됨");
check(r1.state.history.length === 1 && r1.historyLine && r1.historyLine.stage === "접수", "(g) stage 전이 시 이력 1줄 기록");
check(r1.notification && r1.notification.task_id === "task-1" && r1.notification.stage === "접수", "(g) stage 전이 시 알림 1건");
check(s0.history.length === 0 && Object.keys(s0.tasks).length === 0, "리듀서는 입력 상태를 변형하지 않음(순수)");
check(r1.state.history[0].updated_kst === "2027-01-01 14:00 KST" && r1.state.history[0].previous_stage === null, "이력 줄에 KST 시각·이전 stage 기록");

/* (a) 같은 task_id + 같은 stage 반복 → 저장/알림 0 (상태 객체 동일) */
const r2 = taskEvents.applyEvent(r1.state, ev({ updated_at: "2027-01-01T05:05:00.000Z", idempotency_key: "evt-2", reason: "다시 접수" }));
check(r2.ok && !r2.applied && r2.action === "noop-same-stage", "(a) 같은 task_id + 같은 stage 반복은 no-op");
check(
  r2.state.tasks === r1.state.tasks &&
    r2.state.history === r1.state.history &&
    r2.state.appliedCount === 1 &&
    r2.state.notifiedCount === 1,
  "(a) 같은 stage 반복은 이력/기록/알림 0 (tasks·history 동일)"
);
check(
  r2.state.meta.watermarks["task-1"] === "2027-01-01T05:05:00.000Z" &&
    taskEvents.watermarkFor(r2.state, "task-1") === "2027-01-01T05:05:00.000Z",
  "(a) 같은 stage 반복은 별도 watermark meta 만 전진(최대 관측 updated_at)"
);
check(r2.historyLine === null && r2.notification === null, "(a) 같은 stage 반복은 이력/알림 0");
check(r2.state.history.length === 1 && r2.state.appliedCount === 1, "(a) 저장 건수 증가 0");

/* (a-2) watermark 기반 순서 역전 거부: 진행 10:00 → 진행 10:10 no-op → 검수 10:05 거부 */
const w1 = taskEvents.applyEvent(taskEvents.createState(), ev({ task_id: "task-w", stage: "진행", source_message_id: "msg_w", updated_at: "2027-01-01T10:00:00+09:00", idempotency_key: "w1" }));
const w2 = taskEvents.applyEvent(w1.state, ev({ task_id: "task-w", stage: "진행", source_message_id: "msg_w", updated_at: "2027-01-01T10:10:00+09:00", idempotency_key: "w2" }));
const w3 = taskEvents.applyEvent(w2.state, ev({ task_id: "task-w", stage: "검수", source_message_id: "msg_w", updated_at: "2027-01-01T10:05:00+09:00", idempotency_key: "w3" }));
check(w1.action === "recorded" && w2.action === "noop-same-stage", "(a-2) 진행 10:00 수용 → 진행 10:10 no-op");
check(w2.state.history.length === 1 && w2.notification === null, "(a-2) no-op 은 이력/알림 0");
check(w3.action === "noop-stale" && !w3.applied && w3.state === w2.state, "(a-2) 사이에 끼어든 이전 stage(검수 10:05) 는 watermark 로 거부");
check(w3.notification === null && w3.historyLine === null && w2.state.tasks["task-w"].stage === "진행", "(a-2) 거부된 이벤트는 이력/알림 0, stage 유지");
const w4 = taskEvents.applyEvent(w2.state, ev({ task_id: "task-w", stage: "검수", source_message_id: "msg_w", updated_at: "2027-01-01T10:15:00+09:00", idempotency_key: "w4" }));
check(w4.action === "recorded" && w4.state.tasks["task-w"].stage === "검수", "(a-2) watermark 보다 최신 stage 는 정상 기록");

/* (b) 같은 idempotency_key 중복 → 무시 */
const sB1 = taskEvents.applyEvent(r1.state, ev({ stage: "계획", updated_at: "2027-01-01T05:10:00.000Z", idempotency_key: "evt-plan" }));
const sB2 = taskEvents.applyEvent(sB1.state, ev({ stage: "계획", updated_at: "2027-01-01T05:10:00.000Z", idempotency_key: "evt-plan" }));
check(sB1.applied && !sB2.applied && sB2.action === "noop-duplicate", "(b) 같은 idempotency_key 재수신은 무시");
check(sB2.state === sB1.state && sB2.historyLine === null && sB2.notification === null, "(b) 중복 이벤트는 저장/알림 0");
/* 같은 키로 다른 stage/시각을 보내도 같은 이벤트로 간주해 무시(watermark 도 변경 0) */
const sB3 = taskEvents.applyEvent(sB1.state, ev({ stage: "검수", updated_at: "2027-01-01T05:20:00.000Z", idempotency_key: "evt-plan" }));
check(!sB3.applied && sB3.action === "noop-duplicate", "(b) 중복 idempotency_key 는 다른 stage·다른 시각이어도 무시");
check(sB3.state === sB1.state && taskEvents.watermarkFor(sB3.state, "task-1") === "2027-01-01T05:10:00.000Z", "(b) 중복 key 는 상태·watermark 변경 0");
/* 같은 key 라도 다른 task_id 여도 중복으로 무시 */
const sB4 = taskEvents.applyEvent(sB1.state, ev({ task_id: "task-9", source_message_id: "msg_other", stage: "접수", updated_at: "2027-01-01T05:30:00.000Z", idempotency_key: "evt-plan" }));
check(!sB4.applied && sB4.action === "noop-duplicate" && sB4.state === sB1.state, "(b) 이미 기록된 key 는 다른 task 여도 무시");
/* no-op 이었던 key 는 기록된 key 집합에 넣지 않음(같은 key 로 새 전이 허용) */
const sB5 = taskEvents.applyEvent(sB1.state, ev({ stage: "접수", updated_at: "2027-01-01T05:00:00.000Z", idempotency_key: "evt-never-recorded" }));
const sB6 = taskEvents.applyEvent(sB5.state, ev({ stage: "검수", updated_at: "2027-01-01T05:40:00.000Z", idempotency_key: "evt-never-recorded" }));
check(sB5.action === "noop-stale" && sB6.action === "recorded", "(b) no-op/rejected 로 끝난 key 는 기록된 key 집합에 넣지 않음(규칙 문서화)");

/* (c) 순서 역전: 늦게 도착한 이전 updated_at → 이미 더 최신 stage 가 있으면 무시(이력 0) */
const sC1 = taskEvents.applyEvent(sB1.state, ev({ stage: "진행", updated_at: "2027-01-01T05:30:00.000Z", idempotency_key: "evt-progress" }));
const sC2 = taskEvents.applyEvent(sC1.state, ev({ stage: "검수", updated_at: "2027-01-01T05:20:00.000Z", idempotency_key: "evt-review-old" }));
check(sC1.applied && sC1.state.tasks["task-1"].stage === "진행", "(c) 최신 단계 진행이 기록됨");
check(!sC2.applied && sC2.action === "noop-stale", "(c) 더 이전 updated_at 의 다른 stage 는 순서 역전으로 무시");
check(sC2.state === sC1.state && sC2.state.tasks["task-1"].stage === "진행" && sC2.state.history.length === sC1.state.history.length, "(c) 순서 역전 이벤트는 상태·이력 변경 0");
const sC3 = taskEvents.applyEvent(sC1.state, ev({ stage: "검수", updated_at: "2027-01-01T05:30:00.000Z", idempotency_key: "evt-tie" }));
check(!sC3.applied && sC3.action === "noop-stale", "(c) 같은 updated_at 의 다른 stage 도 무시(결정적)");

/* (d) 재시도: 실패 → 진행 허용 */
const sD1 = taskEvents.applyEvent(sC1.state, ev({ stage: "실패", updated_at: "2027-01-01T05:40:00.000Z", reason: "일시 오류", idempotency_key: "evt-fail" }));
const sD2 = taskEvents.applyEvent(sD1.state, ev({ stage: "진행", updated_at: "2027-01-01T05:45:00.000Z", reason: "재시도", idempotency_key: "evt-retry" }));
check(sD1.applied && sD1.state.tasks["task-1"].stage === "실패", "(d) 실패 기록");
check(sD2.applied && sD2.action === "recorded" && sD2.state.tasks["task-1"].stage === "진행", "(d) 실패 → 진행 재시도 전이 허용");
check(sD2.historyLine.previous_stage === "실패" && sD2.state.history.length === sD1.state.history.length + 1, "(d) 재시도도 이력 1줄");

/* (e) 보류 → 진행 복귀 허용 */
const sE1 = taskEvents.applyEvent(sD2.state, ev({ stage: "보류", updated_at: "2027-01-01T05:50:00.000Z", reason: "검수 대기", idempotency_key: "evt-hold" }));
const sE2 = taskEvents.applyEvent(sE1.state, ev({ stage: "진행", updated_at: "2027-01-01T05:55:00.000Z", reason: "복귀", idempotency_key: "evt-resume" }));
check(sE1.applied && sE2.applied && sE2.state.tasks["task-1"].stage === "진행", "(e) 보류 → 진행 복귀 허용");
/* (h) 완료는 종료 상태 */
const sH1 = taskEvents.applyEvent(sE2.state, ev({ stage: "완료", updated_at: "2027-01-01T06:00:00.000Z", idempotency_key: "evt-done" }));
const sH2 = taskEvents.applyEvent(sH1.state, ev({ stage: "진행", updated_at: "2027-01-01T06:05:00.000Z", idempotency_key: "evt-after-done" }));
check(sH1.applied && sH1.state.tasks["task-1"].stage === "완료", "(h) 완료 전이 기록");
check(!sH2.applied && sH2.action === "noop-terminal" && sH2.state === sH1.state, "(h) 완료 이후 다른 stage 는 기록하지 않음(종료 상태)");

/* (h-2) 단계 완료 ≠ 전체 작업 완료: task-level 완료만 전체 종료 · 단계 완료는 그 단계에만 terminal */
const stepTaskState = taskEvents.createState();
const st1 = taskEvents.applyEvent(stepTaskState, ev({ task_id: "task-steps", source_message_id: "msg_steps", stage: "진행", step_order: 1, updated_at: "2027-01-01T10:00:00+09:00", idempotency_key: "st-1" }));
const st2 = taskEvents.applyEvent(st1.state, ev({ task_id: "task-steps", source_message_id: "msg_steps", stage: "완료", step_order: 1, updated_at: "2027-01-01T10:10:00+09:00", idempotency_key: "st-2" }));
const st3 = taskEvents.applyEvent(st2.state, ev({ task_id: "task-steps", source_message_id: "msg_steps", stage: "검수", step_order: 1, updated_at: "2027-01-01T10:15:00+09:00", idempotency_key: "st-3" }));
const st4 = taskEvents.applyEvent(st2.state, ev({ task_id: "task-steps", source_message_id: "msg_steps", stage: "진행", step_order: 2, updated_at: "2027-01-01T10:20:00+09:00", idempotency_key: "st-4" }));
const st5 = taskEvents.applyEvent(st4.state, ev({ task_id: "task-steps", source_message_id: "msg_steps", stage: "완료", step_order: 2, updated_at: "2027-01-01T10:30:00+09:00", idempotency_key: "st-5" }));
const st6 = taskEvents.applyEvent(st5.state, ev({ task_id: "task-steps", source_message_id: "msg_steps", stage: "완료", updated_at: "2027-01-01T10:40:00+09:00", idempotency_key: "st-6" }));
const st7 = taskEvents.applyEvent(st6.state, ev({ task_id: "task-steps", source_message_id: "msg_steps", stage: "진행", updated_at: "2027-01-01T10:50:00+09:00", idempotency_key: "st-7" }));
const st8 = taskEvents.applyEvent(st6.state, ev({ task_id: "task-steps", source_message_id: "msg_steps", stage: "진행", step_order: 1, updated_at: "2027-01-01T10:55:00+09:00", idempotency_key: "st-8" }));
check(st1.action === "recorded" && st2.action === "recorded", "(h-2) 1단계 진행 → 1단계 완료 기록");
check(st3.action === "noop-terminal" && st3.terminalScope === "step", "(h-2) 완료된 같은 단계(step_order 1)의 다른 stage 만 차단(terminalScope step)");
check(st4.action === "recorded" && st5.action === "recorded", "(h-2) 1단계 완료가 2단계 진행/완료 전이를 막지 않음");
check(st5.state.tasks["task-steps"].steps["1"].stage === "완료" && st5.state.tasks["task-steps"].steps["2"].stage === "완료", "(h-2) 단계별 상태 맵에 각각 유지");
check(st5.state.tasks["task-steps"].stage === null, "(h-2) 1·2단계 완료만으로 task-level 완료가 되지 않음(step 완료 ≠ task 완료)");
check(st6.action === "recorded" && st6.state.tasks["task-steps"].stage === "완료", "(h-2) task-level 완료(step_order 없음) 전이 기록");
check(st7.action === "noop-terminal" && st7.terminalScope === "task", "(h-2) task-level 완료 이후 task-level 이벤트는 전체 terminal 차단");
check(st8.action === "noop-terminal" && st8.terminalScope === "task", "(h-2) task-level 완료 이후 단계 이벤트도 전체 terminal 차단");
check(st6.state.tasks["task-steps"].steps["1"].stage === "완료" && st6.state.tasks["task-steps"].steps["2"].stage === "완료", "(h-2) task 완료 후에도 단계 상태 보존");

/* (f) 동시 별도 task_id 독립 처리 — task-2 이벤트가 task-1 상태를 바꾸지 않음 */
const beforeTask1 = sE2.state.tasks["task-1"];
const sF1 = taskEvents.applyEvent(sE2.state, ev({ task_id: "task-2", stage: "계획", source_message_id: "msg_source_2", updated_at: "2027-01-01T05:02:00.000Z", idempotency_key: "evt-t2-plan" }));
const sF2 = taskEvents.applyEvent(sF1.state, ev({ task_id: "task-2", stage: "진행", source_message_id: "msg_source_2", updated_at: "2027-01-01T05:12:00.000Z", idempotency_key: "evt-t2-progress" }));
check(sF1.applied && sF2.applied, "(f) 별도 task_id 이벤트가 독립적으로 기록됨");
check(sF2.state.tasks["task-1"] === beforeTask1, "(f) task-2 처리 후에도 task-1 상태 객체 불변(간섭 0)");
check(sF2.state.tasks["task-1"].stage === "진행" && sF2.state.tasks["task-2"].stage === "진행", "(f) 두 작업이 각자 자기 stage 유지");
check(sF2.state.history.length === sE2.state.history.length + 2, "(f) 두 작업 이력이 각각 1줄씩만 추가");
/* 다른 task_id 에서 같은 stage 이름은 서로 독립 */
check(sF2.state.tasks["task-2"].history.length === 2 && sF2.state.tasks["task-1"].history.length === 7, "(f) 작업별 이력 분리");

/* 일괄 적용: 중복·역전이 섞여도 전이 시에만 기록 */
const batch = taskEvents.applyBatch(taskEvents.createState(), [
  ev({ stage: "접수", idempotency_key: "b1" }),
  ev({ stage: "접수", updated_at: "2027-01-01T05:01:00.000Z", idempotency_key: "b2" }),
  ev({ stage: "계획", updated_at: "2027-01-01T05:02:00.000Z", idempotency_key: "b3" }),
  ev({ stage: "계획", updated_at: "2027-01-01T05:02:00.000Z", idempotency_key: "b3" }),
  ev({ stage: "검수", updated_at: "2027-01-01T05:01:30.000Z", idempotency_key: "b4" }),
  ev({ stage: "진행", updated_at: "2027-01-01T05:03:00.000Z", idempotency_key: "b5" })
]);
check(
  JSON.stringify(batch.results.map(function (r) { return r.action; })) ===
    JSON.stringify(["recorded", "noop-same-stage", "recorded", "noop-duplicate", "noop-stale", "recorded"]),
  "일괄 적용: stage 전이 시에만 기록(반복·중복·역전은 저장/알림 0)"
);
check(batch.state.history.length === 3 && batch.state.appliedCount === 3 && batch.state.notifiedCount === 3, "일괄 적용 후 이력/알림은 실제 전이 3건만");

/* (j) 엄격 string·ID 형식 검증 · 타임존 없는 ISO 거부 */
check(taskEvents.validateEvent(ev({ task_id: 123 })).ok === false, "task_id 가 string 이 아니면 거부(숫자 강제 변환 금지)");
check(taskEvents.validateEvent(ev({ task_id: "task 1" })).ok === false, "task_id 공백/잘못된 형식 거부");
check(taskEvents.validateEvent(ev({ task_id: "__proto__" })).ok === false, "task_id __proto__ 거부");
check(taskEvents.validateEvent(ev({ source_message_id: 123 })).ok === false, "source_message_id 가 string 이 아니면 거부");
check(taskEvents.validateEvent(ev({ source_message_id: "msg" })).ok === false, "source_message_id 가 msg_ 형식이 아니면 거부");
check(taskEvents.validateEvent(ev({ source_message_id: "msg_a b" })).ok === false, "source_message_id 에 공백이 있으면 거부");
check(taskEvents.validateEvent(ev({ updated_at: "2027-01-01T05:00:00" })).ok === false, "타임존 없는 updated_at 거부");
check(taskEvents.validateEvent(ev({ updated_at: "2027-01-01" })).ok === false, "날짜만 있는 updated_at 거부");
check(taskEvents.validateEvent(ev({ updated_at: "2027-01-01T05:00:00+09:00" })).ok === true, "타임존(+09:00) 포함 ISO 허용");

/* (j) 기존 task 에 다른 source_message_id → reject(명시적 연관 왜곡 방지) */
const mismatch = taskEvents.applyEvent(r1.state, ev({ task_id: "task-1", source_message_id: "msg_source_2", stage: "진행", updated_at: "2027-01-01T06:00:00.000Z", idempotency_key: "evt-mismatch" }));
check(mismatch.action === "rejected" && !mismatch.ok && mismatch.applied === false, "(j) 기존 task 에 다른 source_message_id 는 reject");
check(mismatch.state === r1.state && r1.state.history.length === 1, "(j) source 불일치 reject 는 상태·이력 변경 0");

/* 프로토타입 안전: 내부 맵은 Object.create(null), constructor/toString 같은 키도 안전하게 기록 */
const protoState = taskEvents.applyEvent(
  taskEvents.createState(),
  ev({ task_id: "constructor", source_message_id: "msg_proto", stage: "접수", updated_at: "2027-01-01T07:00:00.000Z", idempotency_key: "__proto__" })
);
check(protoState.action === "recorded", "constructor/__proto__ 같은 key 도 프로토타입 오염 없이 기록");
check(Object.getPrototypeOf(protoState.state.tasks) === null, "tasks 맵은 Object.create(null)");
check(Object.getPrototypeOf(protoState.state.seenKeys) === null, "seenKeys 맵은 Object.create(null)");
check(Object.getPrototypeOf(protoState.state.meta.watermarks) === null, "watermarks 맵은 Object.create(null)");
check(Object.prototype.hasOwnProperty.call(protoState.state.tasks, "constructor") && protoState.state.tasks.constructor.stage === "접수", "constructor 는 own property 로만 기록");
check(({}).stage === undefined && Object.prototype.hasOwnProperty.call({}, "constructor") === false, "전역 Object.prototype 오염 없음");

/* 명시 기록만 사용: 연결된 명시 이벤트가 없으면 null(UI 는 '진척 미보고'), 있으면 그 기록만 반환 */
check(taskEvents.explicitProgressFor(batch.state, "msg_unrelated") === null, "명시 상태 기록이 없는 지시는 null(진척 미보고)");
const linkedNo = taskEvents.explicitProgressFor(batch.state, "msg_source_1");
check(linkedNo && linkedNo.length === 1 && linkedNo[0].stage === "진행", "명시 상태 기록이 있는 지시만 해당 작업 상태 반환(본문 추정 없음)");
check(taskEvents.explicitProgressFor(taskEvents.createState(), "msg_source_1") === null, "이벤트가 하나도 없으면 null");

/* ------------------------------------------- 5. 실제 업무 flow 모델 계약 검증 */
section("[5] 실제 업무 작업 단계(flow) 모델 계약 검증 (계획 단계 · 명시 이벤트 · 미보고 · 우선순위)");

const taskflow = require(path.join(ROOT, "assets/taskflow.js"));

const planRaw = {
  task_id: "task-flow-1",
  source_message_id: "msg_flow_source_1",
  steps: [
    { order: 2, label: "검수", assignee: "뮤즈" },
    { order: 1, label: "요구사항 정리", assignee: "닷" }
  ]
};
const planCheck = taskflow.validatePlan(planRaw);
check(
  planCheck.ok &&
    planCheck.plan.steps[0].order === 1 &&
    planCheck.plan.steps[0].label === "요구사항 정리" &&
    planCheck.plan.steps[0].assignee === "닷" &&
    planCheck.plan.steps[1].order === 2 &&
    planCheck.plan.steps[1].assignee === "뮤즈",
  "계획 단계 검증: 순서 정렬 · label · 담당(assignee) 필수"
);
check(!taskflow.validatePlan(Object.assign({}, planRaw, { steps: [] })).ok, "계획 단계 없음 거부");
check(!taskflow.validatePlan(Object.assign({}, planRaw, { task_id: "task bad" })).ok, "잘못된 task_id 거부");
check(!taskflow.validatePlan(Object.assign({}, planRaw, { source_message_id: "nope" })).ok, "잘못된 source_message_id 거부");
check(
  !taskflow.validatePlan(Object.assign({}, planRaw, { steps: [{ order: 1, label: "a", assignee: "x" }, { order: 1, label: "b", assignee: "y" }] })).ok,
  "중복 순서 거부"
);
check(!taskflow.validatePlan(Object.assign({}, planRaw, { steps: [{ order: 1, label: "", assignee: "x" }] })).ok, "빈 label 거부");
check(!taskflow.validatePlan(Object.assign({}, planRaw, { steps: [{ order: 1, label: "a", assignee: "" }] })).ok, "빈 담당 거부");

let flowState1 = taskflow.createFlowState();
const noReport = taskflow.buildTaskFlowView(flowState1, { id: "msg_flow_source_1" });
check(
  noReport.reported === false && noReport.headline === "계획/작업 단계 미보고" && noReport.steps.length === 0,
  "계획·단계 이벤트가 없으면 '계획/작업 단계 미보고' · 가짜 단계 0개"
);
check(noReport.diagram.reported === false && noReport.diagram.placeholder === true, "상태 이벤트 도식은 placeholder 만 표시");
const noInfer = taskflow.buildTaskFlowView(flowState1, {
  id: "msg_other",
  message: "[계획][진행][완료] 100% 검수 완료",
  reply: "진행 완료 단계입니다"
});
check(noInfer.reported === false && noInfer.headline === "계획/작업 단계 미보고", "본문 키워드·% 문자열로 단계를 추정하지 않음");

const reg = taskflow.registerPlan(flowState1, planRaw);
check(reg.ok && reg.applied && reg.action === "plan-recorded", "계획 등록(명시 task_id/source_message_id)");
flowState1 = reg.state;
check(taskflow.registerPlan(flowState1, planRaw).ok === false, "같은 task_id/source_message_id 중복 계획 거부");
const planOnly = taskflow.buildTaskFlowView(flowState1, { id: "msg_flow_source_1" });
check(
  planOnly.reported === true &&
    planOnly.planReported === true &&
    planOnly.stageReported === false &&
    planOnly.headline === "계획 보고됨 · 작업 단계 미보고",
  "계획만 있고 단계 이벤트가 없으면 단계는 미보고"
);
check(
  planOnly.steps.length === 2 &&
    planOnly.steps[0].state === "미보고" &&
    planOnly.steps[0].reported === false &&
    planOnly.steps[1].state === "미보고",
  "이벤트 없는 계획 단계는 '미보고'"
);

function flowEv(overrides) {
  return Object.assign(
    {
      task_id: "task-flow-1",
      stage: "진행",
      source_message_id: "msg_flow_source_1",
      updated_at: "2027-01-01T05:00:00.000Z",
      reason: "착수",
      step_order: 1,
      idempotency_key: "f1"
    },
    overrides || {}
  );
}
const fe1 = taskflow.recordStageEvent(flowState1, flowEv());
check(fe1.ok && fe1.applied && fe1.action === "recorded", "명시 단계 이벤트 기록");
flowState1 = fe1.state;
const v1 = taskflow.buildTaskFlowView(flowState1, { id: "msg_flow_source_1" });
check(
  v1.steps[0].state === "진행" &&
    v1.steps[0].changedAtKst === "2027-01-01 14:00 KST" &&
    v1.steps[0].evidence === "착수" &&
    v1.steps[0].reported === true,
  "단계별 실제 상태 · 변경 시간(KST) · 근거"
);
check(v1.steps[1].state === "미보고" && v1.steps[1].reported === false, "이벤트 없는 다른 단계는 미보고 유지");
check(
  v1.diagram.reported === true &&
    v1.diagram.stages.filter(function (x) { return x.stage === "진행"; })[0].reached === true &&
    v1.diagram.stages.filter(function (x) { return x.stage === "완료"; })[0].reached === false,
  "상태 이벤트 도식은 명시 이벤트가 있는 stage 만 채움"
);
check(v1.currentStage === "진행" && v1.currentStageKst === "2027-01-01 14:00 KST", "현재 명시 업무 상태와 KST 시각");

const dupStage = taskflow.recordStageEvent(flowState1, flowEv({ updated_at: "2027-01-01T05:10:00.000Z", idempotency_key: "f2" }));
check(dupStage.action === "noop-same-stage" && dupStage.applied === false && dupStage.state.events.tasks === flowState1.events.tasks && dupStage.state.events.history === flowState1.events.history && dupStage.historyLine === null, "같은 단계 반복은 기록 없음(단계 전이 시에만)");
const dupKey = taskflow.recordStageEvent(flowState1, flowEv({ stage: "검수", step_order: 2, updated_at: "2027-01-01T05:20:00.000Z", idempotency_key: "f1" }));
check(dupKey.action === "noop-duplicate" && dupKey.state === flowState1, "idempotency_key 중복은 무시");
const s2 = taskflow.recordStageEvent(flowState1, flowEv({ updated_at: "2027-01-01T05:20:00.000Z", step_order: 2, reason: "2단계 착수", idempotency_key: "f3" }));
check(s2.action === "recorded" && s2.applied === true, "다른 계획 단계의 같은 stage 는 전이로 기록");
flowState1 = s2.state;
const v2 = taskflow.buildTaskFlowView(flowState1, { id: "msg_flow_source_1" });
check(v2.steps[0].state === "진행" && v2.steps[1].state === "진행" && v2.steps[1].evidence === "2단계 착수", "단계별 상태가 독립 갱신");
check(v2.history.length === 2, "기록된 단계 전이 이력은 전이 건수만");

check(
  taskflow.recordStageEvent(flowState1, flowEv({ step_order: 9, updated_at: "2027-01-01T05:30:00.000Z", idempotency_key: "f4" })).action === "rejected",
  "계획에 없는 step_order 거부"
);
check(
  taskflow.recordStageEvent(taskflow.createFlowState(), flowEv({ task_id: "task-orphan", source_message_id: "msg_orphan", step_order: 1 })).action === "rejected",
  "계획 없는 step_order 이벤트 거부"
);
check(
  taskflow.recordStageEvent(flowState1, flowEv({ task_id: "task-other", updated_at: "2027-01-01T05:40:00.000Z", idempotency_key: "f5" })).action === "rejected",
  "계획의 source_message_id 와 다른 task_id 이벤트 거부"
);
check(
  taskflow.recordStageEvent(flowState1, flowEv({ source_message_id: "msg_other_src", updated_at: "2027-01-01T06:00:00.000Z", idempotency_key: "f6" })).action === "rejected",
  "계획 task_id 와 다른 source_message_id 이벤트 거부"
);
check(taskflow.buildTaskFlowView(flowState1, { id: "msg_unrelated" }).reported === false, "다른 지시(source_message_id)에는 이 flow 가 연결되지 않음");
check(taskflow.buildTaskFlowView(flowState1, { id: "msg_unrelated", message: "진행 중", reply: "[보류/미실행] 승인 대기" }).reported === false, "다른 지시의 본문·접두사로 flow 를 만들지 않음");

/* 업무 상태 우선순위: 명시 단계 이벤트 > 접두사 배지(fallback) */
const explicitState = taskflow.resolveWorkState(v2, { key: "held", text: "보류/미실행" });
check(explicitState && explicitState.source === "explicit" && explicitState.text === "진행", "명시 업무 상태(단계 이벤트)가 접두사 배지보다 우선");
const fallbackState = taskflow.resolveWorkState(noReport, { key: "held", text: "보류/미실행" });
check(fallbackState && fallbackState.source === "fallback" && fallbackState.key === "held" && fallbackState.text === "보류/미실행", "명시 이벤트가 없으면 접두사 주의 배지 fallback");
check(taskflow.resolveWorkState(noReport, null) === null, "둘 다 없으면 업무 상태 없음");

/* 단계 완료 ≠ 전체 작업 완료 (flow 뷰): 단계 1·2 완료만으로 taskCompleted 가 되지 않고 task-level 완료 후에만 완료 */
function sepEv(overrides) {
  return Object.assign(
    {
      task_id: "task-sep",
      source_message_id: "msg_sep_src",
      stage: "진행",
      updated_at: "2027-01-01T05:00:00.000Z",
      reason: "근거",
      idempotency_key: "sep"
    },
    overrides || {}
  );
}
let sepFlow = taskflow.createFlowState();
sepFlow = taskflow.registerPlan(sepFlow, {
  task_id: "task-sep",
  source_message_id: "msg_sep_src",
  steps: [
    { order: 1, label: "a", assignee: "x" },
    { order: 2, label: "b", assignee: "y" }
  ]
}).state;
sepFlow = taskflow.recordStageEvent(sepFlow, sepEv({ stage: "진행", step_order: 1, updated_at: "2027-01-01T05:00:00.000Z", idempotency_key: "sep-1" })).state;
sepFlow = taskflow.recordStageEvent(sepFlow, sepEv({ stage: "완료", step_order: 1, updated_at: "2027-01-01T05:10:00.000Z", idempotency_key: "sep-2" })).state;
const sepMid = taskflow.recordStageEvent(sepFlow, sepEv({ stage: "진행", step_order: 2, updated_at: "2027-01-01T05:20:00.000Z", idempotency_key: "sep-3" }));
check(sepMid.ok && sepMid.applied, "1단계 완료 후 2단계 진행 전이가 기록됨");
sepFlow = sepMid.state;
const sepMid2 = taskflow.recordStageEvent(sepFlow, sepEv({ stage: "완료", step_order: 2, updated_at: "2027-01-01T05:30:00.000Z", idempotency_key: "sep-4" }));
check(sepMid2.ok && sepMid2.applied, "1단계 완료 후 2단계 완료 전이가 기록됨");
sepFlow = sepMid2.state;
const sepView = taskflow.buildTaskFlowView(sepFlow, { id: "msg_sep_src" });
check(sepView.taskCompleted === false && sepView.taskStageReported === false, "단계 1·2 완료만으로 task 완료로 보지 않음(step 완료 ≠ task 완료)");
check(sepView.steps[0].state === "완료" && sepView.steps[1].state === "완료", "단계별 상태 각각 유지");
check(sepView.headline.indexOf("전체 작업 상태 미보고") !== -1, "단계 완료 headline 에 전체 작업 상태 미보고 병기");
const sepState = taskflow.resolveWorkState(sepView, null);
check(sepState && sepState.source === "explicit" && sepState.text === "단계 2 완료 · 전체 작업 상태 미보고", "단계 완료를 전체 작업 완료로 표기하지 않음");
const sepDone = taskflow.recordStageEvent(sepFlow, sepEv({ stage: "완료", updated_at: "2027-01-01T05:40:00.000Z", idempotency_key: "sep-5" }));
check(sepDone.ok && sepDone.applied, "task-level 완료(step_order 없음) 전이 기록");
sepFlow = sepDone.state;
const sepViewDone = taskflow.buildTaskFlowView(sepFlow, { id: "msg_sep_src" });
check(sepViewDone.taskCompleted === true && sepViewDone.taskStage === "완료" && sepViewDone.currentStageScope === "task", "task-level 완료 후에만 전체 작업 완료");
check(taskflow.resolveWorkState(sepViewDone, null).text === "전체 작업 완료", "task-level 완료 표시는 전체 작업 완료");
const sepAfterDone = taskflow.recordStageEvent(sepFlow, sepEv({ stage: "진행", step_order: 1, updated_at: "2027-01-01T05:50:00.000Z", idempotency_key: "sep-6" }));
check(sepAfterDone.action === "noop-terminal" && sepAfterDone.terminalScope === "task", "task-level 완료 이후에만 전체 terminal 차단");

console.log("");
if (failures) {
  console.error("검사 실패: " + failures + "건");
  process.exit(1);
}
console.log("모든 정적 검사를 통과했습니다.");
