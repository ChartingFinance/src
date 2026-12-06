/**
 * finplan-app.js
 *
 * Main orchestrator for the single-page app (index.html):
 *   - Initializes global settings, tax tables, and reactive state stores
 *   - Loads and saves scenarios (and shared URL plans) via localStorage
 *   - Runs the monthly portfolio simulation (chronometer) on every change
 *   - Wires the timeline, sidebar, modals, projection charts, Monte Carlo /
 *     Guardrails simulations, Test Bench, spreadsheet, reports, and visualizer
 */

// ── Chart.js ────────────────────────────────────────────────
import { Chart } from 'chart.js';

// Share-link encoding/decoding (also used by <share-modal> and the MCP server).
import { sharePayloadParamFrom, decodeSharePayload } from './share-link.js';
import { readSharedPlan, applySharedSettings } from './shared-plan.js';
// Scenario persistence and temporary in-memory viewing of unsaved shared plans.
import {
    saveScenario,
    saveScenarioPreview,
    addScenario,
    restoreScenarioSettings,
    stampScenarioSettings,
    openUnsaved,
    closeUnsaved,
    unsavedPlan,
    scenarioIsNewer,
} from './scenario-store.js';
import { NEWER_PLAN_FORMAT_REASON } from './plan-ids.js';

// ── Core types ──────────────────────────────────────────────
import { Metric, MetricLabel, MACRO_METRICS } from './metric.js';
import { DateInt, MONTH_NAMES } from './utils/date-int.js';

// ── Simulation ──────────────────────────────────────────────
import { InstrumentType } from './instruments/instrument.js';
import { chronometer_run } from './chronometer.js';
import { Portfolio } from './portfolio.js';

// ── Data loading ────────────────────────────────────────────
import { membrane_rawDataToModelAssets } from './membrane.js';
import { preparePlan, pruneDanglingRules } from './plan-ids.js';
import { quickStartAssets, quickStartLifeEvents, quickStartProfiles, buildQuickStart } from './quick-start.js';
import { ModelLifeEvent, LifeEvent, LifeEventType } from './life-event.js';

// ── Charting ────────────────────────────────────────────────
import './charting.js';
import {
    ProjectionView, DollarMode, MORE_PROJECTION_METRICS,
    buildProjectionData, buildProjectionChartConfig, buildProjectionMarkers,
} from './projections-view.js';

import { AssetGroup, GROUP_ORDER_ACCUMULATE, GROUP_ORDER_RETIRE } from './asset-groups.js';
import { buildPipelines } from './flow-pipelines.js';
import './components/flows-view.js';
// sankey-diagram is deliberately not imported: the Sankey view toggle is
// disabled in index.html (its <sankey-diagram> tag stays an inert custom
// element). Re-add the import when the feature ships.

// ── Simulations ─────────────────────────────────────────────
// monte-carlo.js and guardrails.js are code-split and dynamically imported on
// first run (see doMonteCarlo / doGuardrails below) so their worker and
// Chart.js code stays out of the initial bundle.

// ── Lit components ──────────────────────────────────────────
import './components/asset-list.js';
import './components/asset-card.js';
import './components/asset-form-modal.js';
import './components/asset-view-modal.js';
import './components/transfer-modal.js';
import './components/funding-modal.js';
import './components/one-time-modal.js';
import './components/event-form-modal.js';
import './components/finplan-timeline.js';
import './components/month-details.js';
import './components/outcome-strip.js';
import './components/test-bench.js';
import './components/spreadsheet-view.js';
import './components/report-view.js';
import './components/credit-memo-view.js';
import './components/share-modal.js';
import './components/issues-modal.js';
import './components/plan-issues-panel.js';

// ── AI Summary generators ──────────────────────────────────
// generators/finplan-ai.js is code-split: imported on the first AI-FAB click,
// the only place it is reachable from.

// ── Store ───────────────────────────────────────────────────
import { solvedAssets } from './spending-solver.js';
import { store } from './finplan-store.js';
import { AppState } from './app-state.js';


// ── Globals ─────────────────────────────────────────────────
import {
    setActiveTaxTable,
    global_initialize,
    global_inflationRate,
    global_filingAs,
    global_user_startAge,
    global_user_retirementAge,
    global_user_finishAge,
    global_backtestYear,
    global_multBy100,
    global_divBy100,
    global_setInflationRate,
    global_getInflationRate,
    global_setFilingAs,
    global_getFilingAs,
    global_setUserStartAge,
    global_getUserStartAge,
    global_setUserRetirementAge,
    global_getUserRetirementAge,
    global_setUserFinishAge,
    global_getUserFinishAge,
    global_getRetirementDateInt,
    global_setBacktestYear,
    global_getBacktestYear,
    global_guardrail_withdrawalRate,
    global_guardrail_preservation,
    global_guardrail_prosperity,
    global_guardrail_adjustment,
    global_setGuardrailWithdrawalRate,
    global_setGuardrailPreservation,
    global_setGuardrailProsperity,
    global_setGuardrailAdjustment,
    global_simDataMode,
    global_setSimDataMode,
    global_showEngineDiagnostics,
    simConfigFromGlobals,
} from './globals.js';
import { detectIssues, alertAssetIds } from './portfolio-issues.js';
import { moveRetirement, describeRetirementMove } from './retirement-move.js';
import { planOutcome, simulationOutcome, guardrailsOutcome } from './outcome-summary.js';
import { logger, LogCategory } from './utils/logger.js';
import { buildYearPool } from './mc-compute.js';
import { formatCompactCurrency, formatCurrency } from './utils/html.js';

// ── Util ────────────────────────────────────────────────────
import {
    util_YYYYmm,
    util_ensureStoryNames,
    util_loadLocalAssetModels,
    util_loadLocalLifeEvents,
    util_loadLocalGuardrailParams,
    util_saveLocalScenarioMeta,
    util_loadLocalScenarioMeta,
    util_loadLocalScenarioPreview,
    util_loadStoryNames,
    util_deleteScenario,
} from './ui/util.js';
import { makeActiveTaxTable } from './globals.js';
import { editingConfigFor } from './editing-env.js';
import { applyAssetFormEdit } from './asset-edit.js';
import { trackAssetAdded, trackAssetModified, trackAssetRemoved } from './analytics.js';

/**
 * Bind assets to the editing config before the UI reads them.
 *
 * `classifyAssets` reads the derived `effectiveFinishDateInt`, and assets from
 * Quick Start or localStorage never pass through a Portfolio, so an unbound read
 * would throw. This is the editor's config, built from the current settings; a
 * Portfolio binds its own, so nothing here reaches a simulation.
 *
 * The editor's anchor comes from these assets (see editing-env.js), so it is
 * built here and handed to appState, which rebinds the life events to it.
 * Events and assets must share one anchor, or phase markers land on the wrong
 * month.
 */
function bindForEditing(assets) {
    const config = editingConfigFor(assets);
    for (const asset of assets ?? []) asset.bindEnv?.(config);
    appState.editingConfig = config;
    return assets;
}

/**
 * The config a display surface converts ages with.
 *
 * The run's, when there has been one, because the charts label months the run
 * produced; otherwise the editor's (the plan's anchor, or the clock's when there
 * is no plan). Never a birth year derived here from `new Date()`, which drifts
 * from the engine for any plan reopened in a later year.
 *
 * Checks the anchor rather than the portfolio: a Portfolio of no assets has no
 * first month, so its `config.birthYear` is undefined.
 */
function displayConfig() {
    const run = appState.portfolio?.config;
    return Number.isInteger(run?.birthYear) ? run : appState.editingConfig;
}

// ── DOM refs ────────────────────────────────────────────────
const assetList         = document.getElementById('finplanAssetList');
const testBench         = document.getElementById('testBench');
const assetFormModal    = document.getElementById('assetFormModal');
const assetViewModal    = document.getElementById('assetViewModal');
const transferModal     = document.getElementById('transferModal');
const fundingModal      = document.getElementById('fundingModal');
const oneTimeModal      = document.getElementById('oneTimeModal');
const eventFormModal    = document.getElementById('eventFormModal');
const timeline          = document.getElementById('finplanTimeline');
const outcomeStrip      = document.getElementById('outcomeStrip');
const sectionNav        = document.getElementById('sectionNav');
const viewingBadge      = document.getElementById('viewingBadge');
const projCanvas        = document.getElementById('finplan-proj-canvas');
const projTabs          = document.getElementById('finplan-proj-tabs');
const projMetricSelect  = document.getElementById('finplan-proj-metric-select');
const projDollarToggle  = document.getElementById('finplan-proj-dollar-toggle');
const navDollarToggle   = document.getElementById('nav-dollar-toggle');
const projKpis          = document.getElementById('finplan-proj-kpis');
const projDrillRow      = document.getElementById('finplan-proj-drill-row');
const projDrillPills    = document.getElementById('finplan-proj-drill-pills');
const mcContainer       = document.getElementById('finplan-mc-container');
const guardrailsContainer = document.getElementById('finplan-guardrails-container');
const spreadsheetView   = document.getElementById('finplanSpreadsheet');
const reportView        = document.getElementById('finplanReport');
const creditMemoView    = document.getElementById('finplanCreditMemos');
const shareModal        = document.getElementById('shareModal');
const issuesModal       = document.getElementById('issuesModal');
const planIssuesPanel   = document.getElementById('planIssuesPanel');
const monthDetails      = document.getElementById('monthDetails');
const monthDetailsBadge = document.getElementById('monthDetailsBadge');
const scenarioChip      = document.getElementById('scenario-chip');
const scenarioChipName  = document.getElementById('scenario-chip-name');
const scenarioMenu      = document.getElementById('scenario-menu');
const grWithdrawal      = document.getElementById('guardrail-withdrawal-rate');
const grPreservation    = document.getElementById('guardrail-preservation');
const grProsperity      = document.getElementById('guardrail-prosperity');
const grAdjustment      = document.getElementById('guardrail-adjustment');
const grSummary         = document.getElementById('guardrail-summary');
const grSummaryText     = document.getElementById('guardrail-summary-text');
const grEditor          = document.getElementById('guardrail-editor');

// A stored value can carry full float precision (4.387129...). Display to the
// nearest tenth and drop a trailing zero, so the defaults still read "5%" not
// "5.0%". Presentation only — the stored value keeps its precision.
const grDisplay = (v) => parseFloat(Number(v).toFixed(1));

function guardrailSummaryText() {
    return `${grDisplay(global_guardrail_withdrawalRate)}% target rate · `
        + `${grDisplay(global_guardrail_preservation)}% preservation · `
        + `${grDisplay(global_guardrail_prosperity)}% prosperity · `
        + `±${grDisplay(global_guardrail_adjustment)}% adjustment`;
}

function syncGuardrailsToDOM() {
    grWithdrawal.value   = grDisplay(global_guardrail_withdrawalRate);
    grPreservation.value = grDisplay(global_guardrail_preservation);
    grProsperity.value   = grDisplay(global_guardrail_prosperity);
    grAdjustment.value   = grDisplay(global_guardrail_adjustment);
    grSummaryText.textContent = guardrailSummaryText();
}

// Disable Chart.js animations globally — prevents ResizeObserver-triggered
// redraws from blocking the main thread when DOM layout shifts (e.g. group expand).
Chart.defaults.animation = false;

// ── App state ───────────────────────────────────────────────
let savedDollarMode = DollarMode.REAL;
try {
    const raw = localStorage.getItem('finplan.dollarMode');
    if (raw === DollarMode.REAL || raw === DollarMode.NOMINAL) savedDollarMode = raw;
} catch { /* storage unavailable */ }

const appState = new AppState({
    metricName:     Metric.VALUE,
    projView:       ProjectionView.NET_WORTH,
    projMetric:     Metric.CASH_FLOW,
    projDrill:      AssetGroup.ALL,
    projDollarMode: savedDollarMode,
    portfolioView:  'assets',   // 'assets' | 'flows' | 'sankey'
});

// Ephemeral UI handles — not state, just references
let hydraulicViz        = null;
let projectionChart     = null;
let projectionData      = null;
let editingModelAsset   = null;
let pendingFundingAsset = null;  // stashed real estate asset awaiting funding confirmation
let editingFundingAsset = null;  // a purchase whose funding source the edit form is changing

// Session-only UI (doesn't outlive a reload)
let expandedGroups      = new Set([
    AssetGroup.INCOME, AssetGroup.CAPITAL, AssetGroup.REAL_ESTATE,
    AssetGroup.RETIREMENT, AssetGroup.EXPENSES, AssetGroup.TAXES,
]);
// State that calculate() touches. Declared up here because the init code below
// calls calculate() during module evaluation, and a `let` declared further down
// would still be uninitialized then (a ReferenceError that stops the app).
let _simSyncTimer       = null;   // both simulations, after a plan change
let _mcSyncTimer        = null;   // Monte Carlo only, after an MC-only setting
const SIM_SYNC_DELAY_MS = 400;
let _settingsNoteFor    = null;   // asset list the settings note describes
let _visualizerDirty    = true;   // the plan changed while the Visualizer was collapsed
let _spreadsheetDirty   = true;   // the plan changed while the Spreadsheet was collapsed
let _lastIssues         = [];     // latest detectIssues() list, for dollar-mode refreshes

