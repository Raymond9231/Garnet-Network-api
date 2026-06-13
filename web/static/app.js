let currentState = { project: null, saved_projects: [] };
let addonPairs = [];
let selectedPreviewChiplet = "";
let selectedAddonChiplet = "";
let activeMainPreview = "combined";
let lastGem5Preview = null;
let lastPreviewRequest = 0;
let stackDraftNetworks = [];
let selectedStackName = "";
let selectedLinkId = "";

function clearAttachDraft() {
  const form = document.getElementById("attach-form");
  if (form) {
    form.reset();
  }
  updateAttachRoleOptions();
  updateAttachRouterPicker();
}

function clearAddonDraft(resetChiplet = true) {
  addonPairs = [];
  renderAddonPairs();
  document.getElementById("preview-addon-form").reset();
  document.getElementById("addon-form").reset();
  document.getElementById("addon-preview-panel").classList.add("hidden-block");
  if (resetChiplet) {
    selectedAddonChiplet = "";
  }
  updateAddonStructureSummary();
  updateAddonStepUI();
  updateAddonExistingRouters();
  updateAddonNewRouters();
}

function updateTopologyDimensionFields(form) {
  if (!form) return;
  const topology = form.querySelector('[name="topology"]')?.value || "";
  form.querySelectorAll(".mesh-field").forEach((node) => {
    node.classList.toggle("hidden-block", topology !== "mesh");
  });
  form.querySelectorAll(".nodes-field").forEach((node) => {
    node.classList.toggle("hidden-block", topology === "mesh" || topology === "dot");
  });
}

function topologyHasValidDimensions(topology, { nodes, length, width }) {
  if (!topology) {
    return false;
  }
  if (topology === "dot") {
    return true;
  }
  if (topology === "mesh") {
    return Boolean(length && width);
  }
  return Boolean(nodes);
}

function topologyDimensionSummary(topology, { nodes, length, width }) {
  if (topology === "dot") {
    return "single router";
  }
  if (topology === "mesh") {
    return `${length}x${width}`;
  }
  return `${nodes} node(s)`;
}

function topologyPreviewParams(topology, { nodes, length, width }) {
  if (topology === "dot") {
    return { topology };
  }
  if (topology === "mesh") {
    return { topology, length, width };
  }
  return { topology, nodes };
}

function clearInterconnectDraft() {
  const form = document.getElementById("interconnect-form");
  if (form) {
    form.reset();
  }
  updateInterconnectRouters();
}

function clearIntraconnectDraft() {
  const form = document.getElementById("intraconnect-form");
  if (form) {
    form.reset();
  }
  updateIntraconnectRouters();
}

function clearStackDraft() {
  stackDraftNetworks = [];
  selectedStackName = "";
  const form = document.getElementById("stack-form");
  if (form) {
    form.reset();
  }
  const stackSelect = document.getElementById("stack-select");
  if (stackSelect) {
    stackSelect.value = "";
  }
  renderStackDraft();
  updateStackSelect();
  updateStackNetworkSelect();
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Request failed");
  }
  return data;
}

function formJson(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function compactPayload(payload) {
  return Object.fromEntries(
    Object.entries(payload).filter(([, value]) => value !== "")
  );
}

function findLinkById(linkId) {
  const project = currentState.project;
  if (!project || !linkId) {
    return null;
  }
  for (const [chipletName, chiplet] of Object.entries(project.chiplets || {})) {
    const internalLink = (chiplet.internal_links || []).find((link) => link.id === linkId);
    if (internalLink) {
      return {
        scope: "internal",
        chipletName,
        link: internalLink,
      };
    }
  }
  const interLink = (project.inter_chiplet_links || []).find((link) => link.id === linkId);
  if (interLink) {
    return {
      scope: "inter",
      chipletName: "",
      link: interLink,
    };
  }
  return null;
}

function formatSelectedLinkSummary(selection) {
  if (!selection) {
    return "Click a link in the network preview or selected network view.";
  }
  const label =
    selection.scope === "inter"
      ? "Inter-network link"
      : `Network '${selection.chipletName}' link`;
  return (
    `${label}: ${selection.link.src} -> ${selection.link.dst}\n` +
    `Weight: ${selection.link.weight}\n` +
    `Latency: ${selection.link.latency}\n` +
    `Bandwidth: ${selection.link.bandwidth}`
  );
}

function syncSelectedLinkUI() {
  const summary = document.getElementById("link-selection-summary");
  const form = document.getElementById("link-editor-form");
  const saveButton = document.getElementById("link-editor-save-button");
  const clearButton = document.getElementById("link-editor-clear-button");
  const selection = findLinkById(selectedLinkId);

  if (!selection) {
    selectedLinkId = "";
    summary.textContent = formatSelectedLinkSummary(null);
    form.reset();
    saveButton.disabled = true;
    clearButton.disabled = true;
    return;
  }

  summary.textContent = formatSelectedLinkSummary(selection);
  form.elements.weight.value = selection.link.weight ?? "";
  form.elements.latency.value = selection.link.latency ?? "";
  form.elements.bandwidth.value = selection.link.bandwidth ?? "";
  saveButton.disabled = false;
  clearButton.disabled = false;
}

function setSelectedLink(linkId, { openEditor = false } = {}) {
  selectedLinkId = linkId || "";
  syncSelectedLinkUI();
  if (openEditor && selectedLinkId) {
    openSection("link-editor-panel");
  }
  if (currentState.project) {
    refreshRenderedPreviews();
  }
}

function clearSelectedLink() {
  setSelectedLink("");
}

function updateProjectBackendFields() {
  const form = document.getElementById("project-form");
  if (!form) {
    return;
  }
  const backend = form.querySelector('[name="backend"]').value || "simple";
  const garnetOnly = form.querySelectorAll(".garnet-only");
  garnetOnly.forEach((node) => {
    node.classList.toggle("hidden-block", backend !== "garnet");
  });
  const garnetModeOnly = form.querySelectorAll(".garnet-mode-only");
  garnetModeOnly.forEach((node) => {
    node.classList.toggle("hidden-block", backend !== "garnet");
  });
  if (backend !== "garnet") {
    const integration = form.querySelector('[name="integration_mode"]');
    if (integration) {
      integration.value = "ruby";
    }
  }
}

function isTestingEligible(project) {
  return project && project.backend === "garnet" && project.integration_mode === "standalone";
}

function testingRouterOptions(project) {
  const options = [];
  Object.entries(project?.chiplets || {}).forEach(([chipletName, chiplet]) => {
    if ((chiplet.role || "chiplet") === "interposer") {
      return;
    }
    Object.keys(chiplet.routers || {})
      .sort((left, right) => left.localeCompare(right, undefined, { numeric: true }))
      .forEach((routerId) => {
        options.push(`${chipletName}.${routerId}`);
      });
  });
  return options;
}

function testingSummaryText(testing) {
  if (!testing || !testing.mode) {
    return "No testing config saved.";
  }
  if (testing.mode === "specified_src_dest") {
    const specified = testing.specified_src_dest || {};
    return [
      "Mode: specified_src_dest",
      `Src: ${specified.src || "(unset)"}`,
      `Dest: ${specified.dest || "(unset)"}`,
      `Flits: ${specified.num_flits ?? 1}`,
      `Send Interval: ${specified.send_interval ?? 1}`,
    ].join("\n");
  }
  const uniform = testing.uniform_random || {};
  return [
    "Mode: uniform_random",
    `Injection Rate: ${uniform.injection_rate ?? 0.1}`,
    `Max Packets Per Src: ${uniform.max_packets_per_src ?? -1}`,
    `Max Ticks: ${uniform.max_ticks ?? 1000}`,
    "Scope: all non-interposer routers are equal synthetic src/dst terminals.",
  ].join("\n");
}

function testingPatchStatusText(tracePatch) {
  if (!tracePatch) {
    return "Trace patch status unavailable.";
  }
  if (tracePatch.applied) {
    return `Trace Patch: ready\nActive gem5 root: ${tracePatch.gem5_root}\nBinary: ${tracePatch.gem5_bin}`;
  }
  const details = (tracePatch.missing_markers || []).slice(0, 4).join("\n");
  return (
    `Trace Patch: missing\nActive gem5 root: ${tracePatch.gem5_root}\n${tracePatch.message}` +
    `${details ? `\nMissing markers:\n${details}` : ""}`
  );
}

function populateTestingRouterSelect(select, routerOptions, selectedValue) {
  if (!select) {
    return;
  }
  select.innerHTML = "";
  if (!routerOptions.length) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Nothing to choose yet";
    select.appendChild(option);
    return;
  }
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Choose one below";
  select.appendChild(placeholder);
  routerOptions.forEach((routerId) => {
    const option = document.createElement("option");
    option.value = routerId;
    option.textContent = routerId;
    option.selected = routerId === selectedValue;
    select.appendChild(option);
  });
  if (selectedValue) {
    select.value = selectedValue;
  }
}

function syncTestingModeUI() {
  const form = document.getElementById("testing-form");
  if (!form) {
    return;
  }
  const mode = form.elements.mode.value || "uniform_random";
  document.getElementById("testing-uniform-fields")?.classList.toggle(
    "hidden-block",
    mode !== "uniform_random"
  );
  document.getElementById("testing-specified-fields")?.classList.toggle(
    "hidden-block",
    mode !== "specified_src_dest"
  );
}

function syncTestingSection(project, tracePatch) {
  const section = document.getElementById("testing-section");
  const summary = document.getElementById("testing-summary");
  const form = document.getElementById("testing-form");
  const patchStatus = document.getElementById("testing-patch-status");
  const runButton = document.getElementById("testing-run-button");
  if (!section || !summary || !form || !patchStatus || !runButton) {
    return;
  }
  if (!isTestingEligible(project)) {
    section.classList.add("hidden-block");
    form.reset();
    summary.textContent = "No testing config saved.";
    patchStatus.textContent = testingPatchStatusText(tracePatch);
    runButton.disabled = true;
    return;
  }

  section.classList.remove("hidden-block");
  const testing = project.testing || {};
  const routerOptions = testingRouterOptions(project);
  const mode = testing.mode || "uniform_random";
  const uniform = testing.uniform_random || {};
  const specified = testing.specified_src_dest || {};

  form.elements.mode.value = mode;
  form.elements.injection_rate.value = uniform.injection_rate ?? 0.1;
  form.elements.max_packets_per_src.value = uniform.max_packets_per_src ?? -1;
  form.elements.max_ticks.value = uniform.max_ticks ?? 1000;
  form.elements.num_flits.value = specified.num_flits ?? 1;
  form.elements.send_interval.value = specified.send_interval ?? 1;
  populateTestingRouterSelect(form.elements.src, routerOptions, specified.src || "");
  populateTestingRouterSelect(form.elements.dest, routerOptions, specified.dest || "");
  syncTestingModeUI();
  summary.textContent = testingSummaryText(testing);
  patchStatus.textContent = testingPatchStatusText(tracePatch);
  runButton.disabled = !testing.mode || !(tracePatch && tracePatch.applied);
}

function message(text) {
  document.getElementById("messages").textContent = text;
}

function setGraphSvg(mount, svgText, emptyMessage = "Nothing to preview yet.") {
  mount.innerHTML = "";
  if (!svgText) {
    mount.textContent = emptyMessage;
    return;
  }
  mount.innerHTML = svgText;
}

