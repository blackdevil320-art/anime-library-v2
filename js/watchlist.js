import { initShell } from "./shell.js";
import {
  clearShelf,
  getShelf,
  getShelfItems,
  SHELF_STATUSES,
  removeFromShelf,
  updateShelfItem,
} from "./shelf.js";
import {
  esc,
  formatMeta,
  qs,
  scoreOf,
  shelfStatusLabel,
  toast,
  wireImageFallbacks,
} from "./ui.js";

initShell();

const els = {
  stats: qs("#shelf-stats"),
  tabs: qs("#shelf-tabs"),
  sort: qs("#shelf-sort"),
  list: qs("#shelf-list"),
  empty: qs("#shelf-empty"),
  clear: qs("#clear-shelf"),
};

const TABS = [{ value: "all", label: "All" }, ...SHELF_STATUSES];

const state = {
  tab: "all",
  sort: "recent",
};

const TRASH_ICON = `
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">
    <path d="M4 7h16M9 7V5h6v2M6.5 7l.8 12.2a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/>
    <path d="M10 11v5M14 11v5"/>
  </svg>
`;

function statsHTML(items) {
  const count = (status) => items.filter((item) => item.status === status).length;
  const watched = items.reduce((sum, item) => sum + (item.progress || 0), 0);
  return [
    { value: count("watching"), label: "Watching" },
    { value: count("planned"), label: "Planned" },
    { value: count("completed"), label: "Completed" },
    { value: watched, label: "Episodes watched" },
  ]
    .map(
      (stat) => `
      <div class="stat-card">
        <strong>${stat.value}</strong>
        <span>${stat.label}</span>
      </div>`
    )
    .join("");
}

function tabsHTML(items) {
  return TABS.map((tab) => {
    const count =
      tab.value === "all" ? items.length : items.filter((item) => item.status === tab.value).length;
    const active = state.tab === tab.value;
    return `
      <button
        class="tab${active ? " is-active" : ""}"
        type="button"
        role="tab"
        aria-selected="${active}"
        data-tab="${tab.value}"
      >${tab.label}<span class="tab__count">${count}</span></button>`;
  }).join("");
}

function sortItems(items) {
  const sorted = [...items];
  switch (state.sort) {
    case "title":
      sorted.sort((a, b) => a.title.localeCompare(b.title));
      break;
    case "score":
      sorted.sort((a, b) => (b.score || 0) - (a.score || 0));
      break;
    case "progress":
      sorted.sort((a, b) => {
        const ratioA = a.episodes ? (a.progress || 0) / a.episodes : 0;
        const ratioB = b.episodes ? (b.progress || 0) / b.episodes : 0;
        return ratioB - ratioA;
      });
      break;
    default:
      sorted.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  }
  return sorted;
}

function itemHTML(item) {
  const total = item.episodes || null;
  const progress = Math.min(item.progress || 0, total || Number.MAX_SAFE_INTEGER);
  const percent = total ? Math.min(100, Math.round((progress / total) * 100)) : progress > 0 ? 8 : 0;
  const statusOptions = SHELF_STATUSES.map(
    (status) =>
      `<option value="${status.value}"${item.status === status.value ? " selected" : ""}>${status.label}</option>`
  ).join("");

  return `
    <article class="shelf-item">
      <a class="shelf-item__poster" href="anime.html?id=${item.id}" aria-label="${esc(item.title)} details">
        ${
          item.cover
            ? `<img src="${esc(item.cover)}" alt="${esc(item.title)} cover" loading="lazy" decoding="async">`
            : ""
        }
      </a>
      <div class="shelf-item__body">
        <div class="shelf-item__top">
          <h2 class="shelf-item__title"><a href="anime.html?id=${item.id}">${esc(item.title)}</a></h2>
          <button class="shelf-item__remove" type="button" data-remove="${item.id}" aria-label="Remove ${esc(item.title)} from My Shelf" title="Remove from shelf">
            ${TRASH_ICON}
          </button>
        </div>
        <p class="shelf-item__meta">
          ${esc(formatMeta(item))}${scoreOf({ averageScore: item.score }) ? ` · ★ ${scoreOf({ averageScore: item.score })}` : ""}
        </p>
        <div class="shelf-item__controls">
          <label class="sr-only" for="status-${item.id}">Status for ${esc(item.title)}</label>
          <select class="select shelf-item__status" id="status-${item.id}" data-status="${item.id}">
            ${statusOptions}
          </select>
          <div class="stepper">
            <button type="button" data-step="-1" data-id="${item.id}" aria-label="Decrease episode progress">−</button>
            <span>${progress} / ${total || "?"} eps</span>
            <button type="button" data-step="1" data-id="${item.id}" aria-label="Increase episode progress">+</button>
          </div>
        </div>
        <div class="shelf-progress" aria-hidden="true"><span style="width:${percent}%"></span></div>
      </div>
    </article>
  `;
}

