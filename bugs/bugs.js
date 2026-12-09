(() => {
  "use strict";

  const el = {
    split: document.getElementById("bugs-split"),
    side: document.querySelector(".bugs-side"),
    sheet: document.querySelector(".bugs-sheet"),
    form: document.getElementById("bugs-filters"),
    search: document.getElementById("bugs-q"),
    lang: document.getElementById("bugs-lang"),
    status: document.getElementById("bugs-status"),
    systems: document.getElementById("bugs-systems"),
    detail: document.getElementById("bugs-detail"),
    live: document.getElementById("bugs-live"),
    updated: document.getElementById("bugs-updated"),
  };
  if (!el.split) return;

  const PAGE_SIZE = 30;
  // Every finding is in exactly one state. The first three come from the
  // sheet's Status column; "none" is a new bug without a status yet, and
  // "known" is a known bug, which carries no status at all.
  const STATUSES = ["Fixed", "Confirmed", "Reported"];
  const STATE_LABELS = { none: "No status yet", known: "Known" };
  const number = new Intl.NumberFormat("en-US");
  // Below this width the two panes become two screens: the list, then a system.
  const narrow = window.matchMedia("(max-width: 900px)");

  // ---- helpers ---------------------------------------------------------

  // Everything from the sheet goes through here as text, never as markup.
  const h = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === "class") node.className = value;
      else node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child === null || child === undefined || child === false) continue;
      node.append(child);
    }
    return node;
  };

  const safeUrl = (value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
    } catch (_) {
      return null;
    }
  };

  const externalLink = (href, label) => {
    const url = safeUrl(href);
    return url ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, label) : null;
  };

  // `name` in the sheet's prose is an identifier from the code.
  const prose = (text) =>
    text.split("`").map((part, index, parts) => {
      if (index % 2 && index < parts.length - 1) return h("code", {}, part);
      return index % 2 ? "`" + part : part;
    });

  const titleCase = (value) => (value ? value[0].toUpperCase() + value.slice(1).toLowerCase() : "");
  const plural = (count, word) => `${number.format(count)} ${word}${count === 1 ? "" : "s"}`;
  const stateClass = (state) => (STATUSES.includes(state) ? state.toLowerCase() : state === "known" ? "known" : "none");
  const stateLabel = (state) => STATE_LABELS[state] || state;
  const byName = (a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" });

  const dot = (state) => h("i", { class: `dot dot-${stateClass(state)}` });
  // A new bug without a status shows an empty cell, as in the sheet.
  const stateTag = (state) =>
    state === "none"
      ? h("span", { class: "bugs-state" }, h("span", { class: "visually-hidden" }, STATE_LABELS.none))
      : h("span", { class: "bugs-state" }, dot(state), stateLabel(state));

  const initials = (name) => {
    const words = name.replace(/[^A-Za-z0-9 /-]/g, "").split(/[\s/-]+/).filter(Boolean);
    const letters = words.length > 1 ? words[0][0] + words[1][0] : name.replace(/[^A-Za-z0-9]/g, "").slice(0, 2);
    return letters.toUpperCase();
  };

  // Most avatars sit well on a white tile. One drawn in white on a transparent
  // background would vanish there, so it gets a dark tile instead.
  const needsDarkTile = (image) => {
    try {
      const size = 24;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = size;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0, size, size);
      const { data } = context.getImageData(0, 0, size, size);
      let clear = 0;
      let opaque = 0;
      let light = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] < 128) {
          clear += 1;
          continue;
        }
        opaque += 1;
        if (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2] > 204) light += 1;
      }
      return clear > size * size * 0.15 && opaque > 0 && light / opaque > 0.6;
    } catch (_) {
      return false;
    }
  };

  // The list asks for a logo only when its row is near the screen, until the
  // page has settled; after that the rest are fetched so scrolling never waits.
  let warmed = false;
  const warmLogos = () => {
    warmed = true;
    for (const image of el.systems.querySelectorAll('img[loading="lazy"]')) image.loading = "eager";
  };

  const logo = (system, size, lazy) => {
    if (!system.logo) {
      return h("span", { class: "bugs-logo bugs-logo-initials", style: `--size:${size}px`, "aria-hidden": "true" }, initials(system.name));
    }
    const image = h("img", {
      class: `bugs-logo${system.darkTile ? " bugs-logo-dark" : ""}`,
      style: `--size:${size}px`,
      src: `../${system.logo}`,
      alt: "",
      width: size,
      height: size,
      decoding: "async",
      loading: lazy && !warmed ? "lazy" : null,
    });
    if (system.darkTile === undefined) {
      image.addEventListener(
        "load",
        () => {
          system.darkTile = needsDarkTile(image);
          image.classList.toggle("bugs-logo-dark", system.darkTile);
        },
        { once: true },
      );
    }
    return image;
  };

  // ---- state -----------------------------------------------------------

  const query = new URLSearchParams(location.search);
  const state = {
    q: query.get("q") || "",
    lang: query.get("lang") || "",
    status: query.get("status") || "",
    system: query.get("system") || "",
    // The address only names a system once the visitor has picked one.
    pinned: query.has("system"),
    showAll: false,
  };

  let systems = [];
  let states = [];
  let views = [];
  let terms = [];

  const isFiltered = () => Boolean(state.q.trim() || state.lang || state.status);

  const matches = (finding) =>
    (!state.lang || finding.lang === state.lang) &&
    (!state.status || finding.state === state.status) &&
    terms.every((term) => finding.haystack.includes(term));

  const writeUrl = () => {
    const next = new URLSearchParams();
    if (state.q.trim()) next.set("q", state.q.trim());
    if (state.lang) next.set("lang", state.lang);
    if (state.status) next.set("status", state.status);
    if (state.pinned && state.system) next.set("system", state.system);
    const search = next.toString();
    history.replaceState(null, "", search ? `?${search}` : location.pathname);
  };

  const pick = (id) => {
    if (id !== state.system) {
      state.system = id;
      state.showAll = false;
    }
  };

  // ---- the list of systems ---------------------------------------------

  const systemButtons = () => [...el.systems.querySelectorAll(".bugs-system")];

  const markCurrent = () => {
    for (const button of systemButtons()) {
      const current = button.dataset.id === state.system;
      if (current) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
      button.tabIndex = current ? 0 : -1;
    }
  };

  const renderSystems = () => {
    if (!views.length) {
      el.systems.replaceChildren(h("p", { class: "bugs-none" }, "No system matches."));
      return;
    }
    el.systems.replaceChildren(
      ...views.map((view) =>
        h(
          "button",
          { class: "bugs-system", type: "button", "data-id": view.system.id },
          logo(view.system, 26, true),
          h("b", {}, view.system.name),
          h("span", {}, number.format(view.findings.length)),
        ),
      ),
    );
    markCurrent();
  };

  // Scroll the list itself, never the page, to show a system's entry.
  const revealInList = (button) => {
    const top = button.offsetTop;
    const bottom = top + button.offsetHeight;
    if (top < el.systems.scrollTop) el.systems.scrollTop = top - 6;
    else if (bottom > el.systems.scrollTop + el.systems.clientHeight) el.systems.scrollTop = bottom - el.systems.clientHeight + 6;
  };

  // Bring the top of the new system into view when the old one was scrolled.
  const settle = () => {
    if (narrow.matches || el.detail.getBoundingClientRect().top < 80) {
      el.split.scrollIntoView({ block: "start", behavior: "instant" });
    }
  };

  const select = (id) => {
    pick(id);
    state.pinned = true;
    markCurrent();
    renderDetail();
    writeUrl();
    settle();
  };

  el.systems.addEventListener("click", (event) => {
    const button = event.target.closest(".bugs-system");
    if (!button) return;
    el.split.classList.add("is-detail");
    select(button.dataset.id);
    if (narrow.matches) el.detail.querySelector(".bugs-back")?.focus({ preventScroll: true });
  });

  // One tab stop for the whole list; the arrow keys walk through it.
  el.systems.addEventListener("keydown", (event) => {
    const buttons = systemButtons();
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    let next;
    if (event.key === "ArrowDown") next = Math.min(index + 1, buttons.length - 1);
    else if (event.key === "ArrowUp") next = Math.max(index - 1, 0);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = buttons.length - 1;
    else return;
    event.preventDefault();
    if (narrow.matches) {
      buttons[index].tabIndex = -1;
      buttons[next].tabIndex = 0;
      buttons[next].focus();
      return;
    }
    select(buttons[next].dataset.id);
    buttons[next].focus();
  });

  // ---- one system ------------------------------------------------------

  const summary = (view) =>
    states
      .filter((key) => view.count[key])
      .map((key) => `${view.count[key]} ${stateLabel(key).toLowerCase()}`)
      .join(", ");

  const findingRow = (finding) => {
    const ref = finding.ref && ((finding.refUrl && externalLink(finding.refUrl, finding.ref)) || finding.ref);
    const meta = [finding.protocol, ref, finding.system.langs.length > 1 && finding.lang].filter(Boolean);
    const link = finding.url
      ? externalLink(finding.url, finding.link)
      : h("span", { class: "bugs-wip" }, finding.link);
    return h(
      "div",
      { class: "bugs-finding" },
      h(
        "div",
        { class: "bugs-finding-main" },
        h("p", { class: "bugs-finding-title" }, prose(finding.finding)),
        meta.length ? h("p", { class: "bugs-finding-meta" }, meta.map((part) => h("span", {}, part))) : null,
      ),
      h("div", { class: "bugs-finding-side" }, stateTag(finding.state), link),
    );
  };

  const clearFilters = () => {
    state.q = "";
    state.lang = "";
    state.status = "";
    el.search.value = "";
    el.lang.value = "";
    el.status.value = "";
    update(true);
    el.search.focus();
  };

  const renderDetail = () => {
    const view = views.find((candidate) => candidate.system.id === state.system);
    if (!view) {
      const clear = h("button", { class: "bugs-button", type: "button" }, "Clear filters");
      clear.addEventListener("click", clearFilters);
      el.detail.replaceChildren(
        h("div", { class: "bugs-empty" }, h("p", {}, "No finding matches these filters."), isFiltered() ? clear : null),
      );
      return;
    }

    const { system, findings } = view;
    const total = system.findings.length;
    const back = h("button", { class: "bugs-back", type: "button" }, h("i", { class: "caret" }), "All systems");
    back.addEventListener("click", () => {
      el.split.classList.remove("is-detail");
      el.split.scrollIntoView({ block: "start", behavior: "instant" });
      const current = el.systems.querySelector('[aria-current="true"]');
      if (narrow.matches) current?.scrollIntoView({ block: "center", behavior: "instant" });
      current?.focus({ preventScroll: true });
    });

    // Findings keep the sheet's order, grouped by the component they are in.
    const groups = [];
    const index = new Map();
    for (const finding of findings) {
      const name = finding.sub || "";
      if (!index.has(name)) {
        index.set(name, { name, findings: [] });
        groups.push(index.get(name));
      }
      index.get(name).findings.push(finding);
    }
    const named = groups.length > 1 || (groups[0].name && groups[0].name !== system.name);
    const body = h("div", { class: "bugs-findings" });
    let room = state.showAll ? Infinity : PAGE_SIZE;
    for (const group of groups) {
      if (room <= 0) break;
      const rows = group.findings.slice(0, room);
      room -= rows.length;
      body.append(
        h("section", { class: "bugs-group" }, named && group.name ? h("h3", {}, group.name) : null, rows.map(findingRow)),
      );
    }
    if (!state.showAll && findings.length > PAGE_SIZE) {
      const more = h("button", { class: "bugs-button", type: "button" }, `Show all ${number.format(findings.length)} findings`);
      more.addEventListener("click", () => {
        state.showAll = true;
        renderDetail();
        const next = el.detail.querySelectorAll(".bugs-finding")[PAGE_SIZE];
        if (next) {
          next.tabIndex = -1;
          next.focus({ preventScroll: true });
        }
      });
      body.append(more);
    }

    el.detail.replaceChildren(
      back,
      h(
        "header",
        { class: "bugs-detail-head" },
        logo(system, 56),
        h("div", {}, h("h2", {}, system.name), h("p", {}, [system.type, ...system.langs].filter(Boolean).join(", "))),
        h(
          "p",
          { class: "bugs-detail-count" },
          h("b", {}, number.format(findings.length)),
          h("span", {}, findings.length !== total ? `of ${plural(total, "finding")}` : total === 1 ? "finding" : "findings"),
        ),
      ),
      h(
        "div",
        { class: "bugs-intro" },
        system.scope ? h("p", {}, system.scope) : null,
        h("p", { class: "bugs-links" }, externalLink(system.repo, "Repository"), externalLink(system.details, "Case study")),
      ),
      h(
        "div",
        { class: "bugs-breakdown" },
        h(
          "span",
          { class: "bugs-bar", role: "img", "aria-label": summary(view) },
          states.filter((key) => view.count[key]).map((key) => h("i", { class: `seg seg-${stateClass(key)}`, style: `flex-grow:${view.count[key]}` })),
        ),
        h(
          "ul",
          { class: "bugs-legend", "aria-hidden": "true" },
          states.filter((key) => view.count[key]).map((key) => h("li", {}, dot(key), h("b", {}, number.format(view.count[key])), stateLabel(key))),
        ),
      ),
      body,
    );
  };

  // ---- filtering -------------------------------------------------------

  const update = (announce) => {
    terms = state.q.toLowerCase().split(/\s+/).filter(Boolean);
    views = [];
    for (const system of systems) {
      const findings = system.findings.filter(matches);
      if (!findings.length) continue;
      const count = {};
      for (const finding of findings) count[finding.state] = (count[finding.state] || 0) + 1;
      views.push({ system, findings, count });
    }
    views.sort((a, b) => b.findings.length - a.findings.length || byName(a.system, b.system));
    if (!views.some((view) => view.system.id === state.system)) pick(views.length ? views[0].system.id : "");
    renderSystems();
    renderDetail();
    writeUrl();
    if (announce) {
      if (!narrow.matches) settle();
      const shown = views.reduce((sum, view) => sum + view.findings.length, 0);
      el.live.textContent = views.length
        ? `${plural(shown, "finding")} in ${plural(views.length, "system")}`
        : "No finding matches these filters.";
    }
  };

  // The list of systems stops above the bottom of the window from the first
  // screen on, so the spreadsheet link under it is always in view.
  let fitting = 0;
  const fitSide = () => {
    fitting = 0;
    const top = Math.max(Math.round(el.side.getBoundingClientRect().top), 92);
    el.side.style.setProperty("--side-top", `${top}px`);
  };
  const queueFit = () => {
    if (!fitting) fitting = requestAnimationFrame(fitSide);
  };
  window.addEventListener("scroll", queueFit, { passive: true });
  window.addEventListener("resize", queueFit);
  fitSide();

  // ---- start -----------------------------------------------------------

  const load = (data) => {
    systems = data.systems;
    for (const system of systems) system.findings = [];
    data.findings.forEach((finding, index) => {
      finding.index = index;
      finding.system = systems[finding.sys];
      finding.lang = finding.lang || "";
      // Two display rules on top of the sheet: a known bug carries no status,
      // and a finding without a link is still work in progress.
      const known = titleCase(finding.kind || "") === "Known";
      finding.state = known ? "known" : titleCase(finding.status || "") || "none";
      finding.url = safeUrl(finding.url || "");
      finding.link = finding.url ? finding.link || "Link" : "WIP";
      finding.system.findings.push(finding);
      finding.haystack = [
        finding.finding,
        finding.protocol,
        finding.ref,
        finding.sub,
        finding.lang,
        finding.system.name,
        finding.system.type,
      ]
        .filter(Boolean)
        .join("\n")
        .toLowerCase();
    });
    systems = systems.filter((system) => system.findings.length);

    const frequency = (items, key) => {
      const tally = new Map();
      for (const item of items) if (key(item)) tally.set(key(item), (tally.get(key(item)) || 0) + 1);
      return [...tally].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([value]) => value);
    };
    for (const system of systems) system.langs = frequency(system.findings, (finding) => finding.lang);

    const count = (test) => data.findings.filter(test).length;
    const stats = {
      systems: systems.length,
      findings: data.findings.length,
      new: count((finding) => finding.state !== "known"),
      confirmed: count((finding) => finding.state === "Confirmed"),
      fixed: count((finding) => finding.state === "Fixed"),
    };
    for (const [key, value] of Object.entries(stats)) {
      const target = document.querySelector(`[data-stat="${key}"]`);
      if (target) target.textContent = number.format(value);
    }

    const langs = frequency(data.findings, (finding) => finding.lang);
    const others = frequency(data.findings, (finding) => finding.state).filter((value) => !STATUSES.includes(value) && !STATE_LABELS[value]);
    states = [...STATUSES, ...others, "none", "known"];
    el.lang.replaceChildren(h("option", { value: "" }, "All"), ...langs.map((lang) => h("option", { value: lang }, lang)));
    el.status.replaceChildren(h("option", { value: "" }, "All"), ...states.map((key) => h("option", { value: key }, stateLabel(key))));
    if (!langs.includes(state.lang)) state.lang = "";
    if (!states.includes(state.status)) state.status = "";
    el.search.value = state.q;
    el.lang.value = state.lang;
    el.status.value = state.status;

    if (data.updated) {
      const date = new Date(`${data.updated}T00:00:00Z`);
      if (!Number.isNaN(date.getTime())) {
        const text = date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
        el.updated.replaceChildren("Updated ", h("time", { datetime: data.updated }, text));
      }
    }

    update(false);
    const current = el.systems.querySelector('[aria-current="true"]');
    if (current) revealInList(current);
  };

  let timer = 0;
  el.search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.q = el.search.value;
      update(true);
    }, 120);
  });
  el.lang.addEventListener("change", () => {
    state.lang = el.lang.value;
    update(true);
  });
  el.status.addEventListener("change", () => {
    state.status = el.status.value;
    update(true);
  });
  el.form.addEventListener("submit", (event) => event.preventDefault());
  // A link to one system opens on that system, also on a narrow screen.
  el.split.classList.toggle("is-detail", state.pinned);

  // A returning visitor sees the list at once from the copy kept by the last
  // visit; the fresh file replaces it only if the spreadsheet has changed.
  const STORE = "specula-bugs-v1";
  let shown = "";
  const show = (text) => {
    if (text === shown) return;
    load(JSON.parse(text));
    // On a phone the list is part of the page, where the browser already
    // fetches logos ahead of the scroll; a visitor saving data gets no extras.
    if (!shown && !narrow.matches && !navigator.connection?.saveData) setTimeout(warmLogos, 2000);
    shown = text;
  };

  try {
    const kept = localStorage.getItem(STORE);
    if (kept) show(kept);
  } catch (_) {
    // No storage, or a copy this version cannot read: wait for the network.
  }

  fetch("data.json")
    .then((response) => {
      if (!response.ok) throw new Error(`data.json: ${response.status}`);
      return response.text();
    })
    .then((text) => {
      show(text);
      try {
        localStorage.setItem(STORE, text);
      } catch (_) {
        // Storage is full or switched off; the next visit loads as usual.
      }
    })
    .catch((error) => {
      console.error(error);
      if (shown) return;
      el.split.classList.add("is-detail");
      el.detail.replaceChildren(
        h(
          "p",
          { class: "bugs-empty" },
          "The bug list did not load. Reload the page, or open the ",
          externalLink(el.sheet.href, "source spreadsheet"),
          ".",
        ),
      );
    });
})();