// Code-split feature modules — loaded on first use. Declared here (before
// the init code below calls calculate()) so the auto-run path can reach
// doMonteCarlo()/doGuardrails() during module evaluation without hitting a
// temporal-dead-zone error. The cached namespace also lets passive refresh
// paths (phase-marker updates) reach a chart's module state without forcing
// a load — if the module was never loaded, there is no chart to refresh.
let mcModule = null;         // ./monte-carlo.js
let guardrailsModule = null; // ./guardrails.js

const flowsView         = document.getElementById('finplanFlows');
const sankeyDiagram     = document.getElementById('finplanSankey');

function isRetiredPhase() {
    const evt = appState.lifeEvents?.[0];
    return evt?.type ? LifeEventType.isRetirement(evt.type) : false;
}

function getAssetDisplayOrder() {
    return isRetiredPhase() ? GROUP_ORDER_RETIRE : GROUP_ORDER_ACCUMULATE;
}

// ── Init ────────────────────────────────────────────────────

global_initialize();
setActiveTaxTable(makeActiveTaxTable());

// The engine's own reconciliation verdict goes to the console only when the
// user has asked for diagnostics — the same advanced flag that reveals the
// reconciliation category in the issues panel. SANITY fires once a month, so
// leaving it on by default would bury every other message.
if (global_showEngineDiagnostics) logger.enable(LogCategory.SANITY);

// Sync settings inputs to globals
syncGlobalsToSettings();
connectSettings();

// Load data
let _pendingImport = null;
initiateActiveData();

// Wire sidebar events
connectAssetListEvents();
connectAssetFormModal();
connectFundingModal();
connectTransferModal();
connectOneTimeModal();
connectChartExpandButtons();

// Wire phase selection — track selected phase for fund transfers
timeline.addEventListener('phase-select', (ev) => {
    appState.phaseIndex = ev.detail.index;
});

// Wire timeline asset edit (from annotation emoji clicks)
timeline.addEventListener('edit-asset', (ev) => {
    openEditAssetModal(ev.detail.modelAsset);
});

// Month Details jump links — the target views already track the cursor date
// via store 'date-change', so scrolling the page there suffices. Scroll to the
// view's card, not the tall view element itself: scrollIntoView on the element
// would also reset its container's scrollToDate row position.
function jumpToView(view) {
    if (view === 'spreadsheet') setSectionExpanded('spreadsheet', true);
    const target = view === 'creditmemos' ? creditMemoView : spreadsheetView;
    const card = target?.closest('.glass-card') ?? target;
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    card?.scrollIntoView({ behavior, block: 'start' });
}
for (const btn of document.querySelectorAll('.md-jump[data-jump]')) {
    btn.addEventListener('click', () => jumpToView(btn.dataset.jump));
}

// ── Collapsible sections (Spreadsheet, Visualizer) ─────────
// Collapsed by default: they are for exploring, not for getting the answer.
// Whether each is open is a per-viewer convenience kept in localStorage.
// The DOM is the state, so this works however early calculate() asks.

function isSectionExpanded(key) {
    const body = document.getElementById(`${key}-body`);
    return !!body && !body.hidden;
}

function setSectionExpanded(key, open) {
    const body = document.getElementById(`${key}-body`);
    if (!body || body.hidden === !open) return;
    body.hidden = !open;
    const btn = document.querySelector(`.section-toggle[data-collapse="${key}"]`);
    if (btn) {
        btn.textContent = open ? 'Hide' : 'Show';
        btn.setAttribute('aria-expanded', String(open));
    }
    try {
        const saved = new Set(JSON.parse(localStorage.getItem('finplan.expandedSections') || '[]'));
        if (open) saved.add(key); else saved.delete(key);
        localStorage.setItem('finplan.expandedSections', JSON.stringify([...saved]));
    } catch { /* storage unavailable: the section still opens */ }
    if (open && key === 'visualizer' && _visualizerDirty) initVisualizer();
    if (key === 'spreadsheet' && spreadsheetView) {
        if (open) {
            if (_spreadsheetDirty) syncSpreadsheet();
            spreadsheetView.updateComplete.then(() =>
                requestAnimationFrame(() => spreadsheetView.scrollToDate(store.selectedYear, store.selectedMonth)));
        } else {
            syncSpreadsheet();
        }
    }
}

for (const btn of document.querySelectorAll('.section-toggle[data-collapse]')) {
    btn.addEventListener('click', () => setSectionExpanded(btn.dataset.collapse, !isSectionExpanded(btn.dataset.collapse)));
}
try {
    for (const key of JSON.parse(localStorage.getItem('finplan.expandedSections') || '[]')) setSectionExpanded(key, true);
} catch { /* nothing saved */ }

// ── Section nav and Outcome strip jumps ─────────────────────
// Scrolls without touching location.hash: a fragment is how share links
// arrive, and the app re-imports on every hashchange.

function scrollToSection(id) {
    const el = document.getElementById(id);
    if (!el) return;
    const collapsible = el.querySelector('.section-toggle[data-collapse]');
    if (collapsible) setSectionExpanded(collapsible.dataset.collapse, true);
    const behavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
    el.scrollIntoView({ behavior, block: 'start' });
}

sectionNav?.addEventListener('click', (ev) => {
    const link = ev.target.closest('a[data-nav]');
    if (!link) return;
    ev.preventDefault();
    scrollToSection(link.dataset.nav);
    updateCurrentSection(link);   // at once; scrolling refines it
});

const OUTCOME_TARGET = { timeline: 'sec-timeline', simulations: 'sec-simulations', guardrails: 'sec-guardrails' };
outcomeStrip?.addEventListener('outcome-jump', (ev) => scrollToSection(OUTCOME_TARGET[ev.detail.section]));

// Scroll-spy: the last section whose top has passed under the nav is current.
function updateCurrentSection(current = null) {
    if (!sectionNav || sectionNav.hidden) return;
    const links = [...sectionNav.querySelectorAll('a[data-nav]')];
    if (!current) {
        // Below the sections' scroll-margin-top (64px), so a section the nav
        // just scrolled to counts as reached.
        const line = sectionNav.getBoundingClientRect().bottom + 40;
        current = links[0];
        for (const link of links) {
            const el = document.getElementById(link.dataset.nav);
            if (el && el.offsetParent !== null && el.getBoundingClientRect().top <= line) current = link;
        }
        // The last sections are too short to reach the line; at the bottom of
        // the page, the last one wins.
        if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) current = links.at(-1);
    }
    for (const link of links) {
        const on = link === current;
        link.classList.toggle('is-current', on);
        if (on) link.setAttribute('aria-current', 'true'); else link.removeAttribute('aria-current');
    }
}
let _spyTimer = 0;
addEventListener('scroll', () => {
    if (_spyTimer) return;
    _spyTimer = setTimeout(() => { _spyTimer = 0; updateCurrentSection(); }, 80);
}, { passive: true });
updateCurrentSection();

// Wire timeline edit event
timeline.addEventListener('event-edit', (ev) => {
    const { event: lifeEvent, index } = ev.detail;
    eventFormModal.mode = 'edit';
    eventFormModal.lifeEvent = lifeEvent;
    eventFormModal.editIndex = index;
    eventFormModal.eventCount = appState.lifeEvents.length;
    eventFormModal.modelAssets = assetList.modelAssets || [];
    eventFormModal.open = true;
});

// Wire event form modal save/delete
eventFormModal.addEventListener('save-life-event', (ev) => {
    const { lifeEvent, index, mode } = ev.detail;
    if (mode === 'create') {
        appState.lifeEvents.push(lifeEvent);
        appState.lifeEvents.sort((a, b) => a.triggerAge - b.triggerAge);
    } else if (mode === 'edit') {
        appState.lifeEvents[index] = lifeEvent;
    }
    calculate();
});

eventFormModal.addEventListener('delete-life-event', (ev) => {
    appState.lifeEvents.splice(ev.detail.index, 1);
    calculate();
});

// Wire buttons
document.getElementById('btn-issues').addEventListener('click', () => {
    if (issuesModal) issuesModal.open = true;
});
document.getElementById('btn-donate').addEventListener('click', () => {
    document.getElementById('popupFormDonate').style.display = 'flex';
});
document.getElementById('btn-share').addEventListener('click', () => {
    if (shareModal) {
        shareModal.modelAssets = appState.portfolio?.modelAssets || [];
        shareModal.lifeEvents = appState.lifeEvents;
        // Prefer the unsaved shared plan's title over the underlying active scenario's name.
        shareModal.portfolioName = unsavedPlan()?.title || appState.storyName || '';
        shareModal.globalSettings = {
            inflationRate: global_inflationRate,
            filingAs: global_filingAs,
            startAge: global_user_startAge,
            retirementAge: global_user_retirementAge,
            finishAge: global_user_finishAge,
            backtestYear: global_backtestYear,
        };
        shareModal.guardrailParams = getGuardrailParams();
        shareModal.open = true;
    }
});
// Donate popup close
const donatePopup = document.getElementById('popupFormDonate');
donatePopup.querySelector('.closeBtn').addEventListener('click', () => donatePopup.style.display = 'none');
donatePopup.addEventListener('click', (e) => { if (e.target === donatePopup) donatePopup.style.display = 'none'; });

// ── AI Summary popup ────────────────────────────────────────
const aiPopup = document.getElementById('ai-summary-popup');
const aiTitle = document.getElementById('ai-summary-title');
const aiTextarea = document.getElementById('ai-summary-textarea');

function openAiSummary(title, content) {
    aiTitle.textContent = title;
    aiTextarea.value = content;
    aiPopup.style.display = 'flex';
}

// The AI summary generator loads on first button click (code-split). The
// simulation sections pull results from whichever simulation module has already
// run; if a module hasn't loaded yet, null is passed and the section renders
// its "not yet run" state.
const aiGenerators = (ai) => ({
    timeline:    () => ai.generateTimelineMarkdown(appState.portfolio, appState.lifeEvents),
    monthdetails: () => ai.generateMonthDetailsSectionMarkdown(appState.portfolio, store.selectedYear, store.selectedMonth, monthDetailsBadge?.textContent ?? ''),
    portfolio:   () => ai.generatePortfolioSectionMarkdown(appState.portfolio),
    projections: () => {
        const m = appState.projView === ProjectionView.TAXES
            ? Metric.TAXES
            : appState.projView === ProjectionView.NET_WORTH
                ? Metric.VALUE
                : appState.projView === ProjectionView.FUNDING
                    ? Metric.CASH_FLOW
                    : appState.projMetric;
        return ai.generateProjectionsSectionMarkdown(appState.portfolio, m);
    },
    montecarlo:  () => ai.generateMonteCarloSectionMarkdown(appState.portfolio, mcModule?.getMonteCarloResults() ?? null),
    guardrails:  () => ai.generateGuardrailsSectionMarkdown(appState.portfolio, guardrailsModule?.getGuardrailsResults() ?? null),
    creditmemos: () => ai.generateCreditMemosSectionMarkdown(appState.portfolio),
    reports:     () => ai.generateReportsSectionMarkdown(appState.portfolio),
    spreadsheet: () => ai.generateSpreadsheetSectionMarkdown(appState.portfolio),
});

const aiLabels = {
    timeline: 'Your Timeline', monthdetails: 'Month & Year Details', portfolio: 'Your Portfolio', projections: 'Projections',
    montecarlo: 'Monte Carlo', guardrails: 'Guardrails', creditmemos: 'Credit Memos', reports: 'Reports', spreadsheet: 'Spreadsheet',
};

for (const btn of document.querySelectorAll('.ai-fab')) {
    btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const section = btn.dataset.section;
        const ai = await import('./generators/finplan-ai.js');
        const gen = aiGenerators(ai)[section];
        if (gen) openAiSummary(`${aiLabels[section]} — AI Summary`, gen());
    });
}

document.getElementById('ai-summary-copy').addEventListener('click', () => {
    navigator.clipboard.writeText(aiTextarea.value).then(() => {
        const btn = document.getElementById('ai-summary-copy');
        btn.title = 'Copied!';
        setTimeout(() => { btn.title = 'Copy to clipboard'; }, 2000);
    });
});
document.getElementById('ai-summary-close').addEventListener('click', () => aiPopup.style.display = 'none');
aiPopup.addEventListener('click', (e) => { if (e.target === aiPopup) aiPopup.style.display = 'none'; });

document.getElementById('btn-spreadsheet-copy').addEventListener('click', () => {
    if (!spreadsheetView) return;
    const csv = spreadsheetView.toCSV(appState.portfolio);
    navigator.clipboard.writeText(csv).then(() => {
        const btn = document.getElementById('btn-spreadsheet-copy');
        btn.textContent = '✅';
        setTimeout(() => { btn.textContent = '📋'; }, 2000);
    });
});
document.getElementById('btn-spreadsheet-download').addEventListener('click', () => {
    if (!spreadsheetView) return;
    const csv = spreadsheetView.toCSV(appState.portfolio);
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'spreadsheet.csv';
    a.click();
    URL.revokeObjectURL(url);
});