function emptyHTML(items) {
  const allEmpty = items.length === 0;
  const messages = {
    all: ["Your shelf is empty", "Add titles from Browse or any anime page, and they'll appear here."],
    watching: ["Nothing in Watching", "Mark a title as Watching and track your episode progress here."],
    planned: ["Nothing planned yet", "Add a few titles you want to get to next."],
    completed: ["Nothing completed yet", "Finished a series? Mark it complete to keep the shelf tidy."],
    dropped: ["Nothing dropped", "Shows you set aside will live here."],
  };
  const [title, copy] = messages[state.tab] || messages.all;

  return `
    <div class="empty-state">
      <h2>${allEmpty ? "Your shelf is empty" : title}</h2>
      <p>${allEmpty ? "Add titles from Browse or any anime page, and they'll appear here." : copy}</p>
      <div style="display:flex;gap:.6rem;justify-content:center;flex-wrap:wrap">
        <a class="btn btn--gold" href="browse.html">Browse the shelves</a>
        <button class="btn btn--quiet" type="button" data-random>Surprise me</button>
      </div>
    </div>
  `;
}

function render() {
  const items = getShelfItems();
  els.stats.innerHTML = statsHTML(items);
  els.tabs.innerHTML = tabsHTML(items);
  els.clear.hidden = items.length === 0;

  const filtered = state.tab === "all" ? items : items.filter((item) => item.status === state.tab);
  const sorted = sortItems(filtered);

  if (!sorted.length) {
    els.list.innerHTML = "";
    els.empty.hidden = false;
    els.empty.innerHTML = emptyHTML(items);
    return;
  }

  els.empty.hidden = true;
  els.empty.innerHTML = "";
  els.list.innerHTML = sorted.map(itemHTML).join("");
  wireImageFallbacks(els.list);
}

els.tabs.addEventListener("click", (event) => {
  const button = event.target.closest("[data-tab]");
  if (!button) return;
  state.tab = button.dataset.tab;
  render();
});

els.sort.addEventListener("change", () => {
  state.sort = els.sort.value;
  render();
});

els.list.addEventListener("change", (event) => {
  const select = event.target.closest("[data-status]");
  if (!select) return;
  const item = updateShelfItem(select.dataset.status, { status: select.value });
  if (item) toast(`Moved to ${shelfStatusLabel(select.value)}`);
});

els.list.addEventListener("click", (event) => {
  const stepButton = event.target.closest("[data-step]");
  if (stepButton) {
    const id = stepButton.dataset.id;
    const delta = Number(stepButton.dataset.step);
    const shelf = getShelf();
    const item = shelf[id];
    if (!item) return;

    const total = item.episodes || Number.MAX_SAFE_INTEGER;
    const next = Math.max(0, Math.min(total, (item.progress || 0) + delta));
    if (next === (item.progress || 0)) return;
    const patch = { progress: next };

    if (item.episodes && next >= item.episodes) {
      patch.status = "completed";
      toast(`“${item.title}” marked completed`);
    } else if (item.episodes && delta < 0 && item.status === "completed") {
      patch.status = "watching";
    }

    updateShelfItem(id, patch);
    return;
  }

  const removeButton = event.target.closest("[data-remove]");
  if (removeButton) {
    const shelf = getShelf();
    const item = shelf[removeButton.dataset.remove];
    if (!item) return;
    removeFromShelf(removeButton.dataset.remove);
    toast(`Removed “${item.title}” from My Shelf`);
  }
});

els.clear.addEventListener("click", () => {
  if (!getShelfItems().length) return;
  const confirmed = window.confirm("Remove every title from My Shelf? This can't be undone.");
  if (!confirmed) return;
  clearShelf();
  toast("My Shelf cleared");
});

window.addEventListener("shelf:change", render);

render();
