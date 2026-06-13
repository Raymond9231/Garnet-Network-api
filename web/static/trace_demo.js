let traceData = null;
let focusedTraceData = null;
let overallTraceData = null;
let intervalEvents = [];
let activeEvents = [];
let currentIndex = 0;
let playTimer = null;
let traceViewMode = "focused";
let systemHeatMode = "overlay";
let selectedFlitKey = "";
let topologyMode = "auto";
let topology = null;
let selectedChipletId = "";
let selectedRouterId = "";
let flitCatalog = new Map();
let aggregateHeat = null;
let intervalBands = [];
let traceControlsInitialized = false;
let eventListWindowStart = 0;
let eventListWindowEnd = 0;
let stateCheckpoints = [];
let thermalScaleCache = null;
let pendingSliderFrame = null;
let focusedIntervalKey = "0-10000";
let focusedSourceChiplet = "";
let focusedDestChiplet = "";
const TRACE_INTERVAL_BUCKET_TICKS = 10000;
const LINK_RECENT_WINDOW_TICKS = 3000;
const EVENT_LIST_WINDOW_RADIUS = 180;
const EVENT_LIST_FULL_RENDER_LIMIT = 500;
const STATE_CHECKPOINT_INTERVAL = 120;
const DEFAULT_TRACE_RUN = "garnet_two_4x4_mesh_mixed_flow";
const TRACE_QUERY = new URLSearchParams(window.location.search);
const QUERY_TRACE_RUN = TRACE_QUERY.get("run");
const QUERY_PROJECT = TRACE_QUERY.get("project");
let selectedProjectName = "";
let selectedRunName = "";
let traceRunEntries = [];

async function loadTraceDemo() {
  const projectsResponse = await fetch("/api/projects");
  const projectsPayload = await projectsResponse.json();
  const projects = projectsPayload.projects || [];

  selectedProjectName =
    QUERY_PROJECT || (projects.includes("2chip2ring") ? "2chip2ring" : projects[0] || "");
  let entries = await fetchTraceRunsForProject(selectedProjectName);
  if (!entries.length && !QUERY_PROJECT) {
    for (const project of projects) {
      const candidateEntries = await fetchTraceRunsForProject(project);
      if (candidateEntries.length) {
        selectedProjectName = project;
        entries = candidateEntries;
        break;
      }
    }
  }
  const refs = entries.map((entry) => entry.ref);
  selectedRunName = resolveInitialRunSelection(QUERY_TRACE_RUN, refs);

  populateTraceSourceSelects(projects, entries);
  if (!selectedRunName) {
    document.getElementById("trace-summary").textContent = "No trace logs available for the selected topology.";
    return;
  }
  await loadSelectedTraceData();
}

async function fetchTraceRunsForProject(projectName) {
  const query = projectName ? `?project=${encodeURIComponent(projectName)}` : "";
  const runsResponse = await fetch(`/api/trace-runs${query}`);
  const runsPayload = await runsResponse.json();
  traceRunEntries = runsPayload.entries || (runsPayload.runs || []).map((run) => ({
    ref: run,
    label: formatTraceRunLabel(run),
    status: "warn",
    message: "Trace metadata is unavailable.",
    path: "",
    source_kind: run.startsWith("project::") ? "project" : "published",
    unknown_routers: [],
  }));
  return traceRunEntries;
}

function resolveInitialRunSelection(queryRun, refs) {
  if (queryRun && refs.includes(queryRun)) {
    return queryRun;
  }
  if (queryRun) {
    const publishedRef = `run::${queryRun}`;
    if (refs.includes(publishedRef)) {
      return publishedRef;
    }
    const projectRef = `project::${queryRun}`;
    if (refs.includes(projectRef)) {
      return projectRef;
    }
  }
  return refs[0] || "";
}

async function loadSelectedTraceData() {
  const runName = selectedRunName || DEFAULT_TRACE_RUN;
  const query = new URLSearchParams({
    run: runName,
    mode: "focused",
  });
  if (selectedProjectName) {
    query.set("project", selectedProjectName);
  }
  const traceResponse = await fetch(`/api/trace-demo?${query.toString()}`);
  const tracePayload = await traceResponse.json();
  if (!traceResponse.ok) {
    throw new Error(tracePayload.error || "Failed to load trace demo");
  }

  focusedTraceData = normalizeTraceData(tracePayload);
  overallTraceData = null;
  traceData = focusedTraceData;
  flitCatalog = buildFlitCatalog(focusedTraceData.events);
  if (tracePayload.topology) {
    topology = normalizeCustomTopology(tracePayload.topology);
  } else if (selectedProjectName) {
    const topologyResponse = await fetch(
      `/api/project-visualization-topology?project=${encodeURIComponent(selectedProjectName)}`
    );
    const topologyPayload = await topologyResponse.json();
    if (!topologyResponse.ok) {
      throw new Error(topologyPayload.error || "Failed to load project visualization topology");
    }
    topology = normalizeCustomTopology(topologyPayload.topology);
  } else {
    topology = autoMeshTopology(focusedTraceData.mesh_rows, focusedTraceData.mesh_cols);
  }
  selectedChipletId =
    topology && topology.chiplets && topology.chiplets.length
      ? topology.chiplets[0].id
      : "";
  selectedRouterId = firstRouterForChiplet(selectedChipletId);
  resetFocusedFilterDefaults();
  selectedFlitKey = traceData.summary.sampled_flits[0] || "";
  if (!traceControlsInitialized) {
    initializeTraceControls();
    traceControlsInitialized = true;
  } else {
    refreshTraceControls();
    rebuildActiveView();
  }
}

async function loadOverallTraceDataIfNeeded() {
  if (overallTraceData) {
    return;
  }
  const runName = selectedRunName || DEFAULT_TRACE_RUN;
  const query = new URLSearchParams({
    run: runName,
    mode: "overall",
  });
  if (selectedProjectName) {
    query.set("project", selectedProjectName);
  }
  const response = await fetch(`/api/trace-demo?${query.toString()}`);
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Failed to load overall trace data");
  }
  overallTraceData = normalizeTraceData(payload);
  flitCatalog = buildFlitCatalog([
    ...focusedTraceData.events,
    ...overallTraceData.events,
  ]);
}

function populateTraceSourceSelects(projects, entries) {
  const projectSelect = document.getElementById("trace-project-select");
  const runSelect = document.getElementById("trace-run-select");
  projectSelect.innerHTML = "";

  if (!projects.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No saved network projects";
    projectSelect.appendChild(option);
  } else {
    projects.forEach((project) => {
      const option = document.createElement("option");
      option.value = project;
      option.textContent = project;
      option.selected = project === selectedProjectName;
      projectSelect.appendChild(option);
    });
  }

  populateRunSelect(runSelect, entries);
  renderTraceRunManager();
}

function populateRunSelect(runSelect, entries) {
  runSelect.innerHTML = "";
  if (!entries.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No trace logs for this topology";
    runSelect.appendChild(option);
  } else {
    entries.forEach((entry) => {
      const option = document.createElement("option");
      option.value = entry.ref;
      option.textContent = `${traceStatusPrefix(entry.status)} ${displayTraceEntryLabel(entry)}`;
      option.selected = entry.ref === selectedRunName;
      runSelect.appendChild(option);
    });
  }
}

function traceStatusPrefix(status) {
  if (status === "ok") return "[OK]";
  if (status === "error") return "[ERROR]";
  return "[WARN]";
}

function displayTraceEntryLabel(entry) {
  if (!entry) {
    return "";
  }
  const prefix = entry.source_kind === "project" ? "project folder" : "published run";
  return `${prefix}: ${entry.label}`;
}

function formatTraceRunLabel(run) {
  const entry = traceRunEntries.find((candidate) => candidate.ref === run);
  if (entry) {
    return displayTraceEntryLabel(entry);
  }
  if (run.startsWith("project::")) {
    return `project folder: ${run.slice("project::".length)}`;
  }
  if (run.startsWith("run::")) {
    return `published run: ${run.slice("run::".length)}`;
  }
  return run;
}

function renderTraceRunManager() {
  const mount = document.getElementById("trace-run-manager");
  if (!mount) {
    return;
  }
  mount.innerHTML = "";
  if (!traceRunEntries.length) {
    mount.textContent = "No trace logs for the selected topology.";
    return;
  }
  traceRunEntries.forEach((entry) => {
    const card = document.createElement("div");
    card.className = `trace-run-card ${entry.status}`;
    if (entry.ref === selectedRunName) {
      card.classList.add("selected");
    }

    const topRow = document.createElement("div");
    topRow.className = "trace-run-card-head";

    const titleWrap = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = displayTraceEntryLabel(entry);
    const badge = document.createElement("span");
    badge.className = `trace-status-badge ${entry.status}`;
    badge.textContent = traceStatusPrefix(entry.status).replace(/[\[\]]/g, "");
    titleWrap.appendChild(title);
    titleWrap.appendChild(document.createTextNode(" "));
    titleWrap.appendChild(badge);

    const actions = document.createElement("div");
    actions.className = "saved-item-actions";
    const selectButton = document.createElement("button");
    selectButton.type = "button";
    selectButton.textContent = "Select";
    selectButton.addEventListener("click", () => {
      selectedRunName = entry.ref;
      document.getElementById("trace-run-select").value = entry.ref;
      renderTraceRunManager();
    });
    actions.appendChild(selectButton);
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.textContent = "Delete";
    deleteButton.addEventListener("click", async () => {
      try {
        await deleteTraceRun(entry.ref);
      } catch (error) {
        document.getElementById("trace-summary").textContent = error.message;
      }
    });
    actions.appendChild(deleteButton);

    topRow.appendChild(titleWrap);
    topRow.appendChild(actions);
    card.appendChild(topRow);

    const message = document.createElement("div");
    message.className = "hint";
    message.textContent = entry.message;
    card.appendChild(message);

    if (entry.unknown_routers?.length) {
      const detail = document.createElement("div");
      detail.className = "trace-run-detail";
      detail.textContent = `Unknown routers: ${entry.unknown_routers.join(", ")}`;
      card.appendChild(detail);
    }

    if (entry.path) {
      const path = document.createElement("div");
      path.className = "trace-run-detail";
      path.textContent = entry.path;
      card.appendChild(path);
    }

    mount.appendChild(card);
  });
}

async function deleteTraceRun(runRef) {
  const response = await fetch("/api/trace-run/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project: selectedProjectName,
      run: runRef,
    }),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error || "Failed to delete trace.");
  }
  traceRunEntries = payload.entries || [];
  const refs = traceRunEntries.map((entry) => entry.ref);
  if (selectedRunName === runRef) {
    selectedRunName = refs[0] || "";
  }
  populateRunSelect(document.getElementById("trace-run-select"), traceRunEntries);
  renderTraceRunManager();
}

function normalizeTraceData(data) {
  return {
    ...data,
    events: data.events.map((event, index) => ({
      ...event,
      global_index: index,
    })),
  };
}

function initializeTraceControls() {
  const flitSelect = document.getElementById("trace-flit-select");
  const chipletSelect = document.getElementById("trace-chiplet-select");
  const viewModeSelect = document.getElementById("trace-view-mode");
  const systemHeatModeSelect = document.getElementById("trace-system-heat-mode");
  const slider = document.getElementById("trace-slider");
  const projectSelect = document.getElementById("trace-project-select");
  const runSelect = document.getElementById("trace-run-select");
  const loadSelectionButton = document.getElementById("trace-load-selection");
  const routerSelect = document.getElementById("trace-router-select");
  const focusIntervalSelect = document.getElementById("trace-focus-interval-select");
  const focusSrcChipletSelect = document.getElementById("trace-focus-src-chiplet");
  const focusDestChipletSelect = document.getElementById("trace-focus-dest-chiplet");
  const applyFocusFilterButton = document.getElementById("trace-apply-focus-filter");

  viewModeSelect.value = traceViewMode;
  systemHeatModeSelect.value = systemHeatMode;
  viewModeSelect.addEventListener("change", async () => {
    try {
      traceViewMode = viewModeSelect.value;
      if (traceViewMode === "overall") {
        document.getElementById("trace-summary").textContent = "Loading full trace for overall view...";
        await loadOverallTraceDataIfNeeded();
      }
      traceData = traceViewMode === "overall" ? overallTraceData : focusedTraceData;
      selectedFlitKey = traceData.summary.sampled_flits[0] || "";
      flitSelect.disabled = traceViewMode === "overall";
      populateFlitSelect(flitSelect);
      flitSelect.value = selectedFlitKey;
      rebuildTopology();
      rebuildActiveView();
    } catch (error) {
      document.getElementById("trace-summary").textContent = error.message;
    }
  });
  systemHeatModeSelect.addEventListener("change", () => {
    systemHeatMode = systemHeatModeSelect.value;
    renderCurrentEvent();
  });

  flitSelect.addEventListener("change", () => {
    selectedFlitKey = flitSelect.value;
    rebuildActiveView();
  });

  chipletSelect.addEventListener("change", () => {
    selectedChipletId = chipletSelect.value;
    selectedRouterId = firstRouterForChiplet(selectedChipletId);
    refreshRouterSelect();
    renderCurrentEvent();
  });
  routerSelect.addEventListener("change", () => {
    selectRouter(routerSelect.value);
  });
  projectSelect.value = selectedProjectName;
  runSelect.value = selectedRunName;
  projectSelect.addEventListener("change", async () => {
    try {
      selectedProjectName = projectSelect.value;
      const entries = await fetchTraceRunsForProject(selectedProjectName);
      const refs = entries.map((entry) => entry.ref);
      if (!refs.includes(selectedRunName)) {
        selectedRunName = refs[0] || "";
      }
      populateRunSelect(runSelect, entries);
      runSelect.value = selectedRunName;
      renderTraceRunManager();
    } catch (error) {
      document.getElementById("trace-summary").textContent = error.message;
    }
  });
  loadSelectionButton.onclick = async () => {
    try {
      stopPlayback();
      selectedProjectName = projectSelect.value;
      selectedRunName = runSelect.value;
      if (!selectedRunName) {
        document.getElementById("trace-summary").textContent = "No trace logs available for the selected topology.";
        return;
      }
      await loadSelectedTraceData();
      renderTraceRunManager();
    } catch (error) {
      document.getElementById("trace-summary").textContent = error.message;
    }
  };

  focusIntervalSelect.addEventListener("change", () => {
    focusedIntervalKey = focusIntervalSelect.value;
  });
  focusSrcChipletSelect.addEventListener("change", () => {
    focusedSourceChiplet = focusSrcChipletSelect.value;
  });
  focusDestChipletSelect.addEventListener("change", () => {
    focusedDestChiplet = focusDestChipletSelect.value;
  });
  applyFocusFilterButton.addEventListener("click", async () => {
    try {
      document.getElementById("trace-summary").textContent = "Loading full trace and applying focus filters...";
      await applyFocusedFilterSelection();
    } catch (error) {
      document.getElementById("trace-summary").textContent = error.message;
    }
  });

  slider.addEventListener("input", (event) => {
    stopPlayback();
    currentIndex = Number(event.target.value);
    scheduleCurrentEventRender();
  });

  document.getElementById("play-trace-button").addEventListener("click", startPlayback);
  document.getElementById("pause-trace-button").addEventListener("click", stopPlayback);

  refreshTraceControls();
  rebuildActiveView();
}

function refreshTraceControls() {
  const flitSelect = document.getElementById("trace-flit-select");
  const chipletSelect = document.getElementById("trace-chiplet-select");
  const viewModeSelect = document.getElementById("trace-view-mode");
  const systemHeatModeSelect = document.getElementById("trace-system-heat-mode");
  const projectSelect = document.getElementById("trace-project-select");
  const runSelect = document.getElementById("trace-run-select");
  const focusIntervalSelect = document.getElementById("trace-focus-interval-select");
  const focusSrcChipletSelect = document.getElementById("trace-focus-src-chiplet");
  const focusDestChipletSelect = document.getElementById("trace-focus-dest-chiplet");

  populateFlitSelect(flitSelect);
  populateChipletSelect(chipletSelect);
  populateFocusIntervalSelect(focusIntervalSelect, focusedIntervalKey);
  populateFocusChipletSelect(focusSrcChipletSelect, focusedSourceChiplet);
  populateFocusChipletSelect(focusDestChipletSelect, focusedDestChiplet);
  refreshRouterSelect();
  viewModeSelect.value = traceViewMode;
  systemHeatModeSelect.value = systemHeatMode;
  flitSelect.disabled = traceViewMode === "overall";
  if (selectedFlitKey) {
    flitSelect.value = selectedFlitKey;
  }
  if (selectedProjectName) {
    projectSelect.value = selectedProjectName;
  }
  if (selectedRunName) {
    runSelect.value = selectedRunName;
  }
}

function refreshRouterSelect() {
  const select = document.getElementById("trace-router-select");
  if (!select) return;
  const routers = allRoutersWithChiplet();
  select.innerHTML = "";
  if (!routers.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Nothing to choose yet";
    select.appendChild(option);
    selectedRouterId = "";
    return;
  }
  if (!selectedRouterId || !routers.some((router) => router.id === selectedRouterId)) {
    selectedRouterId = routers[0].id;
  }
  const groups = new Map();
  routers.forEach((router) => {
    const chipletName = router.chiplet || "network";
    if (!groups.has(chipletName)) {
      const group = document.createElement("optgroup");
      group.label = chipletName;
      groups.set(chipletName, group);
      select.appendChild(group);
    }
    const option = document.createElement("option");
    option.value = router.id;
    option.textContent = router.id;
    option.selected = router.id === selectedRouterId;
    groups.get(chipletName).appendChild(option);
  });
}

function allRoutersWithChiplet() {
  if (!topology) return [];
  return topology.routers
    .map((router) => ({
      ...router,
      chiplet: topology.routerToChiplet?.[router.id] || "",
    }))
    .sort((left, right) => {
      const chipletCompare = (left.chiplet || "").localeCompare(right.chiplet || "");
      if (chipletCompare !== 0) return chipletCompare;
      return routerNameSort(left.id, right.id);
    });
}

function routersForChiplet(chipletId) {
  const chiplet = getChipletById(chipletId);
  if (!chiplet || !topology) return [];
  const routerIds = new Set(chiplet.routers);
  return topology.routers
    .filter((router) => routerIds.has(router.id))
    .sort((left, right) => routerNameSort(left.id, right.id));
}

function firstRouterForChiplet(chipletId) {
  return routersForChiplet(chipletId)[0]?.id || "";
}

function routerNameSort(left, right) {
  const leftNumber = Number(left.replace(/^R/, ""));
  const rightNumber = Number(right.replace(/^R/, ""));
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return leftNumber - rightNumber;
  }
  return left.localeCompare(right);
}

function populateFlitSelect(select) {
  select.innerHTML = "";
  (traceData.summary.sampled_flits || []).forEach((flitKey) => {
    const option = document.createElement("option");
    option.value = flitKey;
    option.textContent = flitLabel(flitKey);
    select.appendChild(option);
  });
}

function populateChipletSelect(select) {
  const chiplets = topology?.chiplets || [];
  select.innerHTML = "";
  if (!chiplets.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No chiplets";
    select.appendChild(option);
    selectedChipletId = "";
    return;
  }
  if (!selectedChipletId || !chiplets.some((chiplet) => chiplet.id === selectedChipletId)) {
    selectedChipletId = chiplets[0].id;
  }
  chiplets.forEach((chiplet) => {
    const option = document.createElement("option");
    option.value = chiplet.id;
    option.textContent = chiplet.id;
    option.selected = chiplet.id === selectedChipletId;
    select.appendChild(option);
  });
}

function populateFocusChipletSelect(select, selectedValue) {
  const chiplets = topology?.chiplets || [];
  select.innerHTML = "";
  const anyOption = document.createElement("option");
  anyOption.value = "";
  anyOption.textContent = "Any chiplet";
  select.appendChild(anyOption);
  chiplets.forEach((chiplet) => {
    const option = document.createElement("option");
    option.value = chiplet.id;
    option.textContent = chiplet.id;
    option.selected = chiplet.id === selectedValue;
    select.appendChild(option);
  });
  select.value = selectedValue || "";
}

function focusIntervalKey(interval) {
  return `${interval.start}-${interval.end}`;
}

function parseFocusIntervalKey(intervalKey) {
  const [startText, endText] = String(intervalKey || "").split("-");
  const start = Number(startText);
  const end = Number(endText);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
    return { start: 0, end: TRACE_INTERVAL_BUCKET_TICKS };
  }
  return { start, end };
}

function availableFocusIntervals(baseData) {
  const events = baseData?.events || [];
  if (!events.length) {
    return [{ start: 0, end: TRACE_INTERVAL_BUCKET_TICKS }];
  }
  const minTick = Math.min(...events.map((event) => event.tick));
  const maxTick = Math.max(...events.map((event) => event.tick));
  const startTick =
    Math.floor(minTick / TRACE_INTERVAL_BUCKET_TICKS) * TRACE_INTERVAL_BUCKET_TICKS;
  const endTick =
    Math.floor(maxTick / TRACE_INTERVAL_BUCKET_TICKS) * TRACE_INTERVAL_BUCKET_TICKS +
    TRACE_INTERVAL_BUCKET_TICKS;
  const intervals = [];
  for (let tick = startTick; tick < endTick; tick += TRACE_INTERVAL_BUCKET_TICKS) {
    intervals.push({
      start: tick,
      end: tick + TRACE_INTERVAL_BUCKET_TICKS,
    });
  }
  return intervals;
}

function populateFocusIntervalSelect(select, selectedValue) {
  const intervals = availableFocusIntervals(overallTraceData || focusedTraceData);
  let nextValue = selectedValue || "";
  if (!intervals.some((interval) => focusIntervalKey(interval) === nextValue)) {
    nextValue = focusIntervalKey(intervals[0]);
    focusedIntervalKey = nextValue;
  }
  select.innerHTML = "";
  intervals.forEach((interval) => {
    const option = document.createElement("option");
    option.value = focusIntervalKey(interval);
    option.textContent = `${interval.start}-${interval.end}`;
    option.selected = option.value === nextValue;
    select.appendChild(option);
  });
  select.value = nextValue;
}

function flitLabel(flitKey) {
  const info = flitCatalog.get(flitKey);
  if (!info) return flitKey;
  return `${flitKey} (${info.src_router} -> ${info.dest_router}, vc ${info.vc})`;
}

function buildFlitCatalog(events) {
  const catalog = new Map();
  events.forEach((event) => {
    if (!catalog.has(event.flit_key)) {
      catalog.set(event.flit_key, {
        flit_key: event.flit_key,
        packet: event.packet,
        flit: event.flit,
        vnet: event.vnet,
        vc: event.vc,
        src_router: event.src_router,
        dest_router: event.dest_router,
      });
    }
  });
  return catalog;
}

