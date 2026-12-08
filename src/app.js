// ============================================================================
// SQL Query Visualizer — Main Application Controller
// ============================================================================

import { DATASETS, QUERY_PRESETS, cloneDataset } from "./datasets.js";
import { executeAndTraceSQL } from "./queryEngine.js";
import { rewriteFirstJoinType } from "./sqlParser.js";
import { renderDataTable, renderStepToCanvas } from "./visualizer.js";

// ---- DOM References ----
const datasetSelect = document.getElementById("dataset-select");
const resetDataBtn = document.getElementById("reset-data-btn");
const themeToggleBtn = document.getElementById("theme-toggle-btn");

const presetSelect = document.getElementById("preset-select");
const presetDescEl = document.getElementById("preset-description");
const sqlInput = document.getElementById("sql-input");
const runQueryBtn = document.getElementById("run-query-btn");
const activeClauseIndicator = document.getElementById("active-clause-indicator");
const joinQuickBar = document.getElementById("join-quick-bar");
const sqlErrorBanner = document.getElementById("sql-error-banner");

const schemaTabsEl = document.getElementById("schema-tabs");
const columnIndexListEl = document.getElementById("column-index-list");
const sampleRowsCaption = document.getElementById("sample-rows-caption");
const schemaTablePreview = document.getElementById("schema-table-preview");
const addRowForm = document.getElementById("add-row-form");

const planSavingsBadge = document.getElementById("plan-savings-badge");
const costBarActual = document.getElementById("cost-bar-actual");
const costValActual = document.getElementById("cost-val-actual");
const costBarBaseline = document.getElementById("cost-bar-baseline");
const costValBaseline = document.getElementById("cost-val-baseline");
const planOpsList = document.getElementById("plan-ops-list");

const pipelineRail = document.getElementById("pipeline-rail");
const stepFirstBtn = document.getElementById("step-first-btn");
const stepPrevBtn = document.getElementById("step-prev-btn");
const playPauseBtn = document.getElementById("play-pause-btn");
const stepNextBtn = document.getElementById("step-next-btn");
const stepLastBtn = document.getElementById("step-last-btn");
const stepScrubber = document.getElementById("step-scrubber");
const stepCounter = document.getElementById("step-counter");
const modeMicroBtn = document.getElementById("mode-micro-btn");
const modeStageBtn = document.getElementById("mode-stage-btn");
const speedSelect = document.getElementById("speed-select");

const narrativeTitle = document.getElementById("narrative-title");
const narrativeDetail = document.getElementById("narrative-detail");
const metricReads = document.getElementById("metric-reads");
const metricHops = document.getElementById("metric-hops");
const metricChecks = document.getElementById("metric-checks");

const visualCanvas = document.getElementById("visual-canvas");
const workingTableLabel = document.getElementById("working-table-label");
const workingTableTag = document.getElementById("working-table-tag");
const workingRowCount = document.getElementById("working-row-count");
const copyCsvBtn = document.getElementById("copy-csv-btn");
const workingTableContainer = document.getElementById("working-table-container");

// ---- Application State ----
let currentDatasetId = "ecommerce";
let activeDataset = cloneDataset(currentDatasetId);
let activeIndexes = new Set();
let selectedSchemaTable = "customers";

let currentTrace = null;
let currentStepIndex = 0;
let stepGranularity = "micro"; // "micro" | "stage"
let isPlaying = false;
let playTimerId = null;
let activeLayoutRedraw = null;

// ---- Theme Setup ----
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem("sql-viz-theme", theme);
  themeToggleBtn.setAttribute("aria-pressed", String(theme === "dark"));
}

(function initTheme() {
  const saved = localStorage.getItem("sql-viz-theme");
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  applyTheme(saved || (prefersDark ? "dark" : "light"));
})();

themeToggleBtn.addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  applyTheme(cur === "dark" ? "light" : "dark");
});