function openSection(id) {
  const details = document.getElementById(id);
  if (details) {
    details.open = true;
    details.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function polarPosition(index, total, centerX, centerY, radius) {
  const angle = (Math.PI * 2 * index) / Math.max(total, 1) - Math.PI / 2;
  return {
    x: centerX + Math.cos(angle) * radius,
    y: centerY + Math.sin(angle) * radius,
  };
}

function createSvg(width, height) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const defs = document.createElementNS(svg.namespaceURI, "defs");
  defs.innerHTML = `
    <marker id="arrow-forward" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#35546d"></path>
    </marker>
    <marker id="arrow-inter" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="#7c5a2e"></path>
    </marker>
  `;
  svg.appendChild(defs);
  return svg;
}

function drawLink(
  svg,
  src,
  dst,
  className,
  bidirectional = true,
  markerId = "arrow-forward",
  link = null
) {
  if (!src || !dst) {
    return;
  }
  const line = document.createElementNS(svg.namespaceURI, "line");
  line.setAttribute("x1", src.x);
  line.setAttribute("y1", src.y);
  line.setAttribute("x2", dst.x);
  line.setAttribute("y2", dst.y);
  line.setAttribute("class", className);
  if (markerId) {
    line.setAttribute("marker-end", `url(#${markerId})`);
    if (bidirectional) {
      line.setAttribute("marker-start", `url(#${markerId})`);
    }
  }
  if (link?.id) {
    line.dataset.linkId = link.id;
    line.classList.add("link-hit-target");
    if (selectedLinkId === link.id) {
      line.classList.add("selected-link");
    }
    line.addEventListener("click", (event) => {
      event.stopPropagation();
      setSelectedLink(link.id, { openEditor: true });
    });
  }
  svg.appendChild(line);
}

function drawPathLink(svg, points, className, bidirectional = true, markerId = "arrow-forward") {
  if (!points || points.length < 2) {
    return;
  }
  const path = document.createElementNS(svg.namespaceURI, "path");
  const d = points.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x} ${point.y}`).join(" ");
  path.setAttribute("d", d);
  path.setAttribute("class", className);
  path.setAttribute("fill", "none");
  if (markerId) {
    path.setAttribute("marker-end", `url(#${markerId})`);
    if (bidirectional) {
      path.setAttribute("marker-start", `url(#${markerId})`);
    }
  }
  svg.appendChild(path);
}

function renderChipletSvg(chiplet, mount) {
  mount.innerHTML = "";
  const width = 320;
  const height = 210;
  const svg = createSvg(width, height);

  const routerIds = Object.keys(chiplet.routers || {});
  const positions = {};
  routerIds.forEach((routerId, index) => {
    positions[routerId] = polarPosition(index, routerIds.length, width / 2, height / 2, 56);
  });

  (chiplet.internal_links || []).forEach((link) => {
    drawLink(
      svg,
      positions[link.src],
      positions[link.dst],
      "edge-line",
      link.bidirectional !== false,
      "arrow-forward",
      link
    );
  });

  const attachmentGroups = {};
  Object.values(chiplet.endpoints || {}).forEach((endpoint) => {
    attachmentGroups[endpoint.attach_to] = attachmentGroups[endpoint.attach_to] || [];
    attachmentGroups[endpoint.attach_to].push(endpoint);
  });

  routerIds.forEach((routerId) => {
    const pos = positions[routerId];
    const rect = document.createElementNS(svg.namespaceURI, "rect");
    rect.setAttribute("x", pos.x - 22);
    rect.setAttribute("y", pos.y - 16);
    rect.setAttribute("width", 44);
    rect.setAttribute("height", 32);
    rect.setAttribute("rx", 9);
    rect.setAttribute("class", "router-node");
    svg.appendChild(rect);

    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", pos.x);
    label.setAttribute("y", pos.y);
    label.setAttribute("class", "router-label");
    label.textContent = routerId;
    svg.appendChild(label);

    const endpoints = attachmentGroups[routerId] || [];
    endpoints.forEach((endpoint, endpointIndex) => {
      const offset = endpointIndex - (endpoints.length - 1) / 2;
      const epX = pos.x + offset * 60;
      const epY = pos.y + 62;
      drawLink(svg, pos, { x: epX, y: epY }, "edge-line", false);

      const epRect = document.createElementNS(svg.namespaceURI, "rect");
      epRect.setAttribute("x", epX - 28);
      epRect.setAttribute("y", epY - 13);
      epRect.setAttribute("width", 56);
      epRect.setAttribute("height", 26);
      epRect.setAttribute("rx", 10);
      epRect.setAttribute("class", "endpoint-node");
      svg.appendChild(epRect);

      const epLabel = document.createElementNS(svg.namespaceURI, "text");
      epLabel.setAttribute("x", epX);
      epLabel.setAttribute("y", epY);
      epLabel.setAttribute("class", "endpoint-label");
      epLabel.textContent = endpoint.id;
      svg.appendChild(epLabel);
    });
  });

  mount.appendChild(svg);
}

function renderTemplateSvg(template, mount) {
  mount.innerHTML = "";
  const chiplet = {
    routers: Object.fromEntries((template.routers || []).map((id) => [id, { id }])),
    internal_links: template.links || [],
    endpoints: {},
  };
  renderChipletSvg(chiplet, mount);
}

function computeSystemLayout(project) {
  const chipletNames = Object.keys(project.chiplets || {});
  const stacks = project.stacks || {};
  const stackEntries = Object.entries(stacks)
    .map(([stackName, networks]) => [
      stackName,
      (networks || []).filter((networkName) => chipletNames.includes(networkName)),
    ])
    .filter(([, networks]) => networks.length);
  const stacked = new Set();
  stackEntries.forEach(([, networks]) => {
    networks.forEach((networkName) => stacked.add(networkName));
  });
  chipletNames
    .filter((networkName) => !stacked.has(networkName))
    .forEach((networkName) => {
      stackEntries.push([`single_${networkName}`, [networkName]]);
    });

  if (!Object.keys(stacks).length) {
    const centers = {};
    chipletNames.forEach((chipletName, index) => {
      centers[chipletName] = {
        x: 180 + (index % 3) * 300,
        y: 130 + Math.floor(index / 3) * 180,
      };
    });
    return {
      width: 960,
      height: Math.max(420, 260 + Math.floor((chipletNames.length - 1) / 3) * 180),
      centers,
      stackInfo: {},
      stackColumns: [],
    };
  }

  const columnGap = 285;
  const layerGap = 118;
  const leftX = 170;
  const maxLevels = Math.max(...stackEntries.map(([, networks]) => networks.length), 1);
  const topY = 120;
  const bottomY = topY + (maxLevels - 1) * layerGap;
  const centers = {};
  const stackInfo = {};
  const stackColumns = [];

  stackEntries.forEach(([stackName, networks], columnIndex) => {
    const x = leftX + columnIndex * columnGap;
    networks.forEach((networkName, level) => {
      centers[networkName] = { x, y: bottomY - level * layerGap };
      stackInfo[networkName] = {
        stackName,
        level,
        size: networks.length,
        isStacked: !stackName.startsWith("single_"),
      };
    });
    stackColumns.push({
      stackName,
      networks,
      x,
      bottomY,
      layerGap,
      topY: bottomY - (networks.length - 1) * layerGap,
    });
  });

  return {
    width: Math.max(960, leftX + (stackEntries.length - 1) * columnGap + 190),
    height: Math.max(430, bottomY + 115),
    centers,
    stackInfo,
    stackColumns,
  };
}

function drawSystemStackIndicator(svg, column) {
  if (column.networks.length < 2) {
    return;
  }
  const x = column.x - 142;
  const rail = document.createElementNS(svg.namespaceURI, "line");
  rail.setAttribute("x1", x);
  rail.setAttribute("y1", column.topY - 44);
  rail.setAttribute("x2", x);
  rail.setAttribute("y2", column.bottomY + 44);
  rail.setAttribute("class", "stack-preview-rail");
  svg.appendChild(rail);

  column.networks.forEach((networkName, level) => {
    const y = column.bottomY - level * column.layerGap;
    const dot = document.createElementNS(svg.namespaceURI, "circle");
    dot.setAttribute("cx", x);
    dot.setAttribute("cy", y);
    dot.setAttribute("r", 7);
    dot.setAttribute("class", "stack-preview-dot");
    svg.appendChild(dot);

    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", x - 12);
    label.setAttribute("y", y);
    label.setAttribute("class", "stack-preview-label");
    label.textContent = `L${level}`;
    svg.appendChild(label);
  });

  const title = document.createElementNS(svg.namespaceURI, "text");
  title.setAttribute("x", x);
  title.setAttribute("y", column.topY - 58);
  title.setAttribute("class", "stack-preview-title");
  title.textContent = column.stackName;
  svg.appendChild(title);
}

function renderSystemSvg(project, mount, edgeClass = "inter-edge") {
  mount.innerHTML = "";
  if (!project) {
    return;
  }
  const layout = computeSystemLayout(project);
  const width = layout.width;
  const height = layout.height;
  const svg = createSvg(width, height);

  const chipletNames = Object.keys(project.chiplets || {});
  const chipletCenters = layout.centers;
  layout.stackColumns.forEach((column) => drawSystemStackIndicator(svg, column));

  const globalRouterPositions = {};
  chipletNames.forEach((chipletName) => {
    const chiplet = project.chiplets[chipletName];
    const center = chipletCenters[chipletName];
    const routerIds = Object.keys(chiplet.routers || {});

    const clusterRect = document.createElementNS(svg.namespaceURI, "rect");
    clusterRect.setAttribute("x", center.x - 120);
    clusterRect.setAttribute("y", center.y - 86);
    clusterRect.setAttribute("width", 240);
    clusterRect.setAttribute("height", 158);
    clusterRect.setAttribute("rx", 18);
    clusterRect.setAttribute("fill", "none");
    clusterRect.setAttribute("stroke", "#99aeb9");
    clusterRect.setAttribute("stroke-width", "2");
    if ((chiplet.role || "chiplet") === "interposer") {
      clusterRect.setAttribute("stroke-dasharray", "10 6");
      clusterRect.setAttribute("fill", "rgba(216, 232, 223, 0.42)");
    }
    svg.appendChild(clusterRect);

    const title = document.createElementNS(svg.namespaceURI, "text");
    title.setAttribute("x", center.x);
    title.setAttribute("y", center.y - 66);
    title.setAttribute("class", "chiplet-label");
    title.textContent = chipletName;
    svg.appendChild(title);

    const info = layout.stackInfo[chipletName];
    if (info && info.isStacked) {
      const stackText = document.createElementNS(svg.namespaceURI, "text");
      stackText.setAttribute("x", center.x);
      stackText.setAttribute("y", center.y + 84);
      stackText.setAttribute("class", "stack-preview-chip-label");
      stackText.textContent = `${info.stackName}: level ${info.level} / ${info.size - 1}`;
      svg.appendChild(stackText);
    }

    routerIds.forEach((routerId, index) => {
      globalRouterPositions[`${chipletName}.${routerId}`] = polarPosition(
        index,
        routerIds.length,
        center.x,
        center.y + 6,
        50
      );
    });
  });

  chipletNames.forEach((chipletName) => {
    const chiplet = project.chiplets[chipletName];
    (chiplet.internal_links || []).forEach((link) => {
      drawLink(
        svg,
        globalRouterPositions[`${chipletName}.${link.src}`],
        globalRouterPositions[`${chipletName}.${link.dst}`],
        "edge-line",
        link.bidirectional !== false,
        "arrow-forward",
        link
      );
    });
  });

  (project.inter_chiplet_links || []).forEach((link) => {
    const src = globalRouterPositions[link.src];
    const dst = globalRouterPositions[link.dst];
    if (src && dst) {
      drawLink(svg, src, dst, edgeClass, link.bidirectional !== false, "arrow-inter", link);
    }
  });

  Object.entries(globalRouterPositions).forEach(([globalId, pos]) => {
    const routerId = globalId.split(".")[1];
    const rect = document.createElementNS(svg.namespaceURI, "rect");
    rect.setAttribute("x", pos.x - 20);
    rect.setAttribute("y", pos.y - 15);
    rect.setAttribute("width", 40);
    rect.setAttribute("height", 30);
    rect.setAttribute("rx", 9);
    rect.setAttribute("class", "router-node");
    svg.appendChild(rect);

    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", pos.x);
    label.setAttribute("y", pos.y);
    label.setAttribute("class", "router-label");
    label.textContent = routerId;
    svg.appendChild(label);
  });

  mount.appendChild(svg);
}