function chipletForRouter(routerId) {
  return topology?.routerToChiplet?.[routerId] || "";
}

function resetFocusedFilterDefaults() {
  const interval = focusedTraceData?.summary?.busiest_interval || { start: 0, end: 0 };
  focusedIntervalKey = focusIntervalKey({
    start: interval.start ?? 0,
    end: interval.end ?? TRACE_INTERVAL_BUCKET_TICKS,
  });
  focusedSourceChiplet = "";
  focusedDestChiplet = "";
}

function rebuildTopology() {
  populateChipletSelect(document.getElementById("trace-chiplet-select"));
}

async function applyFocusedFilterSelection() {
  await loadOverallTraceDataIfNeeded();
  const baseData = overallTraceData || focusedTraceData;
  const { start, end } = parseFocusIntervalKey(focusedIntervalKey);

  const flitEvents = new Map();
  baseData.events.forEach((event) => {
    if (!flitEvents.has(event.flit_key)) {
      flitEvents.set(event.flit_key, []);
    }
    flitEvents.get(event.flit_key).push(event);
  });

  const candidates = [];
  flitEvents.forEach((events, flitKey) => {
    const injectEvent = events.find((event) => event.event === "inject") || events[0];
    if (!injectEvent) return;
    if (injectEvent.tick < start || injectEvent.tick >= end) return;
    const srcChiplet = chipletForRouter(injectEvent.src_router);
    const destChiplet = chipletForRouter(injectEvent.dest_router);
    if (focusedSourceChiplet && srcChiplet !== focusedSourceChiplet) return;
    if (focusedDestChiplet && destChiplet !== focusedDestChiplet) return;
    candidates.push({
      flitKey,
      tick: injectEvent.tick,
    });
  });

  candidates.sort((left, right) => {
    if (left.tick !== right.tick) return left.tick - right.tick;
    return left.flitKey.localeCompare(right.flitKey);
  });
  const sampledFlits = candidates.slice(0, 10).map((item) => item.flitKey);
  const sampledSet = new Set(sampledFlits);
  const focusedEvents = baseData.events.filter((event) => sampledSet.has(event.flit_key));
  const routers = [...new Set(focusedEvents.flatMap((event) => [event.src_router, event.dest_router]))]
    .filter(Boolean)
    .sort(routerNameSort);
  const tickValues = focusedEvents.map((event) => event.tick);

  focusedTraceData = {
    ...baseData,
    events: focusedEvents,
    summary: {
      ...baseData.summary,
      event_count: focusedEvents.length,
      flits: sampledFlits,
      sampled_flits: sampledFlits,
      routers,
      tick_min: tickValues.length ? Math.min(...tickValues) : 0,
      tick_max: tickValues.length ? Math.max(...tickValues) : 0,
      busiest_interval: {
        start,
        end,
      },
    },
  };

  traceViewMode = "focused";
  traceData = focusedTraceData;
  selectedFlitKey = sampledFlits[0] || "";
  flitCatalog = buildFlitCatalog(focusedEvents);
  refreshTraceControls();
  rebuildTopology();
  rebuildActiveView();
}

function rebuildActiveView() {
  stopPlayback();
  const interval = traceData.summary.busiest_interval;
  intervalEvents = traceData.events.filter(
    (event) => interval.start <= event.tick && event.tick < interval.end
  );
  activeEvents =
    traceViewMode === "overall"
      ? traceData.events
      : traceData.events.filter((event) => event.flit_key === selectedFlitKey);

  if (!activeEvents.length && traceViewMode === "focused") {
    selectedFlitKey = traceData.summary.sampled_flits?.[0] || "";
    document.getElementById("trace-flit-select").value = selectedFlitKey;
    activeEvents = traceData.events.filter((event) => event.flit_key === selectedFlitKey);
  }
  activeEvents = annotateResolvedLinks(activeEvents);

  aggregateHeat = buildAggregateHeat(activeEvents);
  thermalScaleCache = null;
  stateCheckpoints = buildStateCheckpoints();
  currentIndex = 0;

  const slider = document.getElementById("trace-slider");
  slider.min = 0;
  slider.max = Math.max(activeEvents.length - 1, 0);
  slider.value = 0;
  intervalBands = buildIntervalBands(traceData.events, interval);
  renderIntervalStrip(interval, activeEvents[0]?.tick ?? traceData.summary.tick_min ?? interval.start);

  document.getElementById("trace-summary").textContent =
    traceViewMode === "overall"
      ? `${traceData.run_name}: full-run replay across ${traceData.summary.tick_min}-${traceData.summary.tick_max} ticks, ${activeEvents.length} events total. Busiest window ${interval.start}-${interval.end} ticks is highlighted below.`
      : `${traceData.run_name}: focused replay for up to 10 sampled flits injected during ticks ${interval.start}-${interval.end}${focusedSourceChiplet ? `, src ${focusedSourceChiplet}` : ""}${focusedDestChiplet ? `, dest ${focusedDestChiplet}` : ""}. Colors show the selected flit's current path, not full-system aggregate stress. Switch to Overall View for aggregate traffic.`;

  renderEventList();
  renderCurrentEvent();
}

function annotateResolvedLinks(events) {
  const annotated = events.map((event) => ({
    ...event,
    resolved_from: event.resolved_from || "",
    resolved_to: event.resolved_to || "",
    resolved_link: event.resolved_link || "",
  }));

  const byFlit = new Map();
  annotated.forEach((event, index) => {
    if (!byFlit.has(event.flit_key)) {
      byFlit.set(event.flit_key, []);
    }
    byFlit.get(event.flit_key).push(index);
  });

  byFlit.forEach((indices) => {
    for (let offset = 0; offset < indices.length; offset += 1) {
      const index = indices[offset];
      const event = annotated[index];
      if (event.event !== "router_recv") continue;
      const router = event.details.router || "";
      const inport = event.details.inport || "";
      if (inport === "Local") {
        for (let prevOffset = offset - 1; prevOffset >= 0; prevOffset -= 1) {
          const prevEvent = annotated[indices[prevOffset]];
          if (prevEvent.event === "inject") {
            event.resolved_from = `I:${prevEvent.details.interface || "interface"}`;
            event.resolved_to = router;
            break;
          }
          if (prevEvent.event === "router_send" || prevEvent.event === "eject") {
            break;
          }
        }
      }
    }

    for (let offset = 0; offset < indices.length; offset += 1) {
      const index = indices[offset];
      const event = annotated[index];
      if (event.event !== "router_send") continue;
      const from = event.details.router || "";
      const outport = event.details.outport || "";

      if (outport === "Local") {
        for (let nextOffset = offset + 1; nextOffset < indices.length; nextOffset += 1) {
          const nextEvent = annotated[indices[nextOffset]];
          if (nextEvent.event === "eject") {
            event.resolved_from = from;
            event.resolved_to = `I:${nextEvent.details.interface || "interface"}`;
            break;
          }
          if (nextEvent.event === "router_recv" || nextEvent.event === "inject") {
            break;
          }
        }
        continue;
      }

      for (let nextOffset = offset + 1; nextOffset < indices.length; nextOffset += 1) {
        const nextEvent = annotated[indices[nextOffset]];
        if (nextEvent.event === "router_recv") {
          const to = nextEvent.details.router || "";
          if (from && to && from !== to) {
            const key = linkKey(from, to);
            event.resolved_from = from;
            event.resolved_to = to;
            event.resolved_link = key;
            if (!nextEvent.resolved_link) {
              nextEvent.resolved_from = from;
              nextEvent.resolved_to = to;
              nextEvent.resolved_link = key;
            }
          }
          break;
        }
        if (nextEvent.event === "eject" || nextEvent.event === "inject") {
          break;
        }
      }
    }

    for (let offset = 0; offset < indices.length; offset += 1) {
      const index = indices[offset];
      const event = annotated[index];
      if (event.event !== "router_wait") continue;
      const router = event.details.router || "";
      for (let nextOffset = offset + 1; nextOffset < indices.length; nextOffset += 1) {
        const nextEvent = annotated[indices[nextOffset]];
        if (
          nextEvent.event === "router_send" &&
          (nextEvent.details.router || "") === router &&
          nextEvent.resolved_to
        ) {
          event.resolved_from = router;
          event.resolved_to = nextEvent.resolved_to;
          event.resolved_link = nextEvent.resolved_link;
          break;
        }
        if (nextEvent.event === "router_recv" || nextEvent.event === "eject") {
          break;
        }
      }
    }
  });

  return annotated;
}

function renderEventList() {
  const mount = document.getElementById("trace-event-list");
  mount.innerHTML = "";
  const windowed = eventListWindow();
  eventListWindowStart = windowed.start;
  eventListWindowEnd = windowed.end;
  if (windowed.start > 0) {
    mount.appendChild(eventWindowMarker(`Showing events ${windowed.start}-${windowed.end - 1} of ${activeEvents.length}. Move the slider to page the log.`));
  }
  activeEvents.slice(windowed.start, windowed.end).forEach((event, offset) => {
    const index = windowed.start + offset;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "trace-event-row";
    row.textContent = formatEventLabel(event, index);
    const heat = eventRowHeatInfo(event);
    const color = heat.intensity > 0 ? hotColor(heat.intensity) : "#1f2c38";
    row.style.borderLeftColor = color;
    row.style.background =
      heat.intensity > 0
        ? `linear-gradient(90deg, ${color}, #1f2c38 82%)`
        : "#1f2c38";
    row.title = heat.label;
    row.addEventListener("click", () => {
      stopPlayback();
      currentIndex = index;
      document.getElementById("trace-slider").value = String(index);
      renderCurrentEvent();
    });
    mount.appendChild(row);
  });
  if (windowed.end < activeEvents.length) {
    mount.appendChild(eventWindowMarker(`More events after ${windowed.end - 1}. Move the slider forward to inspect them.`));
  }
}

function eventListWindow() {
  if (activeEvents.length <= EVENT_LIST_FULL_RENDER_LIMIT) {
    return { start: 0, end: activeEvents.length };
  }
  const start = Math.max(0, currentIndex - EVENT_LIST_WINDOW_RADIUS);
  const end = Math.min(activeEvents.length, currentIndex + EVENT_LIST_WINDOW_RADIUS + 1);
  return { start, end };
}

function eventWindowMarker(text) {
  const node = document.createElement("div");
  node.className = "trace-event-window-marker";
  node.textContent = text;
  return node;
}

function ensureEventListWindow() {
  if (
    activeEvents.length <= EVENT_LIST_FULL_RENDER_LIMIT ||
    (eventListWindowStart <= currentIndex && currentIndex < eventListWindowEnd)
  ) {
    return;
  }
  renderEventList();
}

function eventRowHeatInfo(event) {
  if (event.event === "router_wait") {
    return { intensity: 0.88, label: "wait/blocking event" };
  }
  if (event.resolved_link) {
    return { intensity: event.event === "router_send" ? 0.72 : 0.54, label: `link ${event.resolved_link}` };
  }
  if (event.event === "inject" || event.event === "eject") {
    return { intensity: 0.48, label: `${event.event} at ${event.details.router || event.src_router || event.dest_router}` };
  }
  if (event.event === "router_send" || event.event === "router_recv") {
    return { intensity: 0.42, label: `router ${event.details.router || ""}` };
  }
  return { intensity: 0, label: "No resolved router/link activity for this event" };
}

function eventHeatInfo(event, state, scale) {
  const link = event.resolved_link || "";
  if (link) {
    const inflight = state.linkInflight.get(link)?.size || 0;
    const waiting = state.linkWaiting.get(link)?.size || 0;
    const recent = state.linkRecentTicks.get(link) || 0;
    const sustained = state.linkHeatTicks.get(link) || 0;
    const ratio = linkThermalRatio(inflight + waiting, recent, sustained, scale);
    const boosted = event.event === "router_wait" ? Math.max(ratio, 0.78) : ratio;
    return {
      intensity: thermalIntensity(boosted),
      label: `${link}: inflight ${inflight}, waiting ${waiting}, recent ${recent}, dwell ${sustained}`,
    };
  }

  const router = event.details.router || event.src_router || event.dest_router || "";
  if (router) {
    const stored = state.routerStored.get(router)?.size || 0;
    const waiting = state.routerWaiting.get(router)?.size || 0;
    const occupancy = routerOccupancyCount(state, router);
    const sustained = state.routerHeatTicks.get(router) || 0;
    const ratio = routerThermalRatio(occupancy, sustained, scale);
    const localBoost =
      event.event === "inject" || event.event === "eject" ? Math.max(ratio, 0.42) : ratio;
    const waitBoost = event.event === "router_wait" ? Math.max(localBoost, 0.78) : localBoost;
    return {
      intensity: thermalIntensity(waitBoost),
      label: `${router}: occupied ${occupancy}, stored ${stored}, waiting ${waiting}, dwell ${sustained}`,
    };
  }

  return { intensity: 0, label: "No resolved router/link activity for this event" };
}

function formatEventLabel(event, index) {
  const base = `${index}. tick ${event.tick} ${event.event} ${flitLabel(event.flit_key)}`;
  if (event.event === "inject") {
    return `${base} via ${event.details.interface || "interface"} -> ${event.details.router || event.src_router}`;
  }
  if (event.event === "eject") {
    return `${base} from ${event.details.router || event.dest_router} -> ${event.details.interface || "interface"}`;
  }
  if (event.event === "router_recv") {
    return `${base} ${event.resolved_from || "?"} -> ${event.details.router || "?"}`;
  }
  if (event.event === "router_send") {
    return `${base} ${event.details.router || "?"} -> ${event.resolved_to || "?"}`;
  }
  if (event.event === "router_wait") {
    return `${base} wait ${event.details.router || "?"} -> ${event.resolved_to || "?"}`;
  }
  return base;
}

function renderCurrentEvent() {
  const details = document.getElementById("trace-event-details");

  if (!activeEvents.length) {
    details.textContent = "No events available for the selected view.";
    renderTracePanes(null, createRuntimeState(), -1);
    return;
  }

  const event = activeEvents[currentIndex];
  ensureEventListWindow();
  document.querySelectorAll(".trace-event-row").forEach((node, index) => {
    node.classList.toggle("active", eventListWindowStart + index === currentIndex);
  });
  keepActiveEventInView();

  const state = computeStateAtIndex(currentIndex);
  const slider = document.getElementById("trace-slider");
  slider.value = String(currentIndex);
  renderIntervalStrip(traceData.summary.busiest_interval, event.tick);

  if (traceViewMode === "overall") {
    renderTracePanes(event, state, currentIndex);
    renderRouterInspector(state);
    details.textContent = formatOverallEventDetails(event, state);
    return;
  }

  details.textContent = formatFocusedEventDetails(event);
  renderTracePanes(event, state, currentIndex);
  renderRouterInspector(state);
}

function scheduleCurrentEventRender() {
  if (pendingSliderFrame !== null) {
    cancelAnimationFrame(pendingSliderFrame);
  }
  pendingSliderFrame = requestAnimationFrame(() => {
    pendingSliderFrame = null;
    renderCurrentEvent();
  });
}

function keepActiveEventInView() {
  const container = document.getElementById("trace-event-list");
  const activeRow = container.querySelector(".trace-event-row.active");
  if (!container || !activeRow) {
    return;
  }

  const rowTop = activeRow.offsetTop;
  const rowBottom = rowTop + activeRow.offsetHeight;
  const viewTop = container.scrollTop;
  const viewBottom = viewTop + container.clientHeight;
  const padding = 24;

  if (rowTop < viewTop + padding || rowBottom > viewBottom - padding) {
    const target =
      rowTop - (container.clientHeight / 2 - activeRow.offsetHeight / 2);
    container.scrollTo({
      top: Math.max(0, target),
      behavior: "smooth",
    });
  }
}

function formatFocusedEventDetails(event) {
  const lines = [
    `tick ${event.tick}`,
    `event ${event.event}`,
    `flit ${flitLabel(event.flit_key)}`,
    `src ${event.src_router}`,
    `dst ${event.dest_router}`,
    `vnet ${event.vnet}`,
    `vc ${event.vc}`,
  ];
  if (event.event === "inject") {
    lines.push(`interface ${event.details.interface || "unknown"} -> router ${event.details.router || event.src_router}`);
  } else if (event.event === "eject") {
    lines.push(`router ${event.details.router || event.dest_router} -> interface ${event.details.interface || "unknown"}`);
  } else if (event.event === "router_recv") {
    lines.push(`hop ${event.resolved_from || "unknown"} -> ${event.details.router || ""}`);
    lines.push(`router ${event.details.router || ""}`);
  } else if (event.event === "router_send") {
    lines.push(`hop ${event.details.router || ""} -> ${event.resolved_to || "unknown"}`);
    lines.push(`router ${event.details.router || ""}`);
  } else if (event.event === "router_wait") {
    lines.push(`hop ${event.details.router || ""} -> ${event.resolved_to || "unknown"}`);
    lines.push(`router ${event.details.router || ""}`);
    lines.push(`reason ${event.details.reason || ""}`);
  }
  return lines.join("\n");
}

function renderTracePanes(event, state, eventIndex) {
  const currentChiplet = getChipletById(selectedChipletId) || topology?.chiplets?.[0] || null;
  const peerChiplets = getConnectedChipletPeers(currentChiplet);
  const splitIndex = Math.ceil(peerChiplets.length / 2);
  const lowerPeers = peerChiplets.slice(0, splitIndex);
  const upperPeers = peerChiplets.slice(splitIndex);
  drawSystemOverview(document.getElementById("trace-system-overview-graph"), state, eventIndex);

  setPaneLabel("trace-current-label", currentChiplet ? `${currentChiplet.id}` : "No chiplet selected");
  setPaneLabel(
    "trace-lower-label",
    formatPeerPaneLabel(currentChiplet, lowerPeers, "Connected networks")
  );
  setPaneLabel(
    "trace-upper-label",
    formatPeerPaneLabel(currentChiplet, upperPeers, "More connected networks")
  );

  if (!currentChiplet) {
    setPaneMessage("trace-current-network", "Nothing to preview.");
    setPaneMessage("trace-lower-network", "No lower interconnect.");
    setPaneMessage("trace-upper-network", "No upper interconnect.");
    return;
  }

  if (traceViewMode === "overall") {
    drawThermalChipletPane(document.getElementById("trace-current-network"), currentChiplet, state);
    drawInterconnectPeersPane(document.getElementById("trace-lower-network"), currentChiplet, lowerPeers, state, eventIndex);
    drawInterconnectPeersPane(document.getElementById("trace-upper-network"), currentChiplet, upperPeers, state, eventIndex);
    return;
  }

  drawFocusedChipletPane(document.getElementById("trace-current-network"), currentChiplet, state, eventIndex);
  drawInterconnectPeersPane(document.getElementById("trace-lower-network"), currentChiplet, lowerPeers, state, eventIndex);
  drawInterconnectPeersPane(document.getElementById("trace-upper-network"), currentChiplet, upperPeers, state, eventIndex);
}

function setPaneLabel(id, text) {
  const node = document.getElementById(id);
  if (node) node.textContent = text;
}

function setPaneMessage(id, text) {
  const mount = document.getElementById(id);
  if (mount) {
    mount.innerHTML = "";
    mount.textContent = text;
  }
}

function getChipletById(chipletId) {
  return (topology?.chiplets || []).find((chiplet) => chiplet.id === chipletId) || null;
}

function getConnectedChipletPeers(currentChiplet) {
  if (!currentChiplet) return [];
  const peers = new Map();
  (topology?.interconnectLinks || []).forEach((link) => {
    const srcChiplet = topology.routerToChiplet?.[link.src];
    const dstChiplet = topology.routerToChiplet?.[link.dst];
    if (srcChiplet === currentChiplet.id && dstChiplet && dstChiplet !== currentChiplet.id) {
      const peer = getChipletById(dstChiplet);
      if (peer) peers.set(peer.id, peer);
    } else if (dstChiplet === currentChiplet.id && srcChiplet && srcChiplet !== currentChiplet.id) {
      const peer = getChipletById(srcChiplet);
      if (peer) peers.set(peer.id, peer);
    }
  });
  return [...peers.values()].sort((left, right) => {
    const leftRole = left.role === "interposer" ? 0 : 1;
    const rightRole = right.role === "interposer" ? 0 : 1;
    if (leftRole !== rightRole) return leftRole - rightRole;
    return String(left.id).localeCompare(String(right.id), undefined, { numeric: true });
  });
}

function formatPeerPaneLabel(currentChiplet, peers, emptyLabel) {
  if (!currentChiplet || !peers.length) return emptyLabel;
  const names = peers.map((peer) => `${peer.id} (${peer.role || "chiplet"})`).join(", ");
  return `${currentChiplet.id} <-> ${names}`;
}

function startPlayback() {
  stopPlayback();
  playTimer = setInterval(() => {
    if (!activeEvents.length) {
      stopPlayback();
      return;
    }
    currentIndex = Math.min(currentIndex + 1, activeEvents.length - 1);
    renderCurrentEvent();
    if (currentIndex === activeEvents.length - 1) {
      stopPlayback();
    }
  }, 850);
}

function stopPlayback() {
  if (playTimer !== null) {
    clearInterval(playTimer);
    playTimer = null;
  }
}

function drawFocusedChipletPane(mount, chiplet, state, eventIndex) {
  mount.innerHTML = "";
  const subset = buildChipletSubset(chiplet);
  const svg = createPaneSvg(subset.bounds.width, subset.bounds.height);
  const focusState = buildFocusState(eventIndex);
  subset.links.forEach((link) => appendGraphLink(svg, link, state, focusState));
  subset.routers.forEach((router) => appendGraphRouter(svg, router, state, focusState));
  appendInterfaceMarker(
    svg,
    focusState,
    Object.fromEntries(subset.routers.map((router) => [router.id, router])),
    subset.bounds
  );
  mount.appendChild(svg);
}

function drawThermalChipletPane(mount, chiplet, state) {
  mount.innerHTML = "";
  const subset = buildChipletSubset(chiplet);
  const svg = createPaneSvg(subset.bounds.width, subset.bounds.height);
  const defs = document.createElementNS(svg.namespaceURI, "defs");
  defs.innerHTML = `
    <filter id="thermal-blur-pane" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="16"></feGaussianBlur>
    </filter>
  `;
  svg.appendChild(defs);
  const scale = getThermalScale();
  subset.links.forEach((link) => appendThermalLinkGlow(svg, link, state, scale, "thermal-blur-pane"));
  subset.routers.forEach((router) => appendThermalRouterGlow(svg, router, state, scale, "thermal-blur-pane"));
  subset.links.forEach((link) => appendThermalLinkBase(svg, link, state, scale));
  subset.routers.forEach((router) => appendThermalRouterBase(svg, router, state, scale));
  mount.appendChild(svg);
}