// Timeline life event "+" dispatches event-create
timeline.addEventListener('event-create', () => {
    eventFormModal.mode = 'create';
    eventFormModal.lifeEvent = null;
    eventFormModal.editIndex = -1;
    eventFormModal.modelAssets = assetList.modelAssets || [];
    eventFormModal.open = true;
});
document.getElementById('btn-add-asset').addEventListener('click', () => openCreateAssetModal());
// ── Populate welcome profile cards ──────────────────────────
/**
 * Show the Quick Start profiles that match the current filing status.
 *
 * There are four of each, paired by life stage, and the grid offers one set at
 * a time — so changing Filing As swaps a Single household for the equivalent
 * couple rather than lengthening a list of eight. It is the first thing a new
 * user sees, and it is where the app says out loud that both statuses are
 * supported end to end: the brackets, the standard deduction, the home-sale
 * exclusion and the 401(k) allowance all differ underneath.
 *
 * Rebuilt rather than hidden with CSS, because the set is small and the cards
 * carry click handlers bound to a specific profile.
 */
function renderQuickStartProfiles() {
    const profileGrid = document.getElementById('welcome-profiles');
    if (!profileGrid) return;

    profileGrid.replaceChildren();
    for (const profile of quickStartProfiles.filter((p) => p.filingAs === global_filingAs)) {
        const card = document.createElement('div');
        card.className = 'profile-card';
        card.innerHTML = `
            <div class="profile-emoji">${profile.emoji}</div>
            <div class="profile-ages">Ages ${profile.ages}</div>
            <div class="profile-label">${profile.label}</div>
            <div class="profile-tagline">${profile.tagline}</div>`;
        card.addEventListener('click', () => loadQuickStartProfile(profile));
        profileGrid.appendChild(card);
    }
}
renderQuickStartProfiles();

function loadQuickStartProfile(profile) {
    // Set ages before building assets (they use dateAnchors)
    global_setUserStartAge(profile.startAge);
    global_getUserStartAge();
    global_setUserRetirementAge(profile.retirementAge);
    global_getUserRetirementAge();
    global_setUserFinishAge(profile.finishAge);
    global_getUserFinishAge();
    // A profile sets its own filing status, even though the grid already
    // offers only matching profiles: a profile loaded any other way must not
    // leave a couple filed as single. The tax table is rebuilt because it
    // caches its brackets at construction.
    global_setFilingAs(profile.filingAs);
    global_getFilingAs();
    setActiveTaxTable(makeActiveTaxTable());
    syncGlobalsToSettings();

    const qs = buildQuickStart(profile);
    // Bind before the list renders: classifyAssets reads effectiveFinishDateInt,
    // a derived getter, and these assets never pass through a Portfolio.
    assetList.modelAssets = bindForEditing(qs.assets);
    appState.lifeEvents = qs.lifeEvents;
    calculate();
}
document.getElementById('btn-welcome-add-asset').addEventListener('click', () => openCreateAssetModal());
// Run / Pause / Resume state machine for the Monte Carlo button. The state
// is stamped on the button itself; doMonteCarlo() owns the running↔idle
// transitions, this handler owns pause↔resume.
document.getElementById('btn-run-mc').addEventListener('click', (ev) => {
    const btn = ev.currentTarget;
    const state = btn.dataset.simState || 'idle';
    if (state === 'running') {
        if (mcModule?.pauseMonteCarlo()) {
            btn.dataset.simState = 'paused';
            btn.innerHTML = '&#9654; Resume';
        }
    } else if (state === 'paused') {
        if (mcModule?.resumeMonteCarlo()) {
            btn.dataset.simState = 'running';
            btn.innerHTML = '&#9208; Pause';
        }
    } else {
        doMonteCarlo();
    }
});
document.getElementById('btn-run-guardrails').addEventListener('click', () => doGuardrails());

// ── Test Bench ──────────────────────────────────────────────
// The element runs the test and shows it. The plan is read when a test
// starts, so it is always the plan on screen under the settings in force.
testBench.planSource = () => {
    if (!appState.portfolio?.firstDateInt) return null;
    const retirement = global_getRetirementDateInt(displayConfig());
    return {
        modelAssets: appState.portfolio.modelAssets,
        lifeEvents: appState.lifeEvents.map(e => e.toJSON()),
        // Read, never written: the Guardrails section owns its settings.
        guardrailParams: getGuardrailParams(),
        retirementDateInt: retirement ? retirement.toInt() : null,
        // The loss years count from these (loss-years.js).
        firstDateInt: appState.portfolio.firstDateInt.toInt(),
        lastDateInt: appState.portfolio.lastDateInt.toInt(),
    };
};
testBench.addEventListener('testbench-month', (ev) => {
    store.setSelectedYearMonth(ev.detail.year, ev.detail.month);
    scrollToSection('sec-month');
});
testBench.addEventListener('testbench-save', (ev) => {
    _pendingSpendingFactor = ev.detail.factor;
    _pendingRouting = ev.detail.lifeEvents ?? null;
    _pendingConditions = ev.detail.clause ?? null;
    openScenarioPopup('spending');
});

// ── Portfolio view toggle (Assets / Flows / Sankey) ──────
const portfolioViewToggle = document.getElementById('portfolioViewToggle');
portfolioViewToggle.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-pview]');
    if (!btn || btn.dataset.pview === appState.portfolioView) return;
    appState.portfolioView = btn.dataset.pview;
    portfolioViewToggle.querySelectorAll('[data-pview]').forEach(b => {
        b.classList.toggle('active', b.dataset.pview === appState.portfolioView);
    });
    // Hide all, then show the active view
    assetList.style.display = 'none';
    flowsView.style.display = 'none';
    sankeyDiagram.style.display = 'none';

    if (appState.portfolioView === 'flows') {
        flowsView.style.display = '';
        refreshFlows();
    } else if (appState.portfolioView === 'sankey') {
        sankeyDiagram.style.display = '';
        refreshSankey();
    } else {
        assetList.style.display = '';
    }
});


// ── Guardrail parameter controls ──────────────────────────
// Read view is a one-line summary; clicking it swaps in the inline editor.
// Any change re-runs the simulation immediately — a single guardrails run
// is a few ms in the worker, so the chart is never stale.

function onDocClickForGrEditor(ev) {
    if (!grEditor.contains(ev.target) && !grSummary.contains(ev.target)) {
        closeGuardrailEditor();
    }
}

function openGuardrailEditor() {
    grSummary.style.display = 'none';
    grEditor.style.display = 'flex';
    grWithdrawal.focus();
    // Deferred so the opening click doesn't immediately close it again
    setTimeout(() => document.addEventListener('click', onDocClickForGrEditor), 0);
}

function closeGuardrailEditor() {
    document.removeEventListener('click', onDocClickForGrEditor);
    grEditor.style.display = 'none';
    grSummary.style.display = '';
}

grSummary.addEventListener('click', () => openGuardrailEditor());
document.getElementById('btn-close-guardrail-editor').addEventListener('click', () => closeGuardrailEditor());

// Monte Carlo consumes the guardrail params when "With Guardrails" is on, so
// a param edit (or toggling the checkbox itself) makes the fan chart stale —
// relaunch the full run to keep the two visuals in sync. Debounced so spinner
// mashing doesn't restart the 1,000-sim run on every click; the in-flight
// cancellation in runMonteCarlo handles any overlap.
function scheduleMonteCarloSync() {
    markStale('mc-summary');
    clearTimeout(_mcSyncTimer);
    _mcSyncTimer = setTimeout(() => doMonteCarlo(), SIM_SYNC_DELAY_MS);
}

// The simulations follow the plan: every recalculation re-runs both. Debounced
// because one action can recalculate more than once (loading a scenario, an
// asset save that also opens its mortgage), and Monte Carlo is the expensive
// part. Until the new results paint, the old stat cards are marked stale
// rather than presented as the answer for the plan on screen.
function scheduleSimulationsSync() {
    markStale('mc-summary', 'guardrails-summary');
    clearTimeout(_mcSyncTimer);   // covered by this run
    clearTimeout(_simSyncTimer);
    _simSyncTimer = setTimeout(() => {
        doGuardrails();
        doMonteCarlo();
    }, SIM_SYNC_DELAY_MS);
}

function cancelSimulationsSync() {
    clearTimeout(_mcSyncTimer);
    clearTimeout(_simSyncTimer);
}

/**
 * Dim a section's stat cards until its next completed run replaces them. A run
 * that fails leaves them dimmed, which is why the title does not promise an
 * update.
 */
const STRIP_TILE_FOR = { 'mc-summary': 'simulations', 'guardrails-summary': 'guardrails' };
function markStale(...ids) {
    for (const id of ids) {
        const el = document.getElementById(id);
        if (!el || !el.childElementCount) continue;   // nothing shown yet
        el.classList.add('is-stale');
        el.title = 'From before your latest change';
        const tile = STRIP_TILE_FOR[id];
        if (tile && outcomeStrip) outcomeStrip.stale = { ...outcomeStrip.stale, [tile]: true };
    }
}

document.getElementById('mc-with-guardrails').addEventListener('change', () => scheduleMonteCarloSync());

function connectGuardrailInput(input, setter) {
    input.addEventListener('change', () => {
        const v = parseFloat(input.value);
        if (!Number.isFinite(v)) {
            syncGuardrailsToDOM();  // restore the last good value
            return;
        }
        setter(v);
        // Persist with the active scenario so reloading restores these
        // parameters instead of overwriting them with older saved values.
        saveLocalData();
        grSummaryText.textContent = guardrailSummaryText();
        doGuardrails();
        // The Test Bench's "With guardrails" row was run under the old settings.
        testBench.markStale();
        if (document.getElementById('mc-with-guardrails')?.checked) {
            scheduleMonteCarloSync();
        }
    });
}
connectGuardrailInput(grWithdrawal, global_setGuardrailWithdrawalRate);
connectGuardrailInput(grPreservation, global_setGuardrailPreservation);
connectGuardrailInput(grProsperity, global_setGuardrailProsperity);
connectGuardrailInput(grAdjustment, global_setGuardrailAdjustment);

// ── Simulation data mode (Historical / Calibrated) ─────────
// Governs the return series feeding Monte Carlo; the caption also explains
// how 'Backtest from year' flows into both simulations.

const simModeToggle = document.getElementById('sim-datamode-toggle');
const simModeText   = document.getElementById('sim-datamode-text');

function updateSimDataModeUI() {
    simModeToggle.querySelectorAll('[data-simmode]').forEach(b =>
        b.classList.toggle('active', b.dataset.simmode === global_simDataMode));

    const backtest = global_backtestYear && global_backtestYear !== 'current'
        ? parseInt(global_backtestYear, 10) : null;
    const pool = buildYearPool(backtest);
    const era = `${pool.firstYear}–${pool.lastYear}`;
    const sp = (pool.means.sp500 * 100).toFixed(1);

    let text = global_simDataMode === 'calibrated'
        ? `Monte Carlo re-centers ${era} market swings on your configured return rates — your assumptions, history's turbulence.`
        : `Monte Carlo draws whole years from ${era} market history as it happened (S&P ${sp}%/yr).`;
    text += backtest
        ? ` Backtesting: projections and Guardrails replay actual history from ${backtest}.`
        : ` Guardrails uses your configured rates.`;
    simModeText.textContent = text;
}

simModeToggle.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-simmode]');
    if (!btn || btn.dataset.simmode === global_simDataMode) return;
    global_setSimDataMode(btn.dataset.simmode);
    updateSimDataModeUI();
    scheduleMonteCarloSync();   // sampling mode affects MC only
});

updateSimDataModeUI();

// ── Scenario UI events ─────────────────────────────────────
let _scenarioPopupMode = 'create'; // 'create', 'edit', 'save' (the unsaved plan) or 'spending' (a Test Bench result)
let _pendingSpendingFactor = null;  // the solved spending level awaiting a scenario name
let _pendingRouting = null;         // and, from a routing test, the life events with the routing written in
let _pendingConditions = null;      // and the conditions it was found under, as a clause (test-bench-view.js)