// ---- Dataset & Index Initialization ----
function loadDataset(datasetId) {
  currentDatasetId = datasetId;
  activeDataset = cloneDataset(datasetId);
  activeIndexes = new Set(
    activeDataset.defaultIndexes.map((idx) => `${idx.table}.${idx.column}`)
  );
  const tableNames = Object.keys(activeDataset.tables);
  if (!tableNames.includes(selectedSchemaTable)) {
    selectedSchemaTable = tableNames[0];
  }
  datasetSelect.value = datasetId;
  renderSchemaPanel();
}

function populateSelectors() {
  datasetSelect.innerHTML = "";
  for (const ds of Object.values(DATASETS)) {
    const opt = document.createElement("option");
    opt.value = ds.id;
    opt.textContent = ds.name;
    datasetSelect.appendChild(opt);
  }

  presetSelect.innerHTML = "";
  for (const preset of QUERY_PRESETS) {
    const opt = document.createElement("option");
    opt.value = preset.id;
    opt.textContent = preset.label;
    presetSelect.appendChild(opt);
  }
}

// ---- Schema & Live B+Tree Index Toggles Rendering ----
function renderSchemaPanel() {
  schemaTabsEl.innerHTML = "";
  const tables = Object.values(activeDataset.tables);

  for (const tbl of tables) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.role = "tab";
    const isSel = tbl.name === selectedSchemaTable;
    btn.className = `schema-tab${isSel ? " is-active" : ""}`;
    btn.setAttribute("aria-selected", String(isSel));
    btn.textContent = `${tbl.name} (${tbl.rows.length})`;
    btn.addEventListener("click", () => {
      selectedSchemaTable = tbl.name;
      renderSchemaPanel();
    });
    schemaTabsEl.appendChild(btn);
  }

  const currentTable = activeDataset.tables[selectedSchemaTable] || tables[0];
  if (!currentTable) return;

  // Column list with live index toggle buttons
  columnIndexListEl.innerHTML = "";
  for (const col of currentTable.columns) {
    const row = document.createElement("div");
    row.className = "col-index-row";

    const meta = document.createElement("div");
    meta.className = "col-meta";

    const nameSpan = document.createElement("span");
    nameSpan.className = "col-name";
    nameSpan.textContent = col.name;
    meta.appendChild(nameSpan);

    const typeBadge = document.createElement("span");
    typeBadge.className = "col-type-badge";
    typeBadge.textContent = col.type;
    meta.appendChild(typeBadge);

    if (col.pk) {
      const pkBadge = document.createElement("span");
      pkBadge.className = "col-type-badge is-pk";
      pkBadge.textContent = "PK";
      meta.appendChild(pkBadge);
    }
    if (col.fk) {
      const fkBadge = document.createElement("span");
      fkBadge.className = "col-type-badge is-fk";
      fkBadge.textContent = `FK -> ${col.fk}`;
      meta.appendChild(fkBadge);
    }

    const idxKey = `${currentTable.name}.${col.name}`;
    const isIndexed = activeIndexes.has(idxKey);
    const defaultEntry = activeDataset.defaultIndexes.find(
      (d) => d.table === currentTable.name && d.column === col.name
    );
    const isLockedPk = Boolean(defaultEntry?.locked);

    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.id = `idx-toggle-${currentTable.name}-${col.name}`;
    toggleBtn.className = `idx-toggle-btn${isIndexed ? " is-indexed" : ""}`;
    toggleBtn.disabled = isLockedPk;
    toggleBtn.textContent = isLockedPk
      ? "PK B-Tree"
      : isIndexed
      ? "Indexed (Drop)"
      : "+ Add Index";
    toggleBtn.title = isLockedPk
      ? "Primary key is always indexed"
      : isIndexed
      ? `Drop idx_${currentTable.name}_${col.name} and compare query cost`
      : `Create B+Tree idx_${currentTable.name}_${col.name}`;

    if (!isLockedPk) {
      toggleBtn.addEventListener("click", () => {
        if (activeIndexes.has(idxKey)) {
          activeIndexes.delete(idxKey);
        } else {
          activeIndexes.add(idxKey);
        }
        renderSchemaPanel();
        runQuery({ preserveStageIfPossible: true });
      });
    }

    row.append(meta, toggleBtn);
    columnIndexListEl.appendChild(row);
  }

  // Sample rows table preview
  sampleRowsCaption.textContent = `${currentTable.name} (${currentTable.rows.length} rows)`;
  schemaTablePreview.innerHTML = "";
  schemaTablePreview.appendChild(
    renderDataTable(
      currentTable.columns.map((c) => c.name),
      currentTable.rows
    )
  );

  // Dynamic "+ Row" form
  addRowForm.innerHTML = "";
  for (const col of currentTable.columns) {
    const input = document.createElement("input");
    input.type = "text";
    input.name = col.name;
    input.className = "add-row-input";
    input.placeholder = col.pk
      ? `${col.name} (auto)`
      : col.fk
      ? `${col.name} or NULL`
      : col.name;
    input.setAttribute("aria-label", `New ${currentTable.name} ${col.name}`);
    addRowForm.appendChild(input);
  }
  const addBtn = document.createElement("button");
  addBtn.type = "submit";
  addBtn.className = "btn";
  addBtn.textContent = "+ Row";
  addRowForm.appendChild(addBtn);
}

addRowForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const currentTable = activeDataset.tables[selectedSchemaTable];
  if (!currentTable) return;

  const formData = new FormData(addRowForm);
  const newRow = {};

  for (const col of currentTable.columns) {
    const raw = String(formData.get(col.name) ?? "").trim();
    if (col.pk && raw === "") {
      const maxId = currentTable.rows.reduce(
        (m, r) => Math.max(m, Number(r[col.name]) || 0),
        0
      );
      newRow[col.name] = maxId + 1;
      continue;
    }
    if (raw === "" || raw.toUpperCase() === "NULL") {
      newRow[col.name] = null;
      continue;
    }
    if (col.type === "INT" || col.type === "FLOAT") {
      const parsed = Number(raw);
      newRow[col.name] = Number.isNaN(parsed) ? null : parsed;
    } else {
      newRow[col.name] = raw;
    }
  }

  currentTable.rows.push(newRow);
  renderSchemaPanel();
  runQuery({ preserveStageIfPossible: false });
});

// ---- Execution Plan Panel Rendering ----
function renderPlanPanel(plan) {
  const actual = plan.actualCost.totalOps;
  const baseline = Math.max(plan.noIndexBaselineCost.totalOps, actual, 1);

  costValActual.textContent = `${actual} ops`;
  costValBaseline.textContent = `${plan.noIndexBaselineCost.totalOps} ops`;
  costBarActual.style.width = `${Math.max(8, Math.round((actual / baseline) * 100))}%`;
  costBarBaseline.style.width = `${Math.max(
    8,
    Math.round((plan.noIndexBaselineCost.totalOps / baseline) * 100)
  )}%`;

  if (plan.savingsPct > 0) {
    planSavingsBadge.className = "savings-badge";
    planSavingsBadge.textContent = `-${plan.savingsPct}% via B-Tree`;
  } else {
    planSavingsBadge.className = "savings-badge is-neutral";
    planSavingsBadge.textContent =
      plan.usedIndexes.length > 0 ? "Indexed" : "Full Table Scan";
  }

  planOpsList.innerHTML = "";
  for (const op of plan.operations) {
    const li = document.createElement("li");
    li.className = "plan-op-item";

    const top = document.createElement("div");
    top.className = "plan-op-top";

    const typeSpan = document.createElement("span");
    typeSpan.className = "plan-op-type";
    typeSpan.textContent = op.type;

    const badgeSpan = document.createElement("span");
    badgeSpan.className = "plan-op-badge";
    badgeSpan.textContent = op.badge;

    top.append(typeSpan, badgeSpan);

    const target = document.createElement("div");
    target.className = "plan-op-target";
    target.textContent = op.target;

    const detail = document.createElement("div");
    detail.className = "plan-op-detail";
    detail.textContent = op.detail;

    li.append(top, target, detail);
    planOpsList.appendChild(li);
  }
}