function drawInterconnectPeersPane(mount, currentChiplet, peerChiplets, state, eventIndex) {
  mount.innerHTML = "";
  if (!currentChiplet || !peerChiplets.length) {
    mount.textContent = "No connected network.";
    return;
  }
  const peerIds = new Set(peerChiplets.map((chiplet) => chiplet.id));
  const interLinks = (topology.interconnectLinks || []).filter((link) => {
    const srcChiplet = topology.routerToChiplet?.[link.src];
    const dstChiplet = topology.routerToChiplet?.[link.dst];
    return (
      (srcChiplet === currentChiplet.id && peerIds.has(dstChiplet)) ||
      (dstChiplet === currentChiplet.id && peerIds.has(srcChiplet))
    );
  });
  if (!interLinks.length) {
    mount.textContent = "No interconnect.";
    return;
  }

  const routers = [];
  const currentRouters = uniqueSortedRouters(
    interLinks.map((link) => (topology.routerToChiplet?.[link.src] === currentChiplet.id ? link.src : link.dst))
  );
  const peerRoutersByChiplet = {};
  peerChiplets.forEach((chiplet) => {
    peerRoutersByChiplet[chiplet.id] = uniqueSortedRouters(
      interLinks
        .filter((link) => topology.routerToChiplet?.[link.src] === chiplet.id || topology.routerToChiplet?.[link.dst] === chiplet.id)
        .map((link) => (topology.routerToChiplet?.[link.src] === chiplet.id ? link.src : link.dst))
    );
  });

  const peerRows = peerChiplets.reduce((total, chiplet) => total + Math.max(1, peerRoutersByChiplet[chiplet.id].length), 0);
  const rowCount = Math.max(currentRouters.length, peerRows);
  const height = Math.max(220, 120 + rowCount * 82);
  const currentStartY = centerRows(currentRouters.length, rowCount, 82, 70);
  currentRouters.forEach((id, index) => routers.push({ id, x: 90, y: currentStartY + index * 82 }));

  let peerRow = 0;
  peerChiplets.forEach((chiplet) => {
    const ids = peerRoutersByChiplet[chiplet.id];
    const groupIds = ids.length ? ids : [null];
    groupIds.forEach((id) => {
      if (id) {
        routers.push({ id, x: 310, y: 70 + peerRow * 82, chiplet: chiplet.id });
      }
      peerRow += 1;
    });
  });

  const position = Object.fromEntries(routers.map((router) => [router.id, router]));
  const paneLinks = interLinks
    .filter((link) => position[link.src] && position[link.dst])
    .map((link) => ({
      ...link,
      x1: position[link.src].x,
      y1: position[link.src].y,
      x2: position[link.dst].x,
      y2: position[link.dst].y,
    }));

  const svg = createPaneSvg(420, height);
  appendInterconnectGroupLabels(svg, currentChiplet, peerChiplets, peerRoutersByChiplet, rowCount);
  if (traceViewMode === "overall") {
    const scale = getThermalScale();
    paneLinks.forEach((link) => appendThermalLinkGlow(svg, link, state, scale, "thermal-blur"));
    paneLinks.forEach((link) => appendThermalLinkBase(svg, link, state, scale));
    routers.forEach((router) => appendThermalRouterBase(svg, router, state, scale));
  } else {
    const focusState = buildFocusState(eventIndex);
    paneLinks.forEach((link) => appendGraphLink(svg, link, state, focusState));
    routers.forEach((router) => appendGraphRouter(svg, router, state, focusState));
  }
  mount.appendChild(svg);
}

function uniqueSortedRouters(routerIds) {
  return [...new Set(routerIds.filter(Boolean))].sort((left, right) =>
    String(left).localeCompare(String(right), undefined, { numeric: true })
  );
}

function centerRows(itemCount, rowCount, rowHeight, top) {
  const visibleCount = Math.max(1, itemCount);
  return top + Math.max(0, (rowCount - visibleCount) * rowHeight) / 2;
}

function appendInterconnectGroupLabels(svg, currentChiplet, peerChiplets, peerRoutersByChiplet, rowCount) {
  const currentLabel = document.createElementNS(svg.namespaceURI, "text");
  currentLabel.setAttribute("x", "90");
  currentLabel.setAttribute("y", "28");
  currentLabel.setAttribute("text-anchor", "middle");
  currentLabel.setAttribute("class", "pane-network-label");
  currentLabel.textContent = `${currentChiplet.id} (${currentChiplet.role || "chiplet"})`;
  svg.appendChild(currentLabel);

  let peerRow = 0;
  peerChiplets.forEach((chiplet) => {
    const rows = Math.max(1, peerRoutersByChiplet[chiplet.id]?.length || 0);
    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", "310");
    label.setAttribute("y", String(28 + peerRow * 82));
    label.setAttribute("text-anchor", "middle");
    label.setAttribute("class", "pane-network-label");
    label.textContent = `${chiplet.id} (${chiplet.role || "chiplet"})`;
    svg.appendChild(label);
    peerRow += rows;
  });
}

function drawSystemOverview(mount, state, eventIndex) {
  if (!mount) return;
  mount.innerHTML = "";
  if (!topology || !topology.chiplets || !topology.chiplets.length) {
    mount.textContent = "No system topology loaded.";
    return;
  }

  const layout = buildSystemOverviewLayout();
  const groups = layout.groups;
  const groupById = Object.fromEntries(groups.map((group) => [group.id, group]));
  const svgWidth = layout.width || 980;
  const svgHeight = layout.height || 430;
  mount.dataset.systemLayout = layout.stacked ? "stacked" : "grouped";
  const svg = createPaneSvg(svgWidth, svgHeight);
  const inner = document.createElement("div");
  inner.className = "trace-system-graph-inner";
  inner.style.width = `${svgWidth}px`;
  inner.style.minWidth = `${Math.min(svgWidth, 960)}px`;
  svg.classList.add("trace-system-overview-svg");
  svg.style.width = "100%";
  svg.style.minWidth = "0";
  svg.style.maxWidth = "100%";
  svg.style.height = "auto";
  svg.setAttribute("preserveAspectRatio", "xMinYMin meet");
  const defs = svg.querySelector("defs");
  const blur = document.createElementNS(svg.namespaceURI, "filter");
  blur.setAttribute("id", "system-thermal-blur");
  blur.setAttribute("x", "-80%");
  blur.setAttribute("y", "-80%");
  blur.setAttribute("width", "260%");
  blur.setAttribute("height", "260%");
  blur.innerHTML = `<feGaussianBlur stdDeviation="18"></feGaussianBlur>`;
  defs.appendChild(blur);
  appendSystemGroupPatterns(defs);
  appendSystemOverviewDecorations(svg, layout);

  const scale = getThermalScale();
  const focusState = buildFocusState(eventIndex);
  const nodeHeats = new Map(groups.map((group) => [group.id, systemGroupHeat(group, state, scale)]));
  const nodeHeatRange = systemNodeHeatRange(nodeHeats);
  const interLinks = systemOverviewInterLinks();
  const routedLinks = routeSystemInterLinks(layout, interLinks);

  groups.forEach((group) => appendSystemGroupGlow(svg, group, state, scale));
  interLinks.forEach((link, index) => {
    const route = routedLinks[index];
    if (!route) return;
    appendSystemInterLink(svg, link, route, state, scale, focusState);
  });
  groups.forEach((group) => appendSystemGroup(svg, group, state, scale, nodeHeats, nodeHeatRange));
  inner.appendChild(svg);
  mount.appendChild(inner);
}

function buildSystemOverviewLayout() {
  const routerPositions = Object.fromEntries(
    (topology.routers || []).map((router) => [router.id, { x: Number(router.x || 0), y: Number(router.y || 0) }])
  );
  const chiplets = (topology.chiplets || [])
    .filter((chiplet) => Array.isArray(chiplet.routers) && chiplet.routers.length)
    .map((chiplet) => {
      const routers = chiplet.routers.filter((routerId) => routerPositions[routerId]);
      const points = routers.map((routerId) => routerPositions[routerId]);
      const bounds = systemOverviewBounds(points);
      return {
        ...chiplet,
        role: chiplet.role || "chiplet",
        routers,
        rawBounds: bounds,
        rawWidth: Math.max(1, bounds.maxX - bounds.minX),
        rawHeight: Math.max(1, bounds.maxY - bounds.minY),
      };
    });

  if (!chiplets.length) {
    return {
      width: 980,
      height: 430,
      groups: [],
      frames: [],
      stacked: false,
      routerPositions: {},
    };
  }

  const rawSpacing = estimateSystemRouterSpacing(routerPositions);
  const rawPadding = Math.max(26, Math.min(72, rawSpacing * 0.22));
  chiplets.forEach((chiplet) => {
    chiplet.rawBounds = {
      minX: chiplet.rawBounds.minX - rawPadding,
      minY: chiplet.rawBounds.minY - rawPadding,
      maxX: chiplet.rawBounds.maxX + rawPadding,
      maxY: chiplet.rawBounds.maxY + rawPadding,
    };
    chiplet.rawWidth = chiplet.rawBounds.maxX - chiplet.rawBounds.minX;
    chiplet.rawHeight = chiplet.rawBounds.maxY - chiplet.rawBounds.minY;
  });
  const interLinks = systemOverviewInterLinks();
  const graph = buildSystemAdjacency(chiplets, interLinks);
  const sideHints = buildSystemSideHints(chiplets, interLinks, routerPositions);
  const maxGroupWidth = Math.max(...chiplets.map((chiplet) => chiplet.rawWidth));
  const maxGroupHeight = Math.max(...chiplets.map((chiplet) => chiplet.rawHeight));
  const targetBoxWidth = 250;
  const targetBoxHeight = 180;
  const scale = Math.max(
    0.18,
    Math.min(0.62, Math.min(targetBoxWidth / maxGroupWidth, targetBoxHeight / maxGroupHeight))
  );
  const basePlacements = hasExplicitStacks(chiplets)
    ? placeSystemStackGroups(chiplets)
    : placeSystemGraphGroups(chiplets, graph, sideHints);
  const placementExtent = systemOverviewBounds(
    basePlacements.map((placement) => ({ x: placement.x, y: placement.y }))
  );
  const normalizedPlacements = basePlacements.map((placement) => ({
    ...placement,
    x: placement.x - placementExtent.minX,
    y: placement.y - placementExtent.minY,
  }));
  const horizontalGap = Math.max(maxGroupWidth * scale + 130, 310);
  const verticalGap = Math.max(maxGroupHeight * scale + 130, 270);
  const marginX = 110;
  const marginY = 110;

  const groups = chiplets.map((chiplet) => {
    const placement = normalizedPlacements.find((entry) => entry.id === chiplet.id) || { x: 0, y: 0 };
    const width = chiplet.rawWidth * scale;
    const height = chiplet.rawHeight * scale;
    const centerX = marginX + placement.x * horizontalGap;
    const centerY = marginY + placement.y * verticalGap;
    return {
      ...chiplet,
      x: centerX - width / 2,
      y: centerY - height / 2,
      width,
      height,
    };
  });

  const routerLayout = {};
  groups.forEach((group) => {
    group.routers.forEach((routerId) => {
      const point = routerPositions[routerId];
      if (!point) return;
      routerLayout[routerId] = {
        x: group.x + (point.x - group.rawBounds.minX) * scale,
        y: group.y + (point.y - group.rawBounds.minY) * scale,
      };
    });
  });

  const frames = buildSystemStackFrames(groups);
  const extents = [
    ...groups.flatMap((group) => [
      { x: group.x, y: group.y },
      { x: group.x + group.width, y: group.y + group.height },
    ]),
    ...frames.flatMap((frame) => [
      { x: frame.x, y: frame.y },
      { x: frame.x + frame.width, y: frame.y + frame.height },
    ]),
  ];
  const finalExtent = systemOverviewBounds(extents);

  return {
    width: Math.ceil(finalExtent.maxX + marginX),
    height: Math.ceil(finalExtent.maxY + 90),
    groups,
    frames,
    stacked: frames.length > 0,
    scale,
    routerPositions: routerLayout,
  };
}

function systemOverviewBounds(points) {
  if (!points.length) {
    return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  }
  return {
    minX: Math.min(...points.map((point) => point.x)),
    minY: Math.min(...points.map((point) => point.y)),
    maxX: Math.max(...points.map((point) => point.x)),
    maxY: Math.max(...points.map((point) => point.y)),
  };
}

function estimateSystemRouterSpacing(routerPositions) {
  const xs = [...new Set(Object.values(routerPositions).map((point) => point.x).sort((a, b) => a - b))];
  const ys = [...new Set(Object.values(routerPositions).map((point) => point.y).sort((a, b) => a - b))];
  const diffs = [];
  for (let index = 1; index < xs.length; index += 1) {
    const diff = xs[index] - xs[index - 1];
    if (diff > 1) diffs.push(diff);
  }
  for (let index = 1; index < ys.length; index += 1) {
    const diff = ys[index] - ys[index - 1];
    if (diff > 1) diffs.push(diff);
  }
  if (!diffs.length) return 120;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}

function systemOverviewInterLinks() {
  if (Array.isArray(topology.interconnectLinks) && topology.interconnectLinks.length) {
    return topology.interconnectLinks
      .map((link) => {
        if (Array.isArray(link) && link.length >= 2) {
          return { src: link[0], dst: link[1] };
        }
        if (link && link.src && link.dst) {
          return { src: link.src, dst: link.dst };
        }
        return null;
      })
      .filter(Boolean);
  }
  return (topology.links || []).filter((link) => {
    const srcGroup = topology.routerToChiplet?.[link.src];
    const dstGroup = topology.routerToChiplet?.[link.dst];
    return srcGroup && dstGroup && srcGroup !== dstGroup;
  });
}

function buildSystemAdjacency(chiplets, interLinks) {
  const graph = Object.fromEntries(chiplets.map((chiplet) => [chiplet.id, new Set()]));
  interLinks.forEach((link) => {
    const srcGroup = topology.routerToChiplet?.[link.src];
    const dstGroup = topology.routerToChiplet?.[link.dst];
    if (!srcGroup || !dstGroup || srcGroup === dstGroup) return;
    graph[srcGroup]?.add(dstGroup);
    graph[dstGroup]?.add(srcGroup);
  });
  return graph;
}

function buildSystemSideHints(chiplets, interLinks, routerPositions) {
  const chipletById = Object.fromEntries(chiplets.map((chiplet) => [chiplet.id, chiplet]));
  const counts = new Map();
  function addHint(groupId, neighborId, side) {
    const key = `${groupId}->${neighborId}`;
    if (!counts.has(key)) {
      counts.set(key, { top: 0, right: 0, bottom: 0, left: 0 });
    }
    counts.get(key)[side] += 1;
  }

  interLinks.forEach((link) => {
    const srcGroup = topology.routerToChiplet?.[link.src];
    const dstGroup = topology.routerToChiplet?.[link.dst];
    if (!srcGroup || !dstGroup || srcGroup === dstGroup) return;
    const srcPoint = routerPositions[link.src];
    const dstPoint = routerPositions[link.dst];
    const srcChiplet = chipletById[srcGroup];
    const dstChiplet = chipletById[dstGroup];
    if (!srcPoint || !dstPoint || !srcChiplet || !dstChiplet) return;
    addHint(srcGroup, dstGroup, nearestRawBoundsSide(srcChiplet.rawBounds, srcPoint));
    addHint(dstGroup, srcGroup, nearestRawBoundsSide(dstChiplet.rawBounds, dstPoint));
  });

  const hints = {};
  counts.forEach((value, key) => {
    const [groupId, neighborId] = key.split("->");
    if (!hints[groupId]) hints[groupId] = {};
    hints[groupId][neighborId] = Object.entries(value).sort((left, right) => right[1] - left[1])[0][0];
  });
  return hints;
}

function nearestRawBoundsSide(bounds, point) {
  const distances = {
    top: Math.abs(point.y - bounds.minY),
    right: Math.abs(bounds.maxX - point.x),
    bottom: Math.abs(bounds.maxY - point.y),
    left: Math.abs(point.x - bounds.minX),
  };
  return Object.entries(distances).sort((left, right) => left[1] - right[1])[0][0];
}

function hasExplicitStacks(chiplets) {
  if (Array.isArray(topology.stacks) && topology.stacks.length) return true;
  return chiplets.some((chiplet) => chiplet.stack_id);
}

function placeSystemStackGroups(chiplets) {
  const stackMap = new Map();
  chiplets.forEach((chiplet) => {
    const stackId = chiplet.stack_id || `${chiplet.id}_stack`;
    if (!stackMap.has(stackId)) stackMap.set(stackId, []);
    stackMap.get(stackId).push(chiplet);
  });

  const interposerStacks = [];
  const chipletStacks = [];
  [...stackMap.entries()].forEach(([stackId, members]) => {
    const ordered = members.slice().sort((left, right) => {
      const leftLevel = Number.isFinite(left.stack_level) ? left.stack_level : 0;
      const rightLevel = Number.isFinite(right.stack_level) ? right.stack_level : 0;
      return leftLevel - rightLevel;
    });
    const record = { id: stackId, members: ordered };
    if (ordered.every((chiplet) => (chiplet.role || "chiplet") === "interposer")) {
      interposerStacks.push(record);
    } else {
      chipletStacks.push(record);
    }
  });

  const placements = [];
  chipletStacks.forEach((stack, columnIndex) => {
    stack.members.forEach((chiplet, rowIndex) => {
      placements.push({
        id: chiplet.id,
        x: columnIndex * 1.7,
        y: -rowIndex * 1.35,
      });
    });
  });
  interposerStacks.forEach((stack, columnIndex) => {
    stack.members.forEach((chiplet, rowIndex) => {
      placements.push({
        id: chiplet.id,
        x: columnIndex * 1.9 + (chipletStacks.length - 1) * 0.85,
        y: 2.25 + rowIndex * 1.15,
      });
    });
  });
  return placements;
}

function placeSystemGraphGroups(chiplets, graph, sideHints) {
  if (chiplets.length === 1) {
    return [{ id: chiplets[0].id, x: 0, y: 0 }];
  }
  if (isSimplePathGraph(graph, chiplets)) {
    return orderPathGraph(graph, chiplets).map((id, index) => ({
      id,
      x: index * 1.8,
      y: 0,
    }));
  }

  const hubId = chooseSystemHub(chiplets, graph);
  if (!hubId) {
    return chiplets.map((chiplet, index) => ({ id: chiplet.id, x: index * 1.6, y: 0 }));
  }

  const positions = { [hubId]: { x: 0, y: 0 } };
  const occupied = new Set([systemGridKey(0, 0)]);
  const neighbors = [...(graph[hubId] || [])];
  const sideBuckets = { top: [], right: [], bottom: [], left: [] };
  const fallbackOrder = ["top", "right", "bottom", "left"];

  neighbors.forEach((neighborId) => {
    const preferred = sideHints?.[hubId]?.[neighborId];
    const side = sideBuckets[preferred] ? preferred : null;
    if (side) {
      sideBuckets[side].push(neighborId);
      return;
    }
    const candidate = fallbackOrder
      .slice()
      .sort((left, right) => sideBuckets[left].length - sideBuckets[right].length)[0];
    sideBuckets[candidate].push(neighborId);
  });

  Object.entries(sideBuckets).forEach(([side, bucket]) => {
    bucket.forEach((neighborId, index) => {
      const slot = index - (bucket.length - 1) / 2;
      let x = 0;
      let y = 0;
      if (side === "top") {
        x = slot * 1.3;
        y = -1.75;
      } else if (side === "bottom") {
        x = slot * 1.3;
        y = 1.75;
      } else if (side === "left") {
        x = -1.95;
        y = slot * 1.25;
      } else {
        x = 1.95;
        y = slot * 1.25;
      }
      const snapped = snapToFreeGrid(x, y, occupied);
      positions[neighborId] = snapped;
      occupied.add(systemGridKey(snapped.x, snapped.y));
    });
  });

  const queue = Object.keys(positions).filter((id) => id !== hubId);
  const visited = new Set(Object.keys(positions));
  while (queue.length) {
    const currentId = queue.shift();
    const currentPos = positions[currentId];
    [...(graph[currentId] || [])]
      .filter((neighborId) => !visited.has(neighborId))
      .forEach((neighborId) => {
        const hint = sideHints?.[currentId]?.[neighborId];
        const directions = preferredDirectionsFromHint(hint);
        const candidate = directions
          .map(([dx, dy]) => ({ x: currentPos.x + dx, y: currentPos.y + dy }))
          .map((point) => snapToFreeGrid(point.x, point.y, occupied))[0];
        positions[neighborId] = candidate;
        occupied.add(systemGridKey(candidate.x, candidate.y));
        visited.add(neighborId);
        queue.push(neighborId);
      });
  }

  return chiplets.map((chiplet, index) => ({
    id: chiplet.id,
    x: positions[chiplet.id]?.x ?? index * 1.6,
    y: positions[chiplet.id]?.y ?? 0,
  }));
}

function isSimplePathGraph(graph, chiplets) {
  const degrees = chiplets.map((chiplet) => (graph[chiplet.id] || new Set()).size);
  if (degrees.some((degree) => degree > 2)) return false;
  const degreeOne = degrees.filter((degree) => degree === 1).length;
  return chiplets.length === 1 || degreeOne === 2;
}

function orderPathGraph(graph, chiplets) {
  const endpoint = chiplets.find((chiplet) => (graph[chiplet.id] || new Set()).size <= 1) || chiplets[0];
  const ordered = [];
  const visited = new Set();
  let current = endpoint.id;
  let previous = null;
  while (current && !visited.has(current)) {
    ordered.push(current);
    visited.add(current);
    const next = [...(graph[current] || [])].find((neighborId) => neighborId !== previous);
    previous = current;
    current = next || null;
  }
  return ordered;
}

function chooseSystemHub(chiplets, graph) {
  return chiplets
    .slice()
    .sort((left, right) => {
      const leftDegree = (graph[left.id] || new Set()).size;
      const rightDegree = (graph[right.id] || new Set()).size;
      const leftRole = (left.role || "chiplet") === "interposer" ? 1 : 0;
      const rightRole = (right.role || "chiplet") === "interposer" ? 1 : 0;
      if (rightRole !== leftRole) return rightRole - leftRole;
      if (rightDegree !== leftDegree) return rightDegree - leftDegree;
      return String(left.id).localeCompare(String(right.id), undefined, { numeric: true });
    })[0]?.id;
}

function preferredDirectionsFromHint(hint) {
  const primary = {
    top: [[0, -1.5], [-1.5, 0], [1.5, 0], [0, 1.5]],
    right: [[1.5, 0], [0, -1.5], [0, 1.5], [-1.5, 0]],
    bottom: [[0, 1.5], [-1.5, 0], [1.5, 0], [0, -1.5]],
    left: [[-1.5, 0], [0, -1.5], [0, 1.5], [1.5, 0]],
  };
  return primary[hint] || [[1.5, 0], [-1.5, 0], [0, -1.5], [0, 1.5]];
}

