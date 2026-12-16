import { useState, useEffect, useCallback, useRef } from "react";
import AppShell, { Loading, NavItem } from "./Shell";
import { T, RADIUS, FONT, COLOR, PrimaryButton, SecondaryButton, DangerButton } from "./theme";

// ── 상수 ──────────────────────────────────────────────────────────────────
var MONTHS12 = ["1월","2월","3월","4월","5월","6월","7월","8월","9월","10월","11월","12월"];
var NOW = new Date();
var NOW_YEAR = NOW.getFullYear();
var NOW_MONTH_NUM = NOW.getMonth() + 1;
var YEARS = [NOW_YEAR - 1, NOW_YEAR, NOW_YEAR + 1, NOW_YEAR + 2];

function pad2(n) { return n < 10 ? ("0" + n) : ("" + n); }

function monthKey(year, monthNum) {
  return year + "-" + pad2(monthNum);
}

function monthKeyOfDate(dateStr) {
  if (!dateStr || dateStr.length < 7) return null;
  return dateStr.slice(0, 7);
}

function defaultDateForMonth(year, monthNum) {
  return year + "-" + pad2(monthNum) + "-01";
}

function monthKeyToIndex(mKey) {
  var p = mKey.split("-");
  return Number(p[0]) * 12 + (Number(p[1]) - 1);
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function fmt(n) {
  var v = Math.round(Number(n) || 0);
  if (v === 0) return "-";
  return (v < 0 ? "-₩" : "₩") + Math.abs(v).toLocaleString();
}

// (T() 테마 함수는 src/theme.js 로 이동 — 정산관리/프로젝트관리 공용)

// ── 계산 로직 ─────────────────────────────────────────────────────────────
// partnerRate 는 이제 % 단위(0~100)로 저장됩니다.
function calcModel(m) {
  var agencyPrice = Number(m.agencyPrice) || 0;
  var handPay = Number(m.handPay) || 0;
  var opCost = Number(m.opCost) || 0;
  var ratePercent = Number(m.partnerRate) || 0;
  var rate = ratePercent / 100;
  var grossMargin = agencyPrice - handPay;
  var partnerFee = Math.round(grossMargin * rate);
  var netExclOpCost = grossMargin - partnerFee;
  var net = netExclOpCost - opCost;
  return { agencyPrice: agencyPrice, handPay: handPay, opCost: opCost, partnerFee: partnerFee, grossMargin: grossMargin, netExclOpCost: netExclOpCost, net: net };
}

function modelSumAgencyPrice(models) {
  return (models || []).reduce(function (s, m) { return s + (Number(m.agencyPrice) || 0); }, 0);
}

function projectAgg(project) {
  var grossMargin = 0, netExclOpCost = 0, net = 0;
  (project.models || []).forEach(function (m) {
    var c = calcModel(m);
    grossMargin += c.grossMargin; netExclOpCost += c.netExclOpCost; net += c.net;
  });
  return { grossMargin: grossMargin, netExclOpCost: netExclOpCost, net: net };
}

function projectsForMonth(allProjects, mKey) {
  return (allProjects || []).filter(function (p) { return monthKeyOfDate(p.date) === mKey; });
}

function monthProjectTotals(projects) {
  var totalCost = 0, agencyRevenue = 0, netExclOpCost = 0, netProfit = 0;
  (projects || []).forEach(function (p) {
    var agg = projectAgg(p);
    totalCost += Number(p.totalCost) || 0;
    agencyRevenue += agg.grossMargin;
    netExclOpCost += agg.netExclOpCost;
    netProfit += agg.net;
  });
  return { totalCost: totalCost, agencyRevenue: agencyRevenue, netExclOpCost: netExclOpCost, netProfit: netProfit };
}

// ── 운영비용 (일회성 + 정기 반복) ────────────────────────────────────────
function recurringAppliesToMonth(tmpl, mKey) {
  if (!tmpl.startMonth) return false;
  var diff = monthKeyToIndex(mKey) - monthKeyToIndex(tmpl.startMonth);
  if (diff < 0) return false;
  if (tmpl.frequency === "quarterly") return diff % 3 === 0;
  return true;
}

function recurringInstancesForMonth(mKey, recurringExpenses) {
  return (recurringExpenses || []).filter(function (tp) { return recurringAppliesToMonth(tp, mKey); }).map(function (tp) {
    return { id: tp.id + "__" + mKey, item: tp.item, amount: tp.amount, desc: tp.desc, vat: tp.vat, isRecurring: true, templateId: tp.id };
  });
}

function effectiveExpensesForMonth(mKey, expenses, recurringExpenses) {
  var manual = (expenses && expenses[mKey]) || [];
  var recurring = recurringInstancesForMonth(mKey, recurringExpenses);
  return recurring.concat(manual);
}

function monthExpenseTotal(list) {
  var sum = 0;
  (list || []).forEach(function (e) {
    var amt = Number(e.amount) || 0;
    sum += e.vat ? Math.round(amt * 1.1) : amt;
  });
  return sum;
}

function calcPayment(handPay, taxType) {
  var hp = Number(handPay) || 0;
  if (taxType === "vat10") {
    var add = Math.round(hp * 0.1);
    return { deduction: add, final: hp + add, label: "부가세 10%" };
  }
  if (taxType === "none") {
    return { deduction: 0, final: hp, label: "-" };
  }
  var ded = Math.round(hp * 0.033);
  return { deduction: ded, final: hp - ded, label: "3.3%" };
}

function dueDateLabel(mKey) {
  var parts = mKey.split("-");
  var y = Number(parts[0]), m = Number(parts[1]);
  var ny = m === 12 ? y + 1 : y;
  var nm = m === 12 ? 1 : m + 1;
  var lastDay = new Date(ny, nm, 0).getDate();
  return ny + "년 " + nm + "월 " + lastDay + "일";
}

// ── Google Sheets 연동 (기존 정산 시스템과 완전히 분리된 별도 탭 사용) ──────
// 실패 시 예외를 던진다 (실패를 "빈 데이터"로 착각해 덮어쓰는 사고 방지)
async function loadProjectSheets() {
  var r = await fetch("/api/project-sheets");
  if (!r.ok) throw new Error("project-sheets load " + r.status);
  var j = await r.json();
  return j.data || null;
}

// ── 동시 편집 보호: 3-way 병합 (base=마지막 서버 동기화본, local=이 화면, remote=현재 서버) ──
function sameJ(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
function mergeById(b, l, r) {
  var idx = function (arr) { var m = {}; (arr || []).forEach(function (e) { if (e && e.id !== undefined) m[String(e.id)] = e; }); return m; };
  var bm = idx(b), lm = idx(l), rm = idx(r), ids = [], out = [];
  (l || []).concat(r || []).forEach(function (e) { if (e && e.id !== undefined && ids.indexOf(String(e.id)) === -1) ids.push(String(e.id)); });
  ids.forEach(function (id) {
    var inL = id in lm, inR = id in rm, inB = id in bm;
    if (inL && inR) out.push(sameJ(lm[id], bm[id]) ? rm[id] : lm[id]);
    else if (inL) { if (!inB || !sameJ(lm[id], bm[id])) out.push(lm[id]); }
    else if (inR) { if (!inB) out.push(rm[id]); }
  });
  return out;
}
function mergeMap(b, l, r) {
  b = b || {}; l = l || {}; r = r || {};
  var out = {};
  Object.keys(Object.assign({}, l, r)).forEach(function (k) {
    var inL = k in l, inR = k in r, inB = k in b;
    if (inL && inR) out[k] = sameJ(l[k], b[k]) ? r[k] : l[k];
    else if (inL) { if (!inB || !sameJ(l[k], b[k])) out[k] = l[k]; }
    else if (inR) { if (!inB) out[k] = r[k]; }
  });
  return out;
}
function mergeProjectState(base, local, remote) {
  base = base || { projects: [], expenses: {}, paymentInfo: {}, recurringExpenses: [] };
  var allHaveId = function (arr) { return (arr || []).every(function (e) { return e && e.id !== undefined; }); };
  var rec = (allHaveId(base.recurringExpenses) && allHaveId(local.recurringExpenses) && allHaveId(remote.recurringExpenses))
    ? mergeById(base.recurringExpenses, local.recurringExpenses, remote.recurringExpenses)
    : (sameJ(local.recurringExpenses, base.recurringExpenses) ? remote.recurringExpenses : local.recurringExpenses);
  return {
    projects: mergeById(base.projects, local.projects, remote.projects),
    expenses: mergeMap(base.expenses, local.expenses, remote.expenses),
    paymentInfo: mergeMap(base.paymentInfo, local.paymentInfo, remote.paymentInfo),
    recurringExpenses: rec || [],
  };
}

async function saveProjectSheets(payload) {
  try {
    var r = await fetch("/api/project-sheets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: payload }),
    });
    return r.ok;
  } catch (e) { return false; }
}

var LOCAL_KEY = "momoProjectData_v3";

// ── 모델 정산관리(기존 시스템) 연동 ─────────────────────────────────────
// 같은 스프레드시트의 "Data" 탭(모델 정산관리 시스템이 쓰는 탭)을 읽고,
// 소속모델로 선택된 모델 라인은 저장 시 해당 모델의 정산 데이터에도 자동 반영합니다.
function koreanMonthLabel(dateStr) {
  if (!dateStr) return null;
  var mm = Number(dateStr.split("-")[1]);
  if (!mm) return null;
  return mm + "월";
}

async function fetchAffiliatedModels() {
  try {
    var r = await fetch("/api/sheets");
    var j = await r.json();
    return (j && j.data && j.data.modelMeta) || {};
  } catch (e) { return {}; }
}

// ── 촬영관리 ↔ 모델 정산관리 연동 ─────────────────────────────────────────
// 연동 항목은 entry.id(=모델 행의 linkedEntryId)로 추적한다. 월/구분(agency/self)이 바뀌어도
// 어느 위치에 있든 찾아서 하나만 남기고, 정산관리에서 사용자가 수정한 값(입금여부·정산일·공제 등)은 보존한다.
var AUTO_NOTE = "촬영정산내역 자동연동";
function syncedIncomeOf(m) {
  return (m.reportedPrice !== "" && m.reportedPrice !== undefined && m.reportedPrice !== null) ? (Number(m.reportedPrice) || 0) : (Number(m.agencyPrice) || 0);
}
function locateEntry(data, model, id) {
  var out = [];
  var md = data[model] || {};
  Object.keys(md).forEach(function (mo) {
    ["agency", "self"].forEach(function (type) {
      ((md[mo] && md[mo][type]) || []).forEach(function (e) { if (e && String(e.id) === String(id)) out.push({ mo: mo, type: type, entry: e }); });
    });
  });
  return out;
}
function removeEntryEverywhere(data, model, id) {
  var md = data[model] || {};
  Object.keys(md).forEach(function (mo) {
    ["agency", "self"].forEach(function (type) {
      if (md[mo] && md[mo][type]) md[mo][type] = md[mo][type].filter(function (e) { return !(e && String(e.id) === String(id)); });
    });
  });
}
function placeLinkedEntry(data, model, monthLabel, project, m, entryId) {
  var locs = locateEntry(data, model, entryId);
  var existing = locs.length ? locs[0].entry : null;
  var type = locs.length ? locs[0].type : "agency";
  removeEntryEverywhere(data, model, entryId);
  if (!data[model]) data[model] = {};
  if (!data[model][monthLabel]) data[model][monthLabel] = { agency: [], self: [] };
  if (!data[model][monthLabel][type]) data[model][monthLabel][type] = [];
  var entry = Object.assign({ otherDeduct: 0, paid: false, note: AUTO_NOTE }, existing || {}, {
    id: entryId, brand: project.brand, income: syncedIncomeOf(m), linkedProjectId: project.id, shootDate: project.date,
  });
  data[model][monthLabel][type].push(entry);
}

// removing=true 이면 이 촬영건의 연동 항목을 정산관리에서 모두 삭제
async function syncLinkedModelsToSettlement(project, prevProject, removing) {
  var hasLinks = (project && (project.models || []).some(function (m) { return m.linkedModel; }))
    || (prevProject ? (prevProject.models || []).some(function (m) { return m.linkedModel; }) : false);
  if (!hasLinks) return;

  try {
    var r = await fetch("/api/sheets");
    if (!r.ok) throw new Error("정산 데이터 불러오기 실패 " + r.status);
    var j = await r.json();
    var settlement = j && j.data;
    // 불러오기 실패/비정상 응답이면 절대 저장하지 않는다 (빈 데이터로 정산관리 전체를 덮어쓰던 위험 차단)
    if (!settlement || !settlement.modelMeta) throw new Error("정산 데이터가 비어 있어 연동을 중단합니다");
    var modelMeta = settlement.modelMeta;
    if (!settlement.data) settlement.data = {};
    var data = settlement.data;

    var keep = {};
    if (!removing) (project.models || []).forEach(function (m) { if (m.linkedModel && m.linkedEntryId) keep[m.linkedModel + "|" + m.linkedEntryId] = true; });
    if (prevProject) {
      (prevProject.models || []).forEach(function (pm) {
        if (pm.linkedModel && pm.linkedEntryId && !keep[pm.linkedModel + "|" + pm.linkedEntryId]) removeEntryEverywhere(data, pm.linkedModel, pm.linkedEntryId);
      });
    }

    if (!removing) {
      var monthLabel = koreanMonthLabel(project.date);
      (project.models || []).forEach(function (m) {
        if (!m.linkedModel || !modelMeta[m.linkedModel] || !monthLabel) return;
        var entryId = m.linkedEntryId || (Date.now() + Math.floor(Math.random() * 100000));
        placeLinkedEntry(data, m.linkedModel, monthLabel, project, m, entryId);
        m.linkedEntryId = entryId;
      });
    }

    var w = await fetch("/api/sheets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: settlement }),
    });
    if (!w.ok) throw new Error("정산 데이터 저장 실패 " + w.status);
  } catch (e) {
    console.error("정산관리 연동 실패", e);
    alert("⚠️ 모델 정산관리 연동에 실패했습니다. 촬영 정보는 저장되지만 정산관리에는 반영되지 않았을 수 있습니다.\n잠시 후 '🔍 정산 연동 점검'으로 확인해주세요.");
  }
}