function openScenarioPopup(mode) {
    _scenarioPopupMode = mode;
    if (mode === 'edit') {
        const meta = util_loadLocalScenarioMeta(appState.storyArc, appState.storyName);
        document.getElementById('scenario-popup-title').textContent = 'Edit Scenario';
        document.getElementById('scenario-title-input').value = meta?.title || '';
        document.getElementById('scenario-note-input').value = meta?.note || '';
        document.getElementById('scenario-copy-label').style.display = 'none';
    } else if (mode === 'save') {
        const unsaved = unsavedPlan();
        document.getElementById('scenario-popup-title').textContent = 'Save as Scenario';
        document.getElementById('scenario-title-input').value = unsaved?.title || '';
        document.getElementById('scenario-note-input').value = unsaved?.note || '';
        document.getElementById('scenario-copy-label').style.display = 'none';
    } else if (mode === 'spending') {
        const meta = util_loadLocalScenarioMeta(appState.storyArc, appState.storyName);
        const from = meta?.title || appState.storyName;
        document.getElementById('scenario-popup-title').textContent = 'Save as Scenario';
        const routed = !!_pendingRouting;
        const spending = _pendingSpendingFactor !== 1;
        document.getElementById('scenario-title-input').value = !routed ? `${from}: spend the most`
            : spending ? `${from}: new routing, spend the most` : `${from}: new routing`;
        // A result found under conditions is saved without them (the plan's
        // own rates, no loss years), so the note is the one place that says
        // what it assumed.
        const clause = _pendingConditions;
        document.getElementById('scenario-note-input').value = 'From the Test Bench: '
            + (routed ? 'the transfer percentages of the routing selected there' : '')
            + (routed && spending ? ', and ' : '')
            + (spending ? 'every monthly expense at the most the plan can pay for' : '')
            + (clause ? `, ${clause}. The saved plan keeps your own returns, without these conditions.` : '.');
        document.getElementById('scenario-copy-label').style.display = 'none';
    } else {
        document.getElementById('scenario-popup-title').textContent = 'New Scenario';
        document.getElementById('scenario-title-input').value = '';
        document.getElementById('scenario-note-input').value = '';
        document.getElementById('scenario-copy-label').style.display = '';
        document.getElementById('scenario-copy-check').checked = true;
    }
    document.getElementById('popupCreateScenario').style.display = 'flex';
}

// Chip toggles the menu; outside click / Escape close it
function closeScenarioMenu() {
    scenarioMenu.classList.add('hidden');
    scenarioChip.setAttribute('aria-expanded', 'false');
}

scenarioChip.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !scenarioMenu.classList.toggle('hidden');
    scenarioChip.setAttribute('aria-expanded', open);
});
document.addEventListener('click', (e) => {
    if (scenarioMenu.classList.contains('hidden')) return;
    if (scenarioMenu.contains(e.target) || scenarioChip.contains(e.target)) return;
    closeScenarioMenu();
});
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeScenarioMenu();
});

document.getElementById('btn-scenario-create').addEventListener('click', () => {
    const title = document.getElementById('scenario-title-input').value.trim();
    if (!title) return; // Title required
    const note = document.getElementById('scenario-note-input').value.trim();

    if (_scenarioPopupMode === 'edit') {
        util_saveLocalScenarioMeta(appState.storyArc, appState.storyName, { title, note });
        loadScenarioList();
    } else if (_scenarioPopupMode === 'save') {
        saveUnsavedAsScenario(title, note);
    } else if (_scenarioPopupMode === 'spending') {
        saveSpendingAsScenario(title, note, _pendingSpendingFactor, _pendingRouting);
        _pendingSpendingFactor = null;
        _pendingRouting = null;
        _pendingConditions = null;
    } else {
        const copyData = document.getElementById('scenario-copy-check').checked;
        createScenario(title, note, copyData);
    }
    document.getElementById('popupCreateScenario').style.display = 'none';
});

document.getElementById('btn-scenario-cancel').addEventListener('click', () => {
    document.getElementById('popupCreateScenario').style.display = 'none';
});

const createScenarioPopup = document.getElementById('popupCreateScenario');
createScenarioPopup.querySelector('.closeBtn').addEventListener('click', () => createScenarioPopup.style.display = 'none');
createScenarioPopup.addEventListener('click', (e) => { if (e.target === createScenarioPopup) createScenarioPopup.style.display = 'none'; });

// Import popup events
const importPopup = document.getElementById('popupImportPortfolio');

/**
 * Dismiss the import dialog, or close it. A link that arrived over a plan
 * leaves that plan on screen, saved or not; one that arrived with the page has
 * nothing under it yet, so the viewer's own scenario opens.
 */
function dismissImport() {
    importPopup.style.display = 'none';
    _pendingImport = null;
    if (!appState.portfolio) openLocalStory();
}

importPopup.querySelector('.closeBtn').addEventListener('click', () => dismissImport());
document.getElementById('btn-import-dismiss').addEventListener('click', () => dismissImport());

document.getElementById('btn-import-open').addEventListener('click', () => {
    importPopup.style.display = 'none';
    if (_pendingImport) {
        applyImportedPortfolio(_pendingImport, false);
        _pendingImport = null;
    }
});

document.getElementById('btn-import-save').addEventListener('click', () => {
    importPopup.style.display = 'none';
    if (_pendingImport) {
        applyImportedPortfolio(_pendingImport, true);
        _pendingImport = null;
    }
});

// ── Unified Projections controls (local state — decoupled from Timeline/Asset List) ──
projMetricSelect.innerHTML = `<option value="">More metrics…</option>` + MORE_PROJECTION_METRICS.map(m =>
    `<option value="${m}">${MetricLabel[m]}</option>`
).join('');
projMetricSelect.value = '';

function syncDollarModeToggles() {
    for (const group of [projDollarToggle, navDollarToggle]) {
        if (!group) continue;
        for (const btn of group.querySelectorAll('[data-dollar-mode]')) {
            btn.classList.toggle('is-active', btn.dataset.dollarMode === appState.projDollarMode);
        }
    }
    if (timeline) timeline.dollarMode = appState.projDollarMode;
    if (outcomeStrip) outcomeStrip.dollarMode = appState.projDollarMode;
}

function syncProjectionControls() {
    for (const btn of projTabs.querySelectorAll('[data-proj-view]')) {
        btn.classList.toggle('is-active', btn.dataset.projView === appState.projView);
    }
    const isMore = appState.projView === ProjectionView.METRIC;
    projMetricSelect.classList.toggle('is-active', isMore);
    projMetricSelect.value = isMore ? appState.projMetric : '';
    syncDollarModeToggles();
}

function setDollarMode(mode) {
    if (mode !== DollarMode.REAL && mode !== DollarMode.NOMINAL) return;
    if (mode === appState.projDollarMode) return;
    appState.projDollarMode = mode;
    try { localStorage.setItem('finplan.dollarMode', mode); } catch { /* storage unavailable */ }
    syncDollarModeToggles();
    if (appState.portfolio) {
        if (outcomeStrip) {
            outcomeStrip.plan = appState.portfolio.modelAssets.length > 0
                ? planOutcome(appState.portfolio, _lastIssues, { dollarMode: mode })
                : null;
        }
        rebuildProjectionCharts();
        if (mcModule) {
            mcModule.setMonteCarloDollarMode(mode);
            syncMonteCarloSummary(mcModule.getMonteCarloResults());
        }
        if (guardrailsModule) {
            guardrailsModule.setGuardrailsDollarMode(mode);
            syncGuardrailsSummary(guardrailsModule.getGuardrailsResults());
        }
    }
}

syncDollarModeToggles();

projTabs.addEventListener('click', (ev) => {
    const btn = ev.target.closest('[data-proj-view]');
    if (!btn) return;
    appState.projView = btn.dataset.projView;
    appState.projDrill = AssetGroup.ALL;
    syncProjectionControls();
    if (appState.portfolio) rebuildProjectionCharts();
});

projMetricSelect.addEventListener('change', () => {
    if (!projMetricSelect.value) {
        appState.projView = ProjectionView.NET_WORTH;
    } else {
        appState.projView = ProjectionView.METRIC;
        appState.projMetric = projMetricSelect.value;
    }
    appState.projDrill = AssetGroup.ALL;
    syncProjectionControls();
    if (appState.portfolio) rebuildProjectionCharts();
});

for (const toggle of [projDollarToggle, navDollarToggle]) {
    toggle?.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-dollar-mode]');
        if (btn) setDollarMode(btn.dataset.dollarMode);
    });
}

// Wire store. Nothing is loaded yet, so this is the empty plan's anchor;
// calculate() re-derives it against the real one after every mutation.
store.setRetirementDate(global_getRetirementDateInt(displayConfig()));
store.setSelectedDate(DateInt.today());


/** Determine which life event phase the given year/month falls within. */
function currentPhaseEvent(year, month) {
    // The year/month came off a chart the engine drew, so the age it maps to
    // has to be read on the engine's anchor — otherwise the badge names the
    // phase either side of a trigger age a year early or a year late.
    const birthYear = displayConfig().birthYear;
    const age = (year - birthYear) + (month - 1) / 12;
    for (let i = appState.lifeEvents.length - 1; i >= 0; i--) {
        if (age >= appState.lifeEvents[i].triggerAge) return appState.lifeEvents[i];
    }
    return appState.lifeEvents[0] ?? null;
}

function updateViewingBadge(year, month) {
    const metricName = MetricLabel[appState.metricName] || 'Value';
    const text = `Viewing: ${MONTH_NAMES[month - 1]} ${year} · ${metricName}`;
    const phase = currentPhaseEvent(year, month);
    const bg = phase ? LifeEventType.color(phase.type) + '20' : '#f3f4f6';
    const fg = phase ? LifeEventType.colorAccent(phase.type) : '#6b7280';
    const applyBadge = (el) => {
        el.textContent = text;
        el.style.background = bg;
        el.style.color = fg;
        el.style.cursor = 'pointer';
        el.title = 'Click to cycle metric';
    };
    if (viewingBadge) applyBadge(viewingBadge);
    document.querySelectorAll('.viewing-badge').forEach(applyBadge);

    if (monthDetailsBadge) {
        // Same derivation as the timeline's cursor chip, so the two agree.
        const birthYear = appState.portfolio?.config?.birthYear
            ?? (DateInt.today().year - global_user_startAge);
        monthDetailsBadge.textContent = `${MONTH_NAMES[month - 1]} ${year} · Age ${year - birthYear}`;
        monthDetailsBadge.style.background = bg;
        monthDetailsBadge.style.color = fg;
    }
}

function cycleMetric() {
    const idx = MACRO_METRICS.indexOf(appState.metricName);
    appState.metricName = MACRO_METRICS[(idx + 1) % MACRO_METRICS.length];
    if (timeline) timeline.metricName = appState.metricName;
    assetList.metricName = appState.metricName;
    updateViewingBadge(store.selectedYear, store.selectedMonth);
    refreshVisualizer();
}
/** Sync asset-list to show metric values at the selected date */
function syncAssetListToDate(year, month) {
    const dateInt = DateInt.from(year, month);
    assetList.atDateInt = dateInt;
    assetList.metricName = appState.metricName;
    if (appState.portfolio?.firstDateInt) {
        assetList.historyIndex = DateInt.diffMonths(appState.portfolio.firstDateInt, dateInt);
    } else {
        assetList.historyIndex = -1;
    }
}

function refreshFlows() {
    if (!appState.portfolio || appState.portfolioView !== 'flows') return;
    flowsView.portfolio = appState.portfolio;
    flowsView.selectedYear = store.selectedYear;
    flowsView.selectedMonth = store.selectedMonth;
}

function refreshSankey() {
    if (!appState.portfolio || appState.portfolioView !== 'sankey') return;
    const idx = appState.portfolio.firstDateInt
        ? DateInt.diffMonths(appState.portfolio.firstDateInt, DateInt.from(store.selectedYear, store.selectedMonth))
        : -1;
    sankeyDiagram.pipelines = buildPipelines(appState.portfolio, idx, isRetiredPhase());
    sankeyDiagram.modelAssets = appState.portfolio.modelAssets;
}

updateViewingBadge(store.selectedYear, store.selectedMonth);

// Click-to-cycle metric on all viewing badges
if (viewingBadge) viewingBadge.addEventListener('click', cycleMetric);
document.querySelectorAll('.viewing-badge').forEach(el => el.addEventListener('click', cycleMetric));

store.addEventListener('date-change', (e) => {
    updateViewingBadge(e.detail.year, e.detail.month);
    if (monthDetails) {
        monthDetails.selectedYear = e.detail.year;
        monthDetails.selectedMonth = e.detail.month;
    }
    updateProjectionCursor();
    syncAssetListToDate(e.detail.year, e.detail.month);
    refreshFlows();
    refreshSankey();
    if (spreadsheetView && isSectionExpanded('spreadsheet')) spreadsheetView.scrollToDate(e.detail.year, e.detail.month);
    if (reportView) reportView.scrollToDate(e.detail.year, e.detail.month);
    if (creditMemoView) creditMemoView.scrollToDate(e.detail.year, e.detail.month);
    refreshVisualizer();
});

// ── Settings ────────────────────────────────────────────────

function syncGlobalsToSettings() {
    document.getElementById('setting-startAge').value = global_user_startAge;
    document.getElementById('setting-retirementAge').value = global_user_retirementAge;
    document.getElementById('setting-finishAge').value = global_user_finishAge;
    document.getElementById('setting-filingAs').value = global_filingAs;
    document.getElementById('setting-inflationRate').value = global_multBy100(global_inflationRate);
    document.getElementById('setting-backtestYear').value = global_backtestYear;
}