// ---- JOIN Quick Bar Sync ----
function updateJoinQuickBar(ast) {
  if (!ast || ast.joins.length === 0) {
    joinQuickBar.hidden = true;
    return;
  }
  joinQuickBar.hidden = false;
  const firstJoinType = ast.joins[0].type; // "INNER" | "LEFT" | "RIGHT" | "FULL" | "CROSS"
  const mapping = {
    INNER: "INNER JOIN",
    LEFT: "LEFT JOIN",
    RIGHT: "RIGHT JOIN",
    FULL: "FULL OUTER JOIN",
  };
  const activeKw = mapping[firstJoinType] || "";

  joinQuickBar.querySelectorAll(".pill-btn[data-join-kw]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.joinKw === activeKw);
  });
}

joinQuickBar.querySelectorAll(".pill-btn[data-join-kw]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const kw = btn.dataset.joinKw;
    sqlInput.value = rewriteFirstJoinType(sqlInput.value, kw);
    runQuery({ jumpToStage: "JOIN" });
  });
});

// ---- Pipeline Stage Rail & Active Step Rendering ----
function renderPipelineRail(trace, activeStep) {
  pipelineRail.innerHTML = "";
  const activeStageIdx = trace.stages.findIndex(
    (s) => s.key === activeStep.stage
  );

  trace.stages.forEach((stage, idx) => {
    if (idx > 0) {
      const arrow = document.createElement("span");
      arrow.className = "stage-arrow";
      arrow.setAttribute("aria-hidden", "true");
      arrow.textContent = "→";
      pipelineRail.appendChild(arrow);
    }

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "stage-pill";
    if (idx < activeStageIdx) btn.classList.add("is-done");
    if (idx === activeStageIdx) btn.classList.add("is-current");
    btn.textContent = stage.label;
    btn.title = `Jump to ${stage.label} stage`;

    btn.addEventListener("click", () => {
      pausePlayback();
      // In micro mode jump to first step of stage; in stage mode jump to stage summary
      const targetIdx =
        stepGranularity === "stage"
          ? trace.steps.findIndex(
              (s) => s.stage === stage.key && s.isStageSummary
            )
          : trace.steps.findIndex((s) => s.stage === stage.key);
      if (targetIdx !== -1) {
        goToStep(targetIdx);
      }
    });

    pipelineRail.appendChild(btn);
  });
}

function updateActiveClauseBanner(sqlText, ast, step) {
  const range = ast.clauseRanges[step.clauseKey];
  if (!range) {
    activeClauseIndicator.textContent = `Stage: ${step.stage}`;
    return;
  }
  const snippet = sqlText
    .slice(range.start, range.end)
    .replace(/\s+/g, " ")
    .trim();
  activeClauseIndicator.textContent = `Executing: ${snippet}`;
}

function goToStep(stepIdx) {
  if (!currentTrace || currentTrace.steps.length === 0) return;
  const total = currentTrace.steps.length;
  currentStepIndex = Math.max(0, Math.min(total - 1, stepIdx));

  const step = currentTrace.steps[currentStepIndex];

  // Update scrubber & transport button states
  stepScrubber.max = String(total - 1);
  stepScrubber.value = String(currentStepIndex);
  stepCounter.textContent = `Step ${currentStepIndex + 1} / ${total}`;

  stepFirstBtn.disabled = currentStepIndex === 0;
  stepPrevBtn.disabled = currentStepIndex === 0;
  stepNextBtn.disabled = currentStepIndex === total - 1;
  stepLastBtn.disabled = currentStepIndex === total - 1;

  // Update pipeline rail & active SQL clause snippet
  renderPipelineRail(currentTrace, step);
  updateActiveClauseBanner(sqlInput.value, currentTrace.ast, step);

  // Update narrative & metrics
  narrativeTitle.textContent = step.title;
  narrativeDetail.textContent = step.detail;
  metricReads.textContent = String(step.metricsSoFar.rowReads);
  metricHops.textContent = String(step.metricsSoFar.indexHops);
  metricChecks.textContent = String(step.metricsSoFar.comparisons);

  // Render primary visual canvas
  activeLayoutRedraw = renderStepToCanvas(visualCanvas, step);

  // Render working / final table
  const isFinalStep = currentStepIndex === total - 1;
  workingTableLabel.textContent = isFinalStep
    ? "Query Result Set"
    : `Intermediate Relation (${step.stage})`;
  workingTableTag.textContent = isFinalStep ? "Final Output" : "In Pipeline";
  workingTableTag.className = `status-tag ${
    isFinalStep ? "is-final" : "is-intermediate"
  }`;
  workingRowCount.textContent = `${step.workingTable.rows.length} row${
    step.workingTable.rows.length === 1 ? "" : "s"
  }`;

  workingTableContainer.innerHTML = "";
  workingTableContainer.appendChild(
    renderDataTable(step.workingTable.columns, step.workingTable.rows, {
      rowClassFn: (row) => (row.status ? `row-status-${row.status}` : ""),
    })
  );
}