// 전체 점검: 촬영관리의 소속모델 연동건과 정산관리 데이터를 대조해 문제를 찾고, 수정본을 만든다
function analyzeSettlementLinks(projects, settlement) {
  var s = JSON.parse(JSON.stringify(settlement || {}));
  if (!s.data) s.data = {};
  var data = s.data, meta = s.modelMeta || {};
  var issues = [], linkAssign = [], referenced = {};
  var nm = function (model) { return (meta[model] && meta[model].nameKr) || model; };

  (projects || []).forEach(function (p) {
    var monthLabel = koreanMonthLabel(p.date);
    (p.models || []).forEach(function (m) {
      if (!m.linkedModel || !meta[m.linkedModel] || !monthLabel) return;
      var income = syncedIncomeOf(m);
      var id = m.linkedEntryId;
      var locs = id ? locateEntry(data, m.linkedModel, id) : [];
      var base = { model: nm(m.linkedModel), brand: p.brand, date: p.date };
      if (!id || locs.length === 0) {
        issues.push(Object.assign({ kind: "누락", detail: "정산관리에 없음 → " + monthLabel + "에 " + fmt(income) + " 추가" }, base));
        if (!id) { id = Date.now() + Math.floor(Math.random() * 100000) + issues.length; linkAssign.push({ projectId: p.id, rowId: m.id, entryId: id }); }
      } else {
        if (locs.length > 1) issues.push(Object.assign({ kind: "중복", detail: locs.length + "개 → 1개로 정리 (" + locs.map(function (l) { return l.mo; }).join(", ") + ")" }, base));
        if (locs[0].mo !== monthLabel) issues.push(Object.assign({ kind: "월 불일치", detail: locs[0].mo + " → " + monthLabel + "로 이동" }, base));
        var cur = locs[0].entry;
        if ((Number(cur.income) || 0) !== income) issues.push(Object.assign({ kind: "금액 불일치", detail: "정산관리 " + fmt(cur.income) + " → 촬영관리 " + fmt(income) }, base));
        else if ((cur.brand || "") !== (p.brand || "")) issues.push(Object.assign({ kind: "브랜드 불일치", detail: "'" + (cur.brand || "") + "' → '" + p.brand + "'" }, base));
      }
      placeLinkedEntry(data, m.linkedModel, monthLabel, p, m, id);
      referenced[m.linkedModel + "|" + id] = true;
    });
  });

  // 삭제된 촬영건의 자동연동 항목(고아) + 같은 달·같은 브랜드의 수동 입력 중복 의심
  Object.keys(data).forEach(function (model) {
    Object.keys(data[model] || {}).forEach(function (mo) {
      var md = data[model][mo]; if (!md) return;
      var autoBrands = {};
      ["agency", "self"].forEach(function (type) {
        md[type] = (md[type] || []).filter(function (e) {
          var auto = e && (e.linkedProjectId || e.note === AUTO_NOTE);
          if (auto && !referenced[model + "|" + e.id]) {
            issues.push({ kind: "고아(삭제된 촬영건)", model: nm(model), brand: e.brand, date: mo, detail: fmt(e.income) + " 항목 삭제" });
            return false;
          }
          if (auto) autoBrands[(e.brand || "").trim()] = true;
          return true;
        });
      });
      ["agency", "self"].forEach(function (type) {
        (md[type] || []).forEach(function (e) {
          var auto = e.linkedProjectId || e.note === AUTO_NOTE;
          if (!auto && e.brand && autoBrands[e.brand.trim()]) issues.push({ kind: "중복 의심(수동입력)", model: nm(model), brand: e.brand, date: mo, detail: fmt(e.income) + " — 같은 달 자동연동 건과 브랜드가 같음, 직접 확인 필요(자동 수정 안 함)", warnOnly: true });
        });
      });
    });
  });
  return { settlement: s, issues: issues, linkAssign: linkAssign };
}

function SyncCheckModal({ allProjects, onLinkIds, onClose, dark }) {
  var t = T(dark);
  var [state, setState] = useState({ loading: true });
  var run = function () {
    setState({ loading: true });
    fetch("/api/sheets").then(function (r) { if (!r.ok) throw new Error("load"); return r.json(); }).then(function (j) {
      if (!j || !j.data || !j.data.modelMeta) throw new Error("empty");
      var res = analyzeSettlementLinks(allProjects, j.data);
      setState({ loading: false, res: res });
    }).catch(function () { setState({ loading: false, error: true }); });
  };
  useEffect(run, []); // eslint-disable-line react-hooks/exhaustive-deps
  var apply = async function () {
    setState(function (s) { return Object.assign({}, s, { applying: true }); });
    try {
      var w = await fetch("/api/sheets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: state.res.settlement }) });
      if (!w.ok) throw new Error("save");
      if (state.res.linkAssign.length) onLinkIds(state.res.linkAssign);
      setState({ loading: false, done: true });
    } catch (e) { alert("저장 실패"); setState(function (s) { return Object.assign({}, s, { applying: false }); }); }
  };
  var issues = state.res ? state.res.issues : [];
  var fixable = issues.filter(function (i) { return !i.warnOnly; }).length;
  return (
    <div className="ui-scrim" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.32)", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", padding: 14 }}>
      <div style={{ background: t.card, borderRadius: RADIUS.lg, padding: 22, width: "100%", maxWidth: 860, maxHeight: "86vh", overflowY: "auto" }}>
        <h3 style={{ color: t.text, fontWeight: 700, fontSize: FONT.lg, margin: "0 0 4px" }}>🔍 정산 연동 점검</h3>
        <div style={{ fontSize: FONT.xs, color: t.sub, marginBottom: 14 }}>촬영관리의 소속모델 연동건과 모델 정산관리 데이터를 대조합니다. 수정 전 목록을 확인하세요.</div>
        {state.loading && <div style={{ padding: 30, textAlign: "center", color: t.sub }}>점검 중...</div>}
        {state.error && <div style={{ padding: 30, textAlign: "center", color: COLOR.danger }}>정산 데이터를 불러오지 못했습니다.</div>}
        {state.done && <div style={{ padding: 30, textAlign: "center", color: COLOR.success, fontWeight: 700 }}>수정 완료되었습니다. 모델 정산관리 화면을 새로고침하면 반영된 내용이 보입니다.</div>}
        {state.res && !state.done && (
          issues.length === 0 ? <div style={{ padding: 30, textAlign: "center", color: COLOR.success, fontWeight: 700 }}>✓ 불일치 없음 — 촬영관리와 정산관리가 일치합니다.</div> : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: FONT.sm }}>
                <thead><tr style={{ background: t.thead }}>{["유형", "모델", "브랜드", "촬영일/월", "내용"].map(function (h) { return <th key={h} style={{ padding: "8px", textAlign: "left", color: t.sub, whiteSpace: "nowrap" }}>{h}</th>; })}</tr></thead>
                <tbody>
                  {issues.map(function (i, k) {
                    return (
                      <tr key={k} style={{ borderTop: "1px solid " + t.border }}>
                        <td style={{ padding: "7px 8px", fontWeight: 700, whiteSpace: "nowrap", color: i.warnOnly ? COLOR.warning : COLOR.danger }}>{i.kind}</td>
                        <td style={{ padding: "7px 8px", color: t.text, fontWeight: 600, whiteSpace: "nowrap" }}>{i.model}</td>
                        <td style={{ padding: "7px 8px", color: t.text }}>{i.brand}</td>
                        <td style={{ padding: "7px 8px", color: t.sub, whiteSpace: "nowrap" }}>{i.date}</td>
                        <td style={{ padding: "7px 8px", color: t.text }}>{i.detail}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}
        <div style={{ display: "flex", gap: 8, marginTop: 16, justifyContent: "flex-end" }}>
          <SecondaryButton onClick={onClose} dark={dark}>닫기</SecondaryButton>
          {state.res && !state.done && <SecondaryButton onClick={run} dark={dark}>다시 점검</SecondaryButton>}
          {state.res && !state.done && fixable > 0 && <PrimaryButton onClick={apply} disabled={state.applying}>{state.applying ? "수정 중..." : "모두 수정 (" + fixable + "건)"}</PrimaryButton>}
        </div>
      </div>
    </div>
  );
}

// 이전 버전 데이터를 새 구조로 변환
function normalizeLoaded(saved) {
  var projects = [];
  var expenses = {};
  var paymentInfo = {};
  var recurringExpenses = [];
  if (!saved) return { projects: projects, expenses: expenses, paymentInfo: paymentInfo, recurringExpenses: recurringExpenses };

  if (Array.isArray(saved.projects)) {
    projects = saved.projects;
  } else if (saved.projects && typeof saved.projects === "object") {
    Object.keys(saved.projects).forEach(function (k) {
      (saved.projects[k] || []).forEach(function (p) { projects.push(p); });
    });
  }

  expenses = saved.expenses || {};
  recurringExpenses = Array.isArray(saved.recurringExpenses) ? saved.recurringExpenses : [];

  if (saved.paymentInfo && typeof saved.paymentInfo === "object") {
    var looksNested = Object.keys(saved.paymentInfo).some(function (k) { return /^\d{4}-\d{2}$/.test(k); });
    if (looksNested) {
      Object.keys(saved.paymentInfo).forEach(function (mk) {
        Object.keys(saved.paymentInfo[mk] || {}).forEach(function (pid) {
          paymentInfo[pid] = saved.paymentInfo[mk][pid];
        });
      });
    } else {
      paymentInfo = saved.paymentInfo;
    }
  }

  return { projects: projects, expenses: expenses, paymentInfo: paymentInfo, recurringExpenses: recurringExpenses };
}

// ── 공통 소형 UI ─────────────────────────────────────────────────────────
function Field({ label, children, t }) {
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ fontSize: FONT.xs, fontWeight: 600, color: t.sub, marginBottom: 4 }}>{label}</div>
      {children}
    </div>
  );
}

function inputStyle(t) {
  return { width: "100%", padding: "8px 10px", borderRadius: 8, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: FONT.base, boxSizing: "border-box" };
}

function useIsMobile() {
  var [m, setM] = useState(window.innerWidth < 768);
  useEffect(function () {
    var h = function () { setM(window.innerWidth < 768); };
    window.addEventListener("resize", h);
    return function () { window.removeEventListener("resize", h); };
  }, []);
  return m;
}

function Card({ title, value, color, sub, t }) {
  return (
    <div style={{ background: t.card, borderRadius: 18, padding: "14px 16px", flex: 1, minWidth: 140, boxSizing: "border-box", boxShadow: t.bg === "#000000" ? "none" : "0 1px 2px rgba(0,0,0,0.04), 0 6px 20px rgba(0,0,0,0.04)" }}>
      <div style={{ fontSize: FONT.xs, color: t.sub, fontWeight: 600, marginBottom: 6 }}>{title}</div>
      <div style={{ fontSize: 20, fontWeight: 700, color: color || t.text, letterSpacing: "-0.02em" }}>{value}</div>
      {sub ? <div style={{ fontSize: 10, color: t.sub, marginTop: 4 }}>{sub}</div> : null}
    </div>
  );
}

function MonthPicker({ year, month, setYear, setMonth, t }) {
  return (
    <div style={{ display: "flex", gap: 6 }}>
      <select value={year} onChange={function (e) { setYear(Number(e.target.value)); }} style={{ padding: "7px 8px", borderRadius: 8, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: FONT.base, fontWeight: 600 }}>
        {YEARS.map(function (y) { return <option key={y} value={y}>{y}년</option>; })}
      </select>
      <select value={month} onChange={function (e) { setMonth(Number(e.target.value)); }} style={{ padding: "7px 8px", borderRadius: 8, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: FONT.base, fontWeight: 600 }}>
        {MONTHS12.map(function (label, i) { return <option key={i} value={i + 1}>{label}</option>; })}
      </select>
    </div>
  );
}

function MonthHeading({ year, month, t }) {
  return (
    <div style={{ fontSize: 26, fontWeight: 700, color: t.text, marginBottom: 14, letterSpacing: -0.5 }}>{year}년 {month}월</div>
  );
}

function MonthStrip({ year, month, setYear, setMonth, t, dark }) {
  var isMobile = useIsMobile();
  var rowRef = useRef(null);
  useEffect(function () {
    if (!isMobile || !rowRef.current) return;
    var el = rowRef.current.children[month - 1];
    if (el) rowRef.current.scrollTo({ left: Math.max(0, el.offsetLeft - 60), behavior: "smooth" });
  }, [month, isMobile]);
  if (isMobile) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <select value={year} onChange={function (e) { setYear(Number(e.target.value)); }} style={{ padding: "7px 10px", borderRadius: 18, border: "none", background: t.fill, color: t.text, fontWeight: 700, flexShrink: 0, appearance: "none", WebkitAppearance: "none", textAlign: "center" }}>
          {YEARS.map(function (y) { return <option key={y} value={y}>{y}</option>; })}
        </select>
        <div ref={rowRef} className="ui-chips" style={{ display: "flex", gap: 6, overflowX: "auto", flex: 1, minWidth: 0, padding: "2px 0" }}>
          {MONTHS12.map(function (label, i) {
            var m = i + 1, active = m === month;
            return <button key={m} onClick={function () { setMonth(m); }} style={{ flexShrink: 0, padding: "0 14px", height: 34, borderRadius: 17, border: "none", background: active ? COLOR.primary : t.card, color: active ? "#fff" : t.text, fontWeight: active ? 700 : 500, fontSize: FONT.md, cursor: "pointer", boxShadow: active ? "0 4px 12px rgba(181,70,42,0.28)" : "0 1px 2px rgba(0,0,0,0.05)" }}>{label}</button>;
          })}
        </div>
      </div>
    );
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      <select value={year} onChange={function (e) { setYear(Number(e.target.value)); }} style={{ padding: "7px 8px", borderRadius: 8, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: FONT.base, fontWeight: 600, flexShrink: 0 }}>
        {YEARS.map(function (y) { return <option key={y} value={y}>{y}년</option>; })}
      </select>
      <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
        {MONTHS12.map(function (label, i) {
          var m = i + 1;
          var active = m === month;
          return (
            <button key={m} onClick={function () { setMonth(m); }} style={{ padding: "6px 11px", borderRadius: 8, border: active ? "none" : "1px solid " + t.border, background: active ? "#B5462A" : (dark ? t.card2 : t.card), color: active ? "#fff" : t.text, fontWeight: 600, fontSize: FONT.sm, cursor: "pointer" }}>{label}</button>
          );
        })}
      </div>
    </div>
  );
}

// ── 촬영 정산 추가/수정 모달 ──────────────────────────────────────────────
// 금액 입력칸: 입력하는 즉시 1,000,000 처럼 콤마 표시, 저장값은 숫자 문자열
function MoneyInput({ value, onChange, style, placeholder }) {
  var shown = value === "" || value === null || value === undefined ? "" : Number(String(value).replace(/[^0-9-]/g, "")).toLocaleString("en-US");
  return (
    <input type="text" inputMode="numeric" value={shown} placeholder={placeholder}
      onChange={function (e) { var d = e.target.value.replace(/[^0-9]/g, "").slice(0, 12); onChange(d); }}
      style={Object.assign({ fontVariantNumeric: "tabular-nums" }, style)} />
  );
}