function connectSettings() {
    document.getElementById('setting-startAge').addEventListener('change', function() {
        let val = Math.max(18, Math.min(100, parseInt(this.value) || 30));
        // Keep start age strictly below finish age
        if (val >= global_user_finishAge) val = global_user_finishAge - 1;
        this.value = val;
        global_setUserStartAge(val);
        global_getUserStartAge();
        calculate();
    });
    document.getElementById('setting-retirementAge').addEventListener('change', function() {
        let val = Math.max(18, Math.min(100, parseInt(this.value) || 65));
        // Keep retirement age strictly below finish age
        if (val >= global_user_finishAge) val = global_user_finishAge - 1;
        this.value = val;
        global_setUserRetirementAge(val);
        global_getUserRetirementAge();
        // On a loaded plan the setting moves the plan: its Retire phase, and
        // the income dated at the old retirement month (see retirement-move.js).
        const modelAssets = assetList.modelAssets || [];
        if (modelAssets.length) {
            showSettingsNote(describeRetirementMove(
                moveRetirement(modelAssets, appState.lifeEvents, val)), modelAssets);
        }
        calculate();
    });
    document.getElementById('setting-finishAge').addEventListener('change', function() {
        const minFinish = Math.max(global_user_startAge, global_user_retirementAge) + 1;
        let val = Math.max(minFinish, Math.min(120, parseInt(this.value) || 95));
        this.value = val;
        global_setUserFinishAge(val);
        global_getUserFinishAge();
        calculate();
    });
    document.getElementById('setting-filingAs').addEventListener('change', function() {
        global_setFilingAs(this.value);
        global_getFilingAs();
        setActiveTaxTable(makeActiveTaxTable());
        // The welcome grid offers one set per filing status, so it follows the
        // setting. Harmless when a portfolio is already loaded and the grid is
        // hidden — the next new-scenario view gets the right cards.
        renderQuickStartProfiles();
        calculate();
    });
    document.getElementById('setting-inflationRate').addEventListener('change', function() {
        global_setInflationRate(global_divBy100(this.value));
        global_getInflationRate();
        calculate();
    });
    document.getElementById('setting-backtestYear').addEventListener('change', function() {
        global_setBacktestYear(this.value);
        global_getBacktestYear();
        // Backtest era feeds the simulations too (guardrails replays it, the MC
        // sampling pool is restricted to it); calculate() re-runs both.
        calculate();
        updateSimDataModeUI();
    });
}

// A one-line note under the settings row saying what a setting changed in the
// plan. It belongs to the asset list it describes (_settingsNoteFor), so it
// clears itself once a different list is on screen (another scenario, an asset
// added or removed).
function showSettingsNote(text, modelAssets) {
    const el = document.getElementById('settings-note');
    if (!el) return;
    el.textContent = text ?? '';
    el.hidden = !text;
    _settingsNoteFor = text ? modelAssets : null;
}

function clearStaleSettingsNote(modelAssets) {
    if (_settingsNoteFor && _settingsNoteFor !== modelAssets) showSettingsNote(null, null);
}

// ── Data Loading ────────────────────────────────────────────

/**
 * A share link that arrives while the app is already open. Changing only the
 * fragment does not reload the page — the browser fires `hashchange` and
 * nothing else — so the import prompt is shown from here.
 */
window.addEventListener('hashchange', () => { loadSharedPortfolio(); });

function initiateActiveData() {
    appState.load();
    // Backfill per-scenario settings for older saved scenarios using the
    // current globals. Runs before checking a share link, since "Open & Save"
    // replaces the active globals with the shared plan's settings.
    stampScenarioSettings(appState.storyArc);

    // Check for shared portfolio in URL first
    if (loadSharedPortfolio()) return;

    openLocalStory();
}

/** Show the viewer's active scenario, starting a Default one if there is none. */
function openLocalStory() {
    if (!appState.storyName) {
        appState.storyName = util_YYYYmm();
        util_ensureStoryNames(appState.storyArc, appState.storyName);
        // Auto-create a "Default" scenario meta if none exists
        if (!util_loadLocalScenarioMeta(appState.storyArc, appState.storyName)) {
            util_saveLocalScenarioMeta(appState.storyArc, appState.storyName, {
                title: 'Default', note: 'Your default scenario'
            });
        }
    }
    loadScenarioList();
    loadLocalData();
}

function loadLocalData() {
    // Loading a stored scenario means the plan on screen is no longer the
    // imported one, so its provenance stops being true. A badge that outlives
    // what it describes is worse than no badge.
    setImportedRunBadge(null);

    const slotName = appState.storyName;
    const assetModelsRaw = util_loadLocalAssetModels(appState.storyArc, slotName);
    assetList.modelAssets = bindForEditing(membrane_rawDataToModelAssets(assetModelsRaw));

    // Load life events (or create defaults)
    const savedEvents = util_loadLocalLifeEvents(appState.storyArc, slotName);
    if (savedEvents) {
        appState.lifeEvents = savedEvents.map(ModelLifeEvent.fromJSON);
    } else {
        appState.lifeEvents = ModelLifeEvent.defaultTimeline(
            global_user_startAge, global_user_retirementAge
        );
    }

    // Load guardrail params
    const gp = util_loadLocalGuardrailParams(appState.storyArc, slotName);
    if (gp) {
        global_setGuardrailWithdrawalRate(gp.withdrawalRate);
        global_setGuardrailPreservation(gp.preservation);
        global_setGuardrailProsperity(gp.prosperity);
        global_setGuardrailAdjustment(gp.adjustment);
    }
    syncGuardrailsToDOM();

    // Migration: copy legacy per-asset transfers to accumulate phase
    const accEvent = appState.lifeEvents.find(e => LifeEventType.isAccumulation(e.type));
    if (accEvent && Object.keys(accEvent.phaseTransfers).length === 0) {
        const assets = assetList.modelAssets || [];
        for (const asset of assets) {
            if (asset.fundTransfers?.length > 0) {
                accEvent.phaseTransfers[asset.displayName] = asset.fundTransfers.map(ft => ft.toJSON());
            }
        }
    }

    calculate();

    // Saved by newer code: shown as this code reads it, which may be wrong, and
    // never saved over (scenario-store.js saveScenario refuses).
    if (scenarioIsNewer(appState.storyArc, slotName)) {
        showSettingsNote(`This scenario can't be edited here. ${NEWER_PLAN_FORMAT_REASON}`, assetList.modelAssets);
    }
}

// ── Calculation ─────────────────────────────────────────────

function calculate() {
    const modelAssets = assetList.modelAssets || [];

    // Every way a plan reaches the screen (a saved scenario, a shared link, a
    // quick start, a new asset or phase, a rename) passes through here, so this
    // is where the ones without an id get one, and where every reference to an
    // asset is turned into its id and relabelled with its name (plan-ids.js).
    preparePlan(modelAssets, appState.lifeEvents);

    // Re-anchor the editor before anything reads a derived date. The plan and
    // the settings both reach here having changed — a new asset can become the
    // plan's earliest month, and the ages come straight off the settings form
    // — and the anchor is derived from both. Cheap, and it means no caller has
    // to remember which mutations move it.
    bindForEditing(modelAssets);

    // With no assets, the phases follow the settings. With a plan, the setting
    // follows the plan's Retire phase: that is when the plan retires, and the
    // simulations take their retirement date from the setting, so the two must
    // not disagree. They can arrive disagreeing from a loaded or shared plan,
    // or from an edit to the phase itself.
    const retire = appState.lifeEvents.find(e => e.type === LifeEvent.RETIRE);
    if (modelAssets.length === 0) {
        const accum = appState.lifeEvents.find(e => e.type === LifeEvent.ACCUMULATE);
        if (accum) accum.triggerAge = global_user_startAge;
        if (retire) retire.triggerAge = global_user_retirementAge;
    } else if (retire && retire.triggerAge !== global_user_retirementAge) {
        global_setUserRetirementAge(retire.triggerAge);
        global_getUserRetirementAge();
        document.getElementById('setting-retirementAge').value = global_user_retirementAge;
    }
    clearStaleSettingsNote(modelAssets);

    // Remove Accumulate phase when current age >= retirement age (already retired)
    if (global_user_startAge >= global_user_retirementAge) {
        const idx = appState.lifeEvents.findIndex(e => e.type === LifeEvent.ACCUMULATE);
        if (idx !== -1) {
            appState.lifeEvents.splice(idx, 1);
        }
    }

    // Remove phase transfer rules referencing deleted assets. Matching by
    // asset ID ensures renaming an asset preserves its rules.
    pruneDanglingRules(modelAssets, appState.lifeEvents);

    const portfolio = new Portfolio(modelAssets, true, simConfigFromGlobals());
    portfolio.lifeEvents = appState.lifeEvents.map(e => e.copy());

    chronometer_run(portfolio);
    appState.portfolio = portfolio;

    // The retirement month, on the same anchor. After the portfolio assignment
    // above: `displayConfig()` prefers the new run's config, so setting it
    // earlier would use the previous plan. (Nothing reads
    // `store.isRetirementPhase` yet.)
    store.setRetirementDate(global_getRetirementDateInt(displayConfig()));

    // What needs attention. Detected once and distributed from here: the panel,
    // the ⚠️ on the cards and the View modal must never disagree about what is
    // wrong with the plan.
    const issues = detectIssues(portfolio, { includeReconciliation: global_showEngineDiagnostics });
    _lastIssues = issues;
    if (planIssuesPanel) planIssuesPanel.issues = issues;

    // The answer on the first screen. The plan tile is this run's; the
    // simulation tiles are filled in when their runs finish.
    if (outcomeStrip) {
        const hasPlan = modelAssets.length > 0;
        outcomeStrip.plan = hasPlan ? planOutcome(portfolio, issues, { dollarMode: appState.projDollarMode }) : null;
        outcomeStrip.finishAge = global_user_finishAge;
        outcomeStrip.dollarMode = appState.projDollarMode;
        outcomeStrip.hidden = !hasPlan;
        if (sectionNav) sectionNav.hidden = !hasPlan;
        updateCurrentSection();
    }

    // The selected month of the run just finished. Set on EVERY run, empty
    // plans included, so it can never show the previous run's numbers.
    if (monthDetails) {
        monthDetails.portfolio = portfolio;
        monthDetails.selectedYear = store.selectedYear;
        monthDetails.selectedMonth = store.selectedMonth;
    }
    // The age in the badge reads the portfolio's anchor, which just changed.
    updateViewingBadge(store.selectedYear, store.selectedMonth);

    // Update sidebar
    assetList.modelAssets = [...portfolio.modelAssets];
    assetList.expandedGroups = new Set(expandedGroups);
    assetList.activeLifeEvent = appState.lifeEvents[0] ?? null;
    assetList.portfolio = portfolio;
    assetList.alertAssets = alertAssetIds(issues);
    syncAssetListToDate(store.selectedYear, store.selectedMonth);

    // Update flows/sankey views
    if (appState.portfolioView === 'flows') {
        refreshFlows();
    } else if (appState.portfolioView === 'sankey') {
        refreshSankey();
    }

    // Init/refresh visualizer with the updated portfolio
    initVisualizer();

    // Cache this scenario's preview curve + refresh the scenario menu
    cacheScenarioPreview();
    loadScenarioList();

    // Build charting data
    portfolio.buildChartingDisplayData();

    // Build and render unified Projections chart
    rebuildProjectionCharts();

    // Update details
    syncSpreadsheet();
    if (reportView) {
        reportView.taxYears = portfolio.taxYears;
        reportView.reports = portfolio.generatedReports;
    }
    if (creditMemoView) creditMemoView.portfolio = portfolio;

    // Update timeline
    updateTimeline();

    // Disable simulation buttons when no assets and show/hide welcome banner
    const hasAssets = modelAssets.length > 0;
    const mcBtn = document.getElementById('btn-run-mc');
    const grBtn = document.getElementById('btn-run-guardrails');
    mcBtn.disabled = !hasAssets;
    grBtn.disabled = !hasAssets;
    mcBtn.title = hasAssets ? '' : 'Add assets to run simulations';
    grBtn.title = hasAssets ? '' : 'Add assets to run simulations';
    // The Test Bench runs on request; a result on screen is now out of date.
    testBench.ready = hasAssets;
    testBench.canSave = !unsavedPlan();
    testBench.markStale();

    // The simulations re-run for the plan just calculated, so their answers
    // never describe a previous version of it.
    if (hasAssets) scheduleSimulationsSync();
    else cancelSimulationsSync();

    const banner = document.getElementById('welcome-banner');
    if (banner) {
        if (hasAssets) {
            banner.classList.add('hidden');
        } else {
            banner.classList.remove('hidden');
        }
    }

    // Save
    saveLocalData();
}

function getGuardrailParams() {
    return {
        withdrawalRate: global_guardrail_withdrawalRate,
        preservation: global_guardrail_preservation,
        prosperity: global_guardrail_prosperity,
        adjustment: global_guardrail_adjustment,
    };
}

// ── Simulations ─────────────────────────────────────────────

