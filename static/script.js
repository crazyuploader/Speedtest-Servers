const STALE_AFTER_DAYS = 7;

const providerSelect = document.getElementById("provider");
const countrySelect = document.getElementById("countryFilter");
const searchInput = document.getElementById("searchServers");
const exportButton = document.getElementById("exportJsonButton");
const themeToggle = document.getElementById("themeToggle");
const tooltip = document.getElementById("tooltip");
const table = document.getElementById("servers");
const tbody = table.querySelector("tbody");

// ISP folder name -> contents of its servers.json
const cachedData = {};
const state = {
  isp: "",
  country: "",
  query: "",
  sort: { column: null, direction: "asc" },
};

let map = null;
let tileLayer = null;
let clusters = null;
let markersById = new Map();
let linkedElement = null;

/* ── Text helpers ───────────────────────────────── */

const escapeHtml = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );

const formatDateTime = (iso) =>
  new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
    hourCycle: "h23",
  });

const formatName = (str) =>
  str
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

// "quoted" searches match a whole field, others match any part of it
function parseQuery(query) {
  const exact = query.match(/^["“](.+)["”]$/);
  return { term: (exact ? exact[1] : query).toLowerCase(), exact: !!exact };
}

function highlight(value) {
  const text = String(value ?? "");
  const { term, exact } = parseQuery(state.query);
  const start = text.toLowerCase().indexOf(term);
  if (!term || start === -1 || (exact && text.length !== term.length)) {
    return escapeHtml(text);
  }
  const end = start + term.length;
  return `${escapeHtml(text.slice(0, start))}<mark>${escapeHtml(text.slice(start, end))}</mark>${escapeHtml(text.slice(end))}`;
}

// The words that every sponsor name starts with, e.g. "GTPL Broadband"
function getCommonSponsorPrefix(sponsors) {
  const names = sponsors
    .filter((s) => s && s.trim())
    .map((s) => s.trim().split(/\s+/));
  if (names.length === 0) return "";
  const prefix = [];
  for (const [i, word] of names[0].entries()) {
    if (!names.every((name) => name[i] === word)) break;
    prefix.push(word);
  }
  return prefix.join(" ");
}

/* ── Data ───────────────────────────────────────── */