function ProjectFormModal({ existing, defaultDate, affiliatedModels, paymentInfo, onChangeInfo, onSave, onClose, dark }) {
  affiliatedModels = affiliatedModels || {};
  var t = T(dark);
  var projectIdState = useState(function () { return existing ? existing.id : uid(); });
  var projectId = projectIdState[0];
  var [date, setDate] = useState(existing ? existing.date : defaultDate);
  var [brand, setBrand] = useState(existing ? existing.brand : "");
  var [time, setTime] = useState(existing ? existing.time : "");
  var [depositStatus, setDepositStatus] = useState(existing ? existing.depositStatus : "미입금");
  var [note, setNote] = useState(existing ? existing.note : "");
  var existingInterp = existing && existing.interpreter ? existing.interpreter : { use: false, name: "", fee: "" };
  var [useInterpreter, setUseInterpreter] = useState(!!existingInterp.use);
  var [interpName, setInterpName] = useState(existingInterp.name || "");
  var [interpFee, setInterpFee] = useState(existingInterp.fee || "");
  var [models, setModels] = useState(existing && existing.models ? existing.models.map(function (m) { return Object.assign({}, m); }) : [{ id: uid(), name: "", time: "", agencyPrice: "", reportedPrice: "", handPay: "", opCost: "", partnerRate: 0, useAffiliated: false, linkedModel: "" }]);
  var [totalCost, setTotalCost] = useState(existing ? existing.totalCost : modelSumAgencyPrice(models));

  var modelSum = modelSumAgencyPrice(models);

  // 촬영 시간 자동 입력: 모델별 시간이 비어 있거나 기존 촬영 시간과 같으면 함께 바뀜 (모델별로 다르게 고친 값은 유지)
  var handleTimeChange = function (v) {
    var prev = time;
    setTime(v);
    setModels(function (rows) { return rows.map(function (m) { return (!m.time || m.time === prev) ? Object.assign({}, m, { time: v }) : m; }); });
  };
  var addModelRow = function () {
    setModels(models.concat([{ id: uid(), name: "", time: time, agencyPrice: "", reportedPrice: "", handPay: "", opCost: "", partnerRate: 0, useAffiliated: false, linkedModel: "" }]));
  };
  var removeModelRow = function (id) {
    setModels(models.filter(function (m) { return m.id !== id; }));
  };
  var updateModelRow = function (id, key, value) {
    setModels(function (prev) { return prev.map(function (m) { return m.id === id ? Object.assign({}, m, { [key]: value }) : m; }); });
  };
  var updateModelRowMulti = function (id, patch) {
    setModels(function (prev) { return prev.map(function (m) { return m.id === id ? Object.assign({}, m, patch) : m; }); });
  };
  var handleTotalCostChange = function (v) {
    setTotalCost(v);
    // 모델이 한 명뿐이면 총 섭외비용을 그 모델의 업체가에도 자동으로 반영
    if (models.length === 1) {
      updateModelRow(models[0].id, "agencyPrice", v);
    }
  };

  var handleSubmit = function () {
    if (!brand.trim()) { alert("촬영 브랜드를 입력해주세요."); return; }
    if (!date) { alert("촬영 날짜를 입력해주세요. 이 날짜를 기준으로 해당 월에 저장됩니다."); return; }
    var missingName = models.some(function (m) { return !m.name || !m.name.trim(); });
    if (missingName) { alert("섭외 모델 내역에 모델명을 입력해주세요. (비어있는 모델 행이 있으면 저장 시 제외되어 금액이 어긋나 보일 수 있습니다)"); return; }
    var cleanModels = models.map(function (m) {
      return Object.assign({}, m, {
        agencyPrice: Number(m.agencyPrice) || 0,
        reportedPrice: m.reportedPrice === "" || m.reportedPrice === undefined || m.reportedPrice === null ? "" : (Number(m.reportedPrice) || 0),
        handPay: Number(m.handPay) || 0,
        opCost: Number(m.opCost) || 0,
        partnerRate: Number(m.partnerRate) || 0,
      });
    });
    var finalTotalCost = Number(totalCost) || 0;
    var finalModelSum = modelSumAgencyPrice(cleanModels);
    if (finalTotalCost !== finalModelSum) {
      alert("입력하신 총 섭외비용(" + fmt(finalTotalCost) + ")이 섭외 모델 업체가 합계(" + fmt(finalModelSum) + ")와 다릅니다. 확인 후 저장해주세요.");
    }
    onSave({
      id: projectId,
      date: date, brand: brand.trim(), totalCost: finalTotalCost, time: time,
      depositStatus: depositStatus, note: note, models: cleanModels,
      interpreter: { use: useInterpreter, name: interpName.trim(), fee: Number(interpFee) || 0 },
    });
  };

  return (
    <div className="ui-scrim" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.32)", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", padding: 14 }}>
      <div style={{ background: t.card, borderRadius: RADIUS.lg, padding: 22, width: "100%", maxWidth: 560, maxHeight: "88vh", overflowY: "auto" }} onClick={function (e) { e.stopPropagation(); }}>
        <h3 style={{ color: t.text, fontWeight: 700, marginBottom: 14, fontSize: 16 }}>{existing ? "촬영 정산 수정" : "촬영 정산 추가"}</h3>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="촬영 날짜 (이 날짜 기준으로 해당 월에 저장됩니다)" t={t}><input type="date" value={date} onChange={function (e) { setDate(e.target.value); }} style={inputStyle(t)} /></Field>
          <Field label="촬영 시간" t={t}><input value={time} onChange={function (e) { handleTimeChange(e.target.value); }} placeholder="예: Full, 4H" style={inputStyle(t)} /></Field>
        </div>
        <Field label="촬영 브랜드" t={t}><input value={brand} onChange={function (e) { setBrand(e.target.value); }} style={inputStyle(t)} /></Field>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
          <Field label="총 섭외비용 (클라이언트 청구액)" t={t}>
            <MoneyInput value={totalCost} onChange={function (v) { handleTotalCostChange(v); }} style={inputStyle(t)} />
            <div style={{ fontSize: 10, color: Number(totalCost) === modelSum ? t.sub : COLOR.warning, marginTop: 3, fontWeight: Number(totalCost) === modelSum ? 400 : 700 }}>
              모델 업체가 합계: {fmt(modelSum)}{Number(totalCost) !== modelSum ? " (입력값과 다름)" : ""}
            </div>
          </Field>
          <Field label="입금여부" t={t}>
            <select value={depositStatus} onChange={function (e) { setDepositStatus(e.target.value); }} style={inputStyle(t)}>
              <option value="입금">입금</option>
              <option value="미입금">미입금</option>
            </select>
          </Field>
        </div>

        <div style={{ margin: "14px 0 8px", display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
          <span style={{ fontSize: FONT.sm, fontWeight: 700, color: t.text }}>섭외 모델 내역</span>
          <PrimaryButton onClick={addModelRow} small>+ 모델 추가</PrimaryButton>
        </div>

        {models.map(function (m) {
          var c = calcModel(m);
          return (
            <div key={m.id} style={{ background: t.card2, border: "1px solid " + t.border, borderRadius: 10, padding: 10, marginBottom: 8 }}>
              <div style={{ display: "flex", gap: 6, marginBottom: 6, alignItems: "center" }}>
                <label style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2, fontSize: 9, color: t.sub, fontWeight: 600, cursor: "pointer", flexShrink: 0 }}>
                  <input type="checkbox" checked={!!m.useAffiliated} onChange={function (e) {
                    var checked = e.target.checked;
                    updateModelRowMulti(m.id, checked ? { useAffiliated: true } : { useAffiliated: false, linkedModel: "" });
                  }} style={{ width: 16, height: 16 }} />
                  소속모델
                </label>
                {m.useAffiliated ? (
                  <select value={m.linkedModel || ""} onChange={function (e) {
                    var key = e.target.value;
                    var patch = { linkedModel: key };
                    if (key && affiliatedModels[key]) patch.name = affiliatedModels[key].nameKr;
                    updateModelRowMulti(m.id, patch);
                  }} style={Object.assign({}, inputStyle(t), { flex: 1 })}>
                    <option value="">소속모델 선택...</option>
                    {(function () { var am = affiliatedModels || {}; var ks = Object.keys(am); return ks.filter(function (k) { return !am[k].retired; }).concat(ks.filter(function (k) { return am[k].retired; })); })().map(function (key) {
                      return <option key={key} value={key}>{(affiliatedModels[key].retired ? "[퇴사] " : "") + affiliatedModels[key].nameKr}</option>;
                    })}
                  </select>
                ) : (
                  <input value={m.name} onChange={function (e) { updateModelRow(m.id, "name", e.target.value); }} placeholder="모델명" style={Object.assign({}, inputStyle(t), { flex: 1 })} />
                )}
                <input value={m.time || ""} onChange={function (e) { updateModelRow(m.id, "time", e.target.value); }} placeholder="시간 (예: 5H)" style={Object.assign({}, inputStyle(t), { width: 100, flexShrink: 0 })} />
                <button onClick={function () { removeModelRow(m.id); }} style={{ width: 26, height: 26, borderRadius: 7, border: "none", background: "rgba(217,45,32,0.12)", color: COLOR.danger, cursor: "pointer", fontSize: FONT.sm, flexShrink: 0 }}>✕</button>
              </div>
              {m.useAffiliated && m.linkedModel ? <div style={{ fontSize: 10, color: COLOR.primary, marginBottom: 6 }}>저장 시 "{affiliatedModels[m.linkedModel] ? affiliatedModels[m.linkedModel].nameKr : ""}"의 모델 정산관리 데이터에도 자동으로 반영됩니다.</div> : null}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 6 }}>
                <div>
                  <div style={{ fontSize: 10, color: t.sub, marginBottom: 3 }}>모델 업체가 (청구가)</div>
                  <MoneyInput value={m.agencyPrice} onChange={function (v) { updateModelRow(m.id, "agencyPrice", v); }} style={inputStyle(t)} />
                </div>
                <div>
                  <div style={{ fontSize: 10, color: t.sub, marginBottom: 3 }}>모델 손 Pay</div>
                  <MoneyInput value={m.handPay} onChange={function (v) { updateModelRow(m.id, "handPay", v); }} style={inputStyle(t)} />
                </div>
                <div>
                  <div style={{ fontSize: 10, color: t.sub, marginBottom: 3 }}>운영비 (교통/통역 등)</div>
                  <MoneyInput value={m.opCost} onChange={function (v) { updateModelRow(m.id, "opCost", v); }} style={inputStyle(t)} />
                </div>
                <div>
                  <div style={{ fontSize: 10, color: t.sub, marginBottom: 3 }}>협력사 지급비율 (%)</div>
                  <input type="number" step="1" min="0" max="100" value={m.partnerRate} onChange={function (e) { updateModelRow(m.id, "partnerRate", e.target.value); }} style={inputStyle(t)} />
                </div>
              </div>
              <div style={{ marginBottom: 6, background: dark ? "#33270F" : "#FFF8EA", border: "1px solid " + (dark ? "#9A5B00" : "#fde68a"), borderRadius: 8, padding: "8px 10px" }}>
                <div style={{ fontSize: 10, fontWeight: 600, color: dark ? "#fbbf24" : "#9A5B00", marginBottom: 3 }}>모델 정산서 표시 금액 (선택 — 모델에게 축소해서 전달할 총 섭외비용)</div>
                <MoneyInput value={m.reportedPrice} onChange={function (v) { updateModelRow(m.id, "reportedPrice", v); }} placeholder={"비워두면 위 청구가(" + fmt(Number(m.agencyPrice) || 0) + ")와 동일하게 정산서에 표시됩니다"} style={inputStyle(t)} />
                {m.useAffiliated && m.linkedModel ? <div style={{ fontSize: 9, color: dark ? "#fbbf24" : "#9A5B00", marginTop: 4 }}>모델 정산관리 정산서에는 이 금액이 "업체입금"으로 전달됩니다.</div> : null}
              </div>
              {onChangeInfo && (function () {
                var pid = projectId + "_" + m.id;
                var info = (paymentInfo && paymentInfo[pid]) || { regNo: "", taxType: "3.3%", bank: "", account: "", paid: false };
                return (
                  <div style={{ paddingTop: 8, marginTop: 2, borderTop: "1px dashed " + t.border }}>
                    <div style={{ fontSize: 10, fontWeight: 600, color: COLOR.primary, marginBottom: 6 }}>모델 지급 정보 (저장 즉시 모델 지급 관리 탭에 반영됩니다)</div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                      <input value={info.regNo} onChange={function (e) { onChangeInfo(pid, "regNo", e.target.value); }} placeholder="주민등록번호" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: 11 })} />
                      <select value={info.taxType} onChange={function (e) { onChangeInfo(pid, "taxType", e.target.value); }} style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: 11 }}>
                        <option value="3.3%">3.3% 원천징수</option>
                        <option value="vat10">부가세 10% (세금계산서)</option>
                        <option value="none">공제없음</option>
                      </select>
                      <input value={info.bank} onChange={function (e) { onChangeInfo(pid, "bank", e.target.value); }} placeholder="입금은행" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: 11 })} />
                      <input value={info.account} onChange={function (e) { onChangeInfo(pid, "account", e.target.value); }} placeholder="입금계좌" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: 11 })} />
                    </div>
                  </div>
                );
              })()}
              <div style={{ fontSize: FONT.xs, color: t.sub, display: "flex", gap: 12, flexWrap: "wrap" }}>
                <span>협력사 지급액: <b style={{ color: t.text }}>{fmt(c.partnerFee)}</b></span>
                <span>모델 라인 순수익: <b style={{ color: "#248A3D" }}>{fmt(c.net)}</b></span>
              </div>
            </div>
          );
        })}

        <div style={{ marginBottom: 6, background: dark ? "#10262C" : "#E6F4F8", border: "1px solid " + (dark ? "#11505A" : "#B3E5F0"), borderRadius: RADIUS.md, padding: "10px 12px" }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: useInterpreter ? 10 : 0 }}>
            <input type="checkbox" checked={useInterpreter} onChange={function (e) { setUseInterpreter(e.target.checked); }} />
            <span style={{ fontSize: FONT.sm, fontWeight: 700, color: dark ? "#7FD3E8" : "#0A6A8A" }}>🗣 통역비(or 현장매니저) 사용</span>
          </label>
          {useInterpreter && (
            <div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 8 }}>
                <input value={interpName} onChange={function (e) { setInterpName(e.target.value); }} placeholder="통역비(or 현장매니저) 이름" style={inputStyle(t)} />
                <MoneyInput value={interpFee} onChange={function (v) { setInterpFee(v); }} placeholder="통역비" style={inputStyle(t)} />
              </div>
              {onChangeInfo && (function () {
                var pid = projectId + "_interpreter";
                var info = (paymentInfo && paymentInfo[pid]) || { regNo: "", taxType: "3.3%", bank: "", account: "", paid: false };
                return (
                  <div style={{ paddingTop: 8, borderTop: "1px dashed " + t.border }}>
                    <div style={{ fontSize: 10, fontWeight: 600, color: dark ? "#7FD3E8" : "#0A6A8A", marginBottom: 6 }}>통역비(or 현장매니저) 지급 정보 (저장 즉시 모델 지급 관리 탭에 반영됩니다)</div>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                      <input value={info.regNo} onChange={function (e) { onChangeInfo(pid, "regNo", e.target.value); }} placeholder="주민등록번호" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: FONT.xs })} />
                      <select value={info.taxType} onChange={function (e) { onChangeInfo(pid, "taxType", e.target.value); }} style={{ padding: "6px 8px", borderRadius: RADIUS.sm, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: FONT.xs }}>
                        <option value="3.3%">3.3% 원천징수</option>
                        <option value="vat10">부가세 10% (세금계산서)</option>
                        <option value="none">공제없음</option>
                      </select>
                      <input value={info.bank} onChange={function (e) { onChangeInfo(pid, "bank", e.target.value); }} placeholder="입금은행" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: FONT.xs })} />
                      <input value={info.account} onChange={function (e) { onChangeInfo(pid, "account", e.target.value); }} placeholder="입금계좌" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: FONT.xs })} />
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
        </div>

        <Field label="비고" t={t}><textarea value={note} onChange={function (e) { setNote(e.target.value); }} rows={2} style={Object.assign({}, inputStyle(t), { resize: "vertical" })} /></Field>

        <div style={{ display: "flex", gap: 10, marginTop: 12 }}>
          <SecondaryButton onClick={onClose} style={{ flex: 1 }} dark={dark}>취소</SecondaryButton>
          <PrimaryButton onClick={handleSubmit} style={{ flex: 1 }}>저장</PrimaryButton>
        </div>
      </div>
    </div>
  );
}

