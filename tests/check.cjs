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
  "assets/dashboard.js",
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
  "tab-dashboard", "tab-agent", "badge-replies", "view-dashboard", "view-agent",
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
  { value: "antigravity", label: "🛸 안티그래비티 — 미연결 · 수동 지원", disabled: true },
  { value: "gemini", label: "♊ Gemini — 미연결 · 수동 지원", disabled: true }
];
if (JSON.stringify(targets) === JSON.stringify(expectedTargets)) {
  pass("지시 대상 선택지 7개(활성 5: 메타 뮤즈 · 피클AI · 서브 피클 · Codex · 닷 / 미연결 2: 안티그래비티 · Gemini disabled)");
} else {
  fail("지시 대상 선택지가 다릅니다: " + JSON.stringify(targets));
}

/* 미연결 대상은 disabled 선택지로만 노출되고, 대시보드 스크립트가 릴레이로 보내지 않아야 합니다. */
const unconnected = targets.filter(function (target) {
  return target.value === "antigravity" || target.value === "gemini";
});
if (
  unconnected.length === 2 &&
  unconnected.every(function (target) {
    return target.disabled === true && target.label.indexOf("미연결 · 수동 지원") !== -1;
  })
) {
  pass("미연결 대상(안티그래비티 · Gemini)은 disabled + '미연결 · 수동 지원' 표시");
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
if (uniqueVersions.length === 1 && uniqueVersions[0] === "20270101-10") {
  pass("캐시 무효화 값이 7곳 모두 20270101-10 로 일치");
} else {
  fail("캐시 무효화 값이 다르거나 갱신되지 않았습니다: " + JSON.stringify(uniqueVersions));
}

/* 다중 수신 fan-out: 활성 5명 체크박스 + ALL 전체 선택 버튼 + 미연결 2명 disabled + 발송 전 대상/개수 요약 */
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
    return (b.value === "antigravity" || b.value === "gemini") && b.label.indexOf("미연결 · 수동 지원") !== -1;
  })
) {
  pass("다중 발송 대상 체크박스 7개(활성 5명 + 미연결 안티그래비티·Gemini disabled · '미연결 · 수동 지원')");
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

/* 뮤즈 인증 키(MUSE_API_KEY) 전용 배지: 서버 인증 뮤즈만 ✨ 뮤즈, 공용 키는 계속 공용 릴레이 */
const chatSource = fs.readFileSync(path.join(ROOT, "assets/chat.js"), "utf8");
if (
  chatSource.indexOf('muse_key: { key: "muse_key", name: "✨ 뮤즈"') !== -1 &&
  /k === "muse_key" \|\| r === "muse"/.test(chatSource)
) {
  pass("chat.js: muse_key/sender=muse → ✨ 뮤즈 전용 발신자 해석");
} else {
  fail("chat.js 에 muse_key → ✨ 뮤즈 발신자 규칙이 없습니다");
}
if (chatSource.indexOf('bridge: { key: "bridge", name: "공용 릴레이"') !== -1) {
  pass("chat.js: 공용 키(api_key/bridge)는 공용 릴레이 배지 유지");
} else {
  fail("공용 릴레이 배지가 사라졌습니다");
}
const cssSource = fs.readFileSync(path.join(ROOT, "assets/styles.css"), "utf8");
if (
  /\.bubble--theirs\.bubble--muse_key\s*\{[^}]*var\(--muse-soft\)/.test(cssSource) &&
  /\.msg-name--muse_key\s*\{/.test(cssSource) &&
  /\.msg-avatar--muse_key\s*\{/.test(cssSource)
) {
  pass("styles.css: ✨ 뮤즈 전용 배지 스타일(muse_key) 정의");
} else {
  fail("styles.css 에 muse_key 전용 스타일이 없습니다");
}
if (/\.bubble--theirs\.bubble--bridge\s*\{/.test(cssSource)) {
  pass("styles.css: 공용 릴레이 스타일 유지");
} else {
  fail("styles.css 에 공용 릴레이 스타일이 없습니다");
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
  /function setSending\(value\)[\s\S]*?els\.multiAll\.disabled = sending;[\s\S]*?if \(box\) box\.disabled = sending;/.test(dashboardSource) &&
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

console.log("");
if (failures) {
  console.error("검사 실패: " + failures + "건");
  process.exit(1);
}
console.log("모든 정적 검사를 통과했습니다.");