// Stack-view rendering is easier to maintain when layout constants, edge-slot
// allocation, and link bundling are kept separate from SVG creation.
const STACK_VIEW_LAYOUT = Object.freeze({
  frameWidth: 380,
  frameGap: 90,
  boxWidth: 250,
  boxHeight: 96,
  layerGap: 170,
  upperLayerTop: 120,
  leftMargin: 90,
  levelLaneXOffset: 34,
  framePaddingTop: 70,
  framePaddingBottom: 70,
});

function buildStackViewEntries(project) {
  const chipletNames = Object.keys(project.chiplets || {});
  const declaredStacks = Object.entries(project.stacks || {})
    .map(([stackName, networks]) => ({
      id: stackName,
      networks: (networks || []).filter((networkName) => chipletNames.includes(networkName)),
      isStack: true,
    }))
    .filter((entry) => entry.networks.length);
  const stacked = new Set();
  declaredStacks.forEach((entry) => entry.networks.forEach((networkName) => stacked.add(networkName)));
  chipletNames
    .filter((networkName) => !stacked.has(networkName))
    .forEach((networkName) => {
      declaredStacks.push({
        id: networkName,
        networks: [networkName],
        isStack: false,
      });
    });
  return declaredStacks;
}

function stackViewSlotFraction(index, total) {
  if (total <= 1) {
    return 0.5;
  }
  return (index + 1) / (total + 1);
}

function createStackViewSideAllocator({ centers, boxWidth, boxHeight, boxTopY, boxBottomY }) {
  const sideCounts = new Map();
  const sideUsage = new Map();
  const sideKey = (nodeName, side, channel = "default") => `${nodeName}:${side}:${channel}`;

  function register(nodeName, side, channel = "default") {
    const key = sideKey(nodeName, side, channel);
    sideCounts.set(key, (sideCounts.get(key) || 0) + 1);
  }

  function consume(nodeName, side, channel = "default") {
    const key = sideKey(nodeName, side, channel);
    const index = sideUsage.get(key) || 0;
    sideUsage.set(key, index + 1);
    return {
      index,
      total: sideCounts.get(key) || 1,
      channel,
    };
  }

  function anchor(nodeName, side, slot) {
    const center = centers[nodeName];
    const total = Math.max(slot.total, 1);
    // Exact edge-slot spacing rule:
    // 1 link  -> 1/2
    // 2 links -> 1/3, 2/3
    // 3 links -> 1/4, 2/4, 3/4
    const fraction = stackViewSlotFraction(slot.index, total);
    if (side === "top" || side === "bottom") {
      const fullSpan = boxWidth * 0.86;
      let start = center.x - fullSpan / 2;
      let span = fullSpan;
      if (slot.channel === "intra") {
        span = fullSpan * 0.34;
        start = center.x - fullSpan * 0.42;
      } else if (slot.channel === "cross") {
        span = fullSpan * 0.34;
        start = center.x + fullSpan * 0.08;
      }
      return {
        x: start + fraction * span,
        y: side === "top" ? boxTopY[nodeName] : boxBottomY[nodeName],
      };
    }
    const span = boxHeight * 0.74;
    return {
      x: side === "left" ? center.x - boxWidth / 2 : center.x + boxWidth / 2,
      y: center.y - span / 2 + fraction * span,
    };
  }

  return { register, consume, anchor };
}

function collectStackViewBundles(project, centers) {
  const intraStackBundles = new Map();
  const interBundles = new Map();
  (project.inter_chiplet_links || []).forEach((link) => {
    const [srcNetwork] = link.src.split(".", 1);
    const [dstNetwork] = link.dst.split(".", 1);
    if (!centers[srcNetwork] || !centers[dstNetwork] || srcNetwork === dstNetwork) {
      return;
    }
    if (
      centers[srcNetwork].frame === centers[dstNetwork].frame &&
      centers[srcNetwork].band === centers[dstNetwork].band
    ) {
      const key = [srcNetwork, dstNetwork].sort().join("::");
      const current = intraStackBundles.get(key) || {
        top: centers[srcNetwork].level > centers[dstNetwork].level ? srcNetwork : dstNetwork,
        bottom: centers[srcNetwork].level > centers[dstNetwork].level ? dstNetwork : srcNetwork,
        count: 0,
      };
      current.count += 1;
      intraStackBundles.set(key, current);
      return;
    }
    const key = [srcNetwork, dstNetwork].sort().join("::");
    const current = interBundles.get(key) || {
      left: srcNetwork < dstNetwork ? srcNetwork : dstNetwork,
      right: srcNetwork < dstNetwork ? dstNetwork : srcNetwork,
      count: 0,
    };
    current.count += 1;
    interBundles.set(key, current);
  });

  const intraBundleList = [...intraStackBundles.values()].sort((a, b) => {
    const aTop = centers[a.top];
    const bTop = centers[b.top];
    if (aTop.x !== bTop.x) {
      return aTop.x - bTop.x;
    }
    return aTop.y - bTop.y;
  });

  const interBundleList = [...interBundles.values()]
    .map((bundle) => {
      const left = centers[bundle.left];
      const right = centers[bundle.right];
      return { ...bundle, sameBand: left.band === right.band };
    })
    .sort((a, b) => {
      const aLeft = centers[a.left];
      const aRight = centers[a.right];
      const bLeft = centers[b.left];
      const bRight = centers[b.right];
      const ax = Math.min(aLeft.x, aRight.x);
      const bx = Math.min(bLeft.x, bRight.x);
      if (ax !== bx) {
        return ax - bx;
      }
      const ay = Math.min(aLeft.y, aRight.y);
      const by = Math.min(bLeft.y, bRight.y);
      return ay - by;
    });

  return { intraBundleList, interBundleList };
}