async function loadIsp(dir) {
  if (cachedData[dir]) return;
  try {
    const res = await fetch(`data/${encodeURIComponent(dir)}/servers.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    // Entries from recently_seen carry a last_seen date; live servers do not.
    data.servers = [...(data.servers ?? []), ...(data.recently_seen ?? [])];
    cachedData[dir] = data;
  } catch (err) {
    console.warn(`Failed to load data for ${dir}:`, err);
  }
}

// Servers for the chosen ISP and country, before the search is applied
function getSelectedServers() {
  const servers = cachedData[state.isp]?.servers ?? [];
  return state.country
    ? servers.filter((s) => s.country === state.country)
    : servers;
}

function getVisibleServers() {
  const { term, exact } = parseQuery(state.query);
  const servers = getSelectedServers().filter((server) => {
    if (!term) return true;
    return ["name", "sponsor", "hostname", "host", "id", "country", "cc"].some(
      (key) => {
        const value = String(server[key] ?? "").toLowerCase();
        return exact ? value === term : value.includes(term);
      },
    );
  });
  const { column, direction } = state.sort;
  if (!column) return servers;
  const sign = direction === "asc" ? 1 : -1;
  return servers.sort(
    (a, b) =>
      sign *
      String(a[column] ?? "").localeCompare(
        String(b[column] ?? ""),
        undefined,
        {
          numeric: true,
          sensitivity: "base",
        },
      ),
  );
}

/* ── Filters ────────────────────────────────────── */

function getIspLabel(dir) {
  const servers = cachedData[dir]?.servers ?? [];
  const sponsors = [...new Set(servers.map((s) => s.sponsor))];
  return getCommonSponsorPrefix(sponsors) || formatName(dir);
}

function fillSelect(select, options, value) {
  select.innerHTML = options
    .map(
      (o) =>
        `<option value="${escapeHtml(o.value)}">${escapeHtml(o.label)}</option>`,
    )
    .join("");
  select.value = value;
}

function populateFilters(dirs) {
  const isps = dirs
    .filter(
      (dir) =>
        !state.country ||
        cachedData[dir]?.servers.some((s) => s.country === state.country),
    )
    .map((dir) => ({ value: dir, label: getIspLabel(dir) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  if (isps.length && !isps.some((o) => o.value === state.isp)) {
    state.isp = isps[0].value;
  }
  fillSelect(providerSelect, isps, state.isp);

  const countries = new Set(
    Object.values(cachedData).flatMap((d) => d.servers.map((s) => s.country)),
  );
  fillSelect(
    countrySelect,
    [
      { value: "", label: "All countries" },
      ...[...countries]
        .filter(Boolean)
        .sort()
        .map((c) => ({ value: c, label: c })),
    ],
    state.country,
  );
}

function readUrl() {
  const params = new URLSearchParams(location.search);
  state.isp = params.get("isp") ?? "";
  state.country = params.get("country") ?? "";
  state.query = params.get("q") ?? "";
  searchInput.value = state.query;
}

function writeUrl() {
  const params = new URLSearchParams();
  if (state.isp) params.set("isp", state.isp);
  if (state.country) params.set("country", state.country);
  if (state.query) params.set("q", state.query);
  history.replaceState(null, "", `?${params}`);
}

/* ── Summary sentence ───────────────────────────── */

function describeSupport(live) {
  const count = (test) => live.filter(test).length;
  const total = live.length;
  const features = [
    { name: "HTTPS", n: count((s) => s.https_functional === 1) },
    { name: "IPv6", n: count((s) => s.ipv6_capable === "yes") },
  ];
  if (total === 0) return "";
  if (total === 1) {
    const has = features.filter((f) => f.n).map((f) => f.name);
    if (has.length === 0) return "It supports neither HTTPS nor IPv6.";
    return `It supports ${has.join(" and ")}.`;
  }
  if (features.every((f) => f.n === total)) {
    return "All support HTTPS and IPv6.";
  }
  const amount = (n) => (n === total ? "all" : n === 0 ? "none" : n);
  const text = features
    .map((f) => `${amount(f.n)} support ${f.name}`)
    .join(" and ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function renderSummary() {
  const data = cachedData[state.isp];
  const servers = getSelectedServers();
  const live = servers.filter((s) => !s.last_seen);
  const missing = servers.length - live.length;
  const countries = [...new Set(servers.map((s) => s.country))];

  document.getElementById("providerText").textContent = getIspLabel(state.isp);
  document.getElementById("serverCount").textContent =
    `has ${live.length || "no"}\u00a0${live.length === 1 ? "server" : "servers"} in`;
  document.getElementById("countryText").textContent =
    state.country ||
    (countries.length === 1 ? countries[0] : `${countries.length} countries`);
  document.getElementById("countryPick").hidden = false;

  const missingText = missing
    ? `<p class="missing-note"><span class="missing-mark" aria-hidden="true"></span>${missing} more ${missing === 1 ? "is" : "are"} missing from the latest update.</p>`
    : "";
  const updated = formatDateTime(data.updated_at);
  const stale =
    Date.now() - new Date(data.updated_at) > STALE_AFTER_DAYS * 86400000;
  document.getElementById("details").innerHTML = `
    <p>${describeSupport(live)}</p>
    ${missingText}
    <p class="updated">${stale ? `Not updated since ${updated}` : `Updated ${updated}`}</p>`;
  document.title = `${getIspLabel(state.isp)} – Speedtest Servers`;
}

/* ── Server list ────────────────────────────────── */

function renderRow(server) {
  const yesNo = (yes, name) =>
    yes
      ? '<span class="yes">Yes</span>'
      : `<span class="no">No<span class="feature"> ${name}</span></span>`;
  const lastSeen = server.last_seen && formatDateTime(server.last_seen);
  const missingPill = lastSeen
    ? `<span class="missing-pill" tabindex="0" role="img" aria-label="Missing, last seen ${escapeHtml(lastSeen)}" data-last-seen="${escapeHtml(lastSeen)}"></span>`
    : "";
  return `
    <tr role="row" data-id="${escapeHtml(server.id)}"${lastSeen ? ' class="row-missing"' : ""}>
      <td role="cell" class="c-city">${missingPill}<button type="button" class="city" title="Show on the map">${highlight(server.name)}</button></td>
      <td role="cell" class="c-country">${highlight(server.country)}</td>
      <td role="cell" class="c-sponsor">${highlight(server.sponsor)}</td>
      <td role="cell" class="c-id">${highlight(server.id)}</td>
      <td role="cell" class="c-https">${yesNo(server.https_functional === 1, "HTTPS")}</td>
      <td role="cell" class="c-ipv6">${yesNo(server.ipv6_capable === "yes", "IPv6")}</td>
      <td role="cell" class="c-host" data-ipv4="${escapeHtml(server.ip_address?.A)}" data-ipv6="${escapeHtml(server.ip_address?.AAAA)}"><span translate="no">${highlight(server.hostname).replaceAll(".", ".<wbr>")}</span></td>
    </tr>`;
}

function renderList() {
  const selected = getSelectedServers();
  const visible = getVisibleServers();

  // A column that repeats one value adds nothing the sentence does not say
  const isUniform = (key) => new Set(selected.map((s) => s[key])).size <= 1;
  table.classList.toggle("one-country", isUniform("country"));
  table.classList.toggle("one-sponsor", isUniform("sponsor"));

  table.querySelectorAll("th").forEach((th) => {
    if (th.querySelector("button").dataset.sort === state.sort.column) {
      th.setAttribute("aria-sort", `${state.sort.direction}ending`);
    } else {
      th.removeAttribute("aria-sort");
    }
  });

  tbody.innerHTML = visible.length
    ? visible.map(renderRow).join("")
    : `<tr role="row"><td role="cell" colspan="7" class="empty-state">
        <p>No ${escapeHtml(getIspLabel(state.isp))} servers match “${escapeHtml(state.query)}”.</p>
        <button type="button" class="btn" id="clearSearch">Clear search</button>
      </td></tr>`;
  document.getElementById("matchCount").textContent = state.query
    ? `Showing ${visible.length} of ${selected.length}.${parseQuery(state.query).exact ? "" : " Use “quotes” for an exact match."}`
    : "";
  exportButton.disabled = visible.length === 0;
}

function exportToJson() {
  const blob = new Blob([JSON.stringify(getVisibleServers(), null, 2)], {
    type: "application/json",
  });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `speedtest_servers_${state.isp}_${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/* ── Map ────────────────────────────────────────── */

const isDark = () => document.documentElement.dataset.theme === "dark";
const isSplitLayout = () => matchMedia("(min-width: 1200px)").matches;

function setTiles() {
  if (tileLayer) map.removeLayer(tileLayer);
  tileLayer = L.tileLayer(
    `/tiles/${isDark() ? "dark_all" : "light_all"}/{z}/{x}/{y}{r}.png`,
    {
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OSM</a> &copy; <a href="https://carto.com/">CARTO</a>',
    },
  ).addTo(map);
}

// The ring around the count shows the share of servers that are missing
function createClusterIcon(cluster) {
  const servers = cluster.getAllChildMarkers().map((m) => m.options.server);
  const missing = servers.filter((s) => s.last_seen).length;
  const size = Math.round(30 + Math.min(servers.length, 60) * 0.35);
  return L.divIcon({
    className: "cluster",
    html: `<span style="--missing-share: ${(missing / servers.length) * 100}%">${servers.length}</span>`,
    iconSize: [size, size],
  });
}

function initializeMap() {
  map = L.map("map", {
    zoomControl: false,
    scrollWheelZoom: isSplitLayout(),
  }).setView([20, 0], 2);
  L.control.zoom({ position: "topright" }).addTo(map);
  setTiles();
  clusters = L.markerClusterGroup({
    showCoverageOnHover: false,
    maxClusterRadius: 44,
    iconCreateFunction: createClusterIcon,
  }).addTo(map);
  clusters.on("mouseover", (e) => markRows([e.layer]));
  clusters.on("clustermouseover", (e) =>
    markRows(e.layer.getAllChildMarkers()),
  );
  clusters.on("mouseout clustermouseout", () => markRows([]));
  // Safari can start the map before the page is laid out, and phones rotate
  new ResizeObserver(() => {
    map.invalidateSize({ animate: false });
    fitMarkers();
  }).observe(map.getContainer());
}

function createMarker(server) {
  const marker = L.marker([parseFloat(server.lat), parseFloat(server.lon)], {
    server,
    title: server.name,
    icon: L.divIcon({
      className: "server-marker",
      html: `<span class="server-dot${server.last_seen ? " missing" : ""}"></span>`,
      iconSize: [24, 24],
      popupAnchor: [0, -6],
    }),
  });
  marker.bindPopup(`
    <strong>${escapeHtml(server.name)}, ${escapeHtml(server.country)}</strong>
    <span>${escapeHtml(server.sponsor)}</span>
    <code>${escapeHtml(server.hostname)}</code>
    <span>ID ${escapeHtml(server.id)}</span>
    ${server.last_seen ? `<span>Missing, last seen ${escapeHtml(formatDateTime(server.last_seen))}</span>` : ""}`);
  return marker;
}

function renderMap() {
  clusters.clearLayers();
  const located = getVisibleServers().filter(
    (s) => !isNaN(parseFloat(s.lat)) && !isNaN(parseFloat(s.lon)),
  );
  markersById = new Map(located.map((s) => [String(s.id), createMarker(s)]));
  clusters.addLayers([...markersById.values()]);
  fitMarkers();
}

function fitMarkers() {
  if (!markersById.size) return;
  const points = [...markersById.values()].map((m) => m.getLatLng());
  map.fitBounds(L.latLngBounds(points), {
    padding: [48, 48],
    maxZoom: 7,
    animate: false,
  });
}

/* ── Linking list rows and map dots ─────────────── */

function markRows(markers) {
  const ids = new Set(markers.map((m) => String(m.options.server.id)));
  tbody.querySelectorAll("tr[data-id]").forEach((row) => {
    row.classList.toggle("is-linked", ids.has(row.dataset.id));
  });
}

function linkMarker(id) {
  const marker = markersById.get(id);
  const element = marker && clusters.getVisibleParent(marker)?.getElement();
  if (element === linkedElement) return;
  linkedElement?.classList.remove("is-linked");
  element?.classList.add("is-linked");
  linkedElement = element ?? null;
}

function showOnMap(id) {
  const marker = markersById.get(id);
  if (!marker) return;
  if (!isSplitLayout()) {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    map.getContainer().scrollIntoView({
      block: "center",
      behavior: reduced ? "auto" : "smooth",
    });
  }
  clusters.zoomToShowLayer(marker, () => marker.openPopup());
}

/* ── Tooltip ────────────────────────────────────── */

function showTooltip(target, content) {
  tooltip.innerHTML = content;
  const rect = target.getBoundingClientRect();
  const left = Math.min(
    rect.left,
    document.documentElement.clientWidth - tooltip.offsetWidth - 12,
  );
  tooltip.style.left = `${Math.max(12, left) + window.scrollX}px`;
  tooltip.style.top = `${rect.bottom + window.scrollY + 6}px`;
  tooltip.classList.add("visible");
}

function hideTooltip() {
  tooltip.classList.remove("visible");
}

function handleRowHover(e) {
  const row = e.target.closest("tr[data-id]");
  linkMarker(row?.dataset.id);

  const pill = e.target.closest(".missing-pill");
  const host = e.target.closest(".c-host[data-ipv4]");
  if (pill) {
    showTooltip(
      pill,
      `<p><strong>Missing from the latest update</strong></p><p>Last seen ${escapeHtml(pill.dataset.lastSeen)}</p>`,
    );
  } else if (host) {
    const { ipv4, ipv6 } = host.dataset;
    showTooltip(
      host.firstElementChild,
      `<p>IPv4 <code>${escapeHtml(ipv4 || "not found")}</code></p>
       <p>IPv6 <code>${escapeHtml(ipv6 || "not found")}</code></p>`,
    );
  } else {
    hideTooltip();
  }
}

function endRowHover() {
  linkMarker(undefined);
  hideTooltip();
}

/* ── Start and events ───────────────────────────── */

function render() {
  writeUrl();
  renderSummary();
  renderList();
  renderMap();
}

function setSearch(query) {
  state.query = query.trim();
  writeUrl();
  renderList();
  renderMap();
}

function showLoadError(message) {
  document.getElementById("providerText").textContent = message;
  document.getElementById("details").innerHTML =
    "<p>Check your connection, then reload the page.</p>";
}

async function start() {
  readUrl();
  let dirs;
  try {
    const res = await fetch("data/isps.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    dirs = await res.json();
  } catch (err) {
    console.error("Error loading ISPs:", err);
    showLoadError("The server list didn’t load.");
    return;
  }

  // Show the chosen ISP first, then load the others to fill the filters
  if (!dirs.includes(state.isp)) state.isp = dirs[0];
  await loadIsp(state.isp);
  if (state.country && !getSelectedServers().length) state.country = "";
  if (cachedData[state.isp]) render();
  await Promise.all(dirs.map(loadIsp));

  const available = dirs.filter((dir) => cachedData[dir]);
  if (!available.length) {
    showLoadError("The server list didn’t load.");
    return;
  }
  const shown = state.isp;
  populateFilters(available);
  if (state.isp !== shown) render();

  providerSelect.addEventListener("change", () => {
    state.isp = providerSelect.value;
    state.query = searchInput.value = "";
    render();
  });
  countrySelect.addEventListener("change", () => {
    state.country = countrySelect.value;
    populateFilters(available);
    render();
  });
}

// Browsers can treat a select as keyboard-focused once its list closes, even
// after a click, so only Tab turns the pickers' focus style on
document.addEventListener("keydown", (e) => {
  if (e.key === "Tab") document.body.classList.add("tabbing");
});
document.addEventListener("pointerdown", () =>
  document.body.classList.remove("tabbing"),
);

let searchTimer;
searchInput.addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => setSearch(searchInput.value), 200);
});

exportButton.addEventListener("click", exportToJson);

// Each heading cycles through ascending, descending and the original order
table.querySelector("thead").addEventListener("click", (e) => {
  const column = e.target.closest("button")?.dataset.sort;
  if (!column) return;
  const { sort } = state;
  if (sort.column !== column) state.sort = { column, direction: "asc" };
  else if (sort.direction === "asc") state.sort = { column, direction: "desc" };
  else state.sort = { column: null, direction: "asc" };
  renderList();
});

tbody.addEventListener("click", (e) => {
  if (e.target.closest("#clearSearch")) {
    searchInput.value = "";
    setSearch("");
    searchInput.focus();
  } else if (e.target.closest(".city")) {
    showOnMap(e.target.closest("tr").dataset.id);
  }
});
tbody.addEventListener("mouseover", handleRowHover);
tbody.addEventListener("focusin", handleRowHover);
tbody.addEventListener("mouseleave", endRowHover);
tbody.addEventListener("focusout", endRowHover);

function applyTheme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  themeToggle.setAttribute("aria-pressed", dark);
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(
    document.documentElement,
  )
    .getPropertyValue("--land")
    .trim();
}

themeToggle.addEventListener("click", () => {
  const dark = !isDark();
  applyTheme(dark);
  localStorage.setItem("darkMode", String(dark));
  setTiles();
});

applyTheme(isDark());
initializeMap();
start();