// ── 촬영 정산내역 탭 ──────────────────────────────────────────────────────
function ProjectsTab({ year, month, setYear, setMonth, allProjects, expenses, recurringExpenses, affiliatedModels, paymentInfo, onChangeInfo, onAdd, onUpdate, onRemove, onLinkIds, dark }) {
  var isMobile = useIsMobile();
  var [showSyncCheck, setShowSyncCheck] = useState(false);
  var t = T(dark);
  var mKey = monthKey(year, month);
  var list = projectsForMonth(allProjects, mKey).slice().sort(function (a, b) { return (a.date || "").localeCompare(b.date || ""); });
  var [showForm, setShowForm] = useState(false);
  var [editing, setEditing] = useState(null);
  var [deleteId, setDeleteId] = useState(null);
  var totals = monthProjectTotals(list);
  var monthExpTotal = monthExpenseTotal(effectiveExpensesForMonth(mKey, expenses, recurringExpenses));
  var netProfitAfterExpenses = totals.netExclOpCost - monthExpTotal;

  return (
    <div>
      {showForm && <ProjectFormModal defaultDate={defaultDateForMonth(year, month)} affiliatedModels={affiliatedModels} paymentInfo={paymentInfo} onChangeInfo={onChangeInfo} onSave={function (p) { onAdd(p); setShowForm(false); }} onClose={function () { setShowForm(false); }} dark={dark} />}
      {editing && <ProjectFormModal existing={editing} affiliatedModels={affiliatedModels} paymentInfo={paymentInfo} onChangeInfo={onChangeInfo} onSave={function (p) { onUpdate(p); setEditing(null); }} onClose={function () { setEditing(null); }} dark={dark} />}
      {deleteId && (
        <div className="ui-scrim ui-center" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.32)", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: t.card, borderRadius: RADIUS.lg, padding: 24, width: "100%", maxWidth: 320, textAlign: "center" }}>
            <div style={{ fontSize: 34, marginBottom: 10 }}>⚠️</div>
            <h3 style={{ color: t.text, fontWeight: 700, marginBottom: 8 }}>촬영 정산 삭제</h3>
            <p style={{ color: t.sub, fontSize: FONT.base, marginBottom: 20 }}>이 건의 모든 모델 내역이 삭제됩니다.</p>
            <div style={{ display: "flex", gap: 10 }}>
              <SecondaryButton onClick={function () { setDeleteId(null); }} style={{ flex: 1 }} dark={dark}>취소</SecondaryButton>
              <DangerButton onClick={function () { onRemove(deleteId); setDeleteId(null); }} style={{ flex: 1, background: COLOR.danger, color: "#fff" }}>삭제</DangerButton>
            </div>
          </div>
        </div>
      )}

      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
        <MonthHeading year={year} month={month} t={t} />
        <div style={{ display: "flex", gap: 8 }}>
          <SecondaryButton onClick={function () { setShowSyncCheck(true); }} dark={dark}>🔍 정산 연동 점검</SecondaryButton>
          <PrimaryButton onClick={function () { setShowForm(true); }} style={{ flexShrink: 0 }}>+ 촬영 정산 추가</PrimaryButton>
        </div>
        {showSyncCheck && <SyncCheckModal allProjects={allProjects} onLinkIds={onLinkIds} onClose={function () { setShowSyncCheck(false); }} dark={dark} />}
      </div>
      <div style={{ marginBottom: 14 }}>
        <MonthStrip year={year} month={month} setYear={setYear} setMonth={setMonth} t={t} dark={dark} />
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <Card title={"총 섭외비용 (" + list.length + "건)"} value={fmt(totals.totalCost)} color="#B5462A" t={t} />
        <Card title="에이전시 수익" value={fmt(totals.agencyRevenue)} color="#8944AB" sub="업체가 - 모델손Pay" t={t} />
        <Card title="비용제외 순수익" value={fmt(totals.netExclOpCost)} color="#0A7EA4" sub="협력사 지급액 반영, 운영비 제외" t={t} />
        <Card title="순수익" value={fmt(netProfitAfterExpenses)} color={netProfitAfterExpenses >= 0 ? "#248A3D" : COLOR.danger} sub="비용제외 순수익 - 월 운영비용" t={t} />
      </div>

      {list.length === 0 && <div style={{ color: t.sub, fontSize: FONT.base, padding: "30px 0", textAlign: "center" }}>{year}년 {month}월에 등록된 촬영 정산 내역이 없습니다.</div>}

      {list.map(function (p, idx) {
        var agg = projectAgg(p);
        var dObj = p.date ? new Date(p.date + "T00:00:00") : null;
        var dayNum = dObj ? dObj.getDate() : "-";
        var weekdayLabel = dObj ? WEEKDAYS_KR[dObj.getDay()] : "";
        var weekdayColor = dObj ? (dObj.getDay() === 0 ? "#D92D20" : (dObj.getDay() === 6 ? "#B5462A" : t.sub)) : t.sub;
        return (
          <div key={p.id} style={{ display: "flex", flexDirection: isMobile ? "column" : "row", gap: isMobile ? 10 : 14, background: t.card, border: "1.5px solid " + (p.depositStatus === "입금" ? "#248A3D" : t.border), borderRadius: isMobile ? 20 : 12, padding: isMobile ? 16 : 14, marginBottom: isMobile ? 12 : 10 }}>
            <div style={isMobile ? { display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap", paddingBottom: 8, borderBottom: "1px solid " + t.border } : { flexShrink: 0, width: 62, textAlign: "center", paddingRight: 14, borderRight: "1px solid " + t.border, display: "flex", flexDirection: "column", justifyContent: "center" }}>
              <div style={{ fontSize: FONT.xs, fontWeight: 600, color: weekdayColor }}>{p.date ? p.date.slice(0, 7).replace("-", ".") : ""}</div>
              <div style={{ fontSize: 30, fontWeight: 700, color: t.text, lineHeight: 1.1 }}>{dayNum}</div>
              <div style={{ fontSize: FONT.xs, fontWeight: 600, color: weekdayColor }}>{weekdayLabel ? weekdayLabel + "요일" : "날짜 미정"}</div>
              {p.time ? <div style={{ fontSize: 10, fontWeight: 700, color: COLOR.primary, marginTop: 4 }}>⏱ {p.time}</div> : null}
            </div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, flexWrap: "wrap" }}>
                <div style={{ fontSize: 17, fontWeight: 700, color: t.text }}>{p.brand}</div>
                <button onClick={function () { onUpdate(Object.assign({}, p, { depositStatus: p.depositStatus === "입금" ? "미입금" : "입금" })); }} title="클릭해서 입금 상태 전환" style={{ display: "inline-block", padding: "3px 8px", borderRadius: 6, fontSize: 10, fontWeight: 600, border: "none", cursor: "pointer", background: p.depositStatus === "입금" ? "#E3F4E8" : "#FDECEA", color: p.depositStatus === "입금" ? "#1B6B32" : "#9B1C14", flexShrink: 0 }}>{p.depositStatus === "입금" ? "✓ 입금완료" : "미입금"}</button>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(230px,1fr))", gap: 8, marginTop: 10 }}>
                <div style={{ background: dark ? "#3A1F17" : "#FBEDE8", border: "1px solid " + (dark ? "#8E3520" : "#F0CFC4"), borderRadius: 10, padding: "12px 14px", display: "flex", flexDirection: "column", justifyContent: "center" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <span style={{ fontSize: FONT.sm, color: COLOR.primary, fontWeight: 600 }}>총 섭외비용</span>
                    <span style={{ fontSize: 17, fontWeight: 700, color: t.text }}>{fmt(p.totalCost)}</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span style={{ fontSize: FONT.sm, color: COLOR.primary, fontWeight: 600 }}>순수익</span>
                    <span style={{ fontSize: 17, fontWeight: 700, color: "#248A3D" }}>{fmt(agg.net)}</span>
                  </div>
                </div>
                {(p.models || []).length > 0 ? (p.models || []).map(function (m, i2) {
                  var c = calcModel(m);
                  var timeLabel = m.time || p.time;
                  return (
                    <div key={i2} style={{ background: t.card2, border: "1px solid " + t.border, borderRadius: 10, padding: "12px 14px" }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                        <span style={{ fontSize: 17, fontWeight: 700, color: t.text }}>{m.name}</span>
                        {timeLabel ? <span style={{ fontSize: FONT.base, fontWeight: 700, color: "#B5462A" }}>⏱ {timeLabel}</span> : null}
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, fontSize: FONT.base, color: t.sub }}>
                        <div>섭외료 <b style={{ color: t.text }}>{fmt(m.agencyPrice)}</b></div>
                        <div>손Pay <b style={{ color: t.text }}>{fmt(m.handPay)}</b></div>
                        <div>운영비 <b style={{ color: t.text }}>{fmt(m.opCost)}</b></div>
                        <div>협력비율 <b style={{ color: t.text }}>{Number(m.partnerRate) || 0}%</b></div>
                      </div>
                      <div style={{ marginTop: 8, paddingTop: 8, borderTop: "1px solid " + t.border, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ fontSize: FONT.sm, color: t.sub }}>모델 라인 순수익</span>
                        <span style={{ fontSize: FONT.lg, fontWeight: 700, color: "#248A3D" }}>{fmt(c.net)}</span>
                      </div>
                    </div>
                  );
                }) : <div style={{ display: "flex", alignItems: "center" }}><span style={{ fontSize: FONT.xs, color: t.sub }}>모델 미지정</span></div>}
              </div>

              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10, flexWrap: "wrap", gap: 10 }}>
                <div style={{ fontSize: FONT.xs, color: t.sub }}>{p.note ? "비고: " + p.note : ""}</div>
                <div style={{ display: "flex", gap: 8 }}>
                  <SecondaryButton onClick={function () { setEditing(p); }} dark={dark}>수정</SecondaryButton>
                  <DangerButton onClick={function () { setDeleteId(p.id); }}>삭제</DangerButton>
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── 정기 운영비 항목 관리 ────────────────────────────────────────────────
function RecurringManager({ recurringExpenses, onChange, dark, t }) {
  var addTemplate = function () {
    onChange(recurringExpenses.concat([{ id: uid(), item: "", amount: "", desc: "", vat: false, frequency: "monthly", startMonth: monthKey(NOW_YEAR, NOW_MONTH_NUM) }]));
  };
  var updateTemplate = function (id, key, value) {
    onChange(recurringExpenses.map(function (tp) { return tp.id === id ? Object.assign({}, tp, { [key]: value }) : tp; }));
  };
  var removeTemplate = function (id) {
    if (!window.confirm("이 정기 항목을 삭제하면 앞으로의 모든 달에서 자동 반영이 중단됩니다. 삭제할까요?")) return;
    onChange(recurringExpenses.filter(function (tp) { return tp.id !== id; }));
  };

  return (
    <div style={{ background: t.card, borderRadius: 12, overflow: "hidden", marginBottom: 16 }}>
      <div style={{ padding: "10px 12px", background: t.thead, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <span style={{ fontSize: FONT.sm, fontWeight: 700, color: t.text }}>정기 운영비 항목 (매월/분기별 자동 반영 · 매번 재입력 불필요)</span>
        <PrimaryButton onClick={addTemplate} small>+ 정기 항목 추가</PrimaryButton>
      </div>
      {recurringExpenses.length === 0 && <div style={{ padding: 16, textAlign: "center", color: t.sub, fontSize: 12 }}>등록된 정기 항목이 없습니다. 월세·인건비처럼 매달 고정으로 나가는 비용을 등록해두면 매월 자동으로 반영됩니다.</div>}
      {recurringExpenses.map(function (tp) {
        return (
          <div key={tp.id} style={{ display: "grid", gridTemplateColumns: "1.3fr 0.9fr 1.3fr 0.55fr 1fr 1fr 40px", gap: 6, padding: "8px 12px", borderTop: "1px solid " + t.border, alignItems: "center" }}>
            <input value={tp.item} onChange={function (e) { updateTemplate(tp.id, "item", e.target.value); }} placeholder="예: 사무실 월세" style={inputStyle(t)} />
            <MoneyInput value={tp.amount} onChange={function (v) { updateTemplate(tp.id, "amount", v); }} style={inputStyle(t)} />
            <input value={tp.desc} onChange={function (e) { updateTemplate(tp.id, "desc", e.target.value); }} placeholder="설명" style={inputStyle(t)} />
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
              <input type="checkbox" checked={!!tp.vat} onChange={function (e) { updateTemplate(tp.id, "vat", e.target.checked); }} style={{ width: 18, height: 18 }} />
            </div>
            <select value={tp.frequency} onChange={function (e) { updateTemplate(tp.id, "frequency", e.target.value); }} style={{ padding: "7px 6px", borderRadius: 7, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: 11 }}>
              <option value="monthly">매월 반복</option>
              <option value="quarterly">분기별(3개월)</option>
            </select>
            <input type="month" value={tp.startMonth} onChange={function (e) { updateTemplate(tp.id, "startMonth", e.target.value); }} style={{ padding: "6px 8px", borderRadius: 7, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: 11 }} />
            <button onClick={function () { removeTemplate(tp.id); }} style={{ width: 26, height: 26, borderRadius: 7, border: "none", background: "rgba(217,45,32,0.12)", color: COLOR.danger, cursor: "pointer", fontSize: 12 }}>✕</button>
          </div>
        );
      })}
    </div>
  );
}

// ── 운영비용 탭 ──────────────────────────────────────────────────────────
function ExpensesTab({ year, month, setYear, setMonth, expenses, recurringExpenses, allProjects, onChange, onChangeRecurring, dark }) {
  var t = T(dark);
  var mKey = monthKey(year, month);
  var manualList = expenses[mKey] || [];
  var combinedList = effectiveExpensesForMonth(mKey, expenses, recurringExpenses);
  var expTotal = monthExpenseTotal(combinedList);
  var projTotals = monthProjectTotals(projectsForMonth(allProjects, mKey));
  var companyNetProfit = projTotals.netExclOpCost - expTotal;

  var addRow = function () {
    onChange(mKey, manualList.concat([{ id: uid(), item: "", amount: "", desc: "", vat: false }]));
  };
  var updateRow = function (id, key, value) {
    onChange(mKey, manualList.map(function (e) { return e.id === id ? Object.assign({}, e, { [key]: value }) : e; }));
  };
  var removeRow = function (id) {
    onChange(mKey, manualList.filter(function (e) { return e.id !== id; }));
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 6 }}>
        <MonthHeading year={year} month={month} t={t} />
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <MonthPicker year={year} month={month} setYear={setYear} setMonth={setMonth} t={t} />
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <Card title="비용제외 순수익 합계" value={fmt(projTotals.netExclOpCost)} color="#0A7EA4" t={t} />
        <Card title={"월 운영비용 합계 (정기+일회성)"} value={fmt(expTotal)} color="#E8890C" t={t} />
        <Card title="회사 순익 (운영비 차감 후)" value={fmt(companyNetProfit)} color={companyNetProfit >= 0 ? "#248A3D" : COLOR.danger} t={t} />
      </div>

      <RecurringManager recurringExpenses={recurringExpenses} onChange={onChangeRecurring} dark={dark} t={t} />

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8, flexWrap: "wrap", gap: 8 }}>
        <span style={{ fontSize: FONT.base, fontWeight: 700, color: t.text }}>이번 달 운영비 내역</span>
        <PrimaryButton onClick={addRow}>+ 이번 달 항목 추가</PrimaryButton>
      </div>
      <div style={{ background: t.card, borderRadius: 12, overflow: "hidden" }}>
        <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1.6fr 0.6fr 40px", gap: 8, padding: "10px 12px", background: t.thead, fontSize: FONT.xs, fontWeight: 700, color: t.sub }}>
          <div>항목명</div><div>금액</div><div>설명</div><div>부가세10%</div><div></div>
        </div>
        {combinedList.length === 0 && <div style={{ padding: 20, textAlign: "center", color: t.sub, fontSize: 12 }}>등록된 운영비 항목이 없습니다.</div>}
        {combinedList.map(function (e) {
          if (e.isRecurring) {
            return (
              <div key={e.id} style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1.6fr 0.6fr 40px", gap: 8, padding: "8px 12px", borderTop: "1px solid " + t.border, alignItems: "center", opacity: 0.9 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, color: t.text, fontSize: FONT.base, fontWeight: 600 }}>
                  <span style={{ fontSize: 9, fontWeight: 700, color: COLOR.primary, background: dark ? "#1C1C1E" : "#FBEDE8", padding: "2px 6px", borderRadius: 5 }}>정기</span>
                  {e.item}
                </div>
                <div style={{ color: t.text, fontSize: 13 }}>{fmt(e.amount)}</div>
                <div style={{ color: t.sub, fontSize: 12 }}>{e.desc}</div>
                <div style={{ textAlign: "center", color: t.sub, fontSize: 12 }}>{e.vat ? "✓" : "-"}</div>
                <div />
              </div>
            );
          }
          return (
            <div key={e.id} style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 1.6fr 0.6fr 40px", gap: 8, padding: "8px 12px", borderTop: "1px solid " + t.border, alignItems: "center" }}>
              <input value={e.item} onChange={function (ev) { updateRow(e.id, "item", ev.target.value); }} placeholder="예: 이번 달 일회성 지출" style={inputStyle(t)} />
              <MoneyInput value={e.amount} onChange={function (v) { updateRow(e.id, "amount", v); }} style={inputStyle(t)} />
              <input value={e.desc} onChange={function (ev) { updateRow(e.id, "desc", ev.target.value); }} style={inputStyle(t)} />
              <input type="checkbox" checked={!!e.vat} onChange={function (ev) { updateRow(e.id, "vat", ev.target.checked); }} style={{ width: 18, height: 18 }} />
              <button onClick={function () { removeRow(e.id); }} style={{ width: 26, height: 26, borderRadius: 7, border: "none", background: "rgba(217,45,32,0.12)", color: COLOR.danger, cursor: "pointer", fontSize: 12 }}>✕</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── 지급관리 탭 ──────────────────────────────────────────────────────────
// 2026-07 이전 촬영건은 시스템 도입 전 과거 내역 → 모두 지급완료로 처리
var PAID_CUTOFF = "2026-07";
function isPrePaid(date) { return !!date && date.slice(0, 7) < PAID_CUTOFF; }

function buildPaymentRows(mKey, allProjects, paymentInfo) {
  var list = projectsForMonth(allProjects, mKey);
  var rows = [];
  list.forEach(function (p) {
    (p.models || []).forEach(function (m) {
      var pid = p.id + "_" + m.id;
      var info = paymentInfo[pid] || { regNo: "", taxType: "3.3%", bank: "", account: "", paid: false };
      rows.push({
        pid: pid, date: p.date, brand: p.brand, modelName: m.name, time: p.time, role: "모델",
        handPay: m.handPay, regNo: info.regNo, taxType: info.taxType, bank: info.bank, account: info.account, paid: info.paid || isPrePaid(p.date),
      });
    });
    if (p.interpreter && p.interpreter.use) {
      var ipid = p.id + "_interpreter";
      var iinfo = paymentInfo[ipid] || { regNo: "", taxType: "3.3%", bank: "", account: "", paid: false };
      rows.push({
        pid: ipid, date: p.date, brand: p.brand, modelName: (p.interpreter.name || "통역비(or 현장매니저)") + " (통역)", time: p.time, role: "통역비(or 현장매니저)",
        handPay: p.interpreter.fee, regNo: iinfo.regNo, taxType: iinfo.taxType, bank: iinfo.bank, account: iinfo.account, paid: iinfo.paid || isPrePaid(p.date),
      });
    }
  });
  rows.sort(function (a, b) { return (a.date || "").localeCompare(b.date || ""); });
  return rows;
}

function taxTypeLabelKr(taxType) {
  if (taxType === "vat10") return "부가세 10%";
  if (taxType === "none") return "공제없음";
  return "3.3% 원천징수";
}

function csvEscape(v) {
  var s = v === null || v === undefined ? "" : String(v);
  if (/[",\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function downloadPaymentsCSV(rows, year, month) {
  var headers = ["촬영날짜", "브랜드", "구분", "이름 (모델·통역/매니저)", "주민등록번호", "손Pay", "공제방식", "공제액", "최종 입금액", "입금은행", "입금계좌", "지급여부"];
  var lines = [headers.map(csvEscape).join(",")];
  var totalHandPay = 0, totalDeduction = 0, totalFinal = 0;
  rows.forEach(function (r) {
    var c = calcPayment(r.handPay, r.taxType);
    totalHandPay += Number(r.handPay) || 0;
    totalDeduction += c.deduction;
    totalFinal += c.final;
    lines.push([
      r.date, r.brand, r.role, r.modelName, r.regNo, r.handPay,
      taxTypeLabelKr(r.taxType), c.deduction, c.final, r.bank, r.account, r.paid ? "입금완료" : "미입금",
    ].map(csvEscape).join(","));
  });
  lines.push(["합계", "", "", "", "", totalHandPay, "", totalDeduction, totalFinal, "", "", ""].map(csvEscape).join(","));

  var csvContent = "\uFEFF" + lines.join("\r\n");
  var blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  var url = URL.createObjectURL(blob);
  var a = document.createElement("a");
  a.href = url;
  a.download = year + "년_" + month + "월_인건비지급내역.csv";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}



function PaymentsTab({ year, month, setYear, setMonth, allProjects, paymentInfo, onChangeInfo, dark }) {
  var t = T(dark);
  var mKey = monthKey(year, month);
  var rows = buildPaymentRows(mKey, allProjects, paymentInfo);
  var totalHandPay = 0, totalDeduction = 0, totalFinal = 0;
  var interpHandPay = 0, interpCount = 0;
  rows.forEach(function (r) {
    var c = calcPayment(r.handPay, r.taxType);
    totalHandPay += Number(r.handPay) || 0; totalDeduction += c.deduction; totalFinal += c.final;
    if (r.role === "통역비(or 현장매니저)") { interpHandPay += Number(r.handPay) || 0; interpCount += 1; }
  });

  var update = function (pid, key, value) {
    onChangeInfo(pid, key, value);
  };

  var [overdueOpen, setOverdueOpen] = useState(false);

  // ⚠️ 지난 달 미지급 건: 선택한 달 이전의 미지급 항목을 모두 모아서 상단에 표시
  var curIdx = monthKeyToIndex(mKey);
  var pastKeys = {};
  (allProjects || []).forEach(function (p) { var k = monthKeyOfDate(p.date); if (k && monthKeyToIndex(k) < curIdx) pastKeys[k] = true; });
  var overdue = [];
  Object.keys(pastKeys).sort().forEach(function (k) {
    buildPaymentRows(k, allProjects, paymentInfo).forEach(function (r) {
      if (!r.paid && Number(r.handPay) > 0) {
        var c = calcPayment(r.handPay, r.taxType);
        overdue.push({ src: "촬영관리", key: r.pid, date: r.date, brand: r.brand, role: r.role, name: r.modelName, amount: c.final, due: dueDateLabel(k), onToggle: function () { update(r.pid, "paid", true); } });
      }
    });
  });
  overdue.sort(function (a, b) { return (a.date || "").localeCompare(b.date || ""); });
  var overdueTotal = overdue.reduce(function (s, o) { return s + (o.amount || 0); }, 0);

  return (
    <div>
      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
        <MonthHeading year={year} month={month} t={t} />
        <button
          onClick={function () { downloadPaymentsCSV(rows, year, month); }}
          style={{ padding: "8px 14px", borderRadius: 9, border: "none", background: COLOR.primary, color: "#fff", fontWeight: 600, fontSize: FONT.sm, cursor: "pointer", whiteSpace: "nowrap", flexShrink: 0 }}
        >📥 인건비 제출용 다운로드</button>
      </div>
      <div style={{ marginBottom: 14 }}>
        <MonthStrip year={year} month={month} setYear={setYear} setMonth={setMonth} t={t} dark={dark} />
      </div>
      <div style={{ fontSize: FONT.sm, color: t.sub, fontWeight: 600, marginBottom: 10 }}>지급 예정일: {dueDateLabel(mKey)} (익월말)</div>

      {overdue.length > 0 && (
        <div style={{ background: dark ? "#2E1C10" : "#FFF4EA", border: "2px solid #E8650C", borderRadius: 12, padding: "12px 14px", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <div style={{ fontSize: FONT.md, fontWeight: 700, color: dark ? "#F2B48A" : "#B5470B" }}>⚠️ 지난 달 미지급 건 {overdue.length}건 <span style={{ fontSize: FONT.sm, fontWeight: 600 }}>· 합계 {fmt(overdueTotal)}</span></div>
            <button onClick={function () { setOverdueOpen(!overdueOpen); }} style={{ padding: "5px 12px", borderRadius: 7, border: "1px solid #E8650C", background: overdueOpen ? "#E8650C" : "transparent", color: overdueOpen ? "#fff" : (dark ? "#F2B48A" : "#B5470B"), fontWeight: 700, fontSize: FONT.xs, cursor: "pointer" }}>{overdueOpen ? "접기 ▲" : "열기 ▼"}</button>
          </div>
          {overdueOpen && <div style={{ overflowX: "auto", marginTop: 8 }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: FONT.sm, minWidth: 720 }}>
              <thead>
                <tr style={{ color: t.sub }}>
                  {["촬영일", "브랜드", "구분", "이름", "지급할 금액", "지급 예정일(경과)", "처리"].map(function (h) { return <th key={h} style={{ padding: "6px 8px", textAlign: "left", fontWeight: 700, whiteSpace: "nowrap" }}>{h}</th>; })}
                </tr>
              </thead>
              <tbody>
                {overdue.map(function (o) {
                  return (
                    <tr key={o.src + o.key} style={{ borderTop: "1px solid " + (dark ? "#6E2D0B" : "#FAD3B4") }}>
                      <td style={{ padding: "6px 8px", color: t.text, whiteSpace: "nowrap" }}>{o.date}</td>
                      <td style={{ padding: "6px 8px", color: t.text, whiteSpace: "nowrap" }}>{o.brand}</td>
                      <td style={{ padding: "6px 8px", color: t.sub, whiteSpace: "nowrap", fontSize: FONT.xs }}>{o.role}</td>
                      <td style={{ padding: "6px 8px", color: t.text, fontWeight: 700, whiteSpace: "nowrap" }}>{o.name}</td>
                      <td style={{ padding: "6px 8px", color: t.text, fontWeight: 700, whiteSpace: "nowrap" }}>{fmt(o.amount)}</td>
                      <td style={{ padding: "6px 8px", color: COLOR.danger, fontWeight: 600, whiteSpace: "nowrap" }}>{o.due}</td>
                      <td style={{ padding: "6px 8px" }}><button onClick={o.onToggle} style={{ padding: "4px 10px", borderRadius: 6, border: "none", cursor: "pointer", fontWeight: 700, fontSize: FONT.xs, background: "#FDECEA", color: "#9B1C14" }}>미입금 → 입금완료</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>}
        </div>
      )}

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 14 }}>
        <Card title="지급 대상 손Pay 합계" value={fmt(totalHandPay)} t={t} />
        <Card title="공제/부가세 합계" value={fmt(totalDeduction)} color="#E8890C" t={t} />
        <Card title="최종 지급 합계" value={fmt(totalFinal)} color="#248A3D" t={t} />
        <Card title={"통역비(or 현장매니저) 합계 (" + interpCount + "건)"} value={fmt(interpHandPay)} color="#0A6A8A" t={t} />
      </div>

      <div style={{ overflowX: "auto", background: t.card, borderRadius: 12 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: FONT.sm, minWidth: 920 }}>
          <thead>
            <tr style={{ background: t.thead, color: t.sub }}>
              {["촬영날짜", "브랜드", "구분", "이름 (모델·통역/매니저)", "주민등록번호", "손 Pay", "공제방식", "공제액", "최종 입금액", "입금은행", "입금계좌", "지급여부"].map(function (h) {
                return <th key={h} style={{ padding: "9px 8px", textAlign: "left", fontWeight: 700, whiteSpace: "nowrap" }}>{h}</th>;
              })}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={12} style={{ padding: 20, textAlign: "center", color: t.sub }}>{year}년 {month}월 지급 대상 내역이 없습니다.</td></tr>
            )}
            {rows.map(function (r) {
              var c = calcPayment(r.handPay, r.taxType);
              return (
                <tr key={r.pid} style={{ borderTop: "1px solid " + t.border }}>
                  <td style={{ padding: "7px 8px", color: t.text, whiteSpace: "nowrap" }}>{r.date}</td>
                  <td style={{ padding: "7px 8px", color: t.text, whiteSpace: "nowrap" }}>{r.brand}</td>
                  <td style={{ padding: "7px 8px", whiteSpace: "nowrap" }}><span style={{ fontSize: FONT.xs, fontWeight: 600, padding: "2px 7px", borderRadius: 6, background: r.role === "통역비(or 현장매니저)" ? (dark ? "#10262C" : "#E6F4F8") : (dark ? "#3A1F17" : "#FBEDE8"), color: r.role === "통역비(or 현장매니저)" ? (dark ? "#7FD3E8" : "#0A6A8A") : COLOR.primary }}>{r.role}</span></td>
                  <td style={{ padding: "7px 8px", color: t.text, fontWeight: 600, whiteSpace: "nowrap" }}>{r.modelName}</td>
                  <td style={{ padding: "7px 8px" }}><input value={r.regNo} onChange={function (e) { update(r.pid, "regNo", e.target.value); }} placeholder="주민등록번호" style={Object.assign({}, inputStyle(t), { width: 130, padding: "5px 8px" })} /></td>
                  <td style={{ padding: "7px 8px", color: t.text, whiteSpace: "nowrap" }}>{fmt(r.handPay)}</td>
                  <td style={{ padding: "7px 8px" }}>
                    <select value={r.taxType} onChange={function (e) { update(r.pid, "taxType", e.target.value); }} style={{ padding: "5px 6px", borderRadius: 6, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: 11 }}>
                      <option value="3.3%">3.3% 원천징수</option>
                      <option value="vat10">부가세 10% (세금계산서)</option>
                      <option value="none">공제없음</option>
                    </select>
                  </td>
                  <td style={{ padding: "7px 8px", color: COLOR.danger, whiteSpace: "nowrap" }}>{c.label === "-" ? "-" : (r.taxType === "vat10" ? "+" : "-") + fmt(c.deduction).replace("₩", "₩")}</td>
                  <td style={{ padding: "7px 8px", color: t.text, fontWeight: 700, whiteSpace: "nowrap" }}>{fmt(c.final)}</td>
                  <td style={{ padding: "7px 8px" }}><input value={r.bank} onChange={function (e) { update(r.pid, "bank", e.target.value); }} placeholder="은행" style={Object.assign({}, inputStyle(t), { width: 70, padding: "5px 8px" })} /></td>
                  <td style={{ padding: "7px 8px" }}><input value={r.account} onChange={function (e) { update(r.pid, "account", e.target.value); }} placeholder="계좌번호" style={Object.assign({}, inputStyle(t), { width: 140, padding: "5px 8px" })} /></td>
                  <td style={{ padding: "7px 8px" }}>
                    <button onClick={function () { update(r.pid, "paid", !r.paid); }} style={{ padding: "4px 10px", borderRadius: 6, border: "none", cursor: "pointer", fontWeight: 600, fontSize: FONT.xs, background: r.paid ? "#E3F4E8" : "#FDECEA", color: r.paid ? "#1B6B32" : "#9B1C14" }}>{r.paid ? "입금완료" : "미입금"}</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

    </div>
  );
}

// ── 회사 대시보드 탭 ─────────────────────────────────────────────────────
function monthOptionsAcrossYears() {
  var opts = [];
  YEARS.forEach(function (y) {
    MONTHS12.forEach(function (label, i) {
      opts.push({ year: y, monthNum: i + 1, label: y + "년 " + label, mKey: monthKey(y, i + 1) });
    });
  });
  return opts;
}

function CumulativeChart({ points, dark, t, color }) {
  var lineColor = color || "#B5462A";
  var w = 100, h = 130;
  var maxVal = Math.max.apply(null, points.map(function (p) { return p.cum; }).concat([1]));
  var minVal = Math.min.apply(null, points.map(function (p) { return p.cum; }).concat([0]));
  var span = Math.max(maxVal - minVal, 1);
  var n = points.length;
  var coords = points.map(function (p, i) {
    var x = n > 1 ? (i / (n - 1)) * w : w / 2;
    var y = h - ((p.cum - minVal) / span) * (h - 10);
    return { x: x, y: y };
  });
  var linePath = coords.map(function (c, i) { return (i === 0 ? "M" : "L") + c.x + "," + c.y; }).join(" ");
  var areaPath = linePath + " L" + w + "," + h + " L0," + h + " Z";

  return (
    <div style={{ position: "relative" }}>
      <svg viewBox={"0 0 " + w + " " + h} width="100%" height="160" preserveAspectRatio="none" style={{ display: "block" }}>
        <defs>
          <linearGradient id="cumFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={lineColor} stopOpacity="0.35" />
            <stop offset="100%" stopColor={lineColor} stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#cumFill)" stroke="none" />
        <path d={linePath} fill="none" stroke={lineColor} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        {coords.map(function (c, i) {
          return <circle key={i} cx={c.x} cy={c.y} r="1.6" fill={lineColor} vectorEffect="non-scaling-stroke" />;
        })}
      </svg>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 6 }}>
        {points.map(function (p, i) {
          if (n > 8 && i % Math.ceil(n / 8) !== 0 && i !== n - 1) return <div key={i} style={{ flex: 1 }} />;
          return (
            <div key={i} style={{ textAlign: "center", flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 9, color: t.sub, whiteSpace: "nowrap" }}>{p.label}</div>
              <div style={{ fontSize: 10, fontWeight: 700, color: lineColor, whiteSpace: "nowrap" }}>{Math.round(p.cum / 10000)}만</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DashboardTab({ year, setYear, allProjects, expenses, recurringExpenses, dark }) {
  var t = T(dark);
  var allOpts = monthOptionsAcrossYears();
  var defaultFromIdx = allOpts.findIndex(function (o) { return o.year === year && o.monthNum === 1; });
  var defaultToIdx = allOpts.findIndex(function (o) { return o.year === year && o.monthNum === 12; });

  var fromState = useState(defaultFromIdx >= 0 ? defaultFromIdx : 0);
  var fromIdx = fromState[0], setFromIdx = fromState[1];
  var toState = useState(defaultToIdx >= 0 ? defaultToIdx : allOpts.length - 1);
  var toIdx = toState[0], setToIdx = toState[1];
  var cumModeState = useState("cost"); // "cost" = 총 섭외비용 누적, "net" = 순매출(비용제외 순수익) 누적
  var cumMode = cumModeState[0], setCumMode = cumModeState[1];

  var lo = Math.min(fromIdx, toIdx), hi = Math.max(fromIdx, toIdx);
  var rangeOpts = allOpts.slice(lo, hi + 1);

  var bars = rangeOpts.map(function (o) {
    var monthProjects = projectsForMonth(allProjects, o.mKey);
    var pt = monthProjectTotals(monthProjects);
    var exp = monthExpenseTotal(effectiveExpensesForMonth(o.mKey, expenses, recurringExpenses));
    var companyNet = pt.netExclOpCost - exp;
    return { label: o.year + "." + o.monthNum, month: o.label, totalCost: pt.totalCost, netProfit: pt.netExclOpCost, expense: exp, companyNet: companyNet, shootCount: monthProjects.length, isNow: o.year === NOW_YEAR && o.monthNum === NOW_MONTH_NUM };
  });
  var maxCost = Math.max.apply(null, bars.map(function (b) { return b.totalCost; }).concat([1]));
  var rangeCost = bars.reduce(function (s, b) { return s + b.totalCost; }, 0);
  var rangeNet = bars.reduce(function (s, b) { return s + b.netProfit; }, 0);
  var rangeExpense = bars.reduce(function (s, b) { return s + b.expense; }, 0);
  var rangeCompanyNet = bars.reduce(function (s, b) { return s + b.companyNet; }, 0);
  var rangeShootCount = bars.reduce(function (s, b) { return s + b.shootCount; }, 0);

  var cum = 0;
  var cumPoints = bars.map(function (b) {
    cum += cumMode === "cost" ? b.totalCost : b.netProfit;
    return { label: b.label, cum: cum };
  });
  var cumColor = cumMode === "cost" ? "#B5462A" : "#0A7EA4";

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 14 }}>
        <div style={{ fontSize: 26, fontWeight: 700, color: t.text, letterSpacing: -0.5 }}>실적 대시보드</div>
        <div style={{ display: "flex", alignItems: "center", gap: 6, background: t.card, borderRadius: 10, padding: "6px 8px" }}>
          <span style={{ fontSize: FONT.xs, color: t.sub, fontWeight: 600 }}>기간</span>
          <select value={fromIdx} onChange={function (e) { setFromIdx(Number(e.target.value)); }} style={{ padding: "5px 8px", borderRadius: 7, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: FONT.sm, fontWeight: 600 }}>
            {allOpts.map(function (o, i) { return <option key={i} value={i}>{o.label}</option>; })}
          </select>
          <span style={{ color: t.sub }}>~</span>
          <select value={toIdx} onChange={function (e) { setToIdx(Number(e.target.value)); }} style={{ padding: "5px 8px", borderRadius: 7, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: FONT.sm, fontWeight: 600 }}>
            {allOpts.map(function (o, i) { return <option key={i} value={i}>{o.label}</option>; })}
          </select>
        </div>
      </div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <Card title="기간 전체 섭외비용" value={fmt(rangeCost)} color="#B5462A" t={t} />
        <Card title="비용제외 순수익 합계" value={fmt(rangeNet)} color="#0A7EA4" t={t} />
        <Card title="운영비용 합계" value={fmt(rangeExpense)} color="#E8890C" t={t} />
        <Card title="회사 순익 합계" value={fmt(rangeCompanyNet)} color={rangeCompanyNet >= 0 ? "#248A3D" : COLOR.danger} t={t} />
        <Card title="총 촬영건수" value={rangeShootCount + "건"} color="#AF52DE" t={t} />
      </div>

      <div style={{ background: t.card, borderRadius: 14, padding: "18px 20px", marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 16, flexWrap: "wrap", gap: 8 }}>
          <h3 style={{ color: t.text, fontWeight: 700, fontSize: FONT.md, margin: 0 }}>월별 섭외비용 · 회사 순익 · 촬영건수</h3>
          <div style={{ display: "flex", gap: 12, fontSize: FONT.xs, color: t.sub }}>
            <span><span style={{ color: "#B5462A" }}>■</span> 총 섭외비용</span>
            <span><span style={{ color: "#248A3D" }}>■</span> 회사 순익</span>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "flex-end", gap: 6, height: 160, paddingBottom: 4, overflowX: "auto" }}>
          {bars.map(function (b, i) {
            var h = b.totalCost > 0 ? Math.max(Math.round((b.totalCost / maxCost) * 140), 6) : 2;
            var nh = b.totalCost > 0 && b.companyNet > 0 ? Math.min(Math.round((b.companyNet / maxCost) * 140), h) : 0;
            return (
              <div key={i} style={{ flex: "1 0 24px", display: "flex", flexDirection: "column", alignItems: "center", gap: 3, minWidth: 24 }}>
                {b.totalCost > 0 && <div style={{ fontSize: 9, color: b.isNow ? "#B5462A" : t.sub, fontWeight: b.isNow ? 700 : 500, whiteSpace: "nowrap" }}>{Math.round(b.totalCost / 10000)}만</div>}
                <div style={{ width: "100%", display: "flex", flexDirection: "column", justifyContent: "flex-end", height: 140 }}>
                  {b.totalCost > 0 ? (
                    <div style={{ width: "100%", height: h, borderRadius: "4px 4px 0 0", overflow: "hidden", display: "flex", flexDirection: "column", justifyContent: "flex-end", border: b.isNow ? "2px solid #B5462A" : "none" }}>
                      <div style={{ width: "100%", flex: 1, background: dark ? "#1C1C1E" : "#E5E5EA" }} />
                      <div style={{ width: "100%", height: nh, background: "#248A3D" }} />
                    </div>
                  ) : (
                    <div style={{ width: "100%", height: 2, background: t.border, borderRadius: 2 }} />
                  )}
                </div>
                <div style={{ fontSize: 10, color: b.isNow ? "#B5462A" : t.sub, fontWeight: b.isNow ? 700 : 500, whiteSpace: "nowrap" }}>{b.month}</div>
                <div style={{ fontSize: 9, color: "#AF52DE", fontWeight: 600, whiteSpace: "nowrap" }}>{b.shootCount > 0 ? b.shootCount + "건" : ""}</div>
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ background: t.card, borderRadius: 14, padding: "18px 20px", marginBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, marginBottom: 4 }}>
          <h3 style={{ color: t.text, fontWeight: 700, fontSize: FONT.md, margin: 0 }}>누적 매출 추이</h3>
          <div style={{ display: "flex", gap: 4 }}>
            <button onClick={function () { setCumMode("cost"); }} style={{ padding: "4px 10px", borderRadius: 7, border: "1px solid " + t.border, cursor: "pointer", fontSize: FONT.xs, fontWeight: 600, background: cumMode === "cost" ? "#B5462A" : "transparent", color: cumMode === "cost" ? "#fff" : t.sub }}>총 섭외비용</button>
            <button onClick={function () { setCumMode("net"); }} style={{ padding: "4px 10px", borderRadius: 7, border: "1px solid " + t.border, cursor: "pointer", fontSize: FONT.xs, fontWeight: 600, background: cumMode === "net" ? "#0A7EA4" : "transparent", color: cumMode === "net" ? "#fff" : t.sub }}>순매출(비용제외)</button>
          </div>
        </div>
        <p style={{ fontSize: FONT.xs, color: t.sub, marginBottom: 12 }}>선택 기간 동안 {cumMode === "cost" ? "섭외비용" : "순매출(비용제외 순수익)"}이 누적되는 추이입니다.</p>
        <CumulativeChart points={cumPoints} dark={dark} t={t} color={cumColor} />
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(180px,1fr))", gap: 10 }}>
        {bars.map(function (b, i) {
          return (
            <div key={i} style={{ background: t.card, borderRadius: 12, padding: "12px 14px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 6 }}>
                <div style={{ fontSize: FONT.sm, fontWeight: 700, color: t.text }}>{b.month}</div>
                <div style={{ fontSize: 10, fontWeight: 600, color: "#AF52DE" }}>{b.shootCount}건</div>
              </div>
              <div style={{ fontSize: 10, color: t.sub }}>섭외비용</div>
              <div style={{ fontSize: FONT.base, fontWeight: 700, color: t.text, marginBottom: 4 }}>{fmt(b.totalCost)}</div>
              <div style={{ fontSize: 10, color: t.sub }}>운영비용</div>
              <div style={{ fontSize: FONT.base, fontWeight: 700, color: COLOR.warning, marginBottom: 4 }}>{fmt(b.expense)}</div>
              <div style={{ fontSize: 10, color: t.sub }}>회사 순익</div>
              <div style={{ fontSize: FONT.base, fontWeight: 700, color: b.companyNet >= 0 ? "#248A3D" : "#D92D20" }}>{fmt(b.companyNet)}</div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── 촬영 캘린더 탭 ────────────────────────────────────────────────────────
var WEEKDAYS_KR = ["일", "월", "화", "수", "목", "금", "토"];

function buildCalendarGrid(year, month) {
  var firstDay = new Date(year, month - 1, 1);
  var startWeekday = firstDay.getDay();
  var daysInMonth = new Date(year, month, 0).getDate();
  var cells = [];
  for (var i = 0; i < startWeekday; i++) cells.push(null);
  for (var d = 1; d <= daysInMonth; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

function CalendarDetailModal({ project, paymentInfo, onChangeInfo, affiliatedModels, onUpdateProject, onRemoveProject, onClose, dark }) {
  var t = T(dark);
  var agg = projectAgg(project);
  var [editingProject, setEditingProject] = useState(false);
  var [confirmDelete, setConfirmDelete] = useState(false);
  if (editingProject) {
    return (
      <ProjectFormModal
        existing={project}
        affiliatedModels={affiliatedModels}
        paymentInfo={paymentInfo}
        onChangeInfo={onChangeInfo}
        onSave={function (p) { onUpdateProject(p); setEditingProject(false); onClose(); }}
        onClose={function () { setEditingProject(false); }}
        dark={dark}
      />
    );
  }
  if (confirmDelete) {
    return (
      <div className="ui-scrim ui-center" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.32)", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
        <div style={{ background: t.card, borderRadius: RADIUS.lg, padding: 24, width: "100%", maxWidth: 320, textAlign: "center" }}>
          <div style={{ fontSize: 34, marginBottom: 10 }}>⚠️</div>
          <h3 style={{ color: t.text, fontWeight: 700, marginBottom: 8 }}>촬영 정산 삭제</h3>
          <p style={{ color: t.sub, fontSize: FONT.base, marginBottom: 20 }}>이 건의 모든 모델 내역이 삭제됩니다.</p>
          <div style={{ display: "flex", gap: 10 }}>
            <SecondaryButton onClick={function () { setConfirmDelete(false); }} style={{ flex: 1 }} dark={dark}>취소</SecondaryButton>
            <DangerButton onClick={function () { onRemoveProject(project.id); setConfirmDelete(false); onClose(); }} style={{ flex: 1, background: COLOR.danger, color: "#fff" }}>삭제</DangerButton>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="ui-scrim" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.32)", zIndex: 300, display: "flex", alignItems: "center", justifyContent: "center", padding: 14 }}>
      <div style={{ background: t.card, borderRadius: RADIUS.lg, padding: 22, width: "100%", maxWidth: 480, maxHeight: "85vh", overflowY: "auto" }} onClick={function (e) { e.stopPropagation(); }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 10 }}>
          <div>
            <div style={{ fontSize: FONT.xs, color: t.sub, fontWeight: 600 }}>{project.date}{project.time ? " · ⏱ " + project.time : ""}</div>
            <div style={{ fontSize: FONT.xl, fontWeight: 700, color: t.text }}>{project.brand}</div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <span style={{ display: "inline-block", padding: "3px 8px", borderRadius: 6, fontSize: 10, fontWeight: 600, background: project.depositStatus === "입금" ? "#E3F4E8" : "#FDECEA", color: project.depositStatus === "입금" ? "#1B6B32" : "#9B1C14" }}>{project.depositStatus || "미입금"}</span>
            <button onClick={function () { setEditingProject(true); }} style={{ padding: "3px 9px", borderRadius: 6, fontSize: 10, fontWeight: 600, border: "1px solid #B5462A", background: "transparent", color: COLOR.primary, cursor: "pointer" }}>✎ 촬영 정보 수정</button>
            {onRemoveProject && <button onClick={function () { setConfirmDelete(true); }} style={{ padding: "3px 9px", borderRadius: 6, fontSize: 10, fontWeight: 600, border: "1px solid " + COLOR.danger, background: "transparent", color: COLOR.danger, cursor: "pointer" }}>삭제</button>}
          </div>
        </div>

        <div style={{ display: "flex", gap: 10, marginBottom: 12 }}>
          <div style={{ flex: 1, background: t.card2, border: "1px solid " + t.border, borderRadius: 10, padding: "10px 12px" }}>
            <div style={{ fontSize: 10, color: t.sub }}>총 섭외비용</div>
            <div style={{ fontSize: FONT.lg, fontWeight: 700, color: t.text }}>{fmt(project.totalCost)}</div>
          </div>
          <div style={{ flex: 1, background: t.card2, border: "1px solid " + t.border, borderRadius: 10, padding: "10px 12px" }}>
            <div style={{ fontSize: 10, color: t.sub }}>순수익</div>
            <div style={{ fontSize: FONT.lg, fontWeight: 700, color: "#248A3D" }}>{fmt(agg.net)}</div>
          </div>
        </div>

        <div style={{ fontSize: FONT.sm, fontWeight: 700, color: t.text, marginBottom: 6 }}>모델별 내역 · 지급정보 (클릭해서 수정, 섭외료/손Pay 등은 위 "✎ 촬영 정보 수정"에서 변경)</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
          {(project.models || []).map(function (m, i2) {
            var c = calcModel(m);
            var timeLabel = m.time || project.time;
            var pid = project.id + "_" + m.id;
            var info = (paymentInfo && paymentInfo[pid]) || { regNo: "", taxType: "3.3%", bank: "", account: "", paid: false };
            var pc = calcPayment(m.handPay, info.taxType);
            return (
              <div key={i2} style={{ background: t.card2, border: "1px solid " + t.border, borderRadius: 10, padding: "10px 12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                  <span style={{ fontSize: FONT.md, fontWeight: 700, color: t.text }}>{m.name}</span>
                  {timeLabel ? <span style={{ fontSize: FONT.sm, fontWeight: 700, color: "#B5462A" }}>⏱ {timeLabel}</span> : null}
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: FONT.sm, color: t.sub, marginBottom: 8 }}>
                  <div>섭외료 <b style={{ color: t.text }}>{fmt(m.agencyPrice)}</b></div>
                  <div>손Pay <b style={{ color: t.text }}>{fmt(m.handPay)}</b></div>
                  <div>운영비 <b style={{ color: t.text }}>{fmt(m.opCost)}</b></div>
                  <div>협력비율 <b style={{ color: t.text }}>{Number(m.partnerRate) || 0}%</b></div>
                </div>
                <div style={{ marginBottom: 8, paddingTop: 6, borderTop: "1px solid " + t.border, display: "flex", justifyContent: "space-between" }}>
                  <span style={{ fontSize: FONT.xs, color: t.sub }}>모델 라인 순수익</span>
                  <span style={{ fontSize: FONT.base, fontWeight: 700, color: "#248A3D" }}>{fmt(c.net)}</span>
                </div>

                <div style={{ paddingTop: 6, borderTop: "1px dashed " + t.border }}>
                  <div style={{ fontSize: 10, fontWeight: 600, color: COLOR.primary, marginBottom: 6 }}>지급 정보 (모델 지급 관리 연동)</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 6 }}>
                    <input value={info.regNo} onChange={function (e) { onChangeInfo(pid, "regNo", e.target.value); }} placeholder="주민등록번호" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: 11 })} />
                    <select value={info.taxType} onChange={function (e) { onChangeInfo(pid, "taxType", e.target.value); }} style={{ padding: "6px 8px", borderRadius: 6, border: "1px solid " + t.ib, background: t.input, color: t.text, fontSize: 11 }}>
                      <option value="3.3%">3.3% 원천징수</option>
                      <option value="vat10">부가세 10% (세금계산서)</option>
                      <option value="none">공제없음</option>
                    </select>
                    <input value={info.bank} onChange={function (e) { onChangeInfo(pid, "bank", e.target.value); }} placeholder="입금은행" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: 11 })} />
                    <input value={info.account} onChange={function (e) { onChangeInfo(pid, "account", e.target.value); }} placeholder="입금계좌" style={Object.assign({}, inputStyle(t), { padding: "6px 8px", fontSize: 11 })} />
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontSize: FONT.xs, color: t.sub }}>최종 입금액 <b style={{ color: t.text }}>{fmt(pc.final)}</b></span>
                    <button onClick={function () { onChangeInfo(pid, "paid", !info.paid); }} style={{ padding: "4px 10px", borderRadius: 6, border: "none", cursor: "pointer", fontWeight: 600, fontSize: FONT.xs, background: info.paid ? "#E3F4E8" : "#FDECEA", color: info.paid ? "#1B6B32" : "#9B1C14" }}>{info.paid ? "입금완료" : "미입금"}</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {project.note ? <div style={{ fontSize: FONT.xs, color: t.sub, marginBottom: 12, borderTop: "1px solid " + t.border, paddingTop: 8 }}>비고: {project.note}</div> : null}

        <button onClick={onClose} style={{ width: "100%", padding: "10px 0", borderRadius: 9, border: "1px solid " + t.border, background: "transparent", color: t.text, fontWeight: 600, cursor: "pointer" }}>닫기</button>
      </div>
    </div>
  );
}

function CalendarTab({ year, month, setYear, setMonth, allProjects, paymentInfo, onChangeInfo, affiliatedModels, onUpdateProject, onAddProject, onRemoveProject, dark }) {
  var t = T(dark);
  var mKey = monthKey(year, month);
  var [selected, setSelected] = useState(null);
  var [addingDate, setAddingDate] = useState(null);
  var [search, setSearch] = useState("");
  var isMobile = useIsMobile();
  var cells = buildCalendarGrid(year, month);
  var todayStr = NOW.getFullYear() + "-" + pad2(NOW.getMonth() + 1) + "-" + pad2(NOW.getDate());

  var projectsByDate = {};
  var monthList = projectsForMonth(allProjects, mKey);
  var monthTotalCost = 0;
  var monthModelSet = {};
  monthList.forEach(function (p) {
    if (!projectsByDate[p.date]) projectsByDate[p.date] = [];
    projectsByDate[p.date].push(p);
    monthTotalCost += Number(p.totalCost) || 0;
    (p.models || []).forEach(function (m) { if (m.name) monthModelSet[m.name] = true; });
  });
  var monthProjectCount = monthList.length;
  var monthModelCount = Object.keys(monthModelSet).length;

  var goPrev = function () {
    if (month === 1) { setYear(year - 1); setMonth(12); } else { setMonth(month - 1); }
  };
  var goNext = function () {
    if (month === 12) { setYear(year + 1); setMonth(1); } else { setMonth(month + 1); }
  };

  var toggleDeposit = function (p) {
    if (!onUpdateProject) return;
    onUpdateProject(Object.assign({}, p, { depositStatus: p.depositStatus === "입금" ? "미입금" : "입금" }));
  };

  var q = search.trim().toLowerCase();
  var yearMatches = [];
  if (q) {
    allProjects.forEach(function (p) {
      if (!p.date || p.date.slice(0, 4) !== String(year)) return;
      var names = (p.models || []).map(function (m) { return m.name; }).join(" ");
      var hay = (p.brand || "") + " " + names + " " + (p.note || "");
      if (hay.toLowerCase().indexOf(q) !== -1) yearMatches.push(p);
    });
    yearMatches.sort(function (a, b) { return (a.date || "").localeCompare(b.date || ""); });
  }

  return (
    <div>
      {selected && <CalendarDetailModal project={selected} paymentInfo={paymentInfo} onChangeInfo={onChangeInfo} affiliatedModels={affiliatedModels} onUpdateProject={onUpdateProject} onRemoveProject={onRemoveProject} onClose={function () { setSelected(null); }} dark={dark} />}
      {addingDate && (
        <ProjectFormModal
          defaultDate={addingDate}
          affiliatedModels={affiliatedModels}
          paymentInfo={paymentInfo}
          onChangeInfo={onChangeInfo}
          onSave={function (p) { onAddProject(p); setAddingDate(null); }}
          onClose={function () { setAddingDate(null); }}
          dark={dark}
        />
      )}

      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
        <MonthHeading year={year} month={month} t={t} />
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <PrimaryButton onClick={function () { setAddingDate(defaultDateForMonth(year, month)); }} style={{ flexShrink: 0 }}>+ 촬영 등록</PrimaryButton>
          <button onClick={goPrev} style={{ width: 32, height: 32, borderRadius: 8, border: "1px solid " + t.border, background: t.card, color: t.text, cursor: "pointer", fontSize: FONT.md, flexShrink: 0 }}>‹</button>
          <button onClick={goNext} style={{ width: 32, height: 32, borderRadius: 8, border: "1px solid " + t.border, background: t.card, color: t.text, cursor: "pointer", fontSize: FONT.md, flexShrink: 0 }}>›</button>
        </div>
      </div>
      <div style={{ marginBottom: 14 }}>
        <MonthStrip year={year} month={month} setYear={setYear} setMonth={setMonth} t={t} dark={dark} />
      </div>
      <div style={{ fontSize: FONT.sm, color: t.sub, marginBottom: 12, display: isMobile ? "none" : "block" }}>촬영 카드를 클릭하면 모델별 지급 정보(주민등록번호, 공제방식, 계좌, 입금여부)를 바로 등록·수정할 수 있고, 모델 지급 관리 탭에도 동일하게 반영됩니다. 카드의 동그라미를 누르면 입금완료 상태를 바로 전환할 수 있습니다.</div>

      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginBottom: 16 }}>
        <Card title="총 섭외비용" value={fmt(monthTotalCost)} color="#B5462A" t={t} />
        <Card title="촬영 건수" value={monthProjectCount + "건"} t={t} />
        <Card title="섭외 모델 수" value={monthModelCount + "명"} t={t} />
        <Card title="순수익" value={fmt(monthProjectTotals(monthList).netProfit)} color={monthProjectTotals(monthList).netProfit < 0 ? "#ef4444" : "#10b981"} t={t} />
      </div>

      <div style={{ marginBottom: 14, position: "relative", maxWidth: 320 }}>
        <input
          value={search}
          onChange={function (e) { setSearch(e.target.value); }}
          placeholder="🔍 업체명·모델명·메모로 검색"
          style={{ width: "100%", padding: "9px 12px", borderRadius: 9, border: "1px solid " + t.border, background: t.card, color: t.text, fontSize: FONT.base, boxSizing: "border-box" }}
        />
        {search && <button onClick={function () { setSearch(""); }} style={{ position: "absolute", right: 8, top: "50%", transform: "translateY(-50%)", border: "none", background: "transparent", color: t.sub, cursor: "pointer", fontSize: 13 }}>✕</button>}
      </div>

      {q ? (
        <div style={{ background: t.card, borderRadius: 14, padding: 16 }}>
          <div style={{ fontSize: FONT.base, fontWeight: 700, color: t.text, marginBottom: 12 }}>{year}년 전체 검색 결과 · {yearMatches.length}건</div>
          {yearMatches.length === 0 && <div style={{ fontSize: FONT.sm, color: t.sub, textAlign: "center", padding: "20px 0" }}>일치하는 촬영 건이 없습니다.</div>}
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {yearMatches.map(function (p) {
              var names = (p.models || []).map(function (m) { return m.name; }).filter(Boolean).join(", ");
              var isPaid = p.depositStatus === "입금";
              return (
                <button key={p.id} onClick={function () { setSelected(p); }} style={{ textAlign: "left", position: "relative", display: "flex", alignItems: "center", gap: 12, background: isPaid ? (dark ? "#14281B" : "#F0F8F2") : t.card2, border: "1px solid " + (isPaid ? "#248A3D" : t.border), borderRadius: 9, padding: "10px 36px 10px 12px", cursor: "pointer", width: "100%", boxSizing: "border-box" }}>
                  <span style={{ fontSize: FONT.xs, fontWeight: 600, color: t.sub, flexShrink: 0, width: 74 }}>{p.date}</span>
                  <span style={{ fontSize: FONT.base, fontWeight: 700, color: t.text, flexShrink: 0 }}>{p.brand}{p.note ? " 📝" : ""}</span>
                  <span style={{ fontSize: FONT.sm, color: COLOR.primary, fontWeight: 600, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{names}</span>
                  <span style={{ fontSize: FONT.base, fontWeight: 700, color: t.text, flexShrink: 0 }}>{fmt(p.totalCost)}</span>
                  <span
                    onClick={function (ev) { ev.stopPropagation(); toggleDeposit(p); }}
                    title={isPaid ? "입금완료 (클릭 시 미입금으로 전환)" : "미입금 (클릭 시 입금완료로 전환)"}
                    style={{ position: "absolute", top: "50%", right: 10, transform: "translateY(-50%)", width: 14, height: 14, borderRadius: "50%", background: isPaid ? "#248A3D" : "transparent", border: "1.5px solid " + (isPaid ? "#248A3D" : t.sub), cursor: "pointer" }}
                  />
                </button>
              );
            })}
          </div>
        </div>
      ) : isMobile ? (
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {cells.filter(function (d) { return d !== null && (projectsByDate[year + "-" + pad2(month) + "-" + pad2(d)] || []).length; }).length === 0 && (
          <div style={{ background: t.card, borderRadius: 14, padding: "28px 16px", textAlign: "center", fontSize: FONT.sm, color: t.sub }}>이번 달 촬영이 없습니다. 위의 "+ 촬영 등록"으로 추가하세요.</div>
        )}
        {cells.map(function (d, idx) {
          if (d === null) return null;
          var dateStr = year + "-" + pad2(month) + "-" + pad2(d);
          var dayProjects = projectsByDate[dateStr] || [];
          if (!dayProjects.length) return null;
          var weekday = idx % 7;
          var isToday = dateStr === todayStr;
          return (
            <div key={idx} style={{ display: "flex", gap: 12, background: t.card, borderRadius: 20, padding: "12px 12px 12px 8px", boxShadow: isToday ? "inset 0 0 0 2px #B5462A" : (dark ? "none" : "0 1px 2px rgba(0,0,0,0.04), 0 6px 20px rgba(0,0,0,0.04)") }}>
              <div style={{ width: 44, flexShrink: 0, textAlign: "center", paddingTop: 2 }}>
                <div style={{ fontSize: 22, fontWeight: 800, lineHeight: 1.1, color: weekday === 0 ? "#D92D20" : (weekday === 6 ? "#B5462A" : t.text) }}>{d}</div>
                <div style={{ fontSize: FONT.xs, color: t.sub, fontWeight: 600 }}>{WEEKDAYS_KR[weekday]}</div>
                <button onClick={function () { setAddingDate(dateStr); }} title="촬영 등록" aria-label="이 날짜에 촬영 등록" style={{ marginTop: 8, width: 30, height: 30, minHeight: 30, borderRadius: 15, border: "none", background: t.fill, color: t.sub, fontSize: 18, fontWeight: 500, lineHeight: "30px", padding: 0, cursor: "pointer" }}>+</button>
              </div>
              <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 6 }}>
                {dayProjects.map(function (p) {
                  var names = (p.models || []).map(function (m) { return m.name; }).filter(Boolean).join(", ");
                  var isPaid = p.depositStatus === "입금";
                  return (
                    <button key={p.id} onClick={function () { setSelected(p); }} style={{ textAlign: "left", position: "relative", background: isPaid ? (dark ? "#14281B" : "#EEF7F0") : (dark ? "#3A1F17" : "#FBF0EC"), border: "none", borderRadius: 14, padding: "11px 46px 11px 13px", cursor: "pointer", width: "100%", boxSizing: "border-box" }}>
                      <span onClick={function (ev) { ev.stopPropagation(); toggleDeposit(p); }} title={isPaid ? "입금완료" : "미입금"}
                        style={{ position: "absolute", top: "50%", right: 8, transform: "translateY(-50%)", width: 28, height: 28, display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
                        <span style={{ width: 16, height: 16, borderRadius: "50%", background: isPaid ? "#248A3D" : "transparent", border: "1.5px solid " + (isPaid ? "#248A3D" : t.sub) }} />
                      </span>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                        <span style={{ fontSize: FONT.base, fontWeight: 700, color: t.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.brand}{p.note ? " 📝" : ""}</span>
                        <span style={{ fontSize: FONT.sm, fontWeight: 700, color: "#B5462A", flexShrink: 0 }}>{fmt(p.totalCost)}</span>
                      </div>
                      <div style={{ fontSize: FONT.xs, color: t.sub, marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{names}{p.time ? " · " + p.time : ""}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      ) : (
      <div style={{ background: t.card, borderRadius: 14, padding: 14, overflowX: "auto" }}>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(7,1fr)", gap: 6, minWidth: 700, width: "100%" }}>
          {WEEKDAYS_KR.map(function (w, i) {
            return <div key={w} style={{ textAlign: "center", fontSize: 15, fontWeight: 700, color: i === 0 ? "#D92D20" : (i === 6 ? "#B5462A" : t.sub), padding: "5px 0", boxSizing: "border-box" }}>{w}</div>;
          })}
          {cells.map(function (d, idx) {
            if (d === null) return <div key={idx} style={{ aspectRatio: "1.35", boxSizing: "border-box" }} />;
            var dateStr = year + "-" + pad2(month) + "-" + pad2(d);
            var dayProjects = projectsByDate[dateStr] || [];
            var isToday = dateStr === todayStr;
            var weekday = idx % 7;
            return (
              <div key={idx} style={{ aspectRatio: "1.35", boxSizing: "border-box", borderRadius: 8, border: isToday ? "2px solid #B5462A" : "1px solid " + t.border, background: t.card2, padding: "6px 6px", display: "flex", flexDirection: "column", gap: 3, overflow: "hidden" }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexShrink: 0 }}>
                  <div style={{ fontSize: 17, fontWeight: 700, color: weekday === 0 ? "#D92D20" : (weekday === 6 ? "#B5462A" : t.text) }}>{d}</div>
                  <button
                    onClick={function () { setAddingDate(dateStr); }}
                    title="촬영 등록"
                    style={{ width: 18, height: 18, borderRadius: 5, border: "1px solid " + t.border, background: "transparent", color: t.sub, cursor: "pointer", fontSize: FONT.sm, fontWeight: 700, lineHeight: "16px", padding: 0, flexShrink: 0, boxSizing: "border-box" }}
                  >+</button>
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: 3, overflowY: "auto", flex: 1, minHeight: 0 }}>
                  {dayProjects.map(function (p) {
                    var names = (p.models || []).map(function (m) { return m.name; }).filter(Boolean).join(", ");
                    var isPaid = p.depositStatus === "입금";
                    return (
                      <button key={p.id} onClick={function () { setSelected(p); }} style={{ textAlign: "left", position: "relative", background: isPaid ? (dark ? "#14281B" : "#F0F8F2") : (dark ? "#3A1F17" : "#FBEDE8"), border: "1px solid " + (isPaid ? "#248A3D" : (dark ? "#8E3520" : "#F0CFC4")), borderRadius: 6, padding: "5px 22px 5px 7px", cursor: "pointer", width: "100%", flexShrink: 0, boxSizing: "border-box" }}>
                        <span
                          onClick={function (ev) { ev.stopPropagation(); toggleDeposit(p); }}
                          title={isPaid ? "입금완료 (클릭 시 미입금으로 전환)" : "미입금 (클릭 시 입금완료로 전환)"}
                          style={{ position: "absolute", top: 5, right: 5, width: 13, height: 13, borderRadius: "50%", background: isPaid ? "#248A3D" : "transparent", border: "1.5px solid " + (isPaid ? "#248A3D" : t.sub), cursor: "pointer" }}
                        />
                        <div style={{ fontSize: FONT.sm, fontWeight: 700, color: t.text, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.brand}{p.note ? " 📝" : ""}</div>
                        <div style={{ fontSize: 10, color: t.sub, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{names}{p.time ? " · " + p.time : ""}</div>
                        <div style={{ fontSize: FONT.xs, fontWeight: 700, color: "#B5462A" }}>{fmt(p.totalCost)}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      )}
    </div>
  );
}

// ── 메인 App ─────────────────────────────────────────────────────────────
export default function ProjectApp({ currentUser, onLogout }) {
  var [allProjects, setAllProjects] = useState([]);
  var [expenses, setExpenses] = useState({});
  var [recurringExpenses, setRecurringExpenses] = useState([]);
  var [paymentInfo, setPaymentInfo] = useState({});
  var [loading, setLoading] = useState(true);
  var [saveStatus, setSaveStatus] = useState("idle");
  var [unsaved, setUnsaved] = useState(false);
  var [dark, setDark] = useState(function () {
    try { return localStorage.getItem("darkMode") === "true"; } catch (e) { return false; }
  });
  var serverBaseRef = useRef(null);
  var [loadError, setLoadError] = useState(false);
  var [tab, setTab] = useState("calendar");
  var [year, setYear] = useState(NOW_YEAR);
  var [month, setMonth] = useState(NOW_MONTH_NUM);
  var [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  var [mobileNavOpen, setMobileNavOpen] = useState(false);
  var [affiliatedModels, setAffiliatedModels] = useState({});

  useEffect(function () {
    fetchAffiliatedModels().then(function (roster) { setAffiliatedModels(roster); });
  }, []);

  useEffect(function () {
    var h = function () { setIsMobile(window.innerWidth < 768); };
    window.addEventListener("resize", h);
    return function () { window.removeEventListener("resize", h); };
  }, []);

  useEffect(function () {
    var applyLoaded = function (norm) {
      setAllProjects(norm.projects);
      setExpenses(norm.expenses);
      setPaymentInfo(norm.paymentInfo);
      setRecurringExpenses(norm.recurringExpenses);
      historyRef.current = [{ projects: norm.projects, expenses: norm.expenses, paymentInfo: norm.paymentInfo, recurringExpenses: norm.recurringExpenses }];
      historyIdx.current = 0;
    };
    var localNorm = function () {
      try { var local = localStorage.getItem(LOCAL_KEY); if (local) return normalizeLoaded(JSON.parse(local)); } catch (e) {}
      return normalizeLoaded(null);
    };
    loadProjectSheets().then(function (saved) {
      var serverNorm = normalizeLoaded(saved);
      serverBaseRef.current = serverNorm; // 서버와 맞춘 기준본
      applyLoaded(saved ? serverNorm : localNorm());
      setLoading(false);
    }).catch(function () {
      // 서버를 못 읽었을 때: 화면엔 이 기기의 마지막 사본을 보여주되, 저장 시 서버 최신본과 병합(덮어쓰기 금지)
      serverBaseRef.current = null;
      setLoadError(true);
      applyLoaded(localNorm());
      setLoading(false);
    });
  }, []);

  useEffect(function () { localStorage.setItem("darkMode", dark); }, [dark]);

  var persistLocal = function (p, e, pi, re) {
    try { localStorage.setItem(LOCAL_KEY, JSON.stringify({ projects: p, expenses: e, paymentInfo: pi, recurringExpenses: re })); } catch (err) {}
  };

  var historyRef = useRef([{ projects: [], expenses: {}, paymentInfo: {}, recurringExpenses: [] }]);
  var historyIdx = useRef(0);
  var MAX_HISTORY = 50;

  var pushH = function (p, e, pi, re) {
    var h = historyRef.current.slice(0, historyIdx.current + 1);
    h.push({ projects: p, expenses: e, paymentInfo: pi, recurringExpenses: re });
    if (h.length > MAX_HISTORY) h.shift();
    historyRef.current = h;
    historyIdx.current = h.length - 1;
  };

  var undo = useCallback(function () {
    if (historyIdx.current <= 0) return;
    historyIdx.current--;
    var snap = historyRef.current[historyIdx.current];
    setAllProjects(snap.projects); setExpenses(snap.expenses); setPaymentInfo(snap.paymentInfo); setRecurringExpenses(snap.recurringExpenses);
    persistLocal(snap.projects, snap.expenses, snap.paymentInfo, snap.recurringExpenses);
    setUnsaved(true);
  }, []);

  var redo = useCallback(function () {
    if (historyIdx.current >= historyRef.current.length - 1) return;
    historyIdx.current++;
    var snap = historyRef.current[historyIdx.current];
    setAllProjects(snap.projects); setExpenses(snap.expenses); setPaymentInfo(snap.paymentInfo); setRecurringExpenses(snap.recurringExpenses);
    persistLocal(snap.projects, snap.expenses, snap.paymentInfo, snap.recurringExpenses);
    setUnsaved(true);
  }, []);

  var addProject = useCallback(async function (project) {
    await syncLinkedModelsToSettlement(project, null);
    setAllProjects(function (prev) {
      var next = prev.concat([project]);
      persistLocal(next, expenses, paymentInfo, recurringExpenses); pushH(next, expenses, paymentInfo, recurringExpenses); setUnsaved(true); return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses, paymentInfo, recurringExpenses]);

  var updateProject = useCallback(async function (project) {
    var prevProject = allProjects.find(function (p) { return p.id === project.id; }) || null;
    await syncLinkedModelsToSettlement(project, prevProject);
    setAllProjects(function (prev) {
      var next = prev.map(function (p) { return p.id === project.id ? project : p; });
      persistLocal(next, expenses, paymentInfo, recurringExpenses); pushH(next, expenses, paymentInfo, recurringExpenses); setUnsaved(true); return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses, paymentInfo, recurringExpenses, allProjects]);

  var removeProject = useCallback(async function (id) {
    var target = allProjects.find(function (p) { return p.id === id; });
    if (target) await syncLinkedModelsToSettlement(target, target, true);
    // 삭제된 촬영건의 지급정보(주민번호·계좌·지급여부)도 함께 정리 (남겨두면 쓰레기 데이터가 쌓임)
    var cleanedPI = {};
    Object.keys(paymentInfo).forEach(function (k) { if (k.indexOf(id + "_") !== 0) cleanedPI[k] = paymentInfo[k]; });
    setPaymentInfo(cleanedPI);
    setAllProjects(function (prev) {
      var next = prev.filter(function (p) { return p.id !== id; });
      persistLocal(next, expenses, cleanedPI, recurringExpenses); pushH(next, expenses, cleanedPI, recurringExpenses); setUnsaved(true); return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses, paymentInfo, recurringExpenses, allProjects]);

  // 점검 결과로 새로 연결된 entryId를 촬영건 모델 행에 기록
  var assignLinkIds = useCallback(function (list) {
    setAllProjects(function (prev) {
      var next = prev.map(function (p) {
        var mine = list.filter(function (a) { return a.projectId === p.id; });
        if (!mine.length) return p;
        return Object.assign({}, p, { models: (p.models || []).map(function (m) {
          var a = mine.find(function (x) { return x.rowId === m.id; });
          return a ? Object.assign({}, m, { linkedEntryId: a.entryId }) : m;
        }) });
      });
      persistLocal(next, expenses, paymentInfo, recurringExpenses); pushH(next, expenses, paymentInfo, recurringExpenses); setUnsaved(true); return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenses, paymentInfo, recurringExpenses]);

  var changeExpenses = useCallback(function (mKey, list) {
    setExpenses(function (prev) {
      var next = Object.assign({}, prev, { [mKey]: list });
      persistLocal(allProjects, next, paymentInfo, recurringExpenses); pushH(allProjects, next, paymentInfo, recurringExpenses); setUnsaved(true); return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allProjects, paymentInfo, recurringExpenses]);

  var changeRecurringExpenses = useCallback(function (list) {
    setRecurringExpenses(function () {
      persistLocal(allProjects, expenses, paymentInfo, list); pushH(allProjects, expenses, paymentInfo, list); setUnsaved(true); return list;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allProjects, expenses, paymentInfo]);

  var changePaymentInfo = useCallback(function (pid, key, value) {
    setPaymentInfo(function (prev) {
      var current = Object.assign({ regNo: "", taxType: "3.3%", bank: "", account: "", paid: false }, prev[pid]);
      current[key] = value;
      var next = Object.assign({}, prev, { [pid]: current });
      persistLocal(allProjects, expenses, next, recurringExpenses); pushH(allProjects, expenses, next, recurringExpenses); setUnsaved(true); return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allProjects, expenses, recurringExpenses]);

  var handleSave = useCallback(async function () {
    setSaveStatus("saving");
    var local = { projects: allProjects, expenses: expenses, paymentInfo: paymentInfo, recurringExpenses: recurringExpenses };
    var latest;
    try { latest = await loadProjectSheets(); }
    catch (e) { setSaveStatus("error"); setTimeout(function () { setSaveStatus("idle"); }, 2500); return; }
    // 다른 PC/탭에서 바뀐 내용을 지우지 않도록 서버 최신본과 항목 단위로 병합 후 저장
    var merged = mergeProjectState(serverBaseRef.current, local, normalizeLoaded(latest));
    var ok = await saveProjectSheets(merged);
    setSaveStatus(ok ? "saved" : "error");
    if (ok) {
      serverBaseRef.current = merged;
      setLoadError(false);
      setUnsaved(false);
      if (!sameJ(merged, local)) {
        setAllProjects(merged.projects); setExpenses(merged.expenses);
        setPaymentInfo(merged.paymentInfo); setRecurringExpenses(merged.recurringExpenses);
        persistLocal(merged.projects, merged.expenses, merged.paymentInfo, merged.recurringExpenses);
      }
    }
    setTimeout(function () { setSaveStatus("idle"); }, 2500);
  }, [allProjects, expenses, paymentInfo, recurringExpenses]);

  // 자동 저장: 변경 후 2초간 추가 입력이 없으면 저장.
  // (정산관리 연동은 등록·수정·삭제 즉시 반영되는데 촬영 내역은 '저장'을 눌러야만 저장되어,
  //  저장을 안 누르고 나가면 두 시스템이 서로 어긋나던 문제 해결)
  var handleSaveRef = useRef(handleSave);
  useEffect(function () { handleSaveRef.current = handleSave; }, [handleSave]);
  var unsavedRef = useRef(unsaved);
  useEffect(function () { unsavedRef.current = unsaved; }, [unsaved]);
  useEffect(function () {
    if (!unsaved) return;
    var id = setTimeout(function () { handleSaveRef.current(); }, 2000);
    return function () { clearTimeout(id); };
  }, [unsaved, allProjects, expenses, paymentInfo, recurringExpenses]);
  useEffect(function () {
    var onBeforeUnload = function (e) { if (unsavedRef.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", onBeforeUnload);
    return function () {
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (unsavedRef.current) handleSaveRef.current(); // 정산관리 화면으로 전환 시 미저장분 즉시 저장
    };
  }, []);

  var canUndo = historyIdx.current > 0;
  var canRedo = historyIdx.current < historyRef.current.length - 1;

  if (loading) return <Loading dark={dark} />;

  var navItems = [["calendar", "촬영 캘린더", "📅"], ["projects", "월별 촬영 정산내역", "🎬"], ["dashboard", "실적 대시보드", "📈"], ["expenses", "운영비용", "🧾"], ["payments", "모델 지급 관리", "💸"]];

  var NavContent = (
    <div style={{ padding: 8 }}>
      {navItems.map(function (item) {
        return <NavItem key={item[0]} active={tab === item[0]} icon={item[2]} label={item[1]} dark={dark} onClick={function () { setTab(item[0]); setMobileNavOpen(false); }} />;
      })}
    </div>
  );

  return (
    <AppShell dark={dark} isMobile={isMobile} nav={NavContent}
      mobileNavOpen={mobileNavOpen} setMobileNavOpen={setMobileNavOpen}
      title="촬영 프로젝트 관리 시스템" shortTitle="촬영관리" subtitle="MoMo Agency · 촬영 정산 · 회사 손익 관리"
      switchHref="#settlement" switchLabel="모델 정산관리 →" switchShort="정산 →"
      undo={undo} redo={redo} canUndo={canUndo} canRedo={canRedo}
      onSave={handleSave} saveStatus={saveStatus} unsaved={unsaved}
      onToggleDark={function () { setDark(function (v) { return !v; }); }}
      currentUser={currentUser} onLogout={onLogout}
      loadError={loadError ? "서버 데이터를 불러오지 못해 이 기기에 저장된 사본을 표시 중입니다. 새로고침(F5) 후 작업해주세요. (저장 시 서버 내용은 지워지지 않고 병합됩니다)" : null}
      tabs={navItems} tab={tab} setTab={setTab}>
      {tab === "dashboard" && <DashboardTab year={year} setYear={setYear} allProjects={allProjects} expenses={expenses} recurringExpenses={recurringExpenses} dark={dark} />}
      {tab === "projects" && <ProjectsTab year={year} month={month} setYear={setYear} setMonth={setMonth} allProjects={allProjects} expenses={expenses} recurringExpenses={recurringExpenses} affiliatedModels={affiliatedModels} paymentInfo={paymentInfo} onChangeInfo={changePaymentInfo} onAdd={addProject} onUpdate={updateProject} onRemove={removeProject} onLinkIds={assignLinkIds} dark={dark} />}
      {tab === "calendar" && <CalendarTab year={year} month={month} setYear={setYear} setMonth={setMonth} allProjects={allProjects} paymentInfo={paymentInfo} onChangeInfo={changePaymentInfo} affiliatedModels={affiliatedModels} onUpdateProject={updateProject} onAddProject={addProject} onRemoveProject={removeProject} dark={dark} />}
      {tab === "expenses" && <ExpensesTab year={year} month={month} setYear={setYear} setMonth={setMonth} expenses={expenses} recurringExpenses={recurringExpenses} allProjects={allProjects} onChange={changeExpenses} onChangeRecurring={changeRecurringExpenses} dark={dark} />}
      {tab === "payments" && <PaymentsTab year={year} month={month} setYear={setYear} setMonth={setMonth} allProjects={allProjects} paymentInfo={paymentInfo} onChangeInfo={changePaymentInfo} dark={dark} />}
    </AppShell>
  );
}