/** Render a row of compact stat cards into a footer summary element. */
function renderStatCards(el, cards) {
    el.classList.remove('is-stale');
    el.removeAttribute('title');
    el.innerHTML = cards.map(c =>
        `<div class="stat-card${c.tone ? ` tone-${c.tone}` : ''}"${c.title ? ` title="${c.title}"` : ''}>` +
        `<span class="stat-label">${c.label}</span>` +
        `<span class="stat-value">${c.value}</span>` +
        `</div>`
    ).join('');
}

function syncMonteCarloSummary(res) {
    const mcSummary = document.getElementById('mc-summary');
    const sim = simulationOutcome(res, { dollarMode: appState.projDollarMode });
    if (sim && mcSummary) {
        renderStatCards(mcSummary, [
            { label: 'Success', value: sim.value, tone: sim.tone,
              title: 'Share of simulations that never dipped below $0 from retirement onward' },
            { label: 'Median', value: formatCompactCurrency(sim.median) },
            { label: 'P10', value: formatCompactCurrency(sim.p10) },
            { label: 'P90', value: formatCompactCurrency(sim.p90) },
            { label: 'Horizon', value: sim.horizon },
        ]);
    }
    if (sim && outcomeStrip) {
        outcomeStrip.simulations = sim;
        outcomeStrip.stale = { ...outcomeStrip.stale, simulations: false };
    }
}

function syncGuardrailsSummary(res) {
    const gr = guardrailsOutcome(res, { dollarMode: appState.projDollarMode });
    const grSummaryEl = document.getElementById('guardrails-summary');
    if (gr && grSummaryEl) {
        renderStatCards(grSummaryEl, [
            { label: 'Ends', value: gr.value, tone: gr.tone },
            ...(gr.finalWithdrawal ? [{ label: 'Withdrawal', value: `${formatCompactCurrency(gr.finalWithdrawal)}/yr`,
              title: 'Annual withdrawal in the final simulated year' }] : []),
            { label: 'Cuts', value: String(gr.cuts), tone: gr.cuts ? 'warn' : undefined,
              title: 'Preservation events: spending reduced to protect the portfolio' },
            { label: 'Raises', value: String(gr.raises), tone: gr.raises ? 'good' : undefined,
              title: 'Prosperity events: spending increased when the plan ran ahead' },
            { label: 'Horizon', value: gr.horizon },
        ]);
    }
    if (gr && outcomeStrip) {
        outcomeStrip.guardrails = gr;
        outcomeStrip.stale = { ...outcomeStrip.stale, guardrails: false };
    }
}

async function doMonteCarlo() {
    if (!appState.portfolio?.firstDateInt) return;
    mcModule ??= await import('./monte-carlo.js');
    const withGuardrails = document.getElementById('mc-with-guardrails')?.checked;
    // Phase markers are applied on every paint — each interim fan and the
    // final — via the onRender hook.
    const applyMarkers = (chart) => {
        chart.options.plugins.dateMarkers = { markers: buildSimulationMarkers(chart, mcModule.getMonteCarloResults()?.labels) };
        chart.update('none');
    };
    const btn = document.getElementById('btn-run-mc');
    btn.dataset.simState = 'running';
    btn.innerHTML = '&#9208; Pause';
    // Compute runs in a module Worker; the promise resolves after the final
    // render (a paused run holds here until resumed). On worker failure the
    // container already shows the error message.
    const chart = await mcModule.runMonteCarlo(
        appState.portfolio.modelAssets, mcContainer, 1000,
        withGuardrails ? getGuardrailParams() : null,
        global_getRetirementDateInt(displayConfig()),
        false, appState.lifeEvents, applyMarkers, appState.projDollarMode
    ).catch(() => null);
    btn.dataset.simState = 'idle';
    btn.innerHTML = '&#9654; Run';

    // Plan summary in the section footer — only from a run that completed
    // (a failed run would otherwise show the previous run's cached numbers).
    syncMonteCarloSummary(chart ? mcModule.getMonteCarloResults() : null);
}

async function doGuardrails() {
    if (!appState.portfolio?.firstDateInt) return;
    guardrailsModule ??= await import('./guardrails.js');
    // Phase markers are applied via the onRender hook, which fires after the
    // chart paints. Compute runs in the shared simulation worker; on failure
    // the container already shows the error message.
    const applyMarkers = (chart) => {
        chart.options.plugins.dateMarkers = { markers: buildSimulationMarkers(chart) };
        chart.update('none');
    };
    const chart = await guardrailsModule.runGuardrails(
        appState.portfolio.modelAssets, guardrailsContainer, getGuardrailParams(),
        global_getRetirementDateInt(displayConfig()), appState.lifeEvents, applyMarkers,
        appState.projDollarMode
    ).catch(() => null);

    // Plan summary in the section footer
    syncGuardrailsSummary(chart ? guardrailsModule.getGuardrailsResults() : null);
}

function syncSpreadsheet() {
    if (!spreadsheetView) return;
    // Collapsed by default: keep the table unmounted while hidden.
    if (!isSectionExpanded('spreadsheet')) {
        _spreadsheetDirty = true;
        if (spreadsheetView.portfolio) spreadsheetView.portfolio = null;
        return;
    }
    _spreadsheetDirty = false;
    spreadsheetView.portfolio = appState.portfolio;
}

async function initVisualizer() {
    if (!appState.portfolio) return;
    // Collapsed by default: build it when it is opened, not on every recalc.
    if (!isSectionExpanded('visualizer')) { _visualizerDirty = true; return; }
    _visualizerDirty = false;
    const { HydraulicVisualizer } = await import('./hydraulic-visualizer.js');
    hydraulicViz = new HydraulicVisualizer('finplan-hydraulic-container');
    hydraulicViz.init(appState.portfolio);
    refreshVisualizer();
}

function refreshVisualizer() {
    if (!hydraulicViz || !appState.portfolio) return;
    const idx = appState.portfolio.firstDateInt
        ? DateInt.diffMonths(appState.portfolio.firstDateInt, DateInt.from(store.selectedYear, store.selectedMonth))
        : -1;
    hydraulicViz.update(idx, isRetiredPhase(), appState.metricName);
}

function renderProjectionKPIs(kpis) {
    projKpis.replaceChildren();
    projKpis.style.display = kpis.length ? '' : 'none';
    for (const tile of kpis) {
        const card = document.createElement('div');
        card.className = 'proj-kpi';
        const label = document.createElement('div');
        label.className = 'proj-kpi-label';
        label.textContent = tile.label;
        const value = document.createElement('div');
        value.className = 'proj-kpi-value';
        value.textContent = tile.value;
        const sub = document.createElement('div');
        sub.className = 'proj-kpi-sub';
        sub.textContent = tile.sub;
        card.append(label, value, sub);
        projKpis.appendChild(card);
    }
}

function renderProjectionDrillPills(drillGroups, activeGroup) {
    projDrillPills.replaceChildren();
    const showPills = drillGroups.length > 1;
    projDrillRow.style.display = showPills ? '' : 'none';
    if (!showPills) return;
    for (const group of drillGroups) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = group.key === activeGroup ? 'proj-pill is-active' : 'proj-pill';
        if (group.color) {
            const dot = document.createElement('span');
            dot.className = 'proj-pill-dot';
            dot.style.background = group.color;
            btn.appendChild(dot);
        }
        btn.appendChild(document.createTextNode(group.label));
        btn.addEventListener('click', () => {
            if (appState.projDrill === group.key) return;
            appState.projDrill = group.key;
            rebuildProjectionCharts();
        });
        projDrillPills.appendChild(btn);
    }
}

function rebuildProjectionCharts() {
    if (!appState.portfolio) return;

    const cursorDateInt = DateInt.from(store.selectedYear, store.selectedMonth);
    projectionData = buildProjectionData(appState.portfolio, {
        view: appState.projView,
        metricName: appState.projMetric,
        drillGroup: appState.projDrill,
        dollarMode: appState.projDollarMode,
        lifeEvents: appState.lifeEvents,
        startAge: global_user_startAge,
        retirementAge: global_user_retirementAge,
        cursorDateInt,
    });
    appState.projDrill = projectionData.drillGroup;

    syncProjectionControls();
    renderProjectionKPIs(projectionData.kpis);
    renderProjectionDrillPills(projectionData.drillGroups, projectionData.drillGroup);

    const cfg = buildProjectionChartConfig(projectionData, {
        onBucketClick: (bucket) => {
            store.setSelectedYearMonth(bucket.year, bucket.month);
        },
    });

    if (projectionChart) projectionChart.destroy();
    projectionChart = new Chart(projCanvas, cfg);
}

function buildSimulationMarkers(chart, fullLabels) {
    if (!chart?.data?.labels) return [];
    // Use full (unthinned) labels for index lookup when available
    const labels = fullLabels || chart.data.labels;
    const markers = [];

    // Accumulate line (if visible)
    if (global_user_startAge < global_user_retirementAge) {
        const accEvent = appState.lifeEvents.find(ev => ev.type === 'accumulate');
        if (accEvent) {
            const accLabel = `Jan ${accEvent.triggerDateInt.year}`;
            const accIdx = labels.indexOf(accLabel);
            if (accIdx >= 0) markers.push({ index: accIdx, color: '#0F6E56', label: 'Accumulate' });
        }
    }

    // Retire line is already drawn by the simulation chart's
    // retirementLinePlugin, so skip it here to avoid double-drawing.

    // Cursor
    const cursorLabel = `${MONTH_NAMES[store.selectedMonth - 1]} ${store.selectedYear}`;
    const cursorIdx = labels.indexOf(cursorLabel);
    if (cursorIdx >= 0) markers.push({ index: cursorIdx, color: '#111827', label: '\u25BC' });

    return markers;
}

function updateProjectionCursor() {
    if (!appState.portfolio) return;
    if (projectionChart && projectionData?.buckets?.length) {
        const cursorDateInt = DateInt.from(store.selectedYear, store.selectedMonth);
        const markers = buildProjectionMarkers(appState.portfolio, projectionData.buckets, {
            lifeEvents: appState.lifeEvents,
            startAge: global_user_startAge,
            retirementAge: global_user_retirementAge,
            cursorDateInt,
        });
        projectionChart.options.plugins.dateMarkers = { markers };
        projectionChart.update('none');
    }

    // Simulation charts — null-safe through the lazy module refs: if a
    // module was never loaded, its chart can't exist either.
    const mcChart = mcModule?.getMonteCarloChart();
    if (mcChart) {
        mcChart.options.plugins.dateMarkers = { markers: buildSimulationMarkers(mcChart, mcModule.getMonteCarloResults()?.labels) };
        mcChart.update('none');
    }
    const grChart = guardrailsModule?.getGuardrailsChart();
    if (grChart) {
        grChart.options.plugins.dateMarkers = { markers: buildSimulationMarkers(grChart) };
        grChart.update('none');
    }
}



// ── Timeline ────────────────────────────────────────────────

function updateTimeline() {
    if (!timeline) return;
    timeline.startAge = global_user_startAge;
    timeline.retirementAge = global_user_retirementAge;
    timeline.finishAge = global_user_finishAge;
    timeline.lifeEvents = appState.lifeEvents;
    timeline.portfolio = appState.portfolio;
    timeline.metricName = appState.metricName;
    timeline.dollarMode = appState.projDollarMode;
}

// ── Asset List Events ───────────────────────────────────────

function connectAssetListEvents() {
    assetList.addEventListener('edit-asset', (ev) => {
        openEditAssetModal(ev.detail.modelAsset);
    });

    assetList.addEventListener('view-asset', (ev) => {
        openViewAssetModal(ev.detail.modelAsset);
    });

    assetList.addEventListener('show-transfers', (ev) => {
        showPopupTransfers(ev.detail.modelAsset.id);
    });

    assetList.addEventListener('show-one-times', (ev) => {
        showOneTimeModal(ev.detail.modelAsset);
    });

    assetList.addEventListener('quick-start', (ev) => {
        const profile = ev.detail?.profile;
        if (profile) {
            loadQuickStartProfile(profile);
        } else {
            // Fallback: default Mid Career
            assetList.modelAssets = bindForEditing(quickStartAssets());
            appState.lifeEvents = quickStartLifeEvents();
            calculate();
        }
    });

    assetList.addEventListener('remove-asset', (ev) => {
        const removed = ev.detail.modelAsset;
        const before = assetList.modelAssets || [];
        const remaining = before.filter(a => a !== removed);
        assetList.modelAssets = bindForEditing(remaining);
        if (remaining.length < before.length) trackAssetRemoved(removed);
        calculate();
    });

    assetList.addEventListener('select-asset', (ev) => {
        // Toggle highlight (for future chart highlight support)
        assetList.highlightId = ev.detail.modelAsset.id;
    });

    assetList.addEventListener('group-toggle', (ev) => {
        const group = ev.detail.group;
        if (expandedGroups.has(group)) expandedGroups.delete(group);
        else expandedGroups.add(group);
        assetList.expandedGroups = new Set(expandedGroups);
    });

    flowsView.addEventListener('edit-transfers', (ev) => {
        showPopupTransfers(ev.detail.assetId, phaseSetting(ev.detail.phaseId, ev.detail.assetId));
    });
}