function snapToFreeGrid(x, y, occupied) {
  const rounded = { x: Math.round(x * 2) / 2, y: Math.round(y * 2) / 2 };
  if (!occupied.has(systemGridKey(rounded.x, rounded.y))) return rounded;
  const offsets = [
    [0.5, 0],
    [-0.5, 0],
    [0, 0.5],
    [0, -0.5],
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 0.5],
    [-1, 0.5],
    [1, -0.5],
    [-1, -0.5],
  ];
  for (const [dx, dy] of offsets) {
    const candidate = {
      x: Math.round((rounded.x + dx) * 2) / 2,
      y: Math.round((rounded.y + dy) * 2) / 2,
    };
    if (!occupied.has(systemGridKey(candidate.x, candidate.y))) {
      return candidate;
    }
  }
  return rounded;
}

function systemGridKey(x, y) {
  return `${x}:${y}`;
}

function buildSystemStackFrames(groups) {
  const membersByStack = new Map();
  (topology.stacks || []).forEach((stack) => {
    const members = groups.filter((group) => (stack.networks || []).includes(group.id));
    if (members.length) {
      membersByStack.set(stack.id, members);
    }
  });
  groups.forEach((group) => {
    if (!group.stack_id) return;
    if (!membersByStack.has(group.stack_id)) {
      membersByStack.set(group.stack_id, groups.filter((item) => item.stack_id === group.stack_id));
    }
  });

  const frames = [];
  membersByStack.forEach((members, stackId) => {
    const minX = Math.min(...members.map((group) => group.x));
    const minY = Math.min(...members.map((group) => group.y));
    const maxX = Math.max(...members.map((group) => group.x + group.width));
    const maxY = Math.max(...members.map((group) => group.y + group.height));
    frames.push({
      id: stackId,
      title: stackId,
      x: minX - 28,
      y: minY - 34,
      width: maxX - minX + 56,
      height: maxY - minY + 68,
      memberCount: members.length,
    });
  });
  return frames.sort((a, b) => a.title.localeCompare(b.title));
}

function appendSystemOverviewDecorations(svg, layout) {
  (layout.frames || []).forEach((frame) => {
    const rect = document.createElementNS(svg.namespaceURI, "rect");
    rect.setAttribute("x", frame.x);
    rect.setAttribute("y", frame.y);
    rect.setAttribute("width", frame.width);
    rect.setAttribute("height", frame.height);
    rect.setAttribute("rx", 26);
    rect.setAttribute("class", "stack-view-frame stack");
    svg.appendChild(rect);

    const title = document.createElementNS(svg.namespaceURI, "text");
    title.setAttribute("x", frame.x + 18);
    title.setAttribute("y", frame.y + 24);
    title.setAttribute("class", "stack-view-frame-title");
    title.textContent = `${frame.title} (${frame.memberCount})`;
    svg.appendChild(title);
  });
}

function routeSystemInterLinks(layout, interLinks) {
  const groupsById = Object.fromEntries(layout.groups.map((group) => [group.id, group]));
  const routerToChiplet = topology.routerToChiplet || {};
  const sideAssignments = new Map();
  const routeMeta = [];
  const pairUsage = new Map();

  interLinks.forEach((link) => {
    const srcGroup = groupsById[routerToChiplet[link.src]];
    const dstGroup = groupsById[routerToChiplet[link.dst]];
    const srcRouterPoint = layout.routerPositions[link.src];
    const dstRouterPoint = layout.routerPositions[link.dst];
    if (!srcGroup || !dstGroup || !srcRouterPoint || !dstRouterPoint) return;
    const srcSide = nearestGroupEdge(srcGroup, srcRouterPoint);
    const dstSide = nearestGroupEdge(dstGroup, dstRouterPoint);
    pushSideAssignment(sideAssignments, srcGroup.id, srcSide, { link, point: srcRouterPoint, direction: "src" });
    pushSideAssignment(sideAssignments, dstGroup.id, dstSide, { link, point: dstRouterPoint, direction: "dst" });
    routeMeta.push({
      link,
      srcGroup,
      dstGroup,
      srcRouterPoint,
      dstRouterPoint,
      srcSide,
      dstSide,
      pairKey: [srcGroup.id, dstGroup.id].sort().join("<->"),
      relationType: inferSystemRelation(srcGroup, dstGroup),
    });
  });

  const slotLookup = assignSystemAnchorSlots(sideAssignments);
  const obstacles = layout.groups.map((group) => ({
    x1: group.x,
    y1: group.y,
    x2: group.x + group.width,
    y2: group.y + group.height,
    groupId: group.id,
  }));
  const occupancy = new Map();
  const acceptedRoutes = [];

  return routeMeta.map((meta) => {
    const pairIndex = pairUsage.get(meta.pairKey) || 0;
    pairUsage.set(meta.pairKey, pairIndex + 1);
    const srcAnchor = systemAnchorPoint(
      meta.srcGroup,
      meta.srcRouterPoint,
      meta.srcSide,
      slotLookup.get(systemAnchorSlotKey(meta.srcGroup.id, meta.srcSide, meta.link.src, meta.link.dst, "src"))
    );
    const dstAnchor = systemAnchorPoint(
      meta.dstGroup,
      meta.dstRouterPoint,
      meta.dstSide,
      slotLookup.get(systemAnchorSlotKey(meta.dstGroup.id, meta.dstSide, meta.link.src, meta.link.dst, "dst"))
    );
    const points = routeSystemOrthogonal(
      meta.srcGroup,
      meta.dstGroup,
      srcAnchor,
      dstAnchor,
      meta.srcSide,
      meta.dstSide,
      obstacles,
      meta.relationType,
      pairIndex,
      acceptedRoutes
    );
    registerRouteOccupancy(points, occupancy, 24);
    acceptedRoutes.push(points);
    return {
      ...meta,
      points: compactPolyline(points),
    };
  });
}

function inferSystemRelation(srcGroup, dstGroup) {
  if (srcGroup.stack_id && srcGroup.stack_id === dstGroup.stack_id) {
    return "stack";
  }
  if ((srcGroup.role || "chiplet") === "interposer" || (dstGroup.role || "chiplet") === "interposer") {
    return "interposer";
  }
  return "chiplet";
}

function pushSideAssignment(map, groupId, side, entry) {
  const key = `${groupId}:${side}`;
  if (!map.has(key)) {
    map.set(key, []);
  }
  map.get(key).push(entry);
}

function systemAnchorSlotKey(groupId, side, src, dst, direction) {
  return `${groupId}:${side}:${src}:${dst}:${direction}`;
}

function assignSystemAnchorSlots(sideAssignments) {
  const lookup = new Map();
  sideAssignments.forEach((entries, key) => {
    const [, side] = key.split(":");
    entries.sort((left, right) => {
      const axis = side === "left" || side === "right" ? "y" : "x";
      return left.point[axis] - right.point[axis];
    });
    entries.forEach((entry, index) => {
      lookup.set(
        systemAnchorSlotKey(
          key.split(":")[0],
          side,
          entry.link.src,
          entry.link.dst,
          entry.direction
        ),
        { index, total: entries.length }
      );
    });
  });
  return lookup;
}

function nearestGroupEdge(group, point) {
  const distances = [
    { side: "left", value: Math.abs(point.x - group.x) },
    { side: "right", value: Math.abs(point.x - (group.x + group.width)) },
    { side: "top", value: Math.abs(point.y - group.y) },
    { side: "bottom", value: Math.abs(point.y - (group.y + group.height)) },
  ];
  distances.sort((a, b) => a.value - b.value);
  return distances[0].side;
}

function systemAnchorPoint(group, routerPoint, side, slotInfo) {
  const total = Math.max(1, slotInfo?.total || 1);
  const index = slotInfo?.index || 0;
  const fraction = (index + 1) / (total + 1);
  if (side === "left" || side === "right") {
    const start = group.y + 16;
    const end = group.y + group.height - 16;
    return {
      x: side === "left" ? group.x : group.x + group.width,
      y: clamp(start, end, group.y + (routerPoint.y - group.y) * 0.7 + (end - start) * 0.3 * fraction),
    };
  }
  const start = group.x + 16;
  const end = group.x + group.width - 16;
  return {
    x: clamp(start, end, group.x + (routerPoint.x - group.x) * 0.7 + (end - start) * 0.3 * fraction),
    y: side === "top" ? group.y : group.y + group.height,
  };
}

function clamp(min, max, value) {
  return Math.max(min, Math.min(max, value));
}

function offsetPointFromSide(point, side, distance) {
  if (side === "left") return { x: point.x - distance, y: point.y };
  if (side === "right") return { x: point.x + distance, y: point.y };
  if (side === "top") return { x: point.x, y: point.y - distance };
  return { x: point.x, y: point.y + distance };
}

function routeSystemOrthogonal(srcGroup, dstGroup, srcAnchor, dstAnchor, srcSide, dstSide, obstacles, relationType, pairIndex, acceptedRoutes) {
  const laneOffset = 18 + pairIndex * 8;
  const start = offsetPointFromSide(srcAnchor, srcSide, laneOffset);
  const end = offsetPointFromSide(dstAnchor, dstSide, laneOffset);
  const activeObstacles = obstacles.filter(
    (obstacle) => obstacle.groupId !== srcGroup.id && obstacle.groupId !== dstGroup.id
  );
  const laneJitter = (pairIndex - 1.5) * 14;
  const outerMargin = 54 + pairIndex * 10;
  const minX = Math.min(...obstacles.map((obstacle) => obstacle.x1)) - outerMargin;
  const maxX = Math.max(...obstacles.map((obstacle) => obstacle.x2)) + outerMargin;
  const minY = Math.min(...obstacles.map((obstacle) => obstacle.y1)) - outerMargin;
  const maxY = Math.max(...obstacles.map((obstacle) => obstacle.y2)) + outerMargin;
  const betweenX = (srcGroup.x + srcGroup.width + dstGroup.x) / 2 + laneJitter;
  const betweenY = (srcGroup.y + srcGroup.height + dstGroup.y) / 2 + laneJitter;

  const candidates = [];
  candidates.push([srcAnchor, start, end, dstAnchor]);
  candidates.push([srcAnchor, start, { x: end.x, y: start.y }, end, dstAnchor]);
  candidates.push([srcAnchor, start, { x: start.x, y: end.y }, end, dstAnchor]);

  if ((srcSide === "left" || srcSide === "right") && (dstSide === "left" || dstSide === "right")) {
    candidates.push([srcAnchor, start, { x: betweenX, y: start.y }, { x: betweenX, y: end.y }, end, dstAnchor]);
    candidates.push([srcAnchor, start, { x: minX, y: start.y }, { x: minX, y: end.y }, end, dstAnchor]);
    candidates.push([srcAnchor, start, { x: maxX, y: start.y }, { x: maxX, y: end.y }, end, dstAnchor]);
  } else if ((srcSide === "top" || srcSide === "bottom") && (dstSide === "top" || dstSide === "bottom")) {
    candidates.push([srcAnchor, start, { x: start.x, y: betweenY }, { x: end.x, y: betweenY }, end, dstAnchor]);
    candidates.push([srcAnchor, start, { x: start.x, y: minY }, { x: end.x, y: minY }, end, dstAnchor]);
    candidates.push([srcAnchor, start, { x: start.x, y: maxY }, { x: end.x, y: maxY }, end, dstAnchor]);
  } else {
    candidates.push([srcAnchor, start, { x: start.x, y: betweenY }, { x: end.x, y: betweenY }, end, dstAnchor]);
    candidates.push([srcAnchor, start, { x: betweenX, y: start.y }, { x: betweenX, y: end.y }, end, dstAnchor]);
    candidates.push([srcAnchor, start, { x: start.x, y: minY }, { x: end.x, y: minY }, end, dstAnchor]);
    candidates.push([srcAnchor, start, { x: minX, y: start.y }, { x: minX, y: end.y }, end, dstAnchor]);
    if (relationType === "stack") {
      candidates.push([srcAnchor, start, { x: start.x, y: maxY }, { x: end.x, y: maxY }, end, dstAnchor]);
    }
  }

  let bestRoute = null;
  let bestScore = Number.POSITIVE_INFINITY;
  let bestVerifiedRoute = null;
  let bestVerifiedScore = Number.POSITIVE_INFINITY;
  candidates.forEach((candidate) => {
    const route = compactPolyline(candidate);
    const score = scoreSystemRoute(route, activeObstacles, acceptedRoutes || []);
    const verified = verifySystemRoute(route, activeObstacles, acceptedRoutes || []);
    if (verified && score < bestVerifiedScore) {
      bestVerifiedScore = score;
      bestVerifiedRoute = route;
    }
    if (score < bestScore) {
      bestScore = score;
      bestRoute = route;
    }
  });
  return bestVerifiedRoute || bestRoute || [srcAnchor, start, end, dstAnchor];
}

function scoreSystemRoute(points, obstacles, acceptedRoutes) {
  let intersections = 0;
  let length = 0;
  let overlaps = 0;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    length += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
    intersections += obstacles.filter((obstacle) => segmentIntersectsObstacle(a, b, obstacle)).length;
    overlaps += acceptedRoutes.reduce(
      (total, route) => total + countSegmentRouteOverlaps(a, b, route),
      0
    );
  }
  return intersections * 100000 + overlaps * 25000 + length + Math.max(0, points.length - 2) * 40;
}

function segmentIntersectsObstacle(a, b, obstacle) {
  const pad = 10;
  const x1 = obstacle.x1 - pad;
  const y1 = obstacle.y1 - pad;
  const x2 = obstacle.x2 + pad;
  const y2 = obstacle.y2 + pad;
  if (a.x === b.x) {
    const x = a.x;
    const minY = Math.min(a.y, b.y);
    const maxY = Math.max(a.y, b.y);
    return x > x1 && x < x2 && maxY > y1 && minY < y2;
  }
  if (a.y === b.y) {
    const y = a.y;
    const minX = Math.min(a.x, b.x);
    const maxX = Math.max(a.x, b.x);
    return y > y1 && y < y2 && maxX > x1 && minX < x2;
  }
  return false;
}

function countSegmentRouteOverlaps(a, b, route) {
  let overlaps = 0;
  for (let index = 1; index < route.length; index += 1) {
    if (segmentsOverlapBeyondEndpoint(a, b, route[index - 1], route[index])) {
      overlaps += 1;
    }
  }
  return overlaps;
}

function segmentsOverlapBeyondEndpoint(a1, a2, b1, b2) {
  const verticalA = a1.x === a2.x;
  const verticalB = b1.x === b2.x;
  const horizontalA = a1.y === a2.y;
  const horizontalB = b1.y === b2.y;
  const tolerance = 0.1;

  if (verticalA && verticalB && Math.abs(a1.x - b1.x) < tolerance) {
    const aMin = Math.min(a1.y, a2.y);
    const aMax = Math.max(a1.y, a2.y);
    const bMin = Math.min(b1.y, b2.y);
    const bMax = Math.max(b1.y, b2.y);
    return Math.min(aMax, bMax) - Math.max(aMin, bMin) > 6;
  }

  if (horizontalA && horizontalB && Math.abs(a1.y - b1.y) < tolerance) {
    const aMin = Math.min(a1.x, a2.x);
    const aMax = Math.max(a1.x, a2.x);
    const bMin = Math.min(b1.x, b2.x);
    const bMax = Math.max(b1.x, b2.x);
    return Math.min(aMax, bMax) - Math.max(aMin, bMin) > 6;
  }

  return false;
}

function verifySystemRoute(points, obstacles, acceptedRoutes) {
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    if (obstacles.some((obstacle) => segmentIntersectsObstacle(a, b, obstacle))) {
      return false;
    }
    if (acceptedRoutes.some((route) => countSegmentRouteOverlaps(a, b, route) > 0)) {
      return false;
    }
  }
  return true;
}

function routeAroundObstacles(start, end, obstacles, width, height, occupancy) {
  const cell = 24;
  const cols = Math.max(4, Math.ceil(width / cell));
  const rows = Math.max(4, Math.ceil(height / cell));
  const blocked = new Set();
  obstacles.forEach((obstacle) => {
    const minCol = Math.max(0, Math.floor((obstacle.x1 + 8) / cell));
    const maxCol = Math.min(cols - 1, Math.ceil((obstacle.x2 - 8) / cell));
    const minRow = Math.max(0, Math.floor((obstacle.y1 + 8) / cell));
    const maxRow = Math.min(rows - 1, Math.ceil((obstacle.y2 - 8) / cell));
    for (let col = minCol; col <= maxCol; col += 1) {
      for (let row = minRow; row <= maxRow; row += 1) {
        blocked.add(`${col},${row}`);
      }
    }
  });

  const startCell = pointToGridCell(start, cell, cols, rows);
  const endCell = pointToGridCell(end, cell, cols, rows);
  blocked.delete(`${startCell.x},${startCell.y}`);
  blocked.delete(`${endCell.x},${endCell.y}`);

  const frontier = [{ ...startCell, cost: 0, priority: manhattan(startCell, endCell), dir: "" }];
  const cameFrom = new Map();
  const bestCost = new Map([[`${startCell.x},${startCell.y}`, 0]]);

  while (frontier.length) {
    frontier.sort((a, b) => a.priority - b.priority);
    const current = frontier.shift();
    if (current.x === endCell.x && current.y === endCell.y) {
      return gridPathToPoints(reconstructGridPath(cameFrom, current), cell);
    }
    for (const next of neighborCells(current, cols, rows)) {
      const key = `${next.x},${next.y}`;
      if (blocked.has(key)) continue;
      const direction = next.x === current.x ? (next.y > current.y ? "down" : "up") : (next.x > current.x ? "right" : "left");
      const bendPenalty = current.dir && current.dir !== direction ? 0.35 : 0;
      const occupancyPenalty = occupancy.get(key) || 0;
      const candidate = current.cost + 1 + bendPenalty + occupancyPenalty * 0.2;
      if (candidate >= (bestCost.get(key) ?? Number.POSITIVE_INFINITY)) continue;
      bestCost.set(key, candidate);
      cameFrom.set(key, { x: current.x, y: current.y });
      frontier.push({
        ...next,
        dir: direction,
        cost: candidate,
        priority: candidate + manhattan(next, endCell),
      });
    }
  }

  return [
    { x: start.x, y: end.y },
  ];
}

function pointToGridCell(point, cell, cols, rows) {
  return {
    x: clamp(0, cols - 1, Math.round(point.x / cell)),
    y: clamp(0, rows - 1, Math.round(point.y / cell)),
  };
}

function manhattan(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function neighborCells(cell, cols, rows) {
  const deltas = [
    { x: 1, y: 0 },
    { x: -1, y: 0 },
    { x: 0, y: 1 },
    { x: 0, y: -1 },
  ];
  return deltas
    .map((delta) => ({ x: cell.x + delta.x, y: cell.y + delta.y }))
    .filter((item) => item.x >= 0 && item.x < cols && item.y >= 0 && item.y < rows);
}

function reconstructGridPath(cameFrom, current) {
  const path = [{ x: current.x, y: current.y }];
  let cursor = `${current.x},${current.y}`;
  while (cameFrom.has(cursor)) {
    const parent = cameFrom.get(cursor);
    path.push(parent);
    cursor = `${parent.x},${parent.y}`;
  }
  path.reverse();
  return path;
}

function gridPathToPoints(path, cell) {
  if (path.length <= 2) return [];
  return path.slice(1, -1).map((item) => ({
    x: item.x * cell,
    y: item.y * cell,
  }));
}

function registerRouteOccupancy(points, occupancy, cell) {
  points.forEach((point) => {
    const key = `${Math.round(point.x / cell)},${Math.round(point.y / cell)}`;
    occupancy.set(key, (occupancy.get(key) || 0) + 1);
  });
}

function compactPolyline(points) {
  const result = [];
  points.forEach((point) => {
    const rounded = { x: Math.round(point.x * 10) / 10, y: Math.round(point.y * 10) / 10 };
    const prev = result[result.length - 1];
    if (prev && Math.abs(prev.x - rounded.x) < 0.1 && Math.abs(prev.y - rounded.y) < 0.1) {
      return;
    }
    result.push(rounded);
    while (result.length >= 3) {
      const a = result[result.length - 3];
      const b = result[result.length - 2];
      const c = result[result.length - 1];
      if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) {
        result.splice(result.length - 2, 1);
      } else {
        break;
      }
    }
  });
  return result;
}

// The system overview has two explicit modes:
// - a simple grouped layout for small topologies without stack metadata
// - a stack-aware layout that mirrors the builder-side stack view
// Keeping those modes separate prevents runtime rendering from having to infer
// stack semantics out of router positions later.
function systemGroupLayout() {
  if (topology.stacks && topology.stacks.length) {
    return systemStackGroupLayout();
  }
  const chiplets = topology.chiplets.filter((chiplet) => (chiplet.role || "chiplet") !== "interposer");
  const interposers = topology.chiplets.filter((chiplet) => (chiplet.role || "chiplet") === "interposer");
  const groups = [];
  const topY = 80;
  const bottomY = interposers.length ? 300 : 210;
  const chipStep = 860 / Math.max(1, chiplets.length);
  chiplets.forEach((chiplet, index) => {
    groups.push({
      ...chiplet,
      role: chiplet.role || "chiplet",
      x: 80 + chipStep * index,
      y: topY,
      width: Math.min(190, Math.max(140, chipStep - 34)),
      height: 95,
    });
  });
  const interStep = 860 / Math.max(1, interposers.length);
  interposers.forEach((chiplet, index) => {
    const singleInterposer = interposers.length === 1;
    groups.push({
      ...chiplet,
      role: "interposer",
      x: singleInterposer ? 80 : 80 + interStep * index,
      y: bottomY,
      width: singleInterposer ? 860 : Math.min(260, Math.max(180, interStep - 34)),
      height: 82,
    });
  });
  if (!interposers.length && chiplets.length > 3) {
    groups.forEach((group, index) => {
      group.y = index % 2 === 0 ? 80 : 250;
    });
  }
  return {
    width: 980,
    height: 430,
    groups,
    frames: [],
    guides: [],
    bands: [],
    stacked: false,
  };
}