function renderStackViewSvg(project, mount) {
  mount.innerHTML = "";
  if (!project) {
    return;
  }
  const declaredStacks = buildStackViewEntries(project);

  const maxLevels = Math.max(...declaredStacks.map((entry) => entry.networks.length), 1);
  const {
    frameWidth,
    frameGap,
    boxWidth,
    boxHeight,
    layerGap,
    upperLayerTop,
    leftMargin,
    levelLaneXOffset,
    framePaddingTop,
    framePaddingBottom,
  } = STACK_VIEW_LAYOUT;
  const lowerLayerTop = upperLayerTop + (maxLevels - 1) * layerGap + boxHeight + 210;
  const topLayerEntries = declaredStacks.filter((entry) =>
    entry.networks.some((networkName) => (project.chiplets[networkName].role || "chiplet") !== "interposer")
  );
  const lowerLayerEntries = declaredStacks.filter((entry) =>
    entry.networks.every((networkName) => (project.chiplets[networkName].role || "chiplet") === "interposer")
  );
  const topLayerWidth =
    topLayerEntries.length > 0
      ? topLayerEntries.length * frameWidth + (topLayerEntries.length - 1) * frameGap
      : 0;
  const lowerLayerWidth =
    lowerLayerEntries.length > 0
      ? lowerLayerEntries.length * frameWidth + (lowerLayerEntries.length - 1) * frameGap
      : 0;
  const contentWidth = Math.max(topLayerWidth, lowerLayerWidth, frameWidth);
  const width = Math.max(1200, leftMargin * 2 + contentWidth);
  const height = lowerLayerTop + boxHeight + 180;
  const svg = createSvg(width, height);
  const layerYs = Array.from({ length: maxLevels }, (_, level) => ({
    level,
    y: upperLayerTop + (maxLevels - 1 - level) * layerGap + boxHeight / 2,
  }));
  const centers = {};
  const frameMeta = [];
  const boxTopY = {};
  const boxBottomY = {};

  const topGuideLeft = leftMargin - 30;
  const topGuideRight = leftMargin + contentWidth + 30;
  layerYs.forEach(({ level, y }) => {
    const guide = document.createElementNS(svg.namespaceURI, "line");
    guide.setAttribute("x1", topGuideLeft);
    guide.setAttribute("y1", y);
    guide.setAttribute("x2", topGuideRight);
    guide.setAttribute("y2", y);
    guide.setAttribute("class", "stack-view-guide");
    svg.appendChild(guide);

    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", topGuideLeft - 6);
    label.setAttribute("y", y);
    label.setAttribute("class", "stack-view-global-level");
    label.textContent = `L${level}`;
    svg.appendChild(label);
  });

  const highLevelBands = [
    {
      id: "chiplet-layer",
      title: "chiplet layer",
      entries: topLayerEntries,
      y: upperLayerTop,
      isTop: true,
    },
    {
      id: "interposer-layer",
      title: "interposer layer",
      entries: lowerLayerEntries,
      y: lowerLayerTop,
      isTop: false,
    },
  ].filter((band) => band.entries.length > 0);

  highLevelBands.forEach((band) => {
    const bandWidth =
      band.entries.length * frameWidth + (band.entries.length - 1) * frameGap;
    const startX = leftMargin + (contentWidth - bandWidth) / 2;
    const bandLabel = document.createElementNS(svg.namespaceURI, "text");
    bandLabel.setAttribute("x", startX);
    bandLabel.setAttribute("y", band.y - framePaddingTop - 26);
    bandLabel.setAttribute("class", "stack-view-band-title");
    bandLabel.textContent = band.title;
    svg.appendChild(bandLabel);

    band.entries.forEach((entry, bandIndex) => {
      const frameX = startX + bandIndex * (frameWidth + frameGap);
      const frameTopY = band.y - framePaddingTop;
      const frameHeight = band.isTop
        ? (maxLevels - 1) * layerGap + boxHeight + framePaddingTop + framePaddingBottom
        : boxHeight + framePaddingTop + framePaddingBottom;
      const frame = document.createElementNS(svg.namespaceURI, "rect");
      frame.setAttribute("x", frameX);
      frame.setAttribute("y", frameTopY);
      frame.setAttribute("width", frameWidth);
      frame.setAttribute("height", frameHeight);
      frame.setAttribute("rx", 28);
      frame.setAttribute("class", entry.isStack ? "stack-view-frame stack" : "stack-view-frame single");
      svg.appendChild(frame);

      const title = document.createElementNS(svg.namespaceURI, "text");
      title.setAttribute("x", frameX + 18);
      title.setAttribute("y", frameTopY + 26);
      title.setAttribute("class", "stack-view-frame-title");
      title.textContent = entry.isStack ? entry.id : "standalone";
      svg.appendChild(title);

      if (entry.isStack) {
        const railX = frameX + levelLaneXOffset;
        const rail = document.createElementNS(svg.namespaceURI, "line");
        rail.setAttribute("x1", railX);
        rail.setAttribute("y1", layerYs[layerYs.length - 1].y + 44);
        rail.setAttribute("x2", railX);
        rail.setAttribute("y2", layerYs[0].y - 44);
        rail.setAttribute("class", "stack-view-rail");
        svg.appendChild(rail);
        entry.networks.forEach((networkName, level) => {
          const y = layerYs[maxLevels - 1 - level].y;
          const dot = document.createElementNS(svg.namespaceURI, "circle");
          dot.setAttribute("cx", railX);
          dot.setAttribute("cy", y);
          dot.setAttribute("r", 10);
          dot.setAttribute("class", "stack-view-rail-dot");
          svg.appendChild(dot);
        });
      }

      frameMeta.push({
        ...entry,
        columnIndex: bandIndex,
        highLevelBand: band.id,
        x: frameX,
        y: frameTopY,
        width: frameWidth,
        height: frameHeight,
        centerX: frameX + frameWidth / 2,
        railX: frameX + levelLaneXOffset,
      });
    });
  });

  frameMeta.forEach((entry) => {
    entry.networks.forEach((networkName, level) => {
      const centerY = entry.highLevelBand === "interposer-layer"
        ? lowerLayerTop + boxHeight / 2
        : layerYs[maxLevels - 1 - level].y;
      centers[networkName] = {
        x: entry.centerX,
        y: centerY,
        level,
        frame: entry.id,
        frameIndex: entry.columnIndex,
        band: entry.highLevelBand,
      };
      boxTopY[networkName] = centerY - boxHeight / 2;
      boxBottomY[networkName] = centerY + boxHeight / 2;
    });
  });

  const sideAllocator = createStackViewSideAllocator({
    centers,
    boxWidth,
    boxHeight,
    boxTopY,
    boxBottomY,
  });
  const { intraBundleList, interBundleList } = collectStackViewBundles(project, centers);

  intraBundleList.forEach((bundle) => {
    sideAllocator.register(bundle.top, "bottom", "intra");
    sideAllocator.register(bundle.bottom, "top", "intra");
  });
  interBundleList.forEach((bundle) => {
    if (bundle.sameBand) {
      const left = centers[bundle.left].x <= centers[bundle.right].x ? bundle.left : bundle.right;
      const right = left === bundle.left ? bundle.right : bundle.left;
      sideAllocator.register(left, "right");
      sideAllocator.register(right, "left");
    } else {
      const upperName = [bundle.left, bundle.right].find((name) => centers[name].band === "chiplet-layer");
      const lowerName = [bundle.left, bundle.right].find((name) => centers[name].band === "interposer-layer");
      sideAllocator.register(upperName, "bottom", "cross");
      sideAllocator.register(lowerName, "top", "cross");
    }
  });

  intraBundleList.forEach((bundle, bundleIndex) => {
    const topAnchor = sideAllocator.anchor(
      bundle.top,
      "bottom",
      sideAllocator.consume(bundle.top, "bottom", "intra")
    );
    const bottomAnchor = sideAllocator.anchor(
      bundle.bottom,
      "top",
      sideAllocator.consume(bundle.bottom, "top", "intra")
    );
    const midY = (topAnchor.y + bottomAnchor.y) / 2;
    drawPathLink(
      svg,
      [
        topAnchor,
        bottomAnchor,
      ],
      "stack-view-intra-link",
      false,
      null
    );
    const badge = document.createElementNS(svg.namespaceURI, "rect");
    badge.setAttribute("x", ((topAnchor.x + bottomAnchor.x) / 2) - 18);
    badge.setAttribute("y", midY - 12);
    badge.setAttribute("width", 36);
    badge.setAttribute("height", 24);
    badge.setAttribute("rx", 12);
    badge.setAttribute("class", "stack-view-bundle-badge");
    svg.appendChild(badge);

    const badgeLabel = document.createElementNS(svg.namespaceURI, "text");
    badgeLabel.setAttribute("x", (topAnchor.x + bottomAnchor.x) / 2);
    badgeLabel.setAttribute("y", midY);
    badgeLabel.setAttribute("class", "stack-view-bundle-label");
    badgeLabel.textContent = `x${bundle.count}`;
    svg.appendChild(badgeLabel);
  });

  const frameById = Object.fromEntries(frameMeta.map((entry) => [entry.id, entry]));
  const topBandBottomY = Math.max(
    ...frameMeta
      .filter((entry) => entry.highLevelBand === "chiplet-layer")
      .map((entry) => entry.y + entry.height)
  );
  const lowerBandTopY = Math.min(
    ...frameMeta
      .filter((entry) => entry.highLevelBand === "interposer-layer")
      .map((entry) => entry.y)
  );
  const crossBundleCount = Math.max(
    1,
    interBundleList.filter((bundle) => !bundle.sameBand).length
  );
  const crossLaneBaseY = topBandBottomY + 28;
  const crossLaneGap = Math.max(
    24,
    Math.floor((lowerBandTopY - topBandBottomY - 56) / crossBundleCount)
  );
  const bottomBusBaseY =
    Math.max(...frameMeta.map((entry) => entry.y + entry.height)) + 42;

  interBundleList.forEach((bundle, bundleIndex) => {
    const src = centers[bundle.left];
    const dst = centers[bundle.right];
    const srcFrame = frameById[src.frame];
    const dstFrame = frameById[dst.frame];
    const leftNode = src.x <= dst.x ? src : dst;
    const rightNode = src.x <= dst.x ? dst : src;
    const leftFrame = src.x <= dst.x ? srcFrame : dstFrame;
    const rightFrame = src.x <= dst.x ? dstFrame : srcFrame;
    const hops = Math.abs((rightFrame?.columnIndex || 0) - (leftFrame?.columnIndex || 0));
    const bundleLane = bundleIndex % 5;
    let points;
    let badgeX;
    let badgeY;

    if (leftNode.band !== rightNode.band) {
      const bundleNames = [bundle.left, bundle.right];
      const upperName = bundleNames.find((name) => centers[name].band === "chiplet-layer");
      const lowerName = bundleNames.find((name) => centers[name].band === "interposer-layer");
      const upperAnchor = sideAllocator.anchor(
        upperName,
        "bottom",
        sideAllocator.consume(upperName, "bottom", "cross")
      );
      const lowerAnchor = sideAllocator.anchor(
        lowerName,
        "top",
        sideAllocator.consume(lowerName, "top", "cross")
      );
      const laneY = crossLaneBaseY + bundleLane * crossLaneGap;
      points = [
        upperAnchor,
        { x: upperAnchor.x, y: laneY },
        { x: lowerAnchor.x, y: laneY },
        lowerAnchor,
      ];
      badgeX = (upperAnchor.x + lowerAnchor.x) / 2;
      badgeY = laneY - 10;
    } else if (hops <= 1) {
      const leftName = leftNode.x <= rightNode.x ? bundle.left : bundle.right;
      const rightName = leftName === bundle.left ? bundle.right : bundle.left;
      const leftAnchor = sideAllocator.anchor(leftName, "right", sideAllocator.consume(leftName, "right"));
      const rightAnchor = sideAllocator.anchor(rightName, "left", sideAllocator.consume(rightName, "left"));
      const corridorX = ((leftFrame.x + leftFrame.width) + rightFrame.x) / 2;
      const routeY = Math.min(leftAnchor.y, rightAnchor.y) - 18 - bundleLane * 18;
      points = [
        leftAnchor,
        { x: corridorX, y: leftAnchor.y },
        { x: corridorX, y: routeY },
        { x: corridorX, y: rightAnchor.y },
        rightAnchor,
      ];
      badgeX = corridorX;
      badgeY = routeY - 10;
    } else {
      const leftName = leftNode.x <= rightNode.x ? bundle.left : bundle.right;
      const rightName = leftName === bundle.left ? bundle.right : bundle.left;
      const leftAnchor = sideAllocator.anchor(leftName, "right", sideAllocator.consume(leftName, "right"));
      const rightAnchor = sideAllocator.anchor(rightName, "left", sideAllocator.consume(rightName, "left"));
      const busY = bottomBusBaseY + bundleLane * 28;
      const leftExitX = leftFrame.x + leftFrame.width + 18;
      const rightEntryX = rightFrame.x - 18;
      points = [
        leftAnchor,
        { x: leftExitX, y: leftAnchor.y },
        { x: leftExitX, y: busY },
        { x: rightEntryX, y: busY },
        { x: rightEntryX, y: rightAnchor.y },
        rightAnchor,
      ];
      badgeX = (leftExitX + rightEntryX) / 2;
      badgeY = busY - 10;
    }

    drawPathLink(
      svg,
      points,
      leftNode.band !== rightNode.band ? "stack-view-cross-link" : "stack-view-inter-link",
      false,
      null
    );

    const badge = document.createElementNS(svg.namespaceURI, "rect");
    badge.setAttribute("x", badgeX - 18);
    badge.setAttribute("y", badgeY - 12);
    badge.setAttribute("width", 36);
    badge.setAttribute("height", 24);
    badge.setAttribute("rx", 12);
    badge.setAttribute("class", "stack-view-bundle-badge");
    svg.appendChild(badge);

    const badgeLabel = document.createElementNS(svg.namespaceURI, "text");
    badgeLabel.setAttribute("x", badgeX);
    badgeLabel.setAttribute("y", badgeY);
    badgeLabel.setAttribute("class", "stack-view-bundle-label");
    badgeLabel.textContent = `x${bundle.count}`;
    svg.appendChild(badgeLabel);
  });

  Object.entries(project.chiplets || {}).forEach(([networkName, chiplet]) => {
    const center = centers[networkName];
    if (!center) {
      return;
    }
    const role = chiplet.role || "chiplet";
    const rect = document.createElementNS(svg.namespaceURI, "rect");
    rect.setAttribute("x", center.x - boxWidth / 2);
    rect.setAttribute("y", center.y - boxHeight / 2);
    rect.setAttribute("width", boxWidth);
    rect.setAttribute("height", boxHeight);
    rect.setAttribute("rx", 22);
    rect.setAttribute("class", role === "interposer" ? "stack-view-node interposer" : "stack-view-node chiplet");
    svg.appendChild(rect);

    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", center.x);
    label.setAttribute("y", center.y - 10);
    label.setAttribute("class", "stack-view-label");
    label.textContent = networkName;
    svg.appendChild(label);

    const roleLabel = document.createElementNS(svg.namespaceURI, "text");
    roleLabel.setAttribute("x", center.x);
    roleLabel.setAttribute("y", center.y + 18);
    roleLabel.setAttribute("class", "stack-view-role");
    roleLabel.textContent = role;
    svg.appendChild(roleLabel);
  });

  mount.appendChild(svg);
}

function renderGem5Svg(flatNetwork, mount) {
  mount.innerHTML = "";
  if (!flatNetwork) {
    return;
  }
  const routers = Array.isArray(flatNetwork.routers || {})
    ? Object.fromEntries((flatNetwork.routers || []).map((router) => [router.id, router]))
    : Object.fromEntries(
        Object.entries(flatNetwork.routers || {}).map(([routerId, router]) => [routerId, router])
      );
  const endpoints = Array.isArray(flatNetwork.endpoints || {})
    ? Object.fromEntries((flatNetwork.endpoints || []).map((endpoint) => [endpoint.id, endpoint]))
    : Object.fromEntries(
        Object.entries(flatNetwork.endpoints || {}).map(([endpointId, endpoint]) => [endpointId, endpoint])
      );
  const chiplet = {
    routers,
    endpoints,
    internal_links: (flatNetwork.links || []).filter((link) => link.link_type !== "attachment"),
  };
  renderChipletSvg(chiplet, mount);
}