// ── Asset Form ──────────────────────────────────────────────

function connectAssetFormModal() {
    assetFormModal.addEventListener('save-asset', (ev) => {
        const { modelAsset: newAsset, mode } = ev.detail;
        if (mode === 'create') {
            // Future real estate purchases route through the funding modal
            if (InstrumentType.isRealEstate(newAsset.instrument)
                && newAsset.startDateInt.isAfter(DateInt.today())) {
                pendingFundingAsset = newAsset;
                fundingModal.mode = 'create';
                fundingModal.fundingConfig = null;
                fundingModal.modelAssets = assetList.modelAssets || [];
                fundingModal.purchasePrice = newAsset.startCurrency.amount;
                fundingModal.startDate = newAsset.startDateInt.toHTML();
                fundingModal.open = true;
                return;
            }
            assetList.modelAssets = bindForEditing([...(assetList.modelAssets || []), newAsset]);
            trackAssetAdded(newAsset);
        } else if (mode === 'edit' && editingModelAsset) {
            applyAssetFormEdit(editingModelAsset, newAsset);
            trackAssetModified(editingModelAsset);
            editingModelAsset = null;
        }
        calculate();
    });
}

function openCreateAssetModal(preselectedInstrument, preselectedStartDate, preselectedStartValue) {
    assetFormModal.mode = 'create';
    assetFormModal.modelAsset = null;
    assetFormModal.birthYear = appState.editingConfig?.birthYear ?? null;
    assetFormModal.otherNames = (assetList.modelAssets || []).map(a => a.displayName);
    assetFormModal.preselectedInstrument = preselectedInstrument || null;
    assetFormModal.preselectedStartDate = preselectedStartDate || null;
    assetFormModal.preselectedStartValue = preselectedStartValue || null;
    assetFormModal.open = true;
}

function openEditAssetModal(modelAsset) {
    editingModelAsset = modelAsset;
    assetFormModal.mode = 'edit';
    assetFormModal.modelAsset = modelAsset;
    assetFormModal.birthYear = appState.editingConfig?.birthYear ?? null;
    assetFormModal.otherNames = (assetList.modelAssets || [])
        .filter(a => a !== modelAsset).map(a => a.displayName);
    assetFormModal.open = true;
}

// ── Asset View Modal (read surface) ─────────────────────────

function openViewAssetModal(modelAsset) {
    const dateInt = DateInt.from(store.selectedYear, store.selectedMonth);
    const firstDateInt = appState.portfolio?.firstDateInt ?? null;
    assetViewModal.modelAsset = modelAsset;
    // Siblings let the modal name which account settled this asset's tax
    assetViewModal.modelAssets = appState.portfolio?.modelAssets ?? [];
    assetViewModal.firstDateInt = firstDateInt;
    assetViewModal.atDateInt = dateInt;
    assetViewModal.historyIndex = firstDateInt
        ? DateInt.diffMonths(firstDateInt, dateInt)
        : -1;
    assetViewModal.open = true;
}

// ── Funding Modal ───────────────────────────────────────────

function connectFundingModal() {
    fundingModal.addEventListener('funding-confirmed', (ev) => {
        // Updating a purchase's funding source from the edit form: only the
        // source ID and display name change; purchase type, down payment, and
        // any linked mortgage remain untouched.
        if (ev.detail.mode === 'edit' && editingFundingAsset) {
            const asset = editingFundingAsset;
            editingFundingAsset = null;
            asset.fundingConfig = { ...asset.fundingConfig,
                sourceId: ev.detail.sourceId, sourceDisplayName: ev.detail.sourceDisplayName };
            // The open edit form shows its own object's funding; keep it in step.
            if (assetFormModal.modelAsset && assetFormModal.modelAsset !== asset) {
                assetFormModal.modelAsset.fundingConfig = asset.fundingConfig;
            }
            assetFormModal.requestUpdate();
            calculate();
            return;
        }
        if (!pendingFundingAsset) return;
        const asset = pendingFundingAsset;
        pendingFundingAsset = null;

        // Attach funding config and save the real estate asset. `mode` says
        // which dialog sent it, and is not part of the plan.
        const { mode, ...fundingConfig } = ev.detail;
        asset.fundingConfig = fundingConfig;
        assetList.modelAssets = bindForEditing([...(assetList.modelAssets || []), asset]);
        trackAssetAdded(asset);

        // Chain: if down payment, open pre-filled mortgage form for the remaining balance
        if (asset.fundingConfig.purchaseType === 'downPayment') {
            const remaining = 100 - asset.fundingConfig.downPaymentPercent;
            const mortgageAmount = asset.startCurrency.amount * (remaining / 100);
            setTimeout(() => openCreateAssetModal('mortgage', asset.startDateInt.toHTML(), -mortgageAmount), 100);
        }
        calculate();
    });

    fundingModal.addEventListener('funding-cancelled', () => {
        pendingFundingAsset = null;
        editingFundingAsset = null;
    });
}

// ── Transfer Modal ──────────────────────────────────────────

function connectTransferModal() {
    transferModal.addEventListener('save-transfers', (ev) => {
        const { assetId, fundTransfers } = ev.detail;
        const activePhase = transferPhase ?? appState.lifeEvents[appState.phaseIndex] ?? appState.lifeEvents[0];
        if (activePhase && assetId) {
            activePhase.phaseTransfers[assetId] = fundTransfers.map(ft => ft.toJSON());
        }
        calculate();
    });
}

/** The life event the open transfer modal edits: saved back to the one it showed. */
let transferPhase = null;

/**
 * Find the life event that governs an asset's transfer rules during `phaseId`.
 * If that phase has no explicit entry for the asset, walk backward to the most
 * recent earlier phase that does (phases inherit earlier rules when omitted).
 * Both `phaseId` and `id` are plan IDs; returns null if `phaseId` is not found.
 */
function phaseSetting(phaseId, id) {
    let i = appState.lifeEvents.findIndex((e) => e.id === phaseId);
    if (i < 0) return null;
    while (i > 0 && !(id in (appState.lifeEvents[i].phaseTransfers ?? {}))) i--;
    return appState.lifeEvents[i];
}

/** Open the transfer modal for the asset with this id (plan-ids.js). */
function showPopupTransfers(assetId, phase = null) {
    const activePhase = phase ?? appState.lifeEvents[appState.phaseIndex] ?? appState.lifeEvents[0];
    transferPhase = activePhase;
    transferModal.currentAssetId = assetId;
    transferModal.modelAssets = assetList.modelAssets || [];
    transferModal.phaseTransfers = activePhase?.phaseTransfers ?? {};
    transferModal.portfolio = appState.portfolio;
    transferModal.open = true;
}

// ── One-Time Modal ─────────────────────────────────────────

function connectOneTimeModal() {
    oneTimeModal.addEventListener('save-one-times', (ev) => {
        const { assetId, oneTimeEvents } = ev.detail;
        const asset = (assetList.modelAssets || []).find(a => a.id === assetId);
        if (asset) {
            asset.oneTimeEvents = oneTimeEvents;
        }
        calculate();
    });

    assetFormModal.addEventListener('open-one-times', (ev) => {
        showOneTimeModal(ev.detail.modelAsset);
    });

    assetFormModal.addEventListener('open-funding', (ev) => {
        // The plan's own asset, by id: the one a save writes back.
        const shown = ev.detail.modelAsset;
        const asset = (assetList.modelAssets || []).find((a) => a.id === shown?.id) ?? shown;
        if (!asset?.fundingConfig) return;
        editingFundingAsset = asset;
        fundingModal.mode = 'edit';
        fundingModal.fundingConfig = asset.fundingConfig;
        fundingModal.modelAssets = (assetList.modelAssets || []).filter((a) => a.id !== asset.id);
        fundingModal.purchasePrice = asset.startCurrency.amount;
        fundingModal.startDate = asset.startDateInt.toHTML();
        fundingModal.open = true;
    });
}

function showOneTimeModal(modelAsset) {
    oneTimeModal.modelAsset = modelAsset;
    oneTimeModal.defaultDate = DateInt.from(store.selectedYear, store.selectedMonth).toHTML();
    oneTimeModal.open = true;
}

// ── Chart fullscreen ─────────────────────────────────────────

function connectChartExpandButtons() {
    const slots = [
        { btnId: 'btn-proj-expand', slotId: 'finplan-proj-slot' },
    ];
    for (const { btnId, slotId } of slots) {
        const btn = document.getElementById(btnId);
        const slot = document.getElementById(slotId);
        btn.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const isFullscreen = slot.classList.toggle('chart-fullscreen');
            btn.textContent = isFullscreen ? '✕' : '⛶';
            btn.title = isFullscreen ? 'Exit fullscreen' : 'Fullscreen';
            projectionChart?.resize();
        });
    }
    document.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Escape') return;
        for (const { btnId, slotId } of slots) {
            const slot = document.getElementById(slotId);
            if (slot.classList.contains('chart-fullscreen')) {
                slot.classList.remove('chart-fullscreen');
                document.getElementById(btnId).textContent = '⛶';
                document.getElementById(btnId).title = 'Fullscreen';
                projectionChart?.resize();
            }
        }
    });
}

// ── Persistence ─────────────────────────────────────────────

/**
 * Save the plan on screen as the active scenario, with the settings and
 * guardrail parameters in force. Writes nothing while the plan on screen is a
 * shared one opened without saving (scenario-store.js).
 */
function saveLocalData() {
    // calculate() has normally done this; a save never writes a plan that is not
    // prepared.
    preparePlan(assetList.modelAssets || [], appState.lifeEvents);
    saveScenario(appState.storyArc, appState.storyName, {
        assets: assetList.modelAssets || [],
        lifeEvents: appState.lifeEvents.map(e => e.toJSON()),
        guardrails: getGuardrailParams(),
    });
}

// ── Scenario Management ──────────────────────────────────────

/**
 * Rebuild the scenario menu (heading chip dropdown): one row per scenario
 * with its cached preview curve, title, note, and end value. The active row
 * carries edit/delete actions; the menu footer adds "+ New scenario".
 * Also refreshes the chip label.
 */
function loadScenarioList() {
    // A shared plan opened without saving is on screen instead of a scenario:
    // the chip says so, no row is active, and every row leads back.
    const unsaved = unsavedPlan();
    const storyNames = util_loadStoryNames(appState.storyArc);

    // Ensure current appState.storyName is in the list. Not under an unsaved
    // plan, which writes nothing; a viewer with no scenarios sees no rows.
    if (storyNames.length === 0 && !unsaved) {
        storyNames.push(appState.storyName);
        util_ensureStoryNames(appState.storyArc, appState.storyName);
    }

    const activeMeta = util_loadLocalScenarioMeta(appState.storyArc, appState.storyName);
    scenarioChipName.textContent = unsaved
        ? `${unsaved.title} · not saved`
        : activeMeta?.title || appState.storyName;
    scenarioChip.classList.toggle('is-unsaved', !!unsaved);
    scenarioChip.title = unsaved
        ? 'Not saved. Save it from this menu, or pick a scenario to go back to it.'
        : 'Switch scenario';

    scenarioMenu.innerHTML = '';
    for (const name of storyNames) {
        const meta = util_loadLocalScenarioMeta(appState.storyArc, name);
        const preview = util_loadLocalScenarioPreview(appState.storyArc, name);
        const isActive = !unsaved && name === appState.storyName;

        const row = document.createElement('div');
        row.className = 'scenario-menu-item' + (isActive ? ' active' : '');
        row.setAttribute('role', 'menuitem');

        const spark = document.createElement('span');
        spark.className = 'scenario-menu-spark';
        spark.innerHTML = buildScenarioPreviewSvg(preview);
        row.appendChild(spark);

        const text = document.createElement('span');
        text.className = 'scenario-menu-text';
        const nameEl = document.createElement('span');
        nameEl.className = 'scenario-menu-name';
        nameEl.textContent = meta?.title || name;
        const noteEl = document.createElement('span');
        noteEl.className = 'scenario-menu-note';
        const endLabel = preview?.end != null ? `ends ${formatCompactCurrency(preview.end)}` : '';
        noteEl.textContent = [meta?.note || '', endLabel].filter(Boolean).join(' · ');
        noteEl.title = noteEl.textContent;
        text.appendChild(nameEl);
        text.appendChild(noteEl);
        row.appendChild(text);

        if (isActive) {
            const edit = document.createElement('button');
            edit.className = 'scenario-menu-action';
            edit.textContent = '✏️';
            edit.title = 'Edit scenario';
            edit.addEventListener('click', (e) => {
                e.stopPropagation();
                closeScenarioMenu();
                openScenarioPopup('edit');
            });
            row.appendChild(edit);

            if (storyNames.length > 1) {
                const del = document.createElement('button');
                del.className = 'scenario-menu-action danger';
                del.textContent = '🗑️';
                del.title = 'Delete scenario';
                del.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const label = meta?.title || name;
                    if (confirm(`Delete scenario "${label}"?`)) {
                        closeScenarioMenu();
                        deleteScenario(name);
                    }
                });
                row.appendChild(del);
            }
        }

        row.addEventListener('click', () => {
            closeScenarioMenu();
            if (!isActive) switchScenario(name);
        });

        scenarioMenu.appendChild(row);
    }

    const footerButton = (label, onClick) => {
        const btn = document.createElement('button');
        btn.className = 'scenario-menu-new';
        btn.textContent = label;
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            closeScenarioMenu();
            onClick();
        });
        scenarioMenu.appendChild(btn);
    };
    if (unsaved) {
        footerButton('＋ Save as scenario', () => openScenarioPopup('save'));
        footerButton('Close without saving', () => leaveUnsavedPlan());
    } else {
        footerButton('＋ New scenario', () => openScenarioPopup('create'));
    }
}

