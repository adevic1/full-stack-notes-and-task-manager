(() => {
  const PREFS_KEY = "folio_prefs_v1";
  const THEME_KEY = "folio_theme_v1";

  const IMPORTANCE_RANK = { high: 0, medium: 1, low: 2 };

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  }

  const prefs = loadPrefs();

  let state = {
    user: null,
    notes: [],
    activeNoteId: prefs.activeNoteId || null,
    tasks: [],
    taskFilter: prefs.taskFilter || "all",
    taskSort: prefs.taskSort || "importance",
    hideCompleted: Boolean(prefs.hideCompleted),
    layout: prefs.layout || "split",
    analyticsPeriod: prefs.analyticsPeriod || "day",
    searchQuery: "",
  };

  function saveState() {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        activeNoteId: state.activeNoteId,
        taskFilter: state.taskFilter,
        taskSort: state.taskSort,
        hideCompleted: state.hideCompleted,
        layout: state.layout,
        analyticsPeriod: state.analyticsPeriod,
      })
    );
  }

  async function apiFetch(url, options = {}) {
    const res = await fetch(url, {
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
      ...options,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      state.user = null;
      showAuthOverlay();
      throw new Error(data.detail || "Please sign in to continue.");
    }
    if (!res.ok) {
      throw new Error(data.detail || "Request failed");
    }
    return data;
  }

  // DOM Elements
  const workspaceEl = document.querySelector(".workspace");
  const globalSearchInput = document.getElementById("globalSearch");
  const viewButtons = document.querySelectorAll(".view-btn");
  const themeToggleBtn = document.getElementById("themeToggle");

  const notesListEl = document.getElementById("notesList");
  const notesCountEl = document.getElementById("notesCount");
  const newNoteBtn = document.getElementById("newNoteBtn");
  const emptyNewNoteBtn = document.getElementById("emptyNewNoteBtn");
  const noteTitleInput = document.getElementById("noteTitleInput");
  const noteBodyInput = document.getElementById("noteBodyInput");
  const noteTimestampEl = document.getElementById("noteTimestamp");
  const noteWordCountEl = document.getElementById("noteWordCount");
  const pinNoteBtn = document.getElementById("pinNoteBtn");
  const deleteNoteBtn = document.getElementById("deleteNoteBtn");
  const emptyEditorState = document.getElementById("emptyEditorState");
  const editorToolbar = document.getElementById("editorToolbar");

  const taskForm = document.getElementById("taskForm");
  const taskTitleInput = document.getElementById("taskTitleInput");
  const taskImportanceSelect = document.getElementById("taskImportanceSelect");
  const tasksListEl = document.getElementById("tasksList");
  const tasksCountEl = document.getElementById("tasksCount");
  const clearCompletedBtn = document.getElementById("clearCompletedBtn");
  const filterPills = document.querySelectorAll(".filter-pill");
  const hideCompletedToggle = document.getElementById("hideCompletedToggle");
  const taskSortSelect = document.getElementById("taskSortSelect");

  const countAllEl = document.getElementById("countAll");
  const countHighEl = document.getElementById("countHigh");
  const countMediumEl = document.getElementById("countMedium");
  const countLowEl = document.getElementById("countLow");

  // Analytics DOM Elements
  const analyticsTotalBadgeEl = document.getElementById("analyticsTotalBadge");
  const periodButtons = document.querySelectorAll(".period-btn");
  const statDayEl = document.getElementById("statDay");
  const statWeekEl = document.getElementById("statWeek");
  const statMonthEl = document.getElementById("statMonth");
  const statYearEl = document.getElementById("statYear");
  const completionSummaryTextEl = document.getElementById("completionSummaryText");
  const completedPctEl = document.getElementById("completedPct");
  const incompletePctEl = document.getElementById("incompletePct");
  const completedCountLabelEl = document.getElementById("completedCountLabel");
  const incompleteCountLabelEl = document.getElementById("incompleteCountLabel");
  const completionProgressBarEl = document.getElementById("completionProgressBar");
  const importanceBreakdownEl = document.getElementById("importanceBreakdown");
  const chartTitleEl = document.getElementById("chartTitle");
  const chartSubtitleEl = document.getElementById("chartSubtitle");
  const analyticsBarChartEl = document.getElementById("analyticsBarChart");

  // Formatting helpers
  function formatDate(ts) {
    if (!ts) return "";
    const diff = Date.now() - ts;
    if (diff < 60_000) return "Just now";
    const d = new Date(ts);
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function countWords(text) {
    const trimmed = text.trim();
    if (!trimmed) return 0;
    return trimmed.split(/\s+/).length;
  }

  // Theme
  function initTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") {
      document.documentElement.setAttribute("data-theme", saved);
    } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      document.documentElement.setAttribute("data-theme", "dark");
    }
  }

  function toggleTheme() {
    const current = document.documentElement.getAttribute("data-theme");
    const next = current === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem(THEME_KEY, next);
  }

  // Layout
  function applyLayout() {
    workspaceEl.setAttribute("data-layout", state.layout);
    viewButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === state.layout);
    });
  }

  // Notes Logic
  function getFilteredNotes() {
    const q = state.searchQuery.trim().toLowerCase();
    return [...state.notes]
      .filter((note) => {
        if (!q) return true;
        return (
          note.title.toLowerCase().includes(q) ||
          note.body.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      });
  }

  function getActiveNote() {
    return state.notes.find((n) => n.id === state.activeNoteId) || null;
  }

  let noteSaveTimer = null;

  async function createNote() {
    try {
      const { note } = await apiFetch("/api/notes", {
        method: "POST",
        body: JSON.stringify({ title: "", body: "", pinned: false }),
      });
      state.notes.unshift(note);
      state.activeNoteId = note.id;
      saveState();
      renderNotes();
      noteTitleInput.focus();
    } catch (err) {
      console.error(err);
    }
  }

  function updateActiveNote(fields) {
    const note = getActiveNote();
    if (!note) return;
    Object.assign(note, fields, { updatedAt: Date.now() });
    renderNotesList();
    renderEditorMeta(note);

    clearTimeout(noteSaveTimer);
    const targetId = note.id;
    noteSaveTimer = setTimeout(async () => {
      try {
        const { note: saved } = await apiFetch(`/api/notes/${targetId}`, {
          method: "PUT",
          body: JSON.stringify({
            title: note.title,
            body: note.body,
            pinned: note.pinned,
          }),
        });
        Object.assign(note, saved);
        renderNotesList();
        if (getActiveNote()?.id === targetId) {
          renderEditorMeta(note);
        }
      } catch (err) {
        console.error(err);
      }
    }, 300);
  }

  async function togglePinActiveNote() {
    const note = getActiveNote();
    if (!note) return;
    note.pinned = !note.pinned;
    renderNotes();
    try {
      const { note: saved } = await apiFetch(`/api/notes/${note.id}`, {
        method: "PUT",
        body: JSON.stringify({ pinned: note.pinned }),
      });
      Object.assign(note, saved);
      renderNotes();
    } catch (err) {
      console.error(err);
    }
  }

  async function deleteActiveNote() {
    const note = getActiveNote();
    if (!note) return;
    const deletedId = note.id;
    state.notes = state.notes.filter((n) => n.id !== deletedId);
    const remaining = getFilteredNotes();
    state.activeNoteId = remaining.length ? remaining[0].id : (state.notes[0]?.id || null);
    saveState();
    renderNotes();
    try {
      await apiFetch(`/api/notes/${deletedId}`, { method: "DELETE" });
    } catch (err) {
      console.error(err);
    }
  }

  function renderEditorMeta(note) {
    if (!note) return;
    noteTimestampEl.textContent = formatDate(note.updatedAt);
    const words = countWords(note.body);
    noteWordCountEl.textContent = `${words} ${words === 1 ? "word" : "words"}`;
    pinNoteBtn.textContent = note.pinned ? "Pinned" : "Pin";
    pinNoteBtn.classList.toggle("active", note.pinned);
  }

  function renderNotesList() {
    const filtered = getFilteredNotes();
    notesCountEl.textContent = String(state.notes.length);
    notesListEl.innerHTML = "";

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-list-msg";
      empty.textContent = state.searchQuery ? "No matching notes." : "No notes yet.";
      notesListEl.appendChild(empty);
      return;
    }

    filtered.forEach((note) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `note-item${note.id === state.activeNoteId ? " active" : ""}`;
      btn.addEventListener("click", () => {
        state.activeNoteId = note.id;
        saveState();
        renderNotes();
      });

      const top = document.createElement("div");
      top.className = "note-item-top";

      const title = document.createElement("span");
      title.className = "note-item-title";
      title.textContent = note.title.trim() || "Untitled note";
      top.appendChild(title);

      if (note.pinned) {
        const badge = document.createElement("span");
        badge.className = "pin-badge";
        badge.textContent = "Pin";
        top.appendChild(badge);
      }

      const preview = document.createElement("div");
      preview.className = "note-item-preview";
      preview.textContent = note.body.trim().replace(/\s+/g, " ") || "Empty note";

      const date = document.createElement("div");
      date.className = "note-item-date";
      date.textContent = formatDate(note.updatedAt);

      btn.append(top, preview, date);
      notesListEl.appendChild(btn);
    });
  }

  function renderEditor() {
    const note = getActiveNote();
    const hasNote = Boolean(note);

    emptyEditorState.hidden = hasNote;
    editorToolbar.style.display = hasNote ? "flex" : "none";
    noteTitleInput.style.display = hasNote ? "block" : "none";
    noteBodyInput.style.display = hasNote ? "block" : "none";

    if (note) {
      if (noteTitleInput.value !== note.title) noteTitleInput.value = note.title;
      if (noteBodyInput.value !== note.body) noteBodyInput.value = note.body;
      renderEditorMeta(note);
    }
  }

  function renderNotes() {
    renderNotesList();
    renderEditor();
  }

  // Tasks Logic
  async function addTask(title, importance) {
    const clean = title.trim();
    if (!clean) return;
    try {
      const { task } = await apiFetch("/api/tasks", {
        method: "POST",
        body: JSON.stringify({
          title: clean,
          importance: IMPORTANCE_RANK[importance] !== undefined ? importance : "medium",
        }),
      });
      state.tasks.unshift(task);
      renderTasks();
      renderAnalytics();
    } catch (err) {
      console.error(err);
    }
  }

  async function toggleTask(id) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return;
    task.completed = !task.completed;
    task.completedAt = task.completed ? Date.now() : null;
    renderTasks();
    renderAnalytics();
    try {
      const { task: saved } = await apiFetch(`/api/tasks/${id}`, {
        method: "PUT",
        body: JSON.stringify({ completed: task.completed }),
      });
      Object.assign(task, saved);
      renderTasks();
      renderAnalytics();
    } catch (err) {
      console.error(err);
    }
  }

  async function updateTaskImportance(id, importance) {
    const task = state.tasks.find((t) => t.id === id);
    if (!task) return;
    task.importance = importance;
    renderTasks();
    renderAnalytics();
    try {
      const { task: saved } = await apiFetch(`/api/tasks/${id}`, {
        method: "PUT",
        body: JSON.stringify({ importance }),
      });
      Object.assign(task, saved);
      renderTasks();
      renderAnalytics();
    } catch (err) {
      console.error(err);
    }
  }

  async function deleteTask(id) {
    state.tasks = state.tasks.filter((t) => t.id !== id);
    renderTasks();
    renderAnalytics();
    try {
      await apiFetch(`/api/tasks/${id}`, { method: "DELETE" });
    } catch (err) {
      console.error(err);
    }
  }

  async function clearCompletedTasks() {
    state.tasks = state.tasks.filter((t) => !t.completed);
    renderTasks();
    renderAnalytics();
    try {
      await apiFetch("/api/tasks/completed", { method: "DELETE" });
    } catch (err) {
      console.error(err);
    }
  }

  function getVisibleTasks() {
    const q = state.searchQuery.trim().toLowerCase();
    return state.tasks
      .filter((t) => {
        if (state.taskFilter !== "all" && t.importance !== state.taskFilter) return false;
        if (state.hideCompleted && t.completed) return false;
        if (q && !t.title.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => {
        if (a.completed !== b.completed) return a.completed ? 1 : -1;
        if (state.taskSort === "importance") {
          const rankDiff = IMPORTANCE_RANK[a.importance] - IMPORTANCE_RANK[b.importance];
          if (rankDiff !== 0) return rankDiff;
        }
        return b.createdAt - a.createdAt;
      });
  }

  function renderTasks() {
    const total = state.tasks.length;
    const high = state.tasks.filter((t) => t.importance === "high").length;
    const medium = state.tasks.filter((t) => t.importance === "medium").length;
    const low = state.tasks.filter((t) => t.importance === "low").length;
    const activeCount = state.tasks.filter((t) => !t.completed).length;

    tasksCountEl.textContent = `${activeCount} open`;
    countAllEl.textContent = String(total);
    countHighEl.textContent = String(high);
    countMediumEl.textContent = String(medium);
    countLowEl.textContent = String(low);

    filterPills.forEach((pill) => {
      pill.classList.toggle("active", pill.dataset.filter === state.taskFilter);
    });
    hideCompletedToggle.checked = state.hideCompleted;
    taskSortSelect.value = state.taskSort;

    const visible = getVisibleTasks();
    tasksListEl.innerHTML = "";

    if (visible.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-list-msg";
      empty.textContent = state.searchQuery
        ? "No matching tasks."
        : "No tasks in this category yet.";
      tasksListEl.appendChild(empty);
      return;
    }

    visible.forEach((task) => {
      const card = document.createElement("div");
      card.className = `task-card${task.completed ? " completed" : ""}`;
      card.setAttribute("role", "listitem");
      card.dataset.importance = task.importance;

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.className = "task-checkbox";
      checkbox.checked = task.completed;
      checkbox.setAttribute("aria-label", `Mark "${task.title}" as completed`);
      checkbox.addEventListener("change", () => toggleTask(task.id));

      const main = document.createElement("div");
      main.className = "task-main";

      const titleEl = document.createElement("div");
      titleEl.className = "task-title";
      titleEl.textContent = task.title;

      const metaRow = document.createElement("div");
      metaRow.className = "task-meta-row";

      const impSelect = document.createElement("select");
      impSelect.className = "importance-select";
      impSelect.dataset.importance = task.importance;
      impSelect.setAttribute("aria-label", "Change task importance");
      [
        { value: "high", label: "High" },
        { value: "medium", label: "Medium" },
        { value: "low", label: "Low" },
      ].forEach((optData) => {
        const opt = document.createElement("option");
        opt.value = optData.value;
        opt.textContent = optData.label;
        if (task.importance === optData.value) opt.selected = true;
        impSelect.appendChild(opt);
      });
      impSelect.addEventListener("change", (e) => {
        updateTaskImportance(task.id, e.target.value);
      });

      const dateEl = document.createElement("span");
      dateEl.className = "task-date";
      dateEl.textContent = formatDate(task.createdAt);

      metaRow.append(impSelect, dateEl);
      main.append(titleEl, metaRow);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "task-delete-btn";
      delBtn.title = "Delete task";
      delBtn.setAttribute("aria-label", "Delete task");
      delBtn.textContent = "×";
      delBtn.addEventListener("click", () => deleteTask(task.id));

      card.append(checkbox, main, delBtn);
      tasksListEl.appendChild(card);
    });
  }

  // Event Listeners
  newNoteBtn.addEventListener("click", createNote);
  emptyNewNoteBtn.addEventListener("click", createNote);
  pinNoteBtn.addEventListener("click", togglePinActiveNote);
  deleteNoteBtn.addEventListener("click", deleteActiveNote);

  noteTitleInput.addEventListener("input", (e) => {
    updateActiveNote({ title: e.target.value });
  });

  noteBodyInput.addEventListener("input", (e) => {
    updateActiveNote({ body: e.target.value });
  });

  taskForm.addEventListener("submit", (e) => {
    e.preventDefault();
    addTask(taskTitleInput.value, taskImportanceSelect.value);
    taskTitleInput.value = "";
    taskTitleInput.focus();
  });

  filterPills.forEach((pill) => {
    pill.addEventListener("click", () => {
      state.taskFilter = pill.dataset.filter;
      saveState();
      renderTasks();
    });
  });

  hideCompletedToggle.addEventListener("change", (e) => {
    state.hideCompleted = e.target.checked;
    saveState();
    renderTasks();
  });

  taskSortSelect.addEventListener("change", (e) => {
    state.taskSort = e.target.value;
    saveState();
    renderTasks();
  });

  clearCompletedBtn.addEventListener("click", clearCompletedTasks);

  globalSearchInput.addEventListener("input", (e) => {
    state.searchQuery = e.target.value;
    renderNotesList();
    renderTasks();
  });

  viewButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.layout = btn.dataset.view;
      saveState();
      applyLayout();
    });
  });

  // Analytics Logic
  function startOfDay(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    return d;
  }

  function startOfWeek(date) {
    const d = startOfDay(date);
    const day = d.getDay();
    const diff = day === 0 ? -6 : 1 - day; // Monday start
    d.setDate(d.getDate() + diff);
    return d;
  }

  function buildBuckets(period, completedTasks) {
    const now = new Date();
    const buckets = [];

    if (period === "day") {
      for (let i = 6; i >= 0; i--) {
        const start = startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i));
        const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
        const label =
          i === 0
            ? "Today"
            : start.toLocaleDateString(undefined, { weekday: "short" });
        buckets.push({ label, start: start.getTime(), end: end.getTime(), count: 0 });
      }
      chartTitleEl.textContent = "Tasks Completed Per Day";
      chartSubtitleEl.textContent = "Last 7 days";
    } else if (period === "week") {
      const thisWeekStart = startOfWeek(now);
      for (let i = 5; i >= 0; i--) {
        const start = new Date(thisWeekStart);
        start.setDate(start.getDate() - i * 7);
        const end = new Date(start);
        end.setDate(end.getDate() + 7);
        const label =
          i === 0
            ? "This wk"
            : start.toLocaleDateString(undefined, { month: "short", day: "numeric" });
        buckets.push({ label, start: start.getTime(), end: end.getTime(), count: 0 });
      }
      chartTitleEl.textContent = "Tasks Completed Per Week";
      chartSubtitleEl.textContent = "Last 6 weeks";
    } else if (period === "month") {
      for (let i = 5; i >= 0; i--) {
        const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const end = new Date(start.getFullYear(), start.getMonth() + 1, 1);
        const label = start.toLocaleDateString(undefined, { month: "short" });
        buckets.push({ label, start: start.getTime(), end: end.getTime(), count: 0 });
      }
      chartTitleEl.textContent = "Tasks Completed Per Month";
      chartSubtitleEl.textContent = "Last 6 months";
    } else {
      for (let i = 3; i >= 0; i--) {
        const year = now.getFullYear() - i;
        const start = new Date(year, 0, 1);
        const end = new Date(year + 1, 0, 1);
        buckets.push({ label: String(year), start: start.getTime(), end: end.getTime(), count: 0 });
      }
      chartTitleEl.textContent = "Tasks Completed Per Year";
      chartSubtitleEl.textContent = "Last 4 years";
    }

    completedTasks.forEach((task) => {
      const ts = task.completedAt || task.createdAt;
      const bucket = buckets.find((b) => ts >= b.start && ts < b.end);
      if (bucket) bucket.count += 1;
    });

    return buckets;
  }

  function renderAnalytics() {
    const total = state.tasks.length;
    const completedTasks = state.tasks.filter((t) => t.completed);
    const completedCount = completedTasks.length;
    const incompleteCount = total - completedCount;

    const completedPct = total === 0 ? 0 : Math.round((completedCount / total) * 100);
    const incompletePct = total === 0 ? 0 : 100 - completedPct;

    analyticsTotalBadgeEl.textContent = `${total} total`;
    completionSummaryTextEl.textContent = `${completedCount} of ${total} ${total === 1 ? "task" : "tasks"} completed`;
    completedPctEl.textContent = `${completedPct}%`;
    incompletePctEl.textContent = `${incompletePct}%`;
    completedCountLabelEl.textContent = `${completedCount} ${completedCount === 1 ? "task" : "tasks"}`;
    incompleteCountLabelEl.textContent = `${incompleteCount} ${incompleteCount === 1 ? "task" : "tasks"}`;
    completionProgressBarEl.style.width = `${completedPct}%`;

    // Current Day / Week / Month / Year completed counts
    const now = new Date();
    const dayStart = startOfDay(now).getTime();
    const weekStart = startOfWeek(now).getTime();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
    const yearStart = new Date(now.getFullYear(), 0, 1).getTime();

    let dayCount = 0;
    let weekCount = 0;
    let monthCount = 0;
    let yearCount = 0;

    completedTasks.forEach((t) => {
      const ts = t.completedAt || t.createdAt;
      if (ts >= dayStart) dayCount += 1;
      if (ts >= weekStart) weekCount += 1;
      if (ts >= monthStart) monthCount += 1;
      if (ts >= yearStart) yearCount += 1;
    });

    statDayEl.textContent = String(dayCount);
    statWeekEl.textContent = String(weekCount);
    statMonthEl.textContent = String(monthCount);
    statYearEl.textContent = String(yearCount);

    // Importance breakdown
    importanceBreakdownEl.innerHTML = "";
    [
      { key: "high", label: "High Priority" },
      { key: "medium", label: "Medium Priority" },
      { key: "low", label: "Low Priority" },
    ].forEach(({ key, label }) => {
      const group = state.tasks.filter((t) => t.importance === key);
      const done = group.filter((t) => t.completed).length;
      const pct = group.length === 0 ? 0 : Math.round((done / group.length) * 100);

      const row = document.createElement("div");
      row.className = "imp-row";

      const top = document.createElement("div");
      top.className = "imp-row-top";

      const nameEl = document.createElement("span");
      nameEl.className = "imp-name";
      const dot = document.createElement("span");
      dot.className = `imp-dot ${key}`;
      nameEl.append(dot, document.createTextNode(label));

      const statsEl = document.createElement("span");
      statsEl.className = "imp-stats";
      statsEl.textContent = `${done}/${group.length} (${pct}%)`;

      top.append(nameEl, statsEl);

      const track = document.createElement("div");
      track.className = "imp-track";
      const fill = document.createElement("div");
      fill.className = `imp-fill ${key}`;
      fill.style.width = `${pct}%`;
      track.appendChild(fill);

      row.append(top, track);
      importanceBreakdownEl.appendChild(row);
    });

    // Period switcher & Bar Chart
    periodButtons.forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.period === state.analyticsPeriod);
    });

    const buckets = buildBuckets(state.analyticsPeriod, completedTasks);
    const maxCount = Math.max(1, ...buckets.map((b) => b.count));

    analyticsBarChartEl.innerHTML = "";
    buckets.forEach((b) => {
      const col = document.createElement("div");
      col.className = "bar-col";

      const val = document.createElement("span");
      val.className = "bar-value";
      val.textContent = String(b.count);

      const track = document.createElement("div");
      track.className = "bar-track";

      const fill = document.createElement("div");
      fill.className = `bar-fill${b.count === 0 ? " zero" : ""}`;
      fill.style.height = b.count === 0 ? "3px" : `${Math.round((b.count / maxCount) * 100)}%`;
      fill.title = `${b.label}: ${b.count} completed`;
      track.appendChild(fill);

      const lbl = document.createElement("span");
      lbl.className = "bar-label";
      lbl.textContent = b.label;

      col.append(val, track, lbl);
      analyticsBarChartEl.appendChild(col);
    });
  }

  periodButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.analyticsPeriod = btn.dataset.period;
      saveState();
      renderAnalytics();
    });
  });

  themeToggleBtn.addEventListener("click", toggleTheme);

  // Auth UI & Session Bootstrap
  const authOverlay = document.getElementById("authOverlay");
  const authTabs = document.querySelectorAll(".auth-tab");
  const authForm = document.getElementById("authForm");
  const authNameField = document.getElementById("authNameField");
  const authNameInput = document.getElementById("authNameInput");
  const authEmailInput = document.getElementById("authEmailInput");
  const authPasswordInput = document.getElementById("authPasswordInput");
  const authSubmitBtn = document.getElementById("authSubmitBtn");
  const authErrorEl = document.getElementById("authError");
  const googleLoginBtn = document.getElementById("googleLoginBtn");
  const userBar = document.getElementById("userBar");
  const userNameLabel = document.getElementById("userNameLabel");
  const logoutBtn = document.getElementById("logoutBtn");

  let authMode = "login";

  function setAuthMode(mode) {
    authMode = mode;
    const isRegister = mode === "register";
    authTabs.forEach((tab) => {
      const active = tab.dataset.authMode === mode;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    authNameField.hidden = !isRegister;
    authNameInput.required = isRegister;
    authPasswordInput.autocomplete = isRegister ? "new-password" : "current-password";
    authSubmitBtn.textContent = isRegister ? "Create Account" : "Sign In";
    hideAuthError();
  }

  function showAuthError(msg) {
    authErrorEl.textContent = msg;
    authErrorEl.hidden = false;
  }

  function hideAuthError() {
    authErrorEl.hidden = true;
    authErrorEl.textContent = "";
  }

  function showAuthOverlay() {
    userBar.hidden = true;
    authOverlay.hidden = false;
  }

  function hideAuthOverlay() {
    authOverlay.hidden = true;
    if (state.user) {
      userNameLabel.textContent = state.user.name || state.user.email;
      userBar.hidden = false;
    }
  }

  async function loadWorkspaceData() {
    const [notesRes, tasksRes] = await Promise.all([
      apiFetch("/api/notes"),
      apiFetch("/api/tasks"),
    ]);
    state.notes = notesRes.notes || [];
    state.tasks = tasksRes.tasks || [];
    if (!state.notes.some((n) => n.id === state.activeNoteId)) {
      state.activeNoteId = state.notes[0]?.id || null;
      saveState();
    }
    renderNotes();
    renderTasks();
    renderAnalytics();
  }

  authTabs.forEach((tab) => {
    tab.addEventListener("click", () => setAuthMode(tab.dataset.authMode));
  });

  authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideAuthError();
    authSubmitBtn.disabled = true;
    try {
      const endpoint = authMode === "register" ? "/api/auth/register" : "/api/auth/login";
      const payload = {
        email: authEmailInput.value.trim(),
        password: authPasswordInput.value,
      };
      if (authMode === "register") {
        payload.name = authNameInput.value.trim();
      }
      const { user } = await apiFetch(endpoint, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      state.user = user;
      authForm.reset();
      hideAuthOverlay();
      await loadWorkspaceData();
    } catch (err) {
      showAuthError(err.message || "Authentication failed.");
    } finally {
      authSubmitBtn.disabled = false;
    }
  });

  logoutBtn.addEventListener("click", async () => {
    try {
      await apiFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // ignore
    }
    state.user = null;
    state.notes = [];
    state.tasks = [];
    state.activeNoteId = null;
    renderNotes();
    renderTasks();
    renderAnalytics();
    showAuthOverlay();
  });

  async function bootstrapAuth() {
    const params = new URLSearchParams(window.location.search);
    const authError = params.get("auth_error");
    if (authError) {
      const messages = {
        google_not_configured:
          "Google Sign-In is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to your .env file.",
        google_cancelled: "Google Sign-In was cancelled.",
        google_state_invalid: "Google Sign-In session expired. Please try again.",
        google_token_failed: "Could not complete Google Sign-In. Check your Google OAuth credentials.",
        google_profile_failed: "Could not fetch your Google profile.",
        google_profile_incomplete: "Google account did not provide an email address.",
      };
      showAuthError(messages[authError] || "Google Sign-In failed.");
      window.history.replaceState({}, "", window.location.pathname);
    }

    try {
      const config = await fetch("/api/auth/config").then((r) => r.json());
      if (!config.googleEnabled) {
        googleLoginBtn.title = "Requires GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET in .env";
      }
    } catch {
      // ignore
    }

    try {
      const { user } = await apiFetch("/api/auth/me");
      state.user = user;
      hideAuthOverlay();
      await loadWorkspaceData();
    } catch {
      showAuthOverlay();
    }
  }

  // Initialize
  initTheme();
  applyLayout();
  renderNotes();
  renderTasks();
  renderAnalytics();
  bootstrapAuth();
})();