function populateSelect(select, values, selected = "", placeholder = "Choose one below") {
  select.innerHTML = "";
  const option = document.createElement("option");
  option.value = "";
  option.textContent = values.length ? placeholder : "Nothing to choose yet";
  option.selected = selected === "";
  select.appendChild(option);
  values.forEach((value) => {
    const item = document.createElement("option");
    item.value = value;
    item.textContent = value;
    if (selected !== "" && value === selected) {
      item.selected = true;
    }
    select.appendChild(item);
  });
}

function currentChipletNames() {
  return currentState.project ? Object.keys(currentState.project.chiplets) : [];
}

function routersForChiplet(chipletName) {
  if (!currentState.project || !chipletName || !currentState.project.chiplets[chipletName]) {
    return [];
  }
  return Object.keys(currentState.project.chiplets[chipletName].routers || {});
}

function renderRouterPicker(chipletName) {
  const mount = document.getElementById("attach-router-picker");
  mount.innerHTML = "";
  const routers = routersForChiplet(chipletName);
  if (!routers.length) {
    mount.textContent = "Nothing to choose yet.";
    return;
  }
  routers.forEach((routerId) => {
    const label = document.createElement("label");
    label.className = "router-choice";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = routerId;
    input.name = "attach-router-choice";
    label.appendChild(input);
    label.appendChild(document.createTextNode(routerId));
    mount.appendChild(label);
  });
}

function selectedAttachRouters() {
  return [...document.querySelectorAll('input[name="attach-router-choice"]:checked')].map((input) => input.value);
}

function selectAllAttachRouters() {
  document
    .querySelectorAll('input[name="attach-router-choice"]')
    .forEach((input) => {
      input.checked = true;
    });
}

function endpointPayloadFromRole(form) {
  const role = form.querySelector('[name="endpoint_role"]').value;
  return {
    chiplet_name: form.querySelector('[name="chiplet_name"]').value,
    endpoint_name: role,
    endpoint_type: role,
    routers: selectedAttachRouters(),
  };
}

function updateAttachRoleOptions() {
  const select = document.getElementById("attach-endpoint-role");
  const hint = document.getElementById("attach-hint");
  const sectionTitle = document.getElementById("attach-section-title");
  const quickAction = document.getElementById("attach-quick-action");
  const submitButton = document.getElementById("attach-submit-button");
  const resetLabel = document.getElementById("reset-endpoints-label");
  const resetButton = document.getElementById("reset-endpoints-button");
  if (!select || !hint) {
    return;
  }
  const backend = currentState.project ? currentState.project.backend : "simple";
  const integrationMode = currentState.project
    ? (currentState.project.integration_mode || "ruby")
    : "ruby";
  const garnetStandalone = backend === "garnet" && integrationMode === "standalone";
  const options = garnetStandalone
      ? [
          { value: "l1", label: "L1 Interface" },
        ]
    : [
        { value: "l1", label: "L1 Cache" },
        { value: "l2", label: "L2 Cache" },
        { value: "dir", label: "Directory / Memory Side" },
      ];
  const currentValue = options.some((option) => option.value === select.value)
    ? select.value
    : "";

  select.innerHTML = "";
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Choose one below";
  placeholder.selected = currentValue === "";
  select.appendChild(placeholder);

  options.forEach((option) => {
    const node = document.createElement("option");
    node.value = option.value;
    node.textContent = option.label;
    if (option.value === currentValue) {
      node.selected = true;
    }
    select.appendChild(node);
  });

  if (sectionTitle) {
      sectionTitle.textContent = garnetStandalone ? "Attach Interfaces" : "Attach Endpoints";
    }
    if (quickAction) {
      quickAction.textContent = garnetStandalone ? "Attach Interfaces" : "Attach Endpoints";
    }
    if (submitButton) {
      submitButton.textContent = garnetStandalone ? "Attach Interface" : "Attach Endpoint";
    }
    if (resetLabel) {
      resetLabel.firstChild.textContent = garnetStandalone
        ? "Reset Interfaces For Network"
        : "Reset Endpoints For Network";
    }
    if (resetButton) {
      resetButton.textContent = garnetStandalone ? "Reset Interfaces" : "Reset Endpoints";
    }
  
  hint.textContent = garnetStandalone
    ? "Standalone Garnet mode only uses `L1` attachments. Each `L1` is exported as both a potential source and a destination-side sink. User-provided `L2` and `dir` endpoints are ignored."
    : backend === "garnet"
    ? "`L1`, `L2`, and `dir` are real Ruby-integrated Garnet endpoints for final tests. `L1` can target multiple routers at once."
    : "`L1` can target multiple routers at once. `L2` and `dir` should normally choose one router.";
}

function topologyRouters(topologyName, nodes, length, width) {
  const count = topologyName === "dot"
    ? 1
    : topologyName === "mesh"
      ? (Math.max(parseInt(length || "0", 10) || 0, 0) * Math.max(parseInt(width || "0", 10) || 0, 0))
      : Math.max(parseInt(nodes || "0", 10) || 0, 0);
  if (!topologyName || count < 1) {
    return [];
  }
  return Array.from({ length: count }, (_, index) => `R${index}`);
}

function setPreviewChiplet(chipletName) {
  selectedPreviewChiplet = chipletName || "";
  renderState(currentState);
}

function setAddonChiplet(chipletName) {
  selectedAddonChiplet = chipletName || "";
  if (selectedAddonChiplet) {
    selectedPreviewChiplet = selectedAddonChiplet;
  }
  renderState(currentState);
}

function syncPreviewTabs() {
  const combined = document.getElementById("combined-preview-tab");
  const gem5 = document.getElementById("gem5-preview-tab");
  const stack = document.getElementById("stack-preview-tab");
  combined.classList.toggle("active", activeMainPreview === "combined");
  gem5.classList.toggle("active", activeMainPreview === "gem5");
  stack.classList.toggle("active", activeMainPreview === "stack");
}

function updateChipletBoundControls() {
  const chiplets = currentChipletNames();
  stackDraftNetworks = stackDraftNetworks.filter((chipletName) => chiplets.includes(chipletName));
  if (selectedAddonChiplet && !chiplets.includes(selectedAddonChiplet)) {
    selectedAddonChiplet = "";
  }
  const previewSelect = document.getElementById("chiplet-preview-select");
  const attachSelect = document.getElementById("attach-chiplet-select");
  const previewAddonSelect = document.getElementById("preview-addon-chiplet");
  const deleteSelect = document.getElementById("delete-chiplet-select");
  const resetEndpointsSelect = document.getElementById("reset-endpoints-chiplet-select");
  const intraconnectSelect = document.getElementById("intraconnect-chiplet-select");
  const leftSelect = document.getElementById("left-chiplet-select");
  const rightSelect = document.getElementById("right-chiplet-select");

  const previewValue = selectedPreviewChiplet === ""
    ? ""
    : (chiplets.includes(selectedPreviewChiplet)
      ? selectedPreviewChiplet
      : (chiplets.includes(previewSelect.value) ? previewSelect.value : ""));
  const attachValue = chiplets.includes(attachSelect.value) ? attachSelect.value : "";
  const previewAddonValue = chiplets.includes(selectedAddonChiplet)
    ? selectedAddonChiplet
    : (chiplets.includes(previewAddonSelect.value) ? previewAddonSelect.value : "");
  const deleteValue = chiplets.includes(deleteSelect.value) ? deleteSelect.value : "";
  const resetEndpointsValue = chiplets.includes(resetEndpointsSelect.value)
    ? resetEndpointsSelect.value
    : "";
  const intraconnectValue = chiplets.includes(intraconnectSelect.value) ? intraconnectSelect.value : "";
  const leftValue = chiplets.includes(leftSelect.value) ? leftSelect.value : "";
  const rightValue = chiplets.includes(rightSelect.value) ? rightSelect.value : "";

  populateSelect(previewSelect, chiplets, previewValue);
  populateSelect(attachSelect, chiplets, attachValue, "Choose one below");
  populateSelect(previewAddonSelect, chiplets, previewAddonValue, "Choose one below");
  populateSelect(deleteSelect, chiplets, deleteValue, "Choose one below");
  populateSelect(resetEndpointsSelect, chiplets, resetEndpointsValue, "Choose one below");
  populateSelect(intraconnectSelect, chiplets, intraconnectValue, "Choose one below");
  populateSelect(leftSelect, chiplets, leftValue, "Choose one below");
  populateSelect(
    rightSelect,
    chiplets.filter((chipletName) => chipletName !== leftSelect.value),
    chiplets.filter((chipletName) => chipletName !== leftSelect.value).includes(rightValue) ? rightValue : "",
    "Choose one below"
  );

  document.getElementById("addon-chiplet-select").value = previewAddonValue;

  updateAttachRoleOptions();
  updateAttachRouterPicker();
  updateAddonExistingRouters();
  updateAddonNewRouters();
  updateIntraconnectRouters();
  updateInterconnectRouters();
  updateStackSelect();
  updateStackNetworkSelect();
  renderStackDraft();
  updateAddonStepUI();
}

function updateAttachRouterPicker() {
  renderRouterPicker(document.getElementById("attach-chiplet-select").value);
}

function updateAddonExistingRouters() {
  const select = document.getElementById("addon-existing-router");
  const current = select.value;
  const chipletName = document.getElementById("addon-chiplet-select").value;
  populateSelect(
    select,
    routersForChiplet(chipletName),
    routersForChiplet(chipletName).includes(current) ? current : "",
    "Choose one below"
  );
}

function updateAddonNewRouters() {
  const select = document.getElementById("addon-new-router");
  const values = topologyRouters(
      document.getElementById("addon-topology-select").value,
    document.getElementById("addon-nodes-input").value,
    document.getElementById("addon-length-input").value,
    document.getElementById("addon-width-input").value
  );
  populateSelect(
    select,
    values,
    values.includes(select.value) ? select.value : "",
    "Choose one below"
  );
}

function updateInterconnectRouters() {
  const leftRouterSelect = document.getElementById("left-router-select");
  const rightRouterSelect = document.getElementById("right-router-select");
  const leftValues = routersForChiplet(document.getElementById("left-chiplet-select").value);
  const rightValues = routersForChiplet(document.getElementById("right-chiplet-select").value);
  populateSelect(
    leftRouterSelect,
    leftValues,
    leftValues.includes(leftRouterSelect.value) ? leftRouterSelect.value : "",
    "Choose one below"
  );
  populateSelect(
    rightRouterSelect,
    rightValues,
    rightValues.includes(rightRouterSelect.value) ? rightRouterSelect.value : "",
    "Choose one below"
  );
}