// Stack-aware layout is the runtime counterpart to the configuration stack
// preview. Every visible group keeps band/frame/level metadata so higher-level
// routing can reason about intra-stack, same-layer, and cross-layer links
// without falling back to geometry guesses.
function systemStackGroupLayout() {
  const chipletById = Object.fromEntries(topology.chiplets.map((chiplet) => [chiplet.id, chiplet]));
  const used = new Set();
  const stackDefs = (topology.stacks || []).map((stack) => ({
    id: stack.id,
    networks: (stack.networks || []).filter((networkId) => chipletById[networkId]),
  })).filter((stack) => stack.networks.length);
  stackDefs.forEach((stack) => {
    stack.networks.forEach((networkId) => used.add(networkId));
  });
  topology.chiplets.forEach((chiplet) => {
    if (!used.has(chiplet.id)) {
      stackDefs.push({ id: `${chiplet.id}_stack`, networks: [chiplet.id], synthetic: true });
    }
  });

  const topLayerEntries = stackDefs.filter((stack) =>
    stack.networks.some((networkId) => (chipletById[networkId].role || "chiplet") !== "interposer")
  );
  const lowerLayerEntries = stackDefs.filter((stack) =>
    stack.networks.every((networkId) => (chipletById[networkId].role || "chiplet") === "interposer")
  );
  const groups = [];
  const frames = [];
  const guides = [];
  const bands = [];
  const maxLevels = Math.max(
    1,
    ...topLayerEntries.map((stack) => stack.networks.length),
    ...lowerLayerEntries.map((stack) => stack.networks.length)
  );
  const frameWidth = 300;
  const frameGap = 52;
  const leftMargin = 70;
  const boxWidth = 220;
  const boxHeight = 84;
  const chipletLayerTop = 84;
  const levelGap = 112;
  const framePaddingTop = 44;
  const framePaddingBottom = 38;
  const topBandHeight = (maxLevels - 1) * levelGap + boxHeight + framePaddingTop + framePaddingBottom;
  const lowerBandTop = chipletLayerTop + topBandHeight + 84;
  const lowerBandHeight = boxHeight + framePaddingTop + framePaddingBottom;
  const topBandWidth = topLayerEntries.length
    ? topLayerEntries.length * frameWidth + (topLayerEntries.length - 1) * frameGap
    : frameWidth;
  const lowerBandWidth = lowerLayerEntries.length
    ? lowerLayerEntries.length * frameWidth + (lowerLayerEntries.length - 1) * frameGap
    : 0;
  const contentWidth = Math.max(topBandWidth, lowerBandWidth, frameWidth);
  const width = Math.max(980, leftMargin * 2 + contentWidth);
  const height = lowerBandTop + lowerBandHeight + 70;
  const topBandLeft = leftMargin + (contentWidth - topBandWidth) / 2;
  const lowerBandLeft = leftMargin + (contentWidth - Math.max(lowerBandWidth, frameWidth)) / 2;

  const layerYs = Array.from({ length: maxLevels }, (_, level) => ({
    level,
    y: chipletLayerTop + (maxLevels - 1 - level) * levelGap + boxHeight / 2,
  }));
  layerYs.forEach(({ level, y }) => {
    guides.push({
      level,
      x1: leftMargin - 16,
      x2: leftMargin + contentWidth + 16,
      y,
    });
  });

  bands.push({
    id: "chiplet-layer",
    title: "chiplet layer",
    x: topBandLeft,
    y: chipletLayerTop - framePaddingTop - 24,
  });
  if (lowerLayerEntries.length) {
    bands.push({
      id: "interposer-layer",
      title: "interposer layer",
      x: lowerBandLeft,
      y: lowerBandTop - framePaddingTop - 24,
    });
  }

  const centers = {};
  function addFrameEntries(entries, startX, bandId, bandTopY) {
    entries.forEach((stack, columnIndex) => {
      const frameX = startX + columnIndex * (frameWidth + frameGap);
      const frameY = bandTopY - framePaddingTop;
      const frameHeight =
        bandId === "chiplet-layer"
          ? topBandHeight
          : lowerBandHeight;
      frames.push({
        id: stack.id,
        title: stack.synthetic ? "standalone" : stack.id,
        x: frameX,
        y: frameY,
        width: frameWidth,
        height: frameHeight,
        band: bandId,
        isStack: !stack.synthetic && stack.networks.length > 1,
        railX: frameX + 30,
        railY1: bandId === "chiplet-layer" ? layerYs[layerYs.length - 1].y + 36 : null,
        railY2: bandId === "chiplet-layer" ? layerYs[0].y - 36 : null,
        levels: bandId === "chiplet-layer" ? layerYs.map((entry) => entry.y) : [],
      });
      stack.networks.forEach((networkId, level) => {
        const chiplet = chipletById[networkId];
        const centerY =
          bandId === "chiplet-layer"
            ? layerYs[maxLevels - 1 - level].y
            : lowerBandTop + boxHeight / 2;
        const group = {
          ...chiplet,
          role: chiplet.role || "chiplet",
          stack_id: stack.synthetic ? "" : stack.id,
          stack_level: level,
          stack_size: stack.networks.length,
          stack_order: "bottom-to-top",
          band: bandId,
          frame_id: stack.id,
          x: frameX + (frameWidth - boxWidth) / 2,
          y: centerY - boxHeight / 2,
          width: boxWidth,
          height: boxHeight,
        };
        centers[networkId] = group;
        groups.push(group);
      });
    });
  }

  addFrameEntries(topLayerEntries, topBandLeft, "chiplet-layer", chipletLayerTop);
  if (lowerLayerEntries.length) {
    addFrameEntries(lowerLayerEntries, lowerBandLeft, "interposer-layer", lowerBandTop);
  }

  return {
    width,
    height,
    groups,
    frames,
    guides,
    bands,
    stacked: true,
    layerYs,
  };
}

function appendSystemLayoutDecorations(svg, layout) {
  (layout.guides || []).forEach((guide) => {
    const line = document.createElementNS(svg.namespaceURI, "line");
    line.setAttribute("x1", guide.x1);
    line.setAttribute("y1", guide.y);
    line.setAttribute("x2", guide.x2);
    line.setAttribute("y2", guide.y);
    line.setAttribute("class", "stack-view-guide");
    svg.appendChild(line);

    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", guide.x1 - 6);
    label.setAttribute("y", guide.y);
    label.setAttribute("class", "stack-view-global-level");
    label.textContent = `L${guide.level}`;
    svg.appendChild(label);
  });

  (layout.bands || []).forEach((band) => {
    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", band.x);
    label.setAttribute("y", band.y);
    label.setAttribute("class", "stack-view-band-title");
    label.textContent = band.title;
    svg.appendChild(label);
  });

  (layout.frames || []).forEach((frame) => {
    const rect = document.createElementNS(svg.namespaceURI, "rect");
    rect.setAttribute("x", frame.x);
    rect.setAttribute("y", frame.y);
    rect.setAttribute("width", frame.width);
    rect.setAttribute("height", frame.height);
    rect.setAttribute("rx", 24);
    rect.setAttribute("class", frame.isStack ? "stack-view-frame stack" : "stack-view-frame single");
    svg.appendChild(rect);

    const title = document.createElementNS(svg.namespaceURI, "text");
    title.setAttribute("x", frame.x + 18);
    title.setAttribute("y", frame.y + 26);
    title.setAttribute("class", "stack-view-frame-title");
    title.textContent = frame.title;
    svg.appendChild(title);

    if (frame.isStack && frame.railY1 !== null) {
      const rail = document.createElementNS(svg.namespaceURI, "line");
      rail.setAttribute("x1", frame.railX);
      rail.setAttribute("y1", frame.railY1);
      rail.setAttribute("x2", frame.railX);
      rail.setAttribute("y2", frame.railY2);
      rail.setAttribute("class", "stack-view-rail");
      svg.appendChild(rail);

      frame.levels.forEach((y) => {
        const dot = document.createElementNS(svg.namespaceURI, "circle");
        dot.setAttribute("cx", frame.railX);
        dot.setAttribute("cy", y);
        dot.setAttribute("r", 9);
        dot.setAttribute("class", "stack-view-rail-dot");
        svg.appendChild(dot);
      });
    }
  });
}

function systemSideKey(groupId, side, channel) {
  return `${groupId}:${side}:${channel}`;
}

// Edge slots follow the exact spacing rule used by the builder stack view:
// 1 link -> 1/2, 2 links -> 1/3 & 2/3, etc. That keeps the runtime view
// visually stable relative to the configuration preview.
function systemSlotFraction(index, total) {
  if (total <= 1) return 0.5;
  return (index + 1) / (total + 1);
}

// Different routing channels own different subranges on the same box edge.
// This prevents intra-stack vertical traffic and cross-layer traffic from
// appearing to leave the same component from the same exact point.
function systemEdgeAnchor(group, side, slot) {
  const total = Math.max(1, slot.total || 1);
  const fraction = systemSlotFraction(slot.index || 0, total);
  if (side === "top" || side === "bottom") {
    const fullSpan = group.width * 0.86;
    let start = group.x + (group.width - fullSpan) / 2;
    let span = fullSpan;
    if (slot.channel === "intra-stack") {
      span = fullSpan * 0.42;
      start = group.x + (group.width - fullSpan) / 2;
    } else if (slot.channel === "cross-layer") {
      span = fullSpan * 0.42;
      start = group.x + (group.width - fullSpan) / 2 + fullSpan * 0.58;
    }
    return {
      x: start + fraction * span,
      y: side === "top" ? group.y : group.y + group.height,
    };
  }
  const fullSpan = group.height * 0.72;
  const start = group.y + (group.height - fullSpan) / 2;
  return {
    x: side === "left" ? group.x : group.x + group.width,
    y: start + fraction * fullSpan,
  };
}

// High-level link classification is a first-class step. Rendering consumes the
// classification result instead of reverse-engineering whether a pair should be
// vertical in a stack, horizontal on the same layer, or routed across layers.
function classifySystemLink(srcGroup, dstGroup) {
  if (srcGroup.frame_id && srcGroup.frame_id === dstGroup.frame_id && srcGroup.band === dstGroup.band) {
    const srcIsUpper = (srcGroup.stack_level || 0) > (dstGroup.stack_level || 0);
    return {
      type: "intra-stack",
      srcSide: srcIsUpper ? "bottom" : "top",
      dstSide: srcIsUpper ? "top" : "bottom",
      srcChannel: "intra-stack",
      dstChannel: "intra-stack",
    };
  }
  if (srcGroup.band && dstGroup.band && srcGroup.band !== dstGroup.band) {
    const srcIsUpper = srcGroup.band === "chiplet-layer";
    return {
      type: "cross-layer",
      srcSide: srcIsUpper ? "bottom" : "top",
      dstSide: srcIsUpper ? "top" : "bottom",
      srcChannel: "cross-layer",
      dstChannel: "cross-layer",
    };
  }
  const srcCenterX = srcGroup.x + srcGroup.width / 2;
  const dstCenterX = dstGroup.x + dstGroup.width / 2;
  return {
    type: "same-layer",
    srcSide: srcCenterX <= dstCenterX ? "right" : "left",
    dstSide: srcCenterX <= dstCenterX ? "left" : "right",
    srcChannel: "same-layer",
    dstChannel: "same-layer",
  };
}

// Route construction is kept separate from SVG emission so path allocation,
// pair-level corridor reservation, and per-edge slot use can be debugged
// independently from color/heat rendering.
function buildSystemInterLinkRoutes(layout, interLinks) {
  const groupsById = Object.fromEntries(layout.groups.map((group) => [group.id, group]));
  const frameById = Object.fromEntries((layout.frames || []).map((frame) => [frame.id, frame]));
  const sideTotals = new Map();
  const sideUsage = new Map();
  const pairTotals = new Map();
  const pairUsage = new Map();
  const linkMeta = interLinks.map((link) => {
    const srcGroup = groupsById[topology.routerToChiplet?.[link.src]];
    const dstGroup = groupsById[topology.routerToChiplet?.[link.dst]];
    if (!srcGroup || !dstGroup) {
      return null;
    }
    const relation = classifySystemLink(srcGroup, dstGroup);
    const pairKey = [srcGroup.id, dstGroup.id, relation.type].sort().join("<->");
    sideTotals.set(
      systemSideKey(srcGroup.id, relation.srcSide, relation.srcChannel),
      (sideTotals.get(systemSideKey(srcGroup.id, relation.srcSide, relation.srcChannel)) || 0) + 1
    );
    sideTotals.set(
      systemSideKey(dstGroup.id, relation.dstSide, relation.dstChannel),
      (sideTotals.get(systemSideKey(dstGroup.id, relation.dstSide, relation.dstChannel)) || 0) + 1
    );
    pairTotals.set(pairKey, (pairTotals.get(pairKey) || 0) + 1);
    return { link, srcGroup, dstGroup, relation, pairKey };
  });

  const topBandBottom = (layout.frames || [])
    .filter((frame) => frame.band === "chiplet-layer")
    .reduce((max, frame) => Math.max(max, frame.y + frame.height), 0);
  const lowerBandTop = (layout.frames || [])
    .filter((frame) => frame.band === "interposer-layer")
    .reduce((min, frame) => Math.min(min, frame.y), Number.POSITIVE_INFINITY);

  return linkMeta.map((meta) => {
    if (!meta) return null;
    const { link, srcGroup, dstGroup, relation, pairKey } = meta;
    const srcSlotKey = systemSideKey(srcGroup.id, relation.srcSide, relation.srcChannel);
    const dstSlotKey = systemSideKey(dstGroup.id, relation.dstSide, relation.dstChannel);
    const srcSlot = {
      index: sideUsage.get(srcSlotKey) || 0,
      total: sideTotals.get(srcSlotKey) || 1,
      channel: relation.srcChannel,
    };
    const dstSlot = {
      index: sideUsage.get(dstSlotKey) || 0,
      total: sideTotals.get(dstSlotKey) || 1,
      channel: relation.dstChannel,
    };
    sideUsage.set(srcSlotKey, srcSlot.index + 1);
    sideUsage.set(dstSlotKey, dstSlot.index + 1);

    const pairIndex = pairUsage.get(pairKey) || 0;
    const pairTotal = pairTotals.get(pairKey) || 1;
    pairUsage.set(pairKey, pairIndex + 1);
    const pairFraction = systemSlotFraction(pairIndex, pairTotal);
    const srcPoint = systemEdgeAnchor(srcGroup, relation.srcSide, srcSlot);
    const dstPoint = systemEdgeAnchor(dstGroup, relation.dstSide, dstSlot);
    let points = [srcPoint, dstPoint];

    if (relation.type === "cross-layer" && Number.isFinite(lowerBandTop) && topBandBottom > 0) {
      const corridorTop = topBandBottom + 18;
      const corridorBottom = lowerBandTop - 18;
      const laneY = corridorTop + pairFraction * Math.max(24, corridorBottom - corridorTop);
      points = [
        srcPoint,
        { x: srcPoint.x, y: laneY },
        { x: dstPoint.x, y: laneY },
        dstPoint,
      ];
    } else if (relation.type === "same-layer") {
      const leftGroup = srcPoint.x <= dstPoint.x ? srcGroup : dstGroup;
      const rightGroup = srcPoint.x <= dstPoint.x ? dstGroup : srcGroup;
      const leftFrame = frameById[leftGroup.frame_id];
      const rightFrame = frameById[rightGroup.frame_id];
      const corridorStart = leftFrame ? leftFrame.x + leftFrame.width + 14 : Math.min(srcPoint.x, dstPoint.x) + 18;
      const corridorEnd = rightFrame ? rightFrame.x - 14 : Math.max(srcPoint.x, dstPoint.x) - 18;
      const laneX = corridorStart + pairFraction * Math.max(30, corridorEnd - corridorStart);
      points = [
        srcPoint,
        { x: laneX, y: srcPoint.y },
        { x: laneX, y: dstPoint.y },
        dstPoint,
      ];
    }

    return {
      link,
      srcGroup,
      dstGroup,
      relationType: relation.type,
      points,
    };
  });
}

function appendSystemGroupGlow(svg, group, state, scale) {
  const heat = systemGroupHeat(group, state, scale);
  if (heat.intensity <= 0) return;
  const glow = document.createElementNS(svg.namespaceURI, "rect");
  glow.setAttribute("x", group.x - 18);
  glow.setAttribute("y", group.y - 18);
  glow.setAttribute("width", group.width + 36);
  glow.setAttribute("height", group.height + 36);
  glow.setAttribute("rx", 26);
  glow.setAttribute("fill", hotColor(heat.intensity));
  glow.setAttribute("opacity", 0.32 + heat.intensity * 0.32);
  glow.setAttribute("filter", "url(#system-thermal-blur)");
  svg.appendChild(glow);
}

function appendSystemGroupPatterns(defs) {
  const chipletPattern = document.createElementNS(defs.namespaceURI, "pattern");
  chipletPattern.setAttribute("id", "system-chiplet-pattern");
  chipletPattern.setAttribute("patternUnits", "userSpaceOnUse");
  chipletPattern.setAttribute("width", "18");
  chipletPattern.setAttribute("height", "18");
  chipletPattern.innerHTML = `
    <rect width="18" height="18" fill="#dbe7f1"></rect>
    <path d="M -4 18 L 18 -4 M 6 22 L 22 6" stroke="#c7d8e5" stroke-width="3" opacity="0.85"></path>
  `;
  defs.appendChild(chipletPattern);

  const chipletTexture = document.createElementNS(defs.namespaceURI, "pattern");
  chipletTexture.setAttribute("id", "system-chiplet-texture");
  chipletTexture.setAttribute("patternUnits", "userSpaceOnUse");
  chipletTexture.setAttribute("width", "18");
  chipletTexture.setAttribute("height", "18");
  chipletTexture.innerHTML = `
    <path d="M -4 18 L 18 -4 M 6 22 L 22 6" stroke="#ffffff" stroke-width="3" opacity="0.22"></path>
  `;
  defs.appendChild(chipletTexture);

  const interposerPattern = document.createElementNS(defs.namespaceURI, "pattern");
  interposerPattern.setAttribute("id", "system-interposer-pattern");
  interposerPattern.setAttribute("patternUnits", "userSpaceOnUse");
  interposerPattern.setAttribute("width", "22");
  interposerPattern.setAttribute("height", "22");
  interposerPattern.innerHTML = `
    <rect width="22" height="22" fill="#d8e8df"></rect>
    <path d="M 0 11 H 22 M 11 0 V 22" stroke="#b4d0bf" stroke-width="2" opacity="0.9"></path>
    <circle cx="11" cy="11" r="2.4" fill="#7da18b" opacity="0.75"></circle>
  `;
  defs.appendChild(interposerPattern);

  const interposerTexture = document.createElementNS(defs.namespaceURI, "pattern");
  interposerTexture.setAttribute("id", "system-interposer-texture");
  interposerTexture.setAttribute("patternUnits", "userSpaceOnUse");
  interposerTexture.setAttribute("width", "22");
  interposerTexture.setAttribute("height", "22");
  interposerTexture.innerHTML = `
    <path d="M 0 11 H 22 M 11 0 V 22" stroke="#ffffff" stroke-width="2" opacity="0.26"></path>
    <circle cx="11" cy="11" r="2.4" fill="#ffffff" opacity="0.24"></circle>
  `;
  defs.appendChild(interposerTexture);
}

function appendSystemGroup(svg, group, state, scale, nodeHeats, nodeHeatRange) {
  const heat = nodeHeats?.get(group.id) || systemGroupHeat(group, state, scale);
  const roleName = group.role || "chiplet";
  const directHeat = systemHeatMode === "node-color";
  const nodeColorIntensity = systemNodeColorIntensity(heat.intensity, nodeHeatRange);
  const groupNode = document.createElementNS(svg.namespaceURI, "g");
  groupNode.setAttribute("class", "system-group-node");
  groupNode.addEventListener("click", () => selectChipletGroup(group.id));

  const rect = document.createElementNS(svg.namespaceURI, "rect");
  rect.setAttribute("x", group.x);
  rect.setAttribute("y", group.y);
  rect.setAttribute("width", group.width);
  rect.setAttribute("height", group.height);
  rect.setAttribute("rx", 18);
  rect.setAttribute("class", `system-group system-group-${roleName}`);
  rect.setAttribute(
    "fill",
    directHeat
      ? blueRedColor(nodeColorIntensity)
      : roleName === "interposer"
        ? "url(#system-interposer-pattern)"
        : "url(#system-chiplet-pattern)"
  );
  attachHover(rect, {
    kind: "system_group",
    id: group.id,
    role: group.role || "chiplet",
    routers: group.routers.length,
    occupied: heat.occupied,
    stored: heat.stored,
    waiting: heat.waiting,
    routerDwell: heat.routerDwell,
    internalRecent: heat.internalRecent,
    heat: heat.intensity.toFixed(2),
    nodeColorHeat: directHeat ? nodeColorIntensity.toFixed(2) : undefined,
    stack: group.stack_id || undefined,
    stackLevel:
      group.stack_level === null || group.stack_level === undefined
        ? undefined
        : `${group.stack_level + 1}/${group.stack_size || 1} (${group.stack_order || "bottom-to-top"})`,
  });
  groupNode.appendChild(rect);

  if (directHeat) {
    const texture = document.createElementNS(svg.namespaceURI, "rect");
    texture.setAttribute("x", group.x);
    texture.setAttribute("y", group.y);
    texture.setAttribute("width", group.width);
    texture.setAttribute("height", group.height);
    texture.setAttribute("rx", 18);
    texture.setAttribute("class", "system-group-texture");
    texture.setAttribute(
      "fill",
      roleName === "interposer"
        ? "url(#system-interposer-texture)"
        : "url(#system-chiplet-texture)"
    );
    groupNode.appendChild(texture);
  } else if (heat.intensity > 0) {
    const heatRect = document.createElementNS(svg.namespaceURI, "rect");
    heatRect.setAttribute("x", group.x);
    heatRect.setAttribute("y", group.y);
    heatRect.setAttribute("width", group.width);
    heatRect.setAttribute("height", group.height);
    heatRect.setAttribute("rx", 18);
    heatRect.setAttribute("class", "system-group-heat");
    heatRect.setAttribute("fill", hotColor(heat.intensity));
    heatRect.setAttribute("opacity", 0.16 + heat.intensity * 0.58);
    groupNode.appendChild(heatRect);

    const heatBand = document.createElementNS(svg.namespaceURI, "rect");
    heatBand.setAttribute("x", group.x + 14);
    heatBand.setAttribute("y", group.y + group.height - 13);
    heatBand.setAttribute("width", Math.max(8, (group.width - 28) * heat.intensity));
    heatBand.setAttribute("height", 6);
    heatBand.setAttribute("rx", 4);
    heatBand.setAttribute("class", "system-group-heat-band");
    heatBand.setAttribute("fill", hotColor(heat.intensity));
    groupNode.appendChild(heatBand);
  }

  appendSystemRoleGlyph(groupNode, group);

  const label = document.createElementNS(svg.namespaceURI, "text");
  label.setAttribute("x", group.x + group.width / 2);
  label.setAttribute("y", group.y + group.height / 2 - 8);
  label.setAttribute("class", "system-group-label");
  label.textContent = group.id;
  groupNode.appendChild(label);

  const role = document.createElementNS(svg.namespaceURI, "text");
  role.setAttribute("x", group.x + group.width / 2);
  role.setAttribute("y", group.y + group.height / 2 + 18);
  role.setAttribute("class", "system-group-role");
  role.textContent = group.role || "chiplet";
  groupNode.appendChild(role);
  appendSystemStackIndicator(groupNode, group);
  svg.appendChild(groupNode);
}