/** Tiny polyline preview for a scenario menu row (cached series or flat placeholder). */
function buildScenarioPreviewSvg(preview, W = 64, H = 18) {
    const PAD = 2;
    const series = preview?.series;
    if (!series || series.length < 2) {
        return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">
            <line x1="${PAD}" y1="${H / 2}" x2="${W - PAD}" y2="${H / 2}"
                stroke="#e5e7eb" stroke-width="1.5" stroke-linecap="round" /></svg>`;
    }

    let min = Infinity, max = -Infinity;
    for (const v of series) {
        if (v < min) min = v;
        if (v > max) max = v;
    }
    const range = max - min || 1;

    const points = [];
    for (let k = 0; k < series.length; k++) {
        const x = PAD + (k / (series.length - 1)) * (W - 2 * PAD);
        const y = H - PAD - ((series[k] - min) / range) * (H - 2 * PAD);
        points.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    }

    // Color: green if ended higher, red if lower
    const color = series[series.length - 1] >= series[0] ? '#43e97b' : '#ff6b6b';

    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">
        <polyline points="${points.join(' ')}"
            fill="none" stroke="${color}" stroke-width="1.5"
            stroke-linejoin="round" stroke-linecap="round" opacity="0.8" /></svg>`;
}

/**
 * Cache the active scenario's preview curve (downsampled total net worth)
 * so the scenario menu can draw every scenario without re-simulating it.
 * Called after each recalculation.
 */
function cacheScenarioPreview() {
    if (!appState.portfolio) return;

    // Build total portfolio value history (always 'value', independent of the viewing metric)
    const assets = appState.portfolio.modelAssets;
    let histLen = 0;
    for (const a of assets) {
        const h = a.getHistory?.('value');
        if (h && h.length > histLen) histLen = h.length;
    }
    if (histLen < 2) return;

    const PREVIEW_POINTS = 48;
    const step = Math.max(1, Math.floor(histLen / PREVIEW_POINTS));
    const series = [];
    for (let i = 0; i < histLen; i += step) {
        let total = 0;
        for (const a of assets) {
            const h = a.getHistory?.('value');
            if (h && i < h.length) total += h[i];
        }
        series.push(Math.round(total));
    }
    // Always include the final month so the end value is exact
    let endTotal = 0;
    for (const a of assets) {
        const h = a.getHistory?.('value');
        if (h && histLen - 1 < h.length) endTotal += h[histLen - 1];
    }
    if ((histLen - 1) % step !== 0) series.push(Math.round(endTotal));

    // Not under an unsaved plan, whose curve would replace the active row's.
    saveScenarioPreview(appState.storyArc, appState.storyName, {
        series,
        end: Math.round(endTotal),
        ts: Date.now(),
    });
}

function switchScenario(storyName) {
    if (unsavedPlan()) {
        // Leaving a shared plan nobody saved. Nothing of it is kept; even the
        // scenario it was opened over is switched to, not skipped as current.
        closeUnsaved();
    } else {
        if (storyName === appState.storyName) return;

        // Save current scenario before switching
        saveLocalData();
    }

    // Switch, onto the scenario's own settings. Its plan and guardrail
    // parameters come with loadLocalData().
    appState.storyName = storyName;
    restoreScenarioSettings(appState.storyArc, storyName);
    showSettingsInForce();

    // Load data and recalculate
    loadLocalData();
    loadScenarioList();
}

function createScenario(title, note, copyData = true) {
    // Save current scenario first, so a copy is of the plan on screen.
    saveLocalData();

    // Generate a unique story name key from timestamp
    const newStoryName = util_YYYYmm() + '-' + Date.now().toString(36);

    // A copy is the whole active scenario, its phase rules included; an empty
    // one starts on the settings in force.
    addScenario(appState.storyArc, newStoryName, { copyFrom: copyData ? appState.storyName : null });

    util_saveLocalScenarioMeta(appState.storyArc, newStoryName, { title, note });

    appState.storyName = newStoryName;

    loadScenarioList();
    loadLocalData();
}

function deleteScenario(storyName) {
    const storyNames = util_loadStoryNames(appState.storyArc);
    if (storyNames.length <= 1) return; // Never delete last scenario

    util_deleteScenario(appState.storyArc, storyName);

    // Switch to first remaining scenario, on its own settings
    const remaining = util_loadStoryNames(appState.storyArc);
    appState.storyName = remaining[0] || util_YYYYmm();
    restoreScenarioSettings(appState.storyArc, appState.storyName);
    showSettingsInForce();

    loadScenarioList();
    loadLocalData();
}

/**
 * Show the settings in force wherever they appear, after they change all at
 * once: the settings row, the guardrail editor, the Quick Start cards (one set
 * per filing status) and the backtest caption.
 */
function showSettingsInForce() {
    syncGlobalsToSettings();
    syncGuardrailsToDOM();
    renderQuickStartProfiles();
    updateSimDataModeUI();
}

/**
 * Read a shared portfolio out of the URL — fragment first, query second.
 *
 * Links carry the payload in `#portfolio=`, which the browser never sends to
 * the server (see share-link.js). Older `?portfolio=` links are still read.
 */
function loadSharedPortfolio() {
    const compressed = sharePayloadParamFrom(window.location.search, window.location.hash);
    if (!compressed) return false;

    try {
        // Even if decoding fails, still open the import dialog with an error
        // message rather than silently leaving the previous plan on screen.
        const decoded = decodeSharePayload(compressed);
        const data = decoded ?? {};

        // Show import popup with sender's info. Links carry `name`; the older
        // `portfolioName` is accepted too.
        const titleInput = document.getElementById('import-title-input');
        const noteInput = document.getElementById('import-note-input');
        titleInput.value = data.name || data.portfolioName || 'Shared Portfolio';
        noteInput.value = data.note || '';

        // A link minted by the MCP server carries the run it came from. Saying
        // so here is the cheapest possible answer to "are the report and the app
        // looking at the same plan?" — both name the same handle, or they do not.
        setImportDialogRun(data.handle);

        const { plan, problem } = readPendingImport(decoded);
        _pendingImport = plan ?? null;
        showImportProblem(problem);

        const popup = document.getElementById('popupImportPortfolio');
        popup.classList.remove('hidden');
        popup.style.display = 'flex';

        // Clean URL without reloading — pathname alone drops both the query and
        // the fragment, so a reload does not re-offer the same import.
        window.history.replaceState({}, '', window.location.pathname);
        return true;
    } catch (e) {
        console.error('Failed to load shared portfolio:', e);
        return false;
    }
}

/**
 * Which run an imported plan came from.
 *
 * Provenance, not a live identity: the handle is a content address over the
 * plan, so after an edit it no longer describes what is on screen, but it stays
 * true about where the plan came from. Hence "from run", and no recomputing.
 *
 * Two surfaces, set at different moments. The dialog line describes the offer,
 * before the user decides. The badge describes the plan on screen, so it is set
 * only once the import happens.
 */
function setImportDialogRun(handle) {
    const line = document.getElementById('import-run-provenance');
    if (!line) return;
    line.textContent = handle
        ? `Simulated as ${handle} — the same run the report describes.` : '';
    line.hidden = !handle;
}

function setImportedRunBadge(handle) {
    const badge = document.getElementById('importedRunBadge');
    if (!badge) return;
    badge.textContent = handle ? `from run ${handle}` : '';
    badge.hidden = !handle;
}

/**
 * The plan a decoded link opens, or the reason it cannot be opened.
 *
 * Runs when the link arrives, so the dialog says why before anyone chooses
 * Open, and nothing has been applied. `decoded` is null for a link with no
 * readable payload, which is usually one cut short in transit.
 */
function readPendingImport(decoded) {
    if (!decoded) {
        return { problem: 'Nothing could be read from the link; it may have been cut short '
            + 'when it was copied or sent.' };
    }
    try {
        return { plan: readSharedPlan(decoded) };
    } catch (e) {
        console.warn('Shared portfolio cannot be opened:', e);
        return { problem: e.message };
    }
}

/**
 * Say in the import dialog why its link cannot be opened, or clear the line.
 * With a problem only Dismiss is left, which returns to the user's own plan
 * untouched.
 */
function showImportProblem(problem) {
    const line = document.getElementById('import-problem');
    if (line) {
        line.textContent = problem ? `This plan can't be opened. ${problem}` : '';
        line.hidden = !problem;
    }
    document.getElementById('btn-import-open').disabled = !!problem;
    document.getElementById('btn-import-save').disabled = !!problem;
}

/**
 * Apply a decoded shared plan returned by `readSharedPlan`.
 *
 * When `persist` is true ("Open & Save"), creates a new saved scenario with
 * the shared plan's settings. When false ("Open"), shows the plan in memory
 * without writing to localStorage until the user saves or closes it via the
 * scenario menu (see scenario-store.js).
 */
function applyImportedPortfolio(plan, persist) {
    setImportedRunBadge(plan.handle);
    const title = document.getElementById('import-title-input').value || 'Shared Portfolio';
    const note = document.getElementById('import-note-input').value || '';

    // Enter or exit unsaved-plan mode before applying settings: when viewing
    // without saving, settings stay in memory instead of overwriting localStorage.
    if (persist) closeUnsaved();
    else openUnsaved({ title, note });

    applySharedSettings(plan);
    showSettingsInForce();

    // Load life events
    appState.lifeEvents = plan.lifeEvents ?? ModelLifeEvent.defaultTimeline(
        global_user_startAge, global_user_retirementAge
    );

    // Migration: copy legacy per-asset transfers to accumulate phase
    const assets = plan.modelAssets;
    const accEvent = appState.lifeEvents.find(e => LifeEventType.isAccumulation(e.type));
    if (accEvent && Object.keys(accEvent.phaseTransfers).length === 0) {
        for (const asset of assets) {
            if (asset.fundTransfers?.length > 0) {
                accEvent.phaseTransfers[asset.displayName] = asset.fundTransfers.map(ft => ft.toJSON());
            }
        }
    }

    // Anchors the editor on the imported plan, and rebinds the life events
    // set above — they arrive first here so the migration can reach them.
    assetList.modelAssets = bindForEditing(assets);

    if (persist) addScenarioForPlanOnScreen(title, note);
    calculate();
}

/**
 * Make the plan on screen a new scenario, and the active one. The settings in
 * force become its own when calculate() saves it.
 */
function addScenarioForPlanOnScreen(title, note) {
    const storyName = util_YYYYmm() + '-' + Date.now().toString(36);
    util_ensureStoryNames(appState.storyArc, storyName);
    util_saveLocalScenarioMeta(appState.storyArc, storyName, { title, note });
    appState.storyName = storyName;
}

/**
 * Save a Test Bench result as a new scenario, and switch to it: the plan on
 * screen, with its life events, guardrail parameters and settings, and every
 * monthly expense at the solved level. A routing test's result also carries
 * the life events with its routing written in, which replace the ones on
 * screen: transfer percentages change, and no account or phase is added or
 * removed. The scenario it was solved from is saved first and left as it was.
 */
function saveSpendingAsScenario(title, note, factor, routedLifeEvents = null) {
    if (unsavedPlan() || !Number.isFinite(factor)) return;
    saveLocalData();
    const solved = solvedAssets(assetList.modelAssets || [], factor);
    // Before the assets: binding them for editing rebinds the life events.
    if (routedLifeEvents) appState.lifeEvents = routedLifeEvents.map(ModelLifeEvent.fromJSON);
    assetList.modelAssets = bindForEditing(membrane_rawDataToModelAssets(solved));
    // The life events and settings on screen stay, and calculate() saves
    // them with the new scenario.
    addScenarioForPlanOnScreen(title, note);
    calculate();
}

/** Save the unsaved plan on screen, edits and all, as a new scenario. */
function saveUnsavedAsScenario(title, note) {
    // Its settings are stored as the ones in force, then saved with it.
    closeUnsaved({ keep: true });
    addScenarioForPlanOnScreen(title, note);
    calculate();
}

/** Close the unsaved plan on screen, back to the scenario it was opened over. */
function leaveUnsavedPlan() {
    closeUnsaved();
    showSettingsInForce();
    openLocalStory();
}