function updateIntraconnectRouters() {
  const chipletName = document.getElementById("intraconnect-chiplet-select").value;
  const leftRouterSelect = document.getElementById("intraconnect-left-router-select");
  const rightRouterSelect = document.getElementById("intraconnect-right-router-select");
  const values = routersForChiplet(chipletName);
  const leftValue = values.includes(leftRouterSelect.value) ? leftRouterSelect.value : "";
  populateSelect(leftRouterSelect, values, leftValue, "Choose one below");
  populateSelect(
    rightRouterSelect,
    values.filter((routerId) => routerId !== leftRouterSelect.value),
    values.filter((routerId) => routerId !== leftRouterSelect.value).includes(rightRouterSelect.value)
      ? rightRouterSelect.value
      : "",
    "Choose one below"
  );
}

function syncPreviewFormWithAddonForm() {
  document.getElementById("addon-topology-select").value =
    document.getElementById("preview-addon-topology").value;
  document.getElementById("addon-nodes-input").value =
    document.getElementById("preview-addon-nodes").value;
  document.getElementById("addon-length-input").value =
    document.getElementById("preview-addon-length").value;
  document.getElementById("addon-width-input").value =
    document.getElementById("preview-addon-width").value;
  document.getElementById("addon-latency-input").value =
    document.querySelector('#preview-addon-form [name="latency"]').value;
  document.getElementById("addon-bandwidth-input").value =
    document.querySelector('#preview-addon-form [name="bandwidth"]').value;
  updateAddonStructureSummary();
}

function updateAddonStepUI() {
  const previewPanel = document.getElementById("addon-preview-panel");
  const previewStack = document.getElementById("preview-stack");
  const chooser = document.getElementById("addon-chiplet-chooser");
  const active = document.getElementById("addon-active-chiplet");
  const previewForm = document.getElementById("preview-addon-form");
  const addonForm = document.getElementById("addon-form");
  const previewSelect = document.getElementById("chiplet-preview-select");
  const hasChiplet = !!selectedAddonChiplet;
  const hasStructure = topologyHasValidDimensions(
    document.getElementById("addon-topology-select").value,
    {
      nodes: document.getElementById("addon-nodes-input").value,
      length: document.getElementById("addon-length-input").value,
      width: document.getElementById("addon-width-input").value,
    }
  );

  chooser.classList.toggle("hidden-block", hasChiplet);
  active.classList.toggle("hidden-block", !hasChiplet);
  previewForm.classList.toggle("hidden-block", !hasChiplet);
  addonForm.classList.toggle("hidden-block", !hasChiplet);
  previewPanel.classList.toggle("hidden-block", !(hasChiplet && hasStructure));
  previewStack.classList.toggle("addon-active", hasChiplet && hasStructure);
  previewSelect.disabled = hasChiplet;
  if (!(hasChiplet && hasStructure)) {
    previewPanel.classList.add("hidden-block");
  }
  document.getElementById("addon-current-chiplet-label").textContent = hasChiplet
    ? `Current network: ${selectedAddonChiplet}`
    : "Current network:";
  updateAddonStructureSummary();
}

function updateAddonStructureSummary() {
  const summary = document.getElementById("addon-structure-summary");
  const text = document.getElementById("addon-structure-summary-text");
  const topology = document.getElementById("addon-topology-select").value;
  const nodes = document.getElementById("addon-nodes-input").value;
  const length = document.getElementById("addon-length-input").value;
  const width = document.getElementById("addon-width-input").value;
  const latency = document.getElementById("addon-latency-input").value;
  const bandwidth = document.getElementById("addon-bandwidth-input").value;

  if (!topologyHasValidDimensions(topology, { nodes, length, width })) {
    summary.classList.add("hidden-block");
    text.textContent = "Nothing to choose yet.";
    return;
  }

  summary.classList.remove("hidden-block");
  text.textContent =
    `${topology} with ${topologyDimensionSummary(topology, { nodes, length, width })}` +
    `${latency ? `, latency ${latency}` : ""}` +
    `${bandwidth ? `, bandwidth ${bandwidth}` : ""}.`;
}

function renderAddonPairs() {
  const mount = document.getElementById("addon-pairs");
  const hidden = document.getElementById("addon-connections");
  mount.innerHTML = "";
  addonPairs.forEach((pair, index) => {
    const row = document.createElement("div");
    row.className = "pair-item";
    const text = document.createElement("span");
    text.textContent = `${pair.existing} -> ${pair.newRouter}`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      addonPairs.splice(index, 1);
      renderAddonPairs();
    });
    row.appendChild(text);
    row.appendChild(remove);
    mount.appendChild(row);
  });
  hidden.value = addonPairs.map((pair) => `${pair.existing} ${pair.newRouter}`).join("\n");
}

function updateStackNetworkSelect() {
  const select = document.getElementById("stack-network-select");
  if (!select) {
    return;
  }
  const chiplets = currentChipletNames();
  const stacks = (currentState.project && currentState.project.stacks) || {};
  const alreadyStacked = new Set();
  Object.entries(stacks).forEach(([stackName, networks]) => {
    if (stackName !== selectedStackName) {
      (networks || []).forEach((networkName) => alreadyStacked.add(networkName));
    }
  });
  const values = chiplets.filter(
    (chipletName) =>
      !stackDraftNetworks.includes(chipletName) && !alreadyStacked.has(chipletName)
  );
  populateSelect(
    select,
    values,
    values.includes(select.value) ? select.value : "",
    "Choose one below"
  );
}

function updateStackSelect() {
  const select = document.getElementById("stack-select");
  if (!select) {
    return;
  }
  const stacks = currentState.project ? (currentState.project.stacks || {}) : {};
  const names = Object.keys(stacks);
  select.innerHTML = "";
  const createOption = document.createElement("option");
  createOption.value = "";
  createOption.textContent = "Create new stack";
  createOption.selected = selectedStackName === "";
  select.appendChild(createOption);
  names.forEach((stackName) => {
    const option = document.createElement("option");
    option.value = stackName;
    option.textContent = stackName;
    option.selected = stackName === selectedStackName;
    select.appendChild(option);
  });
  if (selectedStackName && !names.includes(selectedStackName)) {
    selectedStackName = "";
    stackDraftNetworks = [];
    select.value = "";
  }
}

function loadStackDraft(stackName) {
  const stacks = currentState.project ? (currentState.project.stacks || {}) : {};
  selectedStackName = stackName || "";
  stackDraftNetworks = selectedStackName ? [...(stacks[selectedStackName] || [])] : [];
  const form = document.getElementById("stack-form");
  if (form) {
    form.querySelector('[name="stack_name"]').value = selectedStackName;
  }
  renderStackDraft();
  updateStackSelect();
  updateStackNetworkSelect();
}

function moveStackDraftLayer(fromIndex, toIndex) {
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= stackDraftNetworks.length ||
    toIndex >= stackDraftNetworks.length
  ) {
    return;
  }
  const [item] = stackDraftNetworks.splice(fromIndex, 1);
  stackDraftNetworks.splice(toIndex, 0, item);
  renderStackDraft();
  updateStackNetworkSelect();
}

function renderStackDraft() {
  const mount = document.getElementById("stack-draft-list");
  if (!mount) {
    return;
  }
  mount.innerHTML = "";
  if (!stackDraftNetworks.length) {
    mount.textContent = "Nothing to choose yet.";
    return;
  }
  stackDraftNetworks.forEach((networkName, index) => {
    const row = document.createElement("div");
    row.className = "pair-item draggable-stack-item";
    row.draggable = true;
    row.dataset.index = String(index);
    row.addEventListener("dragstart", (event) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", String(index));
      row.classList.add("dragging");
    });
    row.addEventListener("dragend", () => {
      row.classList.remove("dragging");
    });
    row.addEventListener("dragover", (event) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      row.classList.add("drag-over");
    });
    row.addEventListener("dragleave", () => {
      row.classList.remove("drag-over");
    });
    row.addEventListener("drop", (event) => {
      event.preventDefault();
      row.classList.remove("drag-over");
      const fromIndex = parseInt(event.dataTransfer.getData("text/plain"), 10);
      moveStackDraftLayer(fromIndex, index);
    });
    const text = document.createElement("span");
    const tag = index === 0
      ? "bottom"
      : (index === stackDraftNetworks.length - 1 ? "top" : `level ${index}`);
    text.textContent = `:: ${index}. ${networkName} (${tag})`;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      stackDraftNetworks.splice(index, 1);
      renderStackDraft();
      updateStackNetworkSelect();
    });
    row.appendChild(text);
    row.appendChild(remove);
    mount.appendChild(row);
  });
}