function appendSystemStackIndicator(groupNode, group) {
  if (!group.stack_id) return;
  const level = Number(group.stack_level || 0);
  const size = Math.max(1, Number(group.stack_size || 1));
  const markerX = group.x + group.width - 15;
  const markerTop = group.y + 15;
  const markerHeight = group.height - 30;
  const line = document.createElementNS(groupNode.namespaceURI, "line");
  line.setAttribute("x1", markerX);
  line.setAttribute("x2", markerX);
  line.setAttribute("y1", markerTop);
  line.setAttribute("y2", markerTop + markerHeight);
  line.setAttribute("class", "system-stack-rail");
  groupNode.appendChild(line);
  for (let index = 0; index < size; index += 1) {
    const dot = document.createElementNS(groupNode.namespaceURI, "circle");
    const cy = markerTop + markerHeight - (markerHeight * index) / Math.max(1, size - 1);
    dot.setAttribute("cx", markerX);
    dot.setAttribute("cy", cy);
    dot.setAttribute("r", index === level ? 5.4 : 3.2);
    dot.setAttribute("class", index === level ? "system-stack-dot active" : "system-stack-dot");
    groupNode.appendChild(dot);
  }
  const tag = document.createElementNS(groupNode.namespaceURI, "text");
  tag.setAttribute("x", group.x + 12);
  tag.setAttribute("y", group.y + 17);
  tag.setAttribute("class", "system-stack-label");
  tag.textContent = `${group.stack_id} L${level}`;
  groupNode.appendChild(tag);
}