// ---- Step Navigation (Micro-Step vs Stage Granularity) ----
function getNextStepIndex(direction) {
  if (!currentTrace) return 0;
  const steps = currentTrace.steps;
  if (stepGranularity === "micro") {
    return Math.max(0, Math.min(steps.length - 1, currentStepIndex + direction));
  }

  // Stage granularity: move between steps where `isStageSummary === true`
  const summaryIndices = steps
    .map((s, idx) => (s.isStageSummary ? idx : -1))
    .filter((idx) => idx !== -1);

  if (direction > 0) {
    const next = summaryIndices.find((idx) => idx > currentStepIndex);
    return next !== undefined ? next : steps.length - 1;
  } else {
    for (let i = summaryIndices.length - 1; i >= 0; i--) {
      if (summaryIndices[i] < currentStepIndex) return summaryIndices[i];
    }
    return 0;
  }
}

function pausePlayback() {
  isPlaying = false;
  if (playTimerId) {
    clearInterval(playTimerId);
    playTimerId = null;
  }
  playPauseBtn.textContent = "Play";
}

function startPlayback() {
  if (!currentTrace) return;
  if (currentStepIndex >= currentTrace.steps.length - 1) {
    goToStep(0);
  }
  isPlaying = true;
  playPauseBtn.textContent = "Pause";

  const intervalMs = Number(speedSelect.value) || 950;
  if (playTimerId) clearInterval(playTimerId);

  playTimerId = setInterval(() => {
    if (!currentTrace || currentStepIndex >= currentTrace.steps.length - 1) {
      pausePlayback();
      return;
    }
    const nextIdx = getNextStepIndex(1);
    goToStep(nextIdx);
    if (nextIdx >= currentTrace.steps.length - 1) {
      pausePlayback();
    }
  }, intervalMs);
}

playPauseBtn.addEventListener("click", () => {
  if (isPlaying) pausePlayback();
  else startPlayback();
});

stepFirstBtn.addEventListener("click", () => {
  pausePlayback();
  goToStep(0);
});

stepPrevBtn.addEventListener("click", () => {
  pausePlayback();
  goToStep(getNextStepIndex(-1));
});

stepNextBtn.addEventListener("click", () => {
  pausePlayback();
  goToStep(getNextStepIndex(1));
});

stepLastBtn.addEventListener("click", () => {
  pausePlayback();
  if (currentTrace) goToStep(currentTrace.steps.length - 1);
});

stepScrubber.addEventListener("input", () => {
  pausePlayback();
  goToStep(Number(stepScrubber.value));
});

speedSelect.addEventListener("change", () => {
  if (isPlaying) startPlayback();
});

modeMicroBtn.addEventListener("click", () => {
  stepGranularity = "micro";
  modeMicroBtn.classList.add("is-active");
  modeStageBtn.classList.remove("is-active");
});

modeStageBtn.addEventListener("click", () => {
  stepGranularity = "stage";
  modeStageBtn.classList.add("is-active");
  modeMicroBtn.classList.remove("is-active");
  if (currentTrace && !currentTrace.steps[currentStepIndex]?.isStageSummary) {
    goToStep(getNextStepIndex(1));
  }
});