function renderStackList(project) {
  const mount = document.getElementById("stack-list");
  if (!mount) {
    return;
  }
  mount.innerHTML = "";
  const stacks = project ? (project.stacks || {}) : {};
  const entries = Object.entries(stacks);
  if (!entries.length) {
    mount.textContent = "No stacks yet.";
    return;
  }
  entries.forEach(([stackName, networks]) => {
    const row = document.createElement("div");
    row.className = "pair-item";
    const text = document.createElement("span");
    text.textContent = `${stackName}: ${(networks || []).join(" -> ")} (bottom to top)`;
    const edit = document.createElement("button");
    edit.type = "button";
    edit.textContent = "Edit";
    edit.addEventListener("click", () => {
      loadStackDraft(stackName);
      openSection("stack-section");
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Clear";
    remove.addEventListener("click", async () => {
      try {
        const data = await api("/api/stacks/clear", {
          method: "POST",
          body: JSON.stringify({ stack_name: stackName }),
        });
        activeMainPreview = "combined";
        lastGem5Preview = null;
        if (selectedStackName === stackName) {
          selectedStackName = "";
          stackDraftNetworks = [];
        }
        message(`Cleared stack '${stackName}'.`);
        renderState(data);
      } catch (error) {
        message(error.message);
      }
    });
    row.appendChild(text);
    row.appendChild(edit);
    row.appendChild(remove);
    mount.appendChild(row);
  });
}

function renderSavedProjects(savedProjects, activeProjectName) {
  const mount = document.getElementById("saved-projects");
  mount.innerHTML = "";
  if (!savedProjects.length) {
    mount.textContent = "No saved projects yet.";
    return;
  }
  savedProjects.forEach((name) => {
    const item = document.createElement("div");
    item.className = "saved-item";
    const head = document.createElement("div");
    head.className = "saved-item-head";
    const label = document.createElement("span");
    label.className = "saved-item-name";
    label.textContent = name === activeProjectName ? `${name} (active)` : name;
    label.title = label.textContent;
    const actions = document.createElement("div");
    actions.className = "saved-item-actions";

    const load = document.createElement("button");
    load.type = "button";
    load.textContent = "Load";
    load.addEventListener("click", async () => {
      try {
        const data = await api("/api/project/load", {
          method: "POST",
          body: JSON.stringify({ name }),
        });
        selectedPreviewChiplet = "";
        selectedAddonChiplet = "";
        stackDraftNetworks = [];
        selectedStackName = "";
        lastGem5Preview = null;
        message(`Loaded project '${data.project.name}'.`);
        renderState(data.state);
        document.getElementById("project-section").open = false;
      } catch (error) {
        message(error.message);
      }
    });

    const del = document.createElement("button");
    del.type = "button";
    del.textContent = "Delete";
    del.addEventListener("click", async () => {
      try {
        const data = await api("/api/project/delete", {
          method: "POST",
          body: JSON.stringify({ name }),
        });
        selectedPreviewChiplet = "";
        selectedAddonChiplet = "";
        stackDraftNetworks = [];
        selectedStackName = "";
        lastGem5Preview = null;
        message(`Deleted project '${name}'.`);
        renderState(data);
      } catch (error) {
        message(error.message);
      }
    });
    actions.appendChild(load);
    actions.appendChild(del);
    head.appendChild(label);
    head.appendChild(actions);
    item.appendChild(head);
    mount.appendChild(item);
  });
}

function renderMainPreview(project) {
  const title = document.getElementById("preview-title");
  const subtitle = document.getElementById("preview-subtitle");
  if (activeMainPreview === "gem5") {
    title.textContent = "gem5-Mapped Structure";
    subtitle.textContent = "Flat structure after mapping into the gem5-facing network model.";
  } else if (activeMainPreview === "stack") {
    title.textContent = "Stack View";
    subtitle.textContent = "Only whole networks, stack frames, and inter-network links.";
  } else {
    title.textContent = "Combined Preview";
    subtitle.textContent = "All networks plus inter-network links.";
  }
  refreshRenderedPreviews();
  syncPreviewTabs();
}

function renderState(state) {
  currentState = state;
  const project = state.project;
  renderSavedProjects(state.saved_projects || [], project ? project.name : null);

  const summary = document.getElementById("project-summary");
  const warningsBox = document.getElementById("warnings");
  const chipletGraphs = document.getElementById("chiplet-graphs");

  if (!project) {
    selectedLinkId = "";
    summary.textContent = "No project loaded.";
    warningsBox.innerHTML = "";
    chipletGraphs.innerHTML = "";
    document.getElementById("system-graph").innerHTML = "";
    document.getElementById("addon-template-graph").innerHTML = "";
    document.getElementById("chiplet-preview-select").disabled = false;
    document.getElementById("preview-stack").classList.remove("addon-active");
    renderStackList(null);
    updateChipletBoundControls();
    syncTestingSection(null, state.trace_patch || null);
    document.getElementById("testing-run-summary").textContent = "No testing run yet.";
    syncSelectedLinkUI();
    return;
  }

  if (selectedPreviewChiplet && !project.chiplets[selectedPreviewChiplet]) {
    selectedPreviewChiplet = "";
  }
  if (selectedLinkId && !findLinkById(selectedLinkId)) {
    selectedLinkId = "";
  }

  summary.textContent =
    `Project: ${project.name}\nBackend: ${project.backend}\nIntegration: ${project.integration_mode || "ruby"}\nRouting: ${project.routing_algorithm}` +
    `${project.backend === "garnet" ? `\nVCs/VNet: ${project.vcs_per_vnet}\nNI Flit Size: ${project.ni_flit_size}` : ""}` +
    `${project.testing ? `\nTesting:\n${testingSummaryText(project.testing)}` : ""}` +
    `${project.imported_chiplet_spec ? `\nChiplet Spec: active (${Object.keys(project.imported_chiplet_spec.chiplets || {}).join(", ") || "none"})` : "\nChiplet Spec: none"}` +
    `\nFolder: ${state.project_dir}\n` +
    `Networks: ${Object.keys(project.chiplets).join(", ") || "(none)"}`;

  warningsBox.innerHTML = "";
  Object.entries(state.warnings).forEach(([chipletName, warnings]) => {
    warnings.forEach((item) => {
      const div = document.createElement("div");
      div.className = "warning-item";
      div.textContent = `${chipletName}: ${item}`;
      warningsBox.appendChild(div);
    });
  });
  if (state.disconnected_chiplets.length) {
      const div = document.createElement("div");
      div.className = "warning-item";
      div.textContent = `Disconnected networks: ${state.disconnected_chiplets.join(", ")}`;
      warningsBox.appendChild(div);
  }
  if (!warningsBox.innerHTML) {
    warningsBox.textContent = "No active warnings.";
  }

  chipletGraphs.innerHTML = "";
  updateChipletBoundControls();
  renderStackList(project);
  syncTestingSection(project, state.trace_patch || null);
  syncSelectedLinkUI();

  if (selectedPreviewChiplet && project.chiplets[selectedPreviewChiplet]) {
    const selectedNetwork = project.chiplets[selectedPreviewChiplet];
    const card = document.createElement("div");
    card.className = "chiplet-card";
    const title = document.createElement("h3");
    title.className = "graph-title";
    title.textContent = `${selectedPreviewChiplet} (${selectedNetwork.role || "chiplet"}, ${selectedNetwork.topology_name})`;
    const graph = document.createElement("div");
    graph.className = "graph-box small-graph";
    card.appendChild(title);
    card.appendChild(graph);
    chipletGraphs.appendChild(card);
  }
  renderMainPreview(project);
}

async function refreshRenderedPreviews() {
  const requestId = ++lastPreviewRequest;
  const chipletMount = document.querySelector("#chiplet-graphs .graph-box");
  const systemMount = document.getElementById("system-graph");
  const addonMount = document.getElementById("addon-template-graph");

  try {
    if (chipletMount && selectedPreviewChiplet) {
      if (requestId !== lastPreviewRequest) return;
      renderChipletSvg(currentState.project.chiplets[selectedPreviewChiplet], chipletMount);
    }

    if (activeMainPreview === "stack") {
      renderStackViewSvg(currentState.project, systemMount);
      syncPreviewTabs();
    } else if (activeMainPreview === "gem5" && lastGem5Preview) {
      const flatData = await api("/api/flat-svg");
      if (requestId !== lastPreviewRequest) return;
      setGraphSvg(systemMount, flatData.svg);
      syncPreviewTabs();
    } else {
      if (requestId !== lastPreviewRequest) return;
      renderSystemSvg(currentState.project, systemMount);
      syncPreviewTabs();
    }

    const topology = document.getElementById("addon-topology-select").value;
    const nodes = document.getElementById("addon-nodes-input").value;
    const length = document.getElementById("addon-length-input").value;
    const width = document.getElementById("addon-width-input").value;
    const latency = document.getElementById("addon-latency-input").value;
    const bandwidth = document.getElementById("addon-bandwidth-input").value;
    if (topologyHasValidDimensions(topology, { nodes, length, width })) {
      const params = new URLSearchParams(
        topologyPreviewParams(topology, { nodes, length, width })
      );
      if (latency) params.set("latency", latency);
      if (bandwidth) params.set("bandwidth", bandwidth);
      const templateData = await api(`/api/template-svg?${params.toString()}`);
      if (requestId !== lastPreviewRequest) return;
      setGraphSvg(addonMount, templateData.svg);
    } else {
      setGraphSvg(addonMount, "", "Nothing to preview yet.");
    }
  } catch (error) {
    if (requestId === lastPreviewRequest) {
      message(error.message);
    }
  }
}

async function refreshState() {
  const state = await api("/api/state");
  renderState(state);
  return state;
}

function registerLinkEditor() {
  document.getElementById("link-editor-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      if (!selectedLinkId) {
        throw new Error("Select a link first.");
      }
      const payload = compactPayload(formJson(event.target));
      const data = await api("/api/links/update", {
        method: "POST",
        body: JSON.stringify({
          link_id: selectedLinkId,
          ...payload,
        }),
      });
      message("Link updated.");
      renderState(data.state);
    } catch (error) {
      message(error.message);
    }
  });

  document.getElementById("link-editor-clear-button").addEventListener("click", () => {
    clearSelectedLink();
  });
}

function registerTestingForm() {
  const form = document.getElementById("testing-form");
  form.elements.mode.addEventListener("change", () => {
    syncTestingModeUI();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const payload = compactPayload(formJson(event.target));
      const data = await api("/api/project/testing", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      message("Testing config saved.");
      renderState(data.state);
    } catch (error) {
      message(error.message);
    }
  });

  document.getElementById("testing-run-button").addEventListener("click", async () => {
    try {
      message("Running testing config...");
      const payload = compactPayload(formJson(form));
      const data = await api("/api/project/testing/run", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      document.getElementById("testing-run-summary").textContent =
        `Last Run:\n${data.run.run_dir}\nRaw Trace: ${data.run.raw_trace_path}\nVisual Trace: ${data.run.visual_trace_path}`;
      message(data.message);
      renderState(data.state);
    } catch (error) {
      message(error.message);
    }
  });
}

function registerProjectForm() {
  const form = document.getElementById("project-form");
  const importForm = document.getElementById("import-chiplet-spec-form");
  const backendSelect = form.querySelector('[name="backend"]');
  backendSelect.addEventListener("change", updateProjectBackendFields);
  updateProjectBackendFields();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const data = await api("/api/project", {
        method: "POST",
        body: JSON.stringify(compactPayload(formJson(event.target))),
      });
      selectedPreviewChiplet = "";
      selectedAddonChiplet = "";
      stackDraftNetworks = [];
      selectedStackName = "";
      lastGem5Preview = null;
      message(`Project '${data.project.name}' created.`);
      await refreshState();
      document.getElementById("project-section").open = false;
      openSection("create-chiplet-section");
      event.target.reset();
      updateProjectBackendFields();
    } catch (error) {
      message(error.message);
    }
  });

  importForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const payload = compactPayload(formJson(event.target));
      if (!payload.path) {
        throw new Error("Provide a chiplet spec path.");
      }
      const data = await api("/api/project/import-chiplet-spec", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      message(
        `Imported chiplet spec with ${Object.keys(data.spec.chiplets || {}).length} network restriction(s).`
      );
      renderState(data.state);
      event.target.reset();
      document.getElementById("project-section").open = false;
    } catch (error) {
      message(error.message);
    }
  });
}

function registerChipletForm() {
  document.getElementById("chiplet-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const data = await api("/api/chiplets/create", {
        method: "POST",
        body: JSON.stringify(compactPayload(formJson(event.target))),
      });
      selectedPreviewChiplet = data.chiplet.name;
      selectedAddonChiplet = "";
      activeMainPreview = "combined";
      lastGem5Preview = null;
      message(`Created ${data.chiplet.role || "chiplet"} network '${data.chiplet.name}'.`);
        renderState(data.state);
        openSection("attach-section");
        event.target.reset();
        updateTopologyDimensionFields(document.getElementById("chiplet-form"));
      } catch (error) {
        message(error.message);
      }
    });
  document.querySelector('#chiplet-form [name="topology"]').addEventListener("change", () => {
    updateTopologyDimensionFields(document.getElementById("chiplet-form"));
  });

  document.getElementById("delete-chiplet-button").addEventListener("click", async () => {
    try {
      const chipletName = document.getElementById("delete-chiplet-select").value;
      if (!chipletName) {
        throw new Error("Choose one below.");
      }
      const data = await api("/api/chiplets/delete", {
        method: "POST",
        body: JSON.stringify({ chiplet_name: chipletName }),
      });
      if (selectedPreviewChiplet === chipletName) {
        selectedPreviewChiplet = "";
      }
      if (selectedAddonChiplet === chipletName) {
        selectedAddonChiplet = "";
      }
      activeMainPreview = "combined";
      lastGem5Preview = null;
      message(`Deleted network '${chipletName}' and its interconnects.`);
      renderState(data);
    } catch (error) {
      message(error.message);
    }
  });
}