function systemNodeHeatRange(nodeHeats) {
  const values = [...nodeHeats.values()].map((heat) => heat.intensity);
  if (!values.length) return { min: 0, max: 0 };
  return {
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

function systemNodeColorIntensity(rawIntensity, nodeHeatRange) {
  if (!nodeHeatRange) return Math.pow(Math.min(1, rawIntensity * 2.4), 0.55);
  const min = Number.isFinite(nodeHeatRange.min) ? nodeHeatRange.min : 0;
  const max = Number.isFinite(nodeHeatRange.max) ? nodeHeatRange.max : 0;
  if (max <= 0) return 0;
  if (max - min < 0.04) {
    return Math.pow(Math.min(1, rawIntensity * 2.8), 0.5);
  }
  const relative = (rawIntensity - min) / (max - min);
  return Math.pow(Math.max(0, Math.min(1, relative)), 0.42);
}

function appendSystemRoleGlyph(groupNode, group) {
  const role = group.role || "chiplet";
  if (role === "interposer") {
    for (let index = 0; index < 4; index += 1) {
      const trace = document.createElementNS(groupNode.namespaceURI, "path");
      const y = group.y + 18 + index * 12;
      trace.setAttribute("d", `M ${group.x + 18} ${y} H ${group.x + group.width - 18}`);
      trace.setAttribute("class", "system-role-glyph system-role-glyph-interposer");
      groupNode.appendChild(trace);
    }
    return;
  }
  for (let index = 0; index < 3; index += 1) {
    const square = document.createElementNS(groupNode.namespaceURI, "rect");
    square.setAttribute("x", group.x + group.width - 28 - index * 13);
    square.setAttribute("y", group.y + 13);
    square.setAttribute("width", 8);
    square.setAttribute("height", 8);
    square.setAttribute("rx", 2);
    square.setAttribute("class", "system-role-glyph system-role-glyph-chiplet");
    groupNode.appendChild(square);
  }
}

function appendSystemInterLink(svg, link, route, state, scale, focusState) {
  const key = linkKey(link.src, link.dst);
  const inflight = state.linkInflight.get(key)?.size || 0;
  const waiting = state.linkWaiting.get(key)?.size || 0;
  const recent = state.linkRecentTicks.get(key) || 0;
  const sustained = state.linkHeatTicks.get(key) || 0;
  const ratio = systemLinkColorRatio(inflight, waiting, recent, sustained, scale);
  const intensity = thermalIntensity(ratio);
  const active = focusState.activeLink === key;
  const blocked = focusState.waitingLink === key;
  const color = blocked ? "#c92400" : active ? "#005fcc" : intensity > 0 ? hotColor(intensity) : "#8fa2b3";
  const width = blocked ? 8 : active ? 7 : 3.5 + intensity * 5;
  const path = document.createElementNS(svg.namespaceURI, "path");
  const d = route.points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`)
    .join(" ");
  path.setAttribute("d", d);
  path.setAttribute("class", `system-link system-link-${route.relationType}`);
  path.setAttribute("stroke", color);
  path.setAttribute("stroke-width", width);
  if (blocked) {
    path.setAttribute("stroke-dasharray", "10 7");
  }
  attachHover(path, {
    kind: "system_link",
    id: `${link.src} <-> ${link.dst}`,
    linkKey: key,
    relation: route.relationType,
    srcGroup: route.srcGroup.id,
    dstGroup: route.dstGroup.id,
    inflight: [...(state.linkInflight.get(key)?.keys() || [])],
    waiting: [...(state.linkWaiting.get(key)?.keys() || [])],
    recent,
    sustained,
  });
  svg.appendChild(path);
}

function systemLinkColorRatio(inflight, waiting, recent, sustained, scale) {
  return linkThermalRatio(inflight + waiting, recent, sustained, scale);
}

function systemGroupHeat(group, state, scale) {
  const routerIds = new Set(group.routers || []);
  let stored = 0;
  let waiting = 0;
  let occupied = 0;
  let routerDwell = 0;
  let internalRecent = 0;
  routerIds.forEach((routerId) => {
    stored += state.routerStored.get(routerId)?.size || 0;
    waiting += state.routerWaiting.get(routerId)?.size || 0;
    occupied += routerOccupancyCount(state, routerId);
    routerDwell += state.routerHeatTicks.get(routerId) || 0;
  });
  topology.links.forEach((link) => {
    if (!routerIds.has(link.src) || !routerIds.has(link.dst)) return;
    const key = linkKey(link.src, link.dst);
    internalRecent += state.linkRecentTicks.get(key) || 0;
  });
  const occupancyRatio = Math.min(1, occupied / Math.max(1, scale.maxRouterOccupancy * Math.max(1, routerIds.size)));
  const dwellRatio = Math.min(1, routerDwell / Math.max(1, scale.maxRouterSustained * Math.max(1, routerIds.size)));
  const internalRatio = Math.min(1, internalRecent / Math.max(1, scale.maxLinkRecent * Math.max(1, routerIds.size)));
  return {
    occupied,
    stored,
    waiting,
    routerDwell,
    internalRecent,
    intensity: thermalIntensity(Math.max(occupancyRatio * 0.7 + dwellRatio * 0.3, internalRatio * 0.65)),
  };
}

function selectChipletGroup(chipletId) {
  selectedChipletId = chipletId;
  const select = document.getElementById("trace-chiplet-select");
  if (select) {
    select.value = chipletId;
  }
  selectedRouterId = firstRouterForChiplet(chipletId);
  refreshRouterSelect();
  renderCurrentEvent();
}

function createPaneSvg(width, height) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  const defs = document.createElementNS(svg.namespaceURI, "defs");
  defs.innerHTML = `
    <marker id="trace-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#005fcc"></path>
    </marker>
    <marker id="inject-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#1f8f4e"></path>
    </marker>
    <marker id="eject-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#7b4bb3"></path>
    </marker>
    <filter id="thermal-blur" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="16"></feGaussianBlur>
    </filter>
  `;
  svg.appendChild(defs);
  return svg;
}

function buildChipletSubset(chiplet) {
  const routerIds = new Set(chiplet.routers);
  const routers = topology.routers
    .filter((router) => routerIds.has(router.id))
    .map((router) => ({ ...router }));
  const links = topology.links
    .filter((link) => routerIds.has(link.src) && routerIds.has(link.dst))
    .map((link) => ({ ...link }));
  const minX = Math.min(...routers.map((router) => router.x));
  const maxX = Math.max(...routers.map((router) => router.x));
  const minY = Math.min(...routers.map((router) => router.y));
  const maxY = Math.max(...routers.map((router) => router.y));
  const margin = 70;
  routers.forEach((router) => {
    router.x = router.x - minX + margin;
    router.y = router.y - minY + margin;
  });
  const positions = Object.fromEntries(routers.map((router) => [router.id, router]));
  links.forEach((link) => {
    link.x1 = positions[link.src].x;
    link.y1 = positions[link.src].y;
    link.x2 = positions[link.dst].x;
    link.y2 = positions[link.dst].y;
  });
  return {
    routers,
    links,
    bounds: {
      width: maxX - minX + margin * 2,
      height: maxY - minY + margin * 2,
    },
  };
}

function createRuntimeState() {
  return {
    routerStored: new Map(),
    routerTransit: new Map(),
    routerWaiting: new Map(),
    linkInflight: new Map(),
    linkWaiting: new Map(),
    routerHeatTicks: new Map(),
    linkHeatTicks: new Map(),
    linkRecentTicks: new Map(),
    lastTick: null,
  };
}

function computeStateAtIndex(index) {
  if (index < 0 || !activeEvents.length) {
    return createRuntimeState();
  }
  const checkpoint = nearestStateCheckpoint(index);
  const state = checkpoint ? cloneRuntimeState(checkpoint.state) : createRuntimeState();
  const start = checkpoint ? checkpoint.index + 1 : 0;
  for (let i = start; i <= index; i += 1) {
    advanceThermalState(activeEvents[i].tick, state);
    applyEventToState(activeEvents[i], state);
  }
  state.routerTransit = computeTickTransit(index);
  state.linkRecentTicks = computeRecentLinkHistory(index);
  return state;
}

function buildStateCheckpoints() {
  const checkpoints = [];
  const state = createRuntimeState();
  for (let i = 0; i < activeEvents.length; i += 1) {
    advanceThermalState(activeEvents[i].tick, state);
    applyEventToState(activeEvents[i], state);
    if (i % STATE_CHECKPOINT_INTERVAL === 0) {
      checkpoints.push({ index: i, state: cloneRuntimeState(state) });
    }
  }
  return checkpoints;
}

function nearestStateCheckpoint(index) {
  if (!stateCheckpoints.length) return null;
  let left = 0;
  let right = stateCheckpoints.length - 1;
  let best = null;
  while (left <= right) {
    const mid = Math.floor((left + right) / 2);
    const checkpoint = stateCheckpoints[mid];
    if (checkpoint.index <= index) {
      best = checkpoint;
      left = mid + 1;
    } else {
      right = mid - 1;
    }
  }
  return best;
}

function cloneRuntimeState(state) {
  return {
    routerStored: cloneMapOfMaps(state.routerStored),
    routerTransit: cloneMapOfMaps(state.routerTransit),
    routerWaiting: cloneMapOfMaps(state.routerWaiting),
    linkInflight: cloneMapOfMaps(state.linkInflight),
    linkWaiting: cloneMapOfMaps(state.linkWaiting),
    routerHeatTicks: new Map(state.routerHeatTicks),
    linkHeatTicks: new Map(state.linkHeatTicks),
    linkRecentTicks: new Map(state.linkRecentTicks),
    lastTick: state.lastTick,
  };
}

function cloneMapOfMaps(source) {
  const clone = new Map();
  source.forEach((value, key) => {
    clone.set(key, new Map(value));
  });
  return clone;
}

function routerOccupancyKeys(state, routerId) {
  return new Set([
    ...(state.routerStored.get(routerId)?.keys() || []),
    ...(state.routerTransit.get(routerId)?.keys() || []),
    ...(state.routerWaiting.get(routerId)?.keys() || []),
  ]);
}

function computeTickTransit(index) {
  const transit = new Map();
  if (index < 0 || index >= activeEvents.length) {
    return transit;
  }

  const tick = activeEvents[index].tick;
  let start = index;
  while (start > 0 && activeEvents[start - 1].tick === tick) {
    start -= 1;
  }
  let end = index;
  while (end + 1 < activeEvents.length && activeEvents[end + 1].tick === tick) {
    end += 1;
  }

  const recvByRouterFlit = new Map();
  for (let i = start; i <= end; i += 1) {
    const event = activeEvents[i];
    const routerId = event.details.router || "";
    const flitKey = event.flit_key;
    if (!routerId || !flitKey) continue;

    if (event.event === "router_recv") {
      recvByRouterFlit.set(`${routerId}::${flitKey}`, event);
      continue;
    }
    if (event.event !== "router_send") {
      continue;
    }

    const recvEvent = recvByRouterFlit.get(`${routerId}::${flitKey}`);
    setEntry(transit, routerId, flitKey, {
      from: recvEvent?.resolved_from || "",
      to: event.resolved_to || "",
      inport: recvEvent?.details?.inport || "",
      outport: event.details.outport || "",
      vc: event.vc,
      vnet: event.vnet,
    });
  }

  return transit;
}

function routerOccupancyCount(state, routerId) {
  return routerOccupancyKeys(state, routerId).size;
}

function computeRecentLinkHistory(index, windowTicks = LINK_RECENT_WINDOW_TICKS) {
  const recent = new Map();
  if (index < 0 || !activeEvents.length) {
    return recent;
  }

  const endTick = activeEvents[index].tick;
  const startTick = Math.max(0, endTick - windowTicks);
  for (let i = index; i >= 0; i -= 1) {
    const event = activeEvents[i];
    if (event.tick < startTick) {
      break;
    }
    if (event.tick > endTick) {
      continue;
    }
    if (!["router_send", "router_wait"].includes(event.event)) {
      continue;
    }
    const key = event.resolved_link || "";
    if (!key) {
      continue;
    }
    recent.set(key, (recent.get(key) || 0) + 1);
  }

  return recent;
}

function advanceThermalState(nextTick, state) {
  if (state.lastTick === null) {
    state.lastTick = nextTick;
    return;
  }
  const delta = Math.max(0, nextTick - state.lastTick);
  if (delta <= 0) {
    state.lastTick = nextTick;
    return;
  }
  topology.routers.forEach((router) => {
    const occupancy = routerOccupancyCount(state, router.id);
    if (occupancy > 0) {
      state.routerHeatTicks.set(
        router.id,
        (state.routerHeatTicks.get(router.id) || 0) + delta
      );
    } else {
      state.routerHeatTicks.delete(router.id);
    }
  });
  topology.links.forEach((link) => {
    const key = linkKey(link.src, link.dst);
    const occupancy =
      (state.linkInflight.get(key)?.size || 0) +
      (state.linkWaiting.get(key)?.size || 0);
    if (occupancy > 0) {
      state.linkHeatTicks.set(
        key,
        (state.linkHeatTicks.get(key) || 0) + delta
      );
    } else {
      state.linkHeatTicks.delete(key);
    }
  });
  state.lastTick = nextTick;
}

function applyEventToState(event, state) {
  const flitKey = event.flit_key;
  const routerId = event.details.router || "";
  const resolvedLink = event.resolved_link || "";
  const resolvedTo = event.resolved_to || "";

  if (event.event === "router_recv") {
    if (resolvedLink) {
      removeEntry(state.linkInflight, resolvedLink, flitKey);
    }
    setEntry(state.routerStored, routerId, flitKey, { status: "stored" });
    removeEntry(state.routerWaiting, routerId, flitKey);
    removeFlitFromAllLinks(state.linkWaiting, flitKey);
    return;
  }

  if (event.event === "router_wait") {
    setEntry(state.routerStored, routerId, flitKey, { status: "stored" });
    setEntry(state.routerWaiting, routerId, flitKey, {
      reason: event.details.reason || "blocked",
      outport: event.details.outport || "",
      tick: event.tick,
      vc: event.vc,
      vnet: event.vnet,
      resolvedLink,
      resolvedTo,
    });
    if (resolvedLink && resolvedTo) {
      setEntry(state.linkWaiting, resolvedLink, flitKey, {
        reason: event.details.reason || "blocked",
        from: routerId,
        to: resolvedTo,
        vc: event.vc,
        vnet: event.vnet,
      });
    }
    return;
  }

  if (event.event === "router_send") {
    removeEntry(state.routerStored, routerId, flitKey);
    removeEntry(state.routerWaiting, routerId, flitKey);
    removeFlitFromAllLinks(state.linkWaiting, flitKey);
    if (resolvedLink && resolvedTo) {
      setEntry(state.linkInflight, resolvedLink, flitKey, {
        from: routerId,
        to: resolvedTo,
        vc: event.vc,
        vnet: event.vnet,
      });
    }
    return;
  }

  if (event.event === "eject") {
    removeEntry(state.routerStored, routerId, flitKey);
    removeEntry(state.routerWaiting, routerId, flitKey);
    removeFlitFromAllLinks(state.linkWaiting, flitKey);
  }
}

function setEntry(map, key, entryKey, value) {
  if (!key) return;
  if (!map.has(key)) {
    map.set(key, new Map());
  }
  map.get(key).set(entryKey, value);
}

function removeEntry(map, key, entryKey) {
  if (!key || !map.has(key)) return;
  const bucket = map.get(key);
  bucket.delete(entryKey);
  if (!bucket.size) {
    map.delete(key);
  }
}

function removeFlitFromAllLinks(map, flitKey) {
  [...map.keys()].forEach((key) => {
    const bucket = map.get(key);
    bucket.delete(flitKey);
    if (!bucket.size) {
      map.delete(key);
    }
  });
}

function buildAggregateHeat(events) {
  const routers = new Map();
  const links = new Map();

  events.forEach((event) => {
    const router = event.details.router;
    if (router) {
      const routerBucket = routers.get(router) || { movement: 0, waits: 0 };
      if (["inject", "router_recv", "router_send", "eject"].includes(event.event)) {
        routerBucket.movement += 1;
      }
      if (event.event === "router_wait") {
        routerBucket.waits += 1;
      }
      routers.set(router, routerBucket);
    }

    if (event.event === "router_send" || event.event === "router_wait") {
      const resolvedLink = event.resolved_link || "";
      if (resolvedLink) {
        const bucket = links.get(resolvedLink) || { movement: 0, waits: 0 };
        if (event.event === "router_send") bucket.movement += 1;
        if (event.event === "router_wait") bucket.waits += 1;
        links.set(resolvedLink, bucket);
      }
    }
  });

  return {
    routers,
    links,
    maxRouterMovement: Math.max(1, ...[...routers.values()].map((v) => v.movement)),
    maxLinkMovement: Math.max(1, ...[...links.values()].map((v) => v.movement)),
    maxRouterWaits: Math.max(1, ...[...routers.values()].map((v) => v.waits)),
    maxLinkWaits: Math.max(1, ...[...links.values()].map((v) => v.waits)),
  };
}

function drawTopologyGraph(event, state, eventIndex) {
  const mount = document.getElementById("trace-network");
  mount.innerHTML = "";

  const width = 860;
  const height = 580;
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const defs = document.createElementNS(svgNS, "defs");
  defs.innerHTML = `
    <marker id="trace-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#005fcc"></path>
    </marker>
    <marker id="inject-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#1f8f4e"></path>
    </marker>
    <marker id="eject-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#7b4bb3"></path>
    </marker>
  `;
  svg.appendChild(defs);

  const focusState = buildFocusState(eventIndex);
  topology.links.forEach((link) => appendGraphLink(svg, link, state, focusState));
  topology.routers.forEach((router) => appendGraphRouter(svg, router, state, focusState));
  appendInterfaceMarker(svg, focusState);
  mount.appendChild(svg);
}

function appendGraphLink(svg, link, state, focusState) {
  const key = linkKey(link.src, link.dst);
  const waiting = [...(state.linkWaiting.get(key)?.keys() || [])];
  const inflight = [...(state.linkInflight.get(key)?.keys() || [])];

  const base = line(link.src, link.dst, link.x1, link.y1, link.x2, link.y2, "trace-base-link");
  base.setAttribute("stroke", "#9aabba");
  base.setAttribute("stroke-width", "3");
  attachHover(base, {
    kind: "link",
    id: key,
    movement: focusState.activeLink === key ? 1 : 0,
    waits: focusState.waitingLink === key ? 1 : 0,
    waiting,
    inflight,
  });
  svg.appendChild(base);

  if (focusState.waitingLink === key) {
    const blocked = line(link.src, link.dst, link.x1, link.y1, link.x2, link.y2, "trace-blocked-link");
    blocked.setAttribute("stroke", "#c63c1d");
    blocked.setAttribute("stroke-width", "8");
    attachHover(blocked, {
      kind: "link",
      id: key,
      movement: focusState.activeLink === key ? 1 : 0,
      waits: focusState.waitingLink === key ? 1 : 0,
      waiting,
      inflight,
    });
    svg.appendChild(blocked);
  }

  if (focusState.activeLink === key) {
    const active = line(link.src, link.dst, link.x1, link.y1, link.x2, link.y2, "trace-active-link");
    if (focusState.activeDirection && focusState.activeDirection.from === link.dst) {
      active.setAttribute("x1", link.x2);
      active.setAttribute("y1", link.y2);
      active.setAttribute("x2", link.x1);
      active.setAttribute("y2", link.y1);
    }
    active.setAttribute("marker-end", "url(#trace-arrow)");
    svg.appendChild(active);
  }
}

function appendGraphRouter(svg, router, state, focusState) {
  const stored = [...(state.routerStored.get(router.id)?.keys() || [])];
  const transitEntries = [...(state.routerTransit.get(router.id)?.entries() || [])];
  const waitingEntries = [...(state.routerWaiting.get(router.id)?.entries() || [])];
  const isCurrentRouter = focusState.currentRouter === router.id;
  const isWaitingRouter = focusState.waitingRouter === router.id;
  const isSelectedRouter = selectedRouterId === router.id;

  const rect = document.createElementNS(svg.namespaceURI, "rect");
  rect.setAttribute("x", router.x - 34);
  rect.setAttribute("y", router.y - 28);
  rect.setAttribute("width", 68);
  rect.setAttribute("height", 56);
  rect.setAttribute("rx", 16);
  rect.setAttribute("class", "trace-router");
  rect.setAttribute("fill", "#dbe7f1");
  rect.setAttribute("stroke", isCurrentRouter ? "#005fcc" : isWaitingRouter ? "#c63c1d" : isSelectedRouter ? "#111827" : "#3d566a");
  rect.setAttribute("stroke-width", isCurrentRouter || isWaitingRouter || isSelectedRouter ? "5" : "2.5");
  rect.style.cursor = "pointer";
  rect.addEventListener("click", () => selectRouter(router.id));
  attachHover(rect, {
    kind: "router",
    id: router.id,
    movement: isCurrentRouter ? 1 : 0,
    waits: isWaitingRouter ? 1 : 0,
    occupied: routerOccupancyCount(state, router.id),
    transit: transitEntries,
    stored,
    waiting: waitingEntries,
  });
  svg.appendChild(rect);

  const label = document.createElementNS(svg.namespaceURI, "text");
  label.setAttribute("x", router.x);
  label.setAttribute("y", router.y + 4);
  label.setAttribute("class", "trace-router-label");
  label.textContent = router.id;
  svg.appendChild(label);

  if (transitEntries.length > 0) {
    const transitMarker = document.createElementNS(svg.namespaceURI, "circle");
    transitMarker.setAttribute("cx", router.x);
    transitMarker.setAttribute("cy", router.y - 19);
    transitMarker.setAttribute("r", "5");
    transitMarker.setAttribute("fill", "#2563eb");
    attachHover(transitMarker, {
      kind: "router",
      id: router.id,
      movement: isCurrentRouter ? 1 : 0,
      waits: isWaitingRouter ? 1 : 0,
      occupied: routerOccupancyCount(state, router.id),
      transit: transitEntries,
      stored,
      waiting: waitingEntries,
    });
    svg.appendChild(transitMarker);
  }
}

function buildFocusState(eventIndex) {
  const focusState = {
    currentRouter: "",
    waitingRouter: "",
    activeLink: "",
    waitingLink: "",
    activeDirection: null,
    injectRouter: "",
    injectInterface: "",
    ejectRouter: "",
    ejectInterface: "",
  };

  for (let i = eventIndex; i >= 0; i -= 1) {
    const event = activeEvents[i];
    if (!event || event.flit_key !== selectedFlitKey) {
      continue;
    }
    const router = event.details.router || "";
    if (event.event === "router_wait" && router) {
      focusState.waitingRouter = router;
      if (event.resolved_link) {
        focusState.waitingLink = event.resolved_link;
      }
      focusState.currentRouter = router;
      break;
    }
    if (event.event === "router_send" && router) {
      if (event.resolved_link && event.resolved_to) {
        focusState.activeLink = event.resolved_link;
        focusState.activeDirection = { from: router, to: event.resolved_to };
      }
      focusState.currentRouter = router;
      break;
    }
    if (event.event === "router_recv" && router) {
      focusState.currentRouter = router;
      break;
    }
    if (event.event === "inject") {
      focusState.currentRouter = event.details.router || "";
      focusState.injectRouter = event.details.router || "";
      focusState.injectInterface = event.details.interface || "";
      break;
    }
    if (event.event === "eject") {
      focusState.currentRouter = event.details.router || "";
      focusState.ejectRouter = event.details.router || "";
      focusState.ejectInterface = event.details.interface || "";
      break;
    }
  }

  return focusState;
}

function appendInterfaceMarker(svg, focusState, routerLookup = null, bounds = null) {
  if (!focusState.injectRouter && !focusState.ejectRouter) {
    return;
  }
  const routerId = focusState.injectRouter || focusState.ejectRouter;
  const router =
    (routerLookup && routerLookup[routerId]) ||
    topology.routers.find((item) => item.id === routerId);
  if (!router) {
    return;
  }

  const paneWidth = bounds ? bounds.width : 860;
  const paneHeight = bounds ? bounds.height : 580;
  const edgePadding = 18;
  const leftDistance = router.x;
  const rightDistance = paneWidth - router.x;
  const topDistance = router.y;
  const bottomDistance = paneHeight - router.y;
  const minDistance = Math.min(leftDistance, rightDistance, topDistance, bottomDistance);

  let anchorX = router.x;
  let anchorY = router.y;
  let routerX = router.x;
  let routerY = router.y;

  if (minDistance === leftDistance) {
    anchorX = edgePadding;
    anchorY = router.y;
    routerX = router.x - 38;
    routerY = router.y;
  } else if (minDistance === rightDistance) {
    anchorX = paneWidth - edgePadding;
    anchorY = router.y;
    routerX = router.x + 38;
    routerY = router.y;
  } else if (minDistance === topDistance) {
    anchorX = router.x;
    anchorY = edgePadding;
    routerX = router.x;
    routerY = router.y - 30;
  } else {
    anchorX = router.x;
    anchorY = paneHeight - edgePadding;
    routerX = router.x;
    routerY = router.y + 30;
  }

  if (focusState.injectRouter) {
    const marker = line(
      `I:${focusState.injectInterface}`,
      router.id,
      anchorX,
      anchorY,
      routerX,
      routerY,
      "trace-interface-link"
    );
    marker.setAttribute("stroke", "#1f8f4e");
    marker.setAttribute("stroke-width", "6");
    marker.setAttribute("marker-end", "url(#inject-arrow)");
    svg.appendChild(marker);
  }

  if (focusState.ejectRouter) {
    const marker = line(
      router.id,
      `I:${focusState.ejectInterface}`,
      routerX,
      routerY,
      anchorX,
      anchorY,
      "trace-interface-link"
    );
    marker.setAttribute("stroke", "#7b4bb3");
    marker.setAttribute("stroke-width", "6");
    marker.setAttribute("marker-end", "url(#eject-arrow)");
    svg.appendChild(marker);
  }
}

function drawThermalTopology(event, state) {
  const mount = document.getElementById("trace-network");
  mount.innerHTML = "";
  const width = 860;
  const height = 580;
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const defs = document.createElementNS(svgNS, "defs");
  defs.innerHTML = `
    <filter id="thermal-blur" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="16"></feGaussianBlur>
    </filter>
    <linearGradient id="thermal-legend" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="rgb(20,24,82)"></stop>
      <stop offset="35%" stop-color="rgb(0,114,189)"></stop>
      <stop offset="72%" stop-color="rgb(237,177,32)"></stop>
      <stop offset="100%" stop-color="rgb(162,20,47)"></stop>
    </linearGradient>
  `;
  svg.appendChild(defs);

  const bg = document.createElementNS(svgNS, "rect");
  bg.setAttribute("x", 0);
  bg.setAttribute("y", 0);
  bg.setAttribute("width", width);
  bg.setAttribute("height", height);
  bg.setAttribute("fill", "#fbfdff");
  svg.appendChild(bg);

  const scale = getThermalScale();

  topology.links.forEach((link) => appendThermalLinkGlow(svg, link, state, scale));
  topology.routers.forEach((router) => appendThermalRouterGlow(svg, router, state, scale));
  topology.links.forEach((link) => appendThermalLinkBase(svg, link, state, scale));
  topology.routers.forEach((router) => appendThermalRouterBase(svg, router, state, scale));
  appendThermalLegend(svg, width, height, scale);
  mount.appendChild(svg);
}

function formatOverallEventDetails(event, state) {
  const routerIds = topology?.routers?.map((router) => router.id) || [];
  const routerOccupied = routerIds.reduce((sum, routerId) => sum + routerOccupancyCount(state, routerId), 0);
  const routerWaiting = [...state.routerWaiting.values()].reduce((sum, bucket) => sum + bucket.size, 0);
  const linkInflight = [...state.linkInflight.values()].reduce((sum, bucket) => sum + bucket.size, 0);
  const linkWaiting = [...state.linkWaiting.values()].reduce((sum, bucket) => sum + bucket.size, 0);

  return [
    `tick ${event.tick}`,
    `event ${event.event}`,
    `sampled flit ${flitLabel(event.flit_key)}`,
    "",
    `overall view: full-run replay`,
    `busiest 10k interval: ${traceData.summary.busiest_interval.start}-${traceData.summary.busiest_interval.end}`,
    "",
    `router occupied now: ${routerOccupied}`,
    `router waiting now: ${routerWaiting}`,
    `link in flight now: ${linkInflight}`,
    `link waiting now: ${linkWaiting}`,
    "",
    "Use hover on a router or link to inspect the exact flits at that location.",
  ].join("\n");
}

function appendThermalLinkGlow(svg, link, state, scale) {
  const key = linkKey(link.src, link.dst);
  const inflight = [...(state.linkInflight.get(key)?.keys() || [])];
  const waiting = [...(state.linkWaiting.get(key)?.keys() || [])];
  const value = inflight.length + waiting.length;
  const recent = state.linkRecentTicks.get(key) || 0;
  const sustained = state.linkHeatTicks.get(key) || 0;
  if (value <= 0 && recent <= 0 && sustained <= 0) return;
  const intensity = thermalIntensity(linkThermalRatio(value, recent, sustained, scale));

  const glow = line(link.src, link.dst, link.x1, link.y1, link.x2, link.y2, "trace-thermal-link-glow");
  glow.setAttribute("stroke", hotColor(intensity));
  glow.setAttribute("stroke-width", String(14 + intensity * 42));
  glow.setAttribute("stroke-linecap", "round");
  glow.setAttribute("stroke-opacity", String(Math.min(0.98, 0.2 + intensity * 0.78)));
  glow.setAttribute("filter", "url(#thermal-blur)");
  svg.appendChild(glow);

  const hotCore = line(link.src, link.dst, link.x1, link.y1, link.x2, link.y2, "trace-thermal-link-core");
  hotCore.setAttribute("stroke", hotColor(Math.min(1, intensity + 0.08)));
  hotCore.setAttribute("stroke-width", String(4 + intensity * 10));
  hotCore.setAttribute("stroke-linecap", "round");
  hotCore.setAttribute("stroke-opacity", String(Math.min(1, 0.35 + intensity * 0.6)));
  svg.appendChild(hotCore);
}

function appendThermalLinkBase(svg, link, state, scale) {
  const key = linkKey(link.src, link.dst);
  const bucket = aggregateHeat.links.get(key) || { movement: 0, waits: 0 };
  const inflight = [...(state.linkInflight.get(key)?.keys() || [])];
  const waiting = [...(state.linkWaiting.get(key)?.keys() || [])];
  const value = inflight.length + waiting.length;
  const recent = state.linkRecentTicks.get(key) || 0;
  const sustained = state.linkHeatTicks.get(key) || 0;
  const intensity =
    value > 0 || recent > 0 || sustained > 0
      ? thermalIntensity(linkThermalRatio(value, recent, sustained, scale))
      : 0;

  const base = line(link.src, link.dst, link.x1, link.y1, link.x2, link.y2, "trace-base-link");
  base.setAttribute("stroke", value > 0 || recent > 0 || sustained > 0 ? hotColor(intensity) : "#9aabba");
  base.setAttribute("stroke-width", String(value > 0 || recent > 0 || sustained > 0 ? 3 + intensity * 10 : 3));
  base.setAttribute("stroke-linecap", "round");
  attachHover(base, {
    kind: "link",
    id: key,
    movement: bucket.movement,
    waits: bucket.waits,
    waiting,
    inflight,
  });
  svg.appendChild(base);
}

function appendThermalRouterGlow(svg, router, state, scale) {
  const value = routerOccupancyCount(state, router.id);
  const sustained = state.routerHeatTicks.get(router.id) || 0;
  if (value <= 0 && sustained <= 0) return;
  const intensity = thermalIntensity(routerThermalRatio(value, sustained, scale));

  const glow = document.createElementNS(svg.namespaceURI, "circle");
  glow.setAttribute("cx", router.x);
  glow.setAttribute("cy", router.y);
  glow.setAttribute("r", String(20 + intensity * 44));
  glow.setAttribute("fill", hotColor(intensity));
  glow.setAttribute("fill-opacity", String(Math.min(0.86, 0.08 + intensity * 0.78)));
  glow.setAttribute("filter", "url(#thermal-blur)");
  svg.appendChild(glow);
}

function appendThermalRouterBase(svg, router, state, scale) {
  const bucket = aggregateHeat.routers.get(router.id) || { movement: 0, waits: 0 };
  const stored = [...(state.routerStored.get(router.id)?.keys() || [])];
  const transitEntries = [...(state.routerTransit.get(router.id)?.entries() || [])];
  const waitingEntries = [...(state.routerWaiting.get(router.id)?.entries() || [])];
  const value = routerOccupancyCount(state, router.id);
  const sustained = state.routerHeatTicks.get(router.id) || 0;
  const intensity =
    value > 0 || sustained > 0
      ? thermalIntensity(routerThermalRatio(value, sustained, scale))
      : 0;
  const isSelectedRouter = selectedRouterId === router.id;

  const rect = document.createElementNS(svg.namespaceURI, "rect");
  rect.setAttribute("x", router.x - 34);
  rect.setAttribute("y", router.y - 28);
  rect.setAttribute("width", 68);
  rect.setAttribute("height", 56);
  rect.setAttribute("rx", 16);
  rect.setAttribute("class", "trace-router");
  rect.setAttribute("fill", value > 0 || sustained > 0 ? hotColor(intensity) : "#dbe7f1");
  rect.setAttribute("fill-opacity", value > 0 || sustained > 0 ? "0.9" : "1");
  rect.setAttribute("stroke", isSelectedRouter ? "#111827" : value > 0 || sustained > 0 ? hotColor(intensity) : "#3d566a");
  rect.setAttribute("stroke-width", isSelectedRouter ? "5.5" : value > 0 || sustained > 0 ? String(2.5 + intensity * 5.5) : "2.5");
  rect.style.cursor = "pointer";
  rect.addEventListener("click", () => selectRouter(router.id));
  attachHover(rect, {
    kind: "router",
    id: router.id,
    movement: bucket.movement,
    waits: bucket.waits,
    occupied: value,
    transit: transitEntries,
    stored,
    waiting: waitingEntries,
  });
  svg.appendChild(rect);

  const label = document.createElementNS(svg.namespaceURI, "text");
  label.setAttribute("x", router.x);
  label.setAttribute("y", router.y + 4);
  label.setAttribute("class", "trace-router-label");
  label.textContent = router.id;
  svg.appendChild(label);

  const stat = document.createElementNS(svg.namespaceURI, "text");
  stat.setAttribute("x", router.x);
  stat.setAttribute("y", router.y + 34);
  stat.setAttribute("class", "trace-thermal-stat");
  stat.textContent = `o${value}|w${waitingEntries.length}`;
  svg.appendChild(stat);

  if (transitEntries.length > 0) {
    const transitMarker = document.createElementNS(svg.namespaceURI, "circle");
    transitMarker.setAttribute("cx", router.x);
    transitMarker.setAttribute("cy", router.y - 19);
    transitMarker.setAttribute("r", "5");
    transitMarker.setAttribute("fill", "#2563eb");
    attachHover(transitMarker, {
      kind: "router",
      id: router.id,
      movement: bucket.movement,
      waits: bucket.waits,
      occupied: value,
      transit: transitEntries,
      stored,
      waiting: waitingEntries,
    });
    svg.appendChild(transitMarker);
  }

  if (stored.length > 0) {
    const storedMarker = document.createElementNS(svg.namespaceURI, "circle");
    storedMarker.setAttribute("cx", router.x - 20);
    storedMarker.setAttribute("cy", router.y - 19);
    storedMarker.setAttribute("r", "5");
    storedMarker.setAttribute("class", "trace-router-marker trace-router-marker-stored");
    attachHover(storedMarker, {
      kind: "router",
      id: router.id,
      movement: bucket.movement,
      waits: bucket.waits,
      occupied: value,
      transit: transitEntries,
      stored,
      waiting: waitingEntries,
    });
    svg.appendChild(storedMarker);
  }

  if (waitingEntries.length > 0) {
    const waitMarker = document.createElementNS(svg.namespaceURI, "circle");
    waitMarker.setAttribute("cx", router.x + 20);
    waitMarker.setAttribute("cy", router.y - 19);
    waitMarker.setAttribute("r", "5");
    waitMarker.setAttribute("class", "trace-router-marker trace-router-marker-wait");
    attachHover(waitMarker, {
      kind: "router",
      id: router.id,
      movement: bucket.movement,
      waits: bucket.waits,
      occupied: value,
      transit: transitEntries,
      stored,
      waiting: waitingEntries,
    });
    svg.appendChild(waitMarker);
  }
}

function appendThermalLegend(svg, width, height, scale) {
  const legendX = width - 220;
  const legendY = height - 52;

  const title = document.createElementNS(svg.namespaceURI, "text");
  title.setAttribute("x", legendX);
  title.setAttribute("y", legendY - 10);
  title.setAttribute("class", "trace-legend-label");
  title.textContent = "traffic temperature";
  svg.appendChild(title);

  const bar = document.createElementNS(svg.namespaceURI, "rect");
  bar.setAttribute("x", legendX);
  bar.setAttribute("y", legendY);
  bar.setAttribute("width", 160);
  bar.setAttribute("height", 14);
  bar.setAttribute("rx", 7);
  bar.setAttribute("fill", "url(#thermal-legend)");
  svg.appendChild(bar);

  const low = document.createElementNS(svg.namespaceURI, "text");
  low.setAttribute("x", legendX);
  low.setAttribute("y", legendY + 30);
  low.setAttribute("class", "trace-legend-label");
  low.textContent = `low ${scale.lowLabel}`;
  svg.appendChild(low);

  const high = document.createElementNS(svg.namespaceURI, "text");
  high.setAttribute("x", legendX + 136);
  high.setAttribute("y", legendY + 30);
  high.setAttribute("class", "trace-legend-label");
  high.textContent = `high ${scale.highLabel}`;
  svg.appendChild(high);
}

function getThermalScale() {
  if (!thermalScaleCache) {
    thermalScaleCache = computeThermalScale();
  }
  return thermalScaleCache;
}

function computeThermalScale() {
  let maxRouterOccupancy = 1;
  let maxLinkOccupancy = 1;
  let maxRouterSustained = 1;
  let maxLinkSustained = 1;
  let maxLinkRecent = 1;
  const runtime = createRuntimeState();
  for (let i = 0; i < activeEvents.length; i += 1) {
    const event = activeEvents[i];
    advanceThermalState(event.tick, runtime);
    applyEventToState(event, runtime);
    topology.routers.forEach((router) => {
      const occupancy = routerOccupancyCount(runtime, router.id);
      maxRouterOccupancy = Math.max(maxRouterOccupancy, occupancy);
      maxRouterSustained = Math.max(
        maxRouterSustained,
        runtime.routerHeatTicks.get(router.id) || 0
      );
    });
    topology.links.forEach((link) => {
      const key = linkKey(link.src, link.dst);
      const occupancy =
        (runtime.linkInflight.get(key)?.size || 0) +
        (runtime.linkWaiting.get(key)?.size || 0);
      maxLinkOccupancy = Math.max(maxLinkOccupancy, occupancy);
      maxLinkSustained = Math.max(
        maxLinkSustained,
        runtime.linkHeatTicks.get(key) || 0
      );
    });
    const recentAtStep = computeRecentLinkHistory(i);
    recentAtStep.forEach((value) => {
      maxLinkRecent = Math.max(maxLinkRecent, value);
    });
  }
  return {
    maxRouterOccupancy,
    maxLinkOccupancy,
    maxRouterSustained,
    maxLinkSustained,
    maxLinkRecent,
    lowLabel: "1 flit",
    highLabel: `>${Math.max(1, maxRouterOccupancy, maxLinkOccupancy)} flits`,
  };
}

function routerThermalRatio(occupancy, sustainedTicks, scale) {
  const occupancyRatio =
    scale.maxRouterOccupancy > 0 ? occupancy / scale.maxRouterOccupancy : 0;
  const sustainedRatio =
    scale.maxRouterSustained > 0 ? sustainedTicks / scale.maxRouterSustained : 0;
  const boostedOccupancy =
    occupancy <= 0 ? 0 : occupancy === 1 ? 0.45 : Math.min(1, 0.45 + 0.55 * occupancyRatio);
  return Math.max(0, Math.min(1, boostedOccupancy * 0.68 + sustainedRatio * 0.32));
}

function linkThermalRatio(occupancy, recentTicks, sustainedTicks, scale) {
  const occupancyRatio =
    scale.maxLinkOccupancy > 0 ? occupancy / scale.maxLinkOccupancy : 0;
  const recentRatio = Math.max(
    0,
    Math.min(1, recentTicks / Math.max(1, scale.maxLinkRecent))
  );
  const sustainedRatio =
    scale.maxLinkSustained > 0 ? sustainedTicks / scale.maxLinkSustained : 0;
  const boostedOccupancy =
    occupancy <= 0 ? 0 : occupancy === 1 ? 0.35 : Math.min(1, 0.35 + 0.65 * occupancyRatio);
  return Math.max(
    0,
    Math.min(
      1,
      Math.max(boostedOccupancy * 0.55 + sustainedRatio * 0.25, 0.2 + recentRatio * 0.8)
    )
  );
}

function thermalIntensity(ratio) {
  if (ratio <= 0) return 0;
  return Math.pow(ratio, 0.48);
}

function attachHover(node, payload) {
  node.addEventListener("mousemove", (event) => showTooltip(event, payload));
  node.addEventListener("mouseleave", hideTooltip);
}

function showTooltip(event, payload) {
  const tooltip = document.getElementById("trace-tooltip");
  let html = `<strong>${payload.id}</strong><br>`;
  if (payload.kind === "router") {
    html += `movement in interval: ${payload.movement}<br>`;
    html += `waits in interval: ${payload.waits}<br>`;
    if (payload.occupied !== undefined) {
      html += `occupied now: ${payload.occupied}<br>`;
    }
    html += `<div class="trace-tooltip-section"><strong>transit now</strong><br>${renderFlitList((payload.transit || []).map(([flitKey, meta]) => ({ flitKey, state: `transit(${meta.inport || "?"}->${meta.outport || "?"})` })))}</div>`;
    html += `<div class="trace-tooltip-section"><strong>stored now</strong><br>${renderFlitList(payload.stored.map((flitKey) => ({ flitKey, state: "stored" })))}</div>`;
    html += `<div class="trace-tooltip-section"><strong>waiting now</strong><br>${renderFlitList(payload.waiting.map(([flitKey, meta]) => ({ flitKey, state: `waiting(${meta.reason})` })))}</div>`;
  } else if (payload.kind === "system_group") {
    html += `role: ${payload.role}<br>`;
    html += `routers: ${payload.routers}<br>`;
    if (payload.occupied !== undefined) {
      html += `occupied flits: ${payload.occupied}<br>`;
    }
    html += `stored flits: ${payload.stored}<br>`;
    html += `waiting flits: ${payload.waiting}<br>`;
    html += `router dwell ticks: ${payload.routerDwell}<br>`;
    html += `internal recent traffic: ${payload.internalRecent}<br>`;
  } else if (payload.kind === "system_link") {
    html += `${payload.srcGroup} <-> ${payload.dstGroup}<br>`;
    html += `link: ${payload.linkKey}<br>`;
    html += `recent traffic: ${payload.recent}<br>`;
    html += `dwell ticks: ${payload.sustained}<br>`;
    html += `<div class="trace-tooltip-section"><strong>in flight now</strong><br>${renderFlitList(payload.inflight.map((flitKey) => ({ flitKey, state: "in_flight" })))}</div>`;
    html += `<div class="trace-tooltip-section"><strong>waiting now</strong><br>${renderFlitList(payload.waiting.map((flitKey) => ({ flitKey, state: "waiting_on_link" })))}</div>`;
  } else {
    html += `movement in interval: ${payload.movement}<br>`;
    html += `waits in interval: ${payload.waits}<br>`;
    html += `<div class="trace-tooltip-section"><strong>in flight now</strong><br>${renderFlitList(payload.inflight.map((flitKey) => ({ flitKey, state: "in_flight" })))}</div>`;
    html += `<div class="trace-tooltip-section"><strong>waiting now</strong><br>${renderFlitList(payload.waiting.map((flitKey) => ({ flitKey, state: "waiting_on_link" })))}</div>`;
  }
  tooltip.innerHTML = html;
  tooltip.classList.remove("hidden-block");
  tooltip.style.left = `${event.pageX + 14}px`;
  tooltip.style.top = `${event.pageY + 14}px`;
}

function renderFlitList(entries) {
  if (!entries.length) return "none";
  return entries
    .map(({ flitKey, state }) => {
      const info = flitCatalog.get(flitKey) || {};
      return `- ${flitKey} [${state}] src=${info.src_router} dst=${info.dest_router} vnet=${info.vnet} vc=${info.vc}`;
    })
    .join("<br>");
}

function selectRouter(routerId) {
  selectedRouterId = routerId;
  const chipletId = topology?.routerToChiplet?.[routerId] || "";
  if (chipletId && chipletId !== selectedChipletId) {
    selectedChipletId = chipletId;
    const chipletSelect = document.getElementById("trace-chiplet-select");
    if (chipletSelect) {
      chipletSelect.value = chipletId;
    }
  }
  const select = document.getElementById("trace-router-select");
  if (select) {
    select.value = routerId;
  }
  renderCurrentEvent();
}

function renderRouterInspector(state) {
  const mount = document.getElementById("trace-router-inspector");
  if (!mount) return;
  if (!selectedRouterId) {
    mount.textContent = "Select a router or click one in the graph.";
    return;
  }

  const router = topology?.routers?.find((item) => item.id === selectedRouterId);
  if (!router) {
    mount.textContent = `Router ${selectedRouterId} is not in the selected topology.`;
    return;
  }

  const scale = getThermalScale();
  const stored = [...(state.routerStored.get(selectedRouterId)?.keys() || [])];
  const transit = [...(state.routerTransit.get(selectedRouterId)?.entries() || [])];
  const waiting = [...(state.routerWaiting.get(selectedRouterId)?.entries() || [])];
  const connections = routerConnections(selectedRouterId, state, scale);
  const networkInfo = routerNetworkInfo(selectedRouterId);

  mount.innerHTML = "";
  const header = document.createElement("div");
  header.className = "router-inspector-header";
  header.innerHTML = `
    <strong>${selectedRouterId}</strong>
    <span>${networkInfo.network} (${networkInfo.role}) | transit ${transit.length} | stored ${stored.length} | waiting ${waiting.length}</span>
  `;
  mount.appendChild(header);

  const networkBlock = document.createElement("div");
  networkBlock.className = "router-inspector-block";
  networkBlock.innerHTML = `
    <strong>Network membership</strong>
    <div>belongs to: ${networkInfo.network} (${networkInfo.role})</div>
    <div>connects to: ${networkInfo.connectedNetworks.length ? networkInfo.connectedNetworks.join(", ") : "none outside this network"}</div>
  `;
  mount.appendChild(networkBlock);

  mount.appendChild(buildPortInspectorDiagram(selectedRouterId, connections));

  const storedBlock = document.createElement("div");
  storedBlock.className = "router-inspector-block";
  storedBlock.innerHTML = `
    <strong>Current flits</strong>
    <div class="subtle no-bottom">transit means recv and send both occurred on this tick; waiting is a subset of stored; heat counts each flit once.</div>
    <div>transit: ${
      transit.length
        ? transit.map(([key, meta]) => `${flitLabel(key)} (${meta.inport || "?"} -> ${meta.outport || "?"})`).join("<br>")
        : "none"
    }</div>
    <div>stored: ${stored.length ? stored.map((key) => flitLabel(key)).join("<br>") : "none"}</div>
    <div>waiting: ${
      waiting.length
        ? waiting.map(([key, meta]) => `${flitLabel(key)} (${meta.reason || "blocked"})`).join("<br>")
        : "none"
    }</div>
  `;
  mount.appendChild(storedBlock);

  const list = document.createElement("div");
  list.className = "router-connection-list";
  if (!connections.length) {
    list.textContent = "No router connections.";
  } else {
    connections.forEach((connection) => {
      const row = document.createElement("div");
      row.className = "router-connection-row";
      row.style.borderLeftColor = hotColor(connection.intensity);
      row.innerHTML = `
        <div><strong>${connection.port}</strong> (${connection.side}) to ${connection.neighbor} [${connection.neighborNetwork} (${connection.neighborRole})]</div>
        <div class="subtle no-bottom">link ${connection.linkKey}</div>
        <div>inflight ${connection.inflight} | waiting ${connection.waiting} | recent ${connection.recent} | dwell ${connection.sustained}</div>
        <div>active VCs: ${connection.activeVcs.length ? connection.activeVcs.join(", ") : "none"}</div>
        <div>waiting VCs: ${connection.waitingVcs.length ? connection.waitingVcs.join(", ") : "none"}${connection.waitReasons.length ? ` | reasons: ${connection.waitReasons.join(", ")}` : ""}</div>
      `;
      list.appendChild(row);
    });
  }
  mount.appendChild(list);
}

function routerNetworkInfo(routerId) {
  const network = topology?.routerToChiplet?.[routerId] || "network";
  const group = getChipletById(network);
  const connected = new Map();
  (topology?.links || []).forEach((link) => {
    if (link.src !== routerId && link.dst !== routerId) return;
    const neighbor = link.src === routerId ? link.dst : link.src;
    const neighborNetwork = topology.routerToChiplet?.[neighbor] || "network";
    if (neighborNetwork === network) return;
    const neighborGroup = getChipletById(neighborNetwork);
    connected.set(
      neighborNetwork,
      `${neighborNetwork} (${neighborGroup?.role || "chiplet"}) via ${neighbor}`
    );
  });
  return {
    network,
    role: group?.role || "chiplet",
    connectedNetworks: [...connected.values()],
  };
}

// Router inspector side usage must respect the API-exported side definitions for
// saved project topologies. Geometric inference remains only for generated demo
// topologies that do not carry explicit side metadata.
function routerConnections(routerId, state, scale) {
  const router = topology.routers.find((item) => item.id === routerId);
  if (!router) return [];
  let portCounts = {};
  return topology.links
    .filter((link) => link.src === routerId || link.dst === routerId)
    .map((link) => {
      const neighbor = link.src === routerId ? link.dst : link.src;
      const key = linkKey(link.src, link.dst);
      const inflight = state.linkInflight.get(key)?.size || 0;
      const waiting = state.linkWaiting.get(key)?.size || 0;
      const inflightEntries = [...(state.linkInflight.get(key)?.entries() || [])];
      const waitingEntries = [...(state.linkWaiting.get(key)?.entries() || [])];
      const recent = state.linkRecentTicks.get(key) || 0;
      const sustained = state.linkHeatTicks.get(key) || 0;
      const value = inflight + waiting;
      const ratio = linkThermalRatio(value, recent, sustained, scale);
      const side = linkSideForRouter(routerId, link, router, neighbor);
      portCounts[side] = (portCounts[side] || 0) + 1;
      const explicitPort = link.src === routerId ? link.src_port : link.dst_port;
      return {
        neighbor,
        neighborNetwork: topology.routerToChiplet?.[neighbor] || "network",
        neighborRole: getChipletById(topology.routerToChiplet?.[neighbor] || "")?.role || "chiplet",
        linkKey: key,
        side,
        port: explicitPort || `${side}${portCounts[side]}`,
        inflight,
        waiting,
        inflightEntries,
        waitingEntries,
        activeVcs: vcSummary(inflightEntries),
        waitingVcs: vcSummary(waitingEntries),
        waitReasons: reasonSummary(waitingEntries),
        recent,
        sustained,
        intensity: thermalIntensity(ratio),
      };
    })
    .sort((left, right) => {
      const sideCompare = sideOrder(left.side) - sideOrder(right.side);
      if (sideCompare !== 0) return sideCompare;
      return left.port.localeCompare(right.port);
    });
}

function vcSummary(entries) {
  const counts = new Map();
  entries.forEach(([, meta]) => {
    const vc = meta?.vc ?? "?";
    counts.set(vc, (counts.get(vc) || 0) + 1);
  });
  return [...counts.entries()]
    .sort((left, right) => Number(left[0]) - Number(right[0]))
    .map(([vc, count]) => `vc${vc}:${count}`);
}

function reasonSummary(entries) {
  const counts = new Map();
  entries.forEach(([, meta]) => {
    const reason = meta?.reason || "blocked";
    counts.set(reason, (counts.get(reason) || 0) + 1);
  });
  return [...counts.entries()]
    .sort((left, right) => left[0].localeCompare(right[0]))
    .map(([reason, count]) => `${reason}:${count}`);
}

function buildPortInspectorDiagram(routerId, connections) {
  const diagram = document.createElement("div");
  diagram.className = "router-port-diagram";
  const networkInfo = routerNetworkInfo(routerId);
  const sideBins = {};
  ["North", "East", "South", "West"].forEach((side) => {
    const bin = document.createElement("div");
    bin.className = `router-port-side router-port-side-${side.toLowerCase()}`;
    sideBins[side] = bin;
    diagram.appendChild(bin);
  });

  const core = document.createElement("div");
  core.className = "router-core router-port-core";
  core.innerHTML = `
    <strong>${routerId}</strong>
    <span>${networkInfo.network}</span>
  `;
  diagram.appendChild(core);

  connections.forEach((connection) => {
    const port = document.createElement("div");
    port.className = "router-port";
    port.style.background = connection.intensity > 0 ? hotColor(connection.intensity) : "#d4dee6";
    port.style.boxShadow =
      connection.intensity > 0
        ? `0 0 ${8 + connection.intensity * 24}px ${hotColor(connection.intensity)}`
        : "none";
    port.innerHTML = `
      <strong>${connection.port}</strong>
      <span>${connection.neighbor}</span>
      <em>${connection.neighborNetwork} (${connection.neighborRole})</em>
      <small>active ${connection.activeVcs.length ? connection.activeVcs.join(", ") : "none"}</small>
      <small>wait ${connection.waitingVcs.length ? connection.waitingVcs.join(", ") : "none"}</small>
    `;
    port.title = [
      `${connection.port}: ${routerId} (${networkInfo.network}) -> ${connection.neighbor} (${connection.neighborNetwork}, ${connection.neighborRole})`,
      `active VCs: ${connection.activeVcs.length ? connection.activeVcs.join(", ") : "none"}`,
      `waiting VCs: ${connection.waitingVcs.length ? connection.waitingVcs.join(", ") : "none"}`,
      `wait reasons: ${connection.waitReasons.length ? connection.waitReasons.join(", ") : "none"}`,
    ].join("\n");
    sideBins[connection.side].appendChild(port);
  });
  return diagram;
}

function sideOrder(side) {
  return { North: 0, East: 1, South: 2, West: 3, Unassigned: 4 }[side] ?? 5;
}

// Project-backed topologies are direction-authoritative. If the export omitted
// a side, we preserve that as "Unassigned" so configuration gaps stay visible
// instead of being silently patched by geometry-based fallback.
function linkSideForRouter(routerId, link, router, neighborId) {
  const explicitSide = link.src === routerId ? link.src_side : link.dst_side;
  if (explicitSide) {
    return explicitSide;
  }
  if (topology?.directionSource === "api") {
    return "Unassigned";
  }
  const neighbor = topology.routers.find((item) => item.id === neighborId);
  return directionFromRouter(router, neighbor);
}

function directionFromRouter(router, neighbor) {
  if (!router || !neighbor) return "East";
  const dx = neighbor.x - router.x;
  const dy = neighbor.y - router.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? "East" : "West";
  }
  return dy >= 0 ? "South" : "North";
}

function buildIntervalBands(events, activeInterval) {
  if (!events.length) return [];
  const startTick =
    Math.floor(events[0].tick / TRACE_INTERVAL_BUCKET_TICKS) * TRACE_INTERVAL_BUCKET_TICKS;
  const endTick =
    Math.floor(events[events.length - 1].tick / TRACE_INTERVAL_BUCKET_TICKS) *
      TRACE_INTERVAL_BUCKET_TICKS +
    TRACE_INTERVAL_BUCKET_TICKS;
  const bands = [];
  for (let tick = startTick; tick < endTick; tick += TRACE_INTERVAL_BUCKET_TICKS) {
    bands.push({
      start: tick,
      end: tick + TRACE_INTERVAL_BUCKET_TICKS,
      traffic: 0,
      active: activeInterval.start === tick,
    });
  }
  events.forEach((event) => {
    const index = Math.floor((event.tick - startTick) / TRACE_INTERVAL_BUCKET_TICKS);
    if (bands[index]) {
      bands[index].traffic += 1;
    }
  });
  const maxTraffic = Math.max(1, ...bands.map((band) => band.traffic));
  return bands.map((band) => ({ ...band, maxTraffic }));
}

function renderIntervalStrip(activeInterval, currentTick) {
  const mount = document.getElementById("trace-interval-strip");
  mount.innerHTML = "";
  intervalBands.forEach((band) => {
    const cell = document.createElement("div");
    cell.className = "trace-interval-cell";
    if (band.active) {
      cell.classList.add("active-window");
    }

    const fill = document.createElement("div");
    fill.className = "trace-interval-fill";
    fill.style.height = `${Math.max(8, (band.traffic / band.maxTraffic) * 100)}%`;
    cell.appendChild(fill);

    const label = document.createElement("div");
    label.className = "trace-interval-label";
    label.textContent = `${Math.floor(band.start / 1000)}k-${Math.floor(band.end / 1000)}k`;
    cell.appendChild(label);

    if (currentTick >= band.start && currentTick < band.end) {
      const marker = document.createElement("div");
      marker.className = "trace-interval-marker";
      const ratio = (currentTick - band.start) / Math.max(1, band.end - band.start);
      marker.style.left = `calc(${Math.max(0, Math.min(100, ratio * 100))}% - 1px)`;
      cell.appendChild(marker);
    }

    cell.title = `${band.start}-${band.end} ticks, traffic ${band.traffic}${band.active ? " (busiest interval)" : ""}`;
    mount.appendChild(cell);
  });
}

function hideTooltip() {
  document.getElementById("trace-tooltip").classList.add("hidden-block");
}

function line(src, dst, x1, y1, x2, y2, className) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", "line");
  element.setAttribute("x1", x1);
  element.setAttribute("y1", y1);
  element.setAttribute("x2", x2);
  element.setAttribute("y2", y2);
  element.setAttribute("data-src", src);
  element.setAttribute("data-dst", dst);
  element.setAttribute("class", className);
  return element;
}

function hotColor(ratio) {
  const clamped = Math.max(0, Math.min(1, ratio));
  if (clamped < 0.33) {
    return interpolateColor([20, 24, 82], [0, 114, 189], clamped / 0.33);
  }
  if (clamped < 0.66) {
    return interpolateColor([0, 114, 189], [237, 177, 32], (clamped - 0.33) / 0.33);
  }
  return interpolateColor([237, 177, 32], [162, 20, 47], (clamped - 0.66) / 0.34);
}

function blueRedColor(ratio) {
  const clamped = Math.max(0, Math.min(1, ratio));
  if (clamped < 0.5) {
    return interpolateColor([32, 112, 214], [245, 190, 72], clamped / 0.5);
  }
  return interpolateColor([245, 190, 72], [190, 36, 28], (clamped - 0.5) / 0.5);
}

function heatColor(value, maxValue) {
  return hotColor(maxValue === 0 ? 0 : value / maxValue);
}

function interpolateColor(start, end, ratio) {
  const rgb = [0, 1, 2].map((index) =>
    Math.round(start[index] + (end[index] - start[index]) * ratio)
  );
  return `rgb(${rgb.join(",")})`;
}

function autoMeshTopology(rows, cols) {
  const routers = [];
  const links = [];
  const ports = {};
  const chiplets = [{ id: "chiplet0", role: "chiplet", routers: [] }];
  const routerToChiplet = {};

  for (let i = 0; i < rows * cols; i += 1) {
    const id = `R${i}`;
    const col = i % cols;
    const row = Math.floor(i / cols);
    routers.push({ id, x: 120 + col * 170, y: 90 + row * 110 });
    ports[id] = {};
    chiplets[0].routers.push(id);
    routerToChiplet[id] = "chiplet0";
  }

  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const index = row * cols + col;
      const id = `R${index}`;
      if (col + 1 < cols) {
        const east = `R${index + 1}`;
        links.push({
          src: id,
          dst: east,
          x1: 120 + col * 170,
          y1: 90 + row * 110,
          x2: 120 + (col + 1) * 170,
          y2: 90 + row * 110,
        });
        ports[id].East = east;
        ports[east].West = id;
      }
      if (row + 1 < rows) {
        const north = `R${index + cols}`;
        links.push({
          src: id,
          dst: north,
          x1: 120 + col * 170,
          y1: 90 + row * 110,
          x2: 120 + col * 170,
          y2: 90 + (row + 1) * 110,
        });
        ports[id].North = north;
        ports[north].South = id;
      }
    }
  }

  return {
    routers,
    links,
    ports,
    rows,
    cols,
    chiplets,
    routerToChiplet,
    interconnectLinks: [],
    directionSource: "generated",
  };
}

// Normalize exported topology into the viewer shape while preserving API link
// direction/port metadata. Only generated placeholder topologies should rely on
// synthesized direction labels.
function normalizeCustomTopology(raw) {
  const routers = (raw.routers || []).map((router, index) => ({
    id: router.id,
    x: Number(router.x ?? (120 + index * 90)),
    y: Number(router.y ?? 120),
  }));
  const position = Object.fromEntries(routers.map((router) => [router.id, router]));
  const ports = raw.ports || {};
  const links = (raw.links || []).map((entry) => {
    const [src, dst] = Array.isArray(entry) ? entry : [entry.src, entry.dst];
    return {
      src,
      dst,
      src_side: Array.isArray(entry) ? "" : entry.src_side || "",
      dst_side: Array.isArray(entry) ? "" : entry.dst_side || "",
      src_port: Array.isArray(entry) ? "" : entry.src_port || "",
      dst_port: Array.isArray(entry) ? "" : entry.dst_port || "",
      link_type: Array.isArray(entry) ? "" : entry.link_type || "",
      x1: position[src].x,
      y1: position[src].y,
      x2: position[dst].x,
      y2: position[dst].y,
    };
  });
  if (!links.some((link) => link.src_side || link.dst_side || link.src_port || link.dst_port)) {
    assignBalancedVisualPorts(routers, links);
  }
  const chiplets =
    (raw.chiplets || []).length > 0
      ? raw.chiplets.map((chiplet) => ({
          id: chiplet.id,
          role: chiplet.role || "chiplet",
          stack_id: chiplet.stack_id || "",
          stack_level:
            chiplet.stack_level === undefined || chiplet.stack_level === null
              ? null
              : Number(chiplet.stack_level),
          stack_size:
            chiplet.stack_size === undefined || chiplet.stack_size === null
              ? null
              : Number(chiplet.stack_size),
          stack_order: chiplet.stack_order || "",
          routers: [...(chiplet.routers || [])],
        }))
      : [
          {
            id: "chiplet0",
            role: "chiplet",
            routers: routers.map((router) => router.id),
          },
        ];
  const routerToChiplet = {};
  chiplets.forEach((chiplet) => {
    chiplet.routers.forEach((routerId) => {
      routerToChiplet[routerId] = chiplet.id;
    });
  });
  const interconnectLinks = links.filter(
    (link) =>
      routerToChiplet[link.src] &&
      routerToChiplet[link.dst] &&
      routerToChiplet[link.src] !== routerToChiplet[link.dst]
  );
  return {
    routers,
    links,
    ports,
    rows: raw.rows !== undefined ? Number(raw.rows) : undefined,
    cols: raw.cols !== undefined ? Number(raw.cols) : undefined,
    chiplets,
    routerToChiplet,
    interconnectLinks,
    stacks: raw.stacks || [],
    directionSource: "api",
  };
}

function assignBalancedVisualPorts(routers, links) {
  const positions = Object.fromEntries(routers.map((router) => [router.id, router]));
  const incidents = {};
  links.forEach((link, index) => {
    if (!incidents[link.src]) incidents[link.src] = [];
    if (!incidents[link.dst]) incidents[link.dst] = [];
    incidents[link.src].push({ index, endpoint: "src", neighbor: link.dst });
    incidents[link.dst].push({ index, endpoint: "dst", neighbor: link.src });
  });

  Object.entries(incidents).forEach(([routerId, entries]) => {
    const sides = ["North", "East", "South", "West"];
    const counts = { North: 0, East: 0, South: 0, West: 0 };
    entries
      .sort((left, right) => {
        const leftSide = preferredVisualSide(positions[routerId], positions[left.neighbor]);
        const rightSide = preferredVisualSide(positions[routerId], positions[right.neighbor]);
        const sideCompare = sides.indexOf(leftSide) - sides.indexOf(rightSide);
        if (sideCompare !== 0) return sideCompare;
        return routerNameSort(left.neighbor, right.neighbor);
      })
      .forEach((entry) => {
        const preferred = preferredVisualSide(positions[routerId], positions[entry.neighbor]);
        const side = leastUsedSide(counts, sides, preferred);
        counts[side] += 1;
        links[entry.index][`${entry.endpoint}_side`] = side;
        links[entry.index][`${entry.endpoint}_port`] = `${side}${counts[side]}`;
      });
  });
}

function preferredVisualSide(router, neighbor) {
  if (!router || !neighbor) return "East";
  const dx = neighbor.x - router.x;
  const dy = neighbor.y - router.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? "East" : "West";
  }
  return dy >= 0 ? "South" : "North";
}

function leastUsedSide(counts, sides, preferred) {
  const minCount = Math.min(...Object.values(counts));
  if (counts[preferred] === minCount) return preferred;
  const start = sides.indexOf(preferred);
  for (let offset = 1; offset <= sides.length; offset += 1) {
    const side = sides[(start + offset) % sides.length];
    if (counts[side] === minCount) return side;
  }
  return preferred;
}

function linkKey(left, right) {
  return [left, right].sort().join("<->");
}

function routerIndex(routerId, cols) {
  const index = Number(routerId.replace("R", ""));
  return { row: Math.floor(index / cols), col: index % cols };
}

loadTraceDemo().catch((error) => {
  document.getElementById("trace-summary").textContent = error.message;
  document.getElementById("trace-event-details").textContent = error.stack || error.message;
});