// ---- Query Execution ----
function runQuery(options = {}) {
  const { preserveStageIfPossible = false, jumpToStage = null } = options;
  pausePlayback();

  const previousStage =
    preserveStageIfPossible && currentTrace
      ? currentTrace.steps[currentStepIndex]?.stage
      : null;

  try {
    const trace = executeAndTraceSQL(
      sqlInput.value,
      activeDataset,
      Array.from(activeIndexes)
    );
    sqlErrorBanner.hidden = true;
    currentTrace = trace;

    renderPlanPanel(trace.plan);
    updateJoinQuickBar(trace.ast);

    let initialStep = 0;
    const targetStage = jumpToStage || previousStage;
    if (targetStage) {
      const found = trace.steps.findIndex((s) => s.stage === targetStage);
      if (found !== -1) initialStep = found;
    } else if (stepGranularity === "stage") {
      const firstSummary = trace.steps.findIndex((s) => s.isStageSummary);
      if (firstSummary !== -1) initialStep = firstSummary;
    }

    goToStep(initialStep);
  } catch (err) {
    sqlErrorBanner.hidden = false;
    sqlErrorBanner.textContent = err.message || "Invalid SQL query.";
  }
}

runQueryBtn.addEventListener("click", () => runQuery());

sqlInput.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    runQuery();
  }
});

// ---- Preset & Dataset Events ----
function applyPreset(presetId) {
  const preset =
    QUERY_PRESETS.find((p) => p.id === presetId) || QUERY_PRESETS[0];
  presetSelect.value = preset.id;
  presetDescEl.textContent = preset.description;

  if (preset.dataset !== currentDatasetId) {
    loadDataset(preset.dataset);
  }

  sqlInput.value = preset.sql;
  runQuery();
}

presetSelect.addEventListener("change", () => {
  applyPreset(presetSelect.value);
});

datasetSelect.addEventListener("change", () => {
  const targetDs = datasetSelect.value;
  loadDataset(targetDs);
  const matchingPreset = QUERY_PRESETS.find((p) => p.dataset === targetDs);
  if (matchingPreset) {
    applyPreset(matchingPreset.id);
  } else {
    const firstTable = Object.keys(activeDataset.tables)[0];
    sqlInput.value = `SELECT *\nFROM ${firstTable}`;
    runQuery();
  }
});

resetDataBtn.addEventListener("click", () => {
  loadDataset(currentDatasetId);
  runQuery({ preserveStageIfPossible: true });
});

// ---- Copy CSV Button ----
copyCsvBtn.addEventListener("click", async () => {
  if (!currentTrace) return;
  const tbl = currentTrace.steps[currentStepIndex]?.workingTable;
  if (!tbl) return;

  const escapeCsv = (val) => {
    if (val === null || val === undefined) return "NULL";
    const s = String(val);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const lines = [
    tbl.columns.map(escapeCsv).join(","),
    ...tbl.rows.map((r) =>
      tbl.columns.map((c) => escapeCsv(r.cells[c])).join(",")
    ),
  ];

  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    const prev = copyCsvBtn.textContent;
    copyCsvBtn.textContent = "Copied!";
    setTimeout(() => {
      copyCsvBtn.textContent = prev;
    }, 1500);
  } catch {
    copyCsvBtn.textContent = "Copy failed";
  }
});

// ---- Global Keyboard Shortcuts & SVG Wire Redraw ----
document.addEventListener("keydown", (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;

  if (e.code === "Space") {
    e.preventDefault();
    if (isPlaying) pausePlayback();
    else startPlayback();
  } else if (e.key === "ArrowRight") {
    e.preventDefault();
    pausePlayback();
    goToStep(getNextStepIndex(1));
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    pausePlayback();
    goToStep(getNextStepIndex(-1));
  }
});

window.addEventListener("resize", () => {
  if (activeLayoutRedraw) {
    requestAnimationFrame(() => activeLayoutRedraw());
  }
});

// ---- Boot ----
populateSelectors();
loadDataset("ecommerce");
applyPreset(QUERY_PRESETS[0].id);