function registerAttachForm() {
  const chipletSelect = document.getElementById("attach-chiplet-select");
  chipletSelect.addEventListener("change", () => {
    selectedPreviewChiplet = chipletSelect.value;
    updateAttachRouterPicker();
    renderState(currentState);
  });

  document.getElementById("attach-add-all-button").addEventListener("click", () => {
    selectAllAttachRouters();
  });

  document.getElementById("attach-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const payload = endpointPayloadFromRole(event.target);
      if (!payload.chiplet_name) {
        throw new Error("Choose one below.");
      }
      if (!payload.routers.length) {
        throw new Error("Choose at least one router.");
      }
      const data = await api("/api/chiplets/attach", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      selectedPreviewChiplet = payload.chiplet_name;
      activeMainPreview = "combined";
      lastGem5Preview = null;
      message("Endpoint attached.");
      renderState(data);
      clearAttachDraft();
    } catch (error) {
      message(error.message);
    }
  });

  document.getElementById("reset-endpoints-button").addEventListener("click", async () => {
    try {
      const chipletName = document.getElementById("reset-endpoints-chiplet-select").value;
      if (!chipletName) {
        throw new Error("Choose one below.");
      }
      const data = await api("/api/chiplets/reset-endpoints", {
        method: "POST",
        body: JSON.stringify({ chiplet_name: chipletName }),
      });
      selectedPreviewChiplet = chipletName;
      activeMainPreview = "combined";
      lastGem5Preview = null;
      message(`Endpoints reset for network '${chipletName}'.`);
      renderState(data);
      clearAttachDraft();
    } catch (error) {
      message(error.message);
    }
  });
}

function registerAddonControls() {
  document.getElementById("preview-addon-chiplet").addEventListener("change", (event) => {
    if (!selectedAddonChiplet) {
      selectedPreviewChiplet = event.target.value;
      renderState(currentState);
    }
  });

  document.getElementById("select-addon-chiplet-button").addEventListener("click", () => {
    const chiplet = document.getElementById("preview-addon-chiplet").value;
    if (!chiplet) {
      message("Choose one below.");
      return;
    }
    setAddonChiplet(chiplet);
    syncPreviewFormWithAddonForm();
  });

  document.getElementById("change-addon-chiplet-button").addEventListener("click", () => {
    clearAddonDraft(true);
    renderState(currentState);
  });
  document.getElementById("preview-addon-topology").addEventListener("change", () => {
    updateTopologyDimensionFields(document.getElementById("preview-addon-form"));
    syncPreviewFormWithAddonForm();
    updateAddonNewRouters();
  });
  document.getElementById("preview-addon-nodes").addEventListener("input", () => {
    syncPreviewFormWithAddonForm();
    updateAddonNewRouters();
  });
  document.getElementById("preview-addon-length").addEventListener("input", () => {
    syncPreviewFormWithAddonForm();
    updateAddonNewRouters();
  });
  document.getElementById("preview-addon-width").addEventListener("input", () => {
    syncPreviewFormWithAddonForm();
    updateAddonNewRouters();
  });
  document
    .querySelector('#preview-addon-form [name="latency"]')
    .addEventListener("input", syncPreviewFormWithAddonForm);
  document
    .querySelector('#preview-addon-form [name="bandwidth"]')
    .addEventListener("input", syncPreviewFormWithAddonForm);
  document.getElementById("addon-add-pair").addEventListener("click", () => {
    const existing = document.getElementById("addon-existing-router").value;
    const newRouter = document.getElementById("addon-new-router").value;
    if (!existing || !newRouter) {
      message("Choose one below for both router selectors.");
      return;
    }
    addonPairs.push({ existing, newRouter });
    renderAddonPairs();
  });

  document.getElementById("preview-addon-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const payload = compactPayload(formJson(event.target));
      const validDims = topologyHasValidDimensions(payload.topology, {
        nodes: payload.nodes,
        length: payload.length,
        width: payload.width,
      });
      if (!selectedAddonChiplet || !payload.topology || !validDims) {
        throw new Error("Choose one below and fill the new structure details.");
      }
      const params = new URLSearchParams({ ...payload, chiplet: selectedAddonChiplet });
      const data = await api(`/api/extension-preview?${params.toString()}`);
      selectedPreviewChiplet = selectedAddonChiplet;
      message("Add-on preview updated.");
      renderState(currentState);
      openSection("addon-section");
    } catch (error) {
      message(error.message);
    }
  });

  document.getElementById("addon-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      renderAddonPairs();
      const payload = compactPayload(formJson(event.target));
      const validDims = topologyHasValidDimensions(payload.topology, {
        nodes: payload.nodes,
        length: payload.length,
        width: payload.width,
      });
      if (!payload.chiplet_name || !payload.topology || !validDims) {
        throw new Error("Choose one below and fill the new structure details.");
      }
      if (!payload.connections) {
        throw new Error("Add at least one bridge pair.");
      }
      const data = await api("/api/chiplets/add-structure", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      selectedPreviewChiplet = payload.chiplet_name;
      activeMainPreview = "combined";
      lastGem5Preview = null;
      message(`Structure merged. New router mapping: ${JSON.stringify(data.mapping)}`);
      clearAddonDraft(true);
      renderState(data.state);
      openSection("attach-section");
    } catch (error) {
      message(error.message);
    }
  });
}

function registerIntraconnectForm() {
  document.getElementById("intraconnect-chiplet-select").addEventListener("change", () => {
    selectedPreviewChiplet = document.getElementById("intraconnect-chiplet-select").value;
    updateIntraconnectRouters();
    renderState(currentState);
  });
  document.getElementById("intraconnect-left-router-select").addEventListener("change", updateIntraconnectRouters);
  document.getElementById("intraconnect-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const payload = compactPayload(formJson(event.target));
      if (!payload.chiplet_name || !payload.left_router || !payload.right_router) {
        throw new Error("Choose one below for the network and both routers.");
      }
      const data = await api("/api/intraconnect", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      selectedPreviewChiplet = payload.chiplet_name;
      activeMainPreview = "combined";
      lastGem5Preview = null;
      message("Intra-network link added. Endpoints on that network were cleared.");
      renderState(data);
      clearIntraconnectDraft();
      openSection("attach-section");
    } catch (error) {
      message(error.message);
    }
  });
}

function registerInterconnectForm() {
  document.getElementById("left-chiplet-select").addEventListener("change", () => {
    selectedPreviewChiplet = document.getElementById("left-chiplet-select").value;
    updateInterconnectRouters();
    renderState(currentState);
  });
  document.getElementById("right-chiplet-select").addEventListener("change", updateInterconnectRouters);
  document.getElementById("interconnect-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const payload = compactPayload(formJson(event.target));
      if (!payload.left_chiplet || !payload.left_router || !payload.right_chiplet || !payload.right_router) {
        throw new Error("Choose one below for both networks and routers.");
      }
      if (payload.left_chiplet === payload.right_chiplet) {
        throw new Error("Choose two different networks.");
      }
      const data = await api("/api/interconnect", {
        method: "POST",
        body: JSON.stringify(payload),
      });
      activeMainPreview = "combined";
      lastGem5Preview = null;
      message("Inter-network link added.");
      renderState(data);
      clearInterconnectDraft();
    } catch (error) {
      message(error.message);
    }
  });
}

function registerStackControls() {
  document.getElementById("stack-select").addEventListener("change", (event) => {
    loadStackDraft(event.target.value);
  });

  document.getElementById("stack-add-network-button").addEventListener("click", () => {
    const select = document.getElementById("stack-network-select");
    const networkName = select.value;
    if (!networkName) {
      message("Choose one below.");
      return;
    }
    stackDraftNetworks.push(networkName);
    selectedPreviewChiplet = networkName;
    renderStackDraft();
    updateStackNetworkSelect();
    renderState(currentState);
  });

  document.getElementById("stack-clear-draft-button").addEventListener("click", () => {
    clearStackDraft();
  });

  document.getElementById("stack-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const payload = compactPayload(formJson(event.target));
      if (!payload.stack_name) {
        throw new Error("Provide a stack name.");
      }
      if (!stackDraftNetworks.length) {
        throw new Error("Add at least one network layer.");
      }
      const data = await api("/api/stacks/create", {
        method: "POST",
        body: JSON.stringify({
          stack_name: payload.stack_name,
          replace_stack_name: selectedStackName,
          networks: stackDraftNetworks,
        }),
      });
      activeMainPreview = "combined";
      lastGem5Preview = null;
      selectedStackName = payload.stack_name;
      message(`Saved stack '${payload.stack_name}' from bottom to top.`);
      renderState(data);
    } catch (error) {
      message(error.message);
    }
  });
}

function registerValidateAndExport() {
  document.getElementById("validate-button").addEventListener("click", async () => {
    try {
      message("Running gem5 validation...");
      const data = await api("/api/validate", { method: "POST", body: "{}" });
      lastGem5Preview = data.gem5_preview || null;
      activeMainPreview = "gem5";
      document.getElementById("gem5-preview-tab").disabled = !lastGem5Preview;
      message(data.message);
      renderState(data.state);
    } catch (error) {
      message(error.message);
    }
  });

  document.getElementById("export-button").addEventListener("click", async () => {
    try {
      const data = await api("/api/export", { method: "POST", body: "{}" });
      message(
        `Saved project to:\n${data.project_dir}\nJSON: ${data.project_json}\nPython: ${data.generated_python}`
      );
      await refreshState();
    } catch (error) {
      message(error.message);
    }
  });

  document.getElementById("combined-preview-tab").addEventListener("click", () => {
    activeMainPreview = "combined";
    renderMainPreview(currentState.project);
  });
  document.getElementById("gem5-preview-tab").addEventListener("click", () => {
    if (lastGem5Preview) {
      activeMainPreview = "gem5";
      renderMainPreview(currentState.project);
    }
  });
  document.getElementById("stack-preview-tab").addEventListener("click", () => {
    activeMainPreview = "stack";
    renderMainPreview(currentState.project);
  });
}

function registerQuickActions() {
  document.querySelectorAll("[data-open]").forEach((button) => {
    button.addEventListener("click", () => openSection(button.dataset.open));
  });
}

function registerPreviewControls() {
  document.getElementById("chiplet-preview-select").addEventListener("change", (event) => {
    if (!selectedAddonChiplet) {
      setPreviewChiplet(event.target.value);
    }
  });
}

function registerSectionResetHandlers() {
  document.getElementById("create-chiplet-section").addEventListener("toggle", (event) => {
    if (!event.target.open) {
      document.getElementById("chiplet-form").reset();
    }
  });

  document.getElementById("attach-section").addEventListener("toggle", (event) => {
    if (!event.target.open) {
      clearAttachDraft();
    }
  });

  document.getElementById("addon-section").addEventListener("toggle", (event) => {
    if (!event.target.open) {
      clearAddonDraft(true);
      renderState(currentState);
    }
  });

  document.getElementById("intraconnect-section").addEventListener("toggle", (event) => {
    if (!event.target.open) {
      clearIntraconnectDraft();
    }
  });

  document.getElementById("interconnect-section").addEventListener("toggle", (event) => {
    if (!event.target.open) {
      clearInterconnectDraft();
    }
  });

  document.getElementById("stack-section").addEventListener("toggle", (event) => {
    if (!event.target.open) {
      clearStackDraft();
    }
  });
}

window.addEventListener("DOMContentLoaded", async () => {
  registerProjectForm();
  registerChipletForm();
  registerAttachForm();
  registerAddonControls();
  registerIntraconnectForm();
  registerInterconnectForm();
  registerStackControls();
  registerTestingForm();
  registerLinkEditor();
  registerValidateAndExport();
  registerQuickActions();
  registerPreviewControls();
  registerSectionResetHandlers();
  renderAddonPairs();
  updateTopologyDimensionFields(document.getElementById("chiplet-form"));
  updateTopologyDimensionFields(document.getElementById("preview-addon-form"));
  await refreshState();
});
