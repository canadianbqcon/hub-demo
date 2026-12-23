/* tasks panel — reads/writes wiki/notes/claude-work-planner*.md via hub API */

const { useState: tasksUseState, useEffect: tasksUseEffect, useRef: tasksUseRef } = React;

const GROUPS = [
  { label: "life",    sections: ["general", "personal", "work"] },
  { label: "systems", sections: ["setup & workflow", "vault", "sorting"] },
  { label: "build",   sections: ["dashboard", "claude code & skills"] },
  { label: "horizon", sections: ["travel", "explore"] },
];

const ALL_SECTIONS = GROUPS.flatMap((g) => g.sections);

const NO_TASKS = [];
const FIRST_ROWS = 60; // finished rows drawn with the press; all 650 at once took 150 ms (2026-12-23)
const SCHEDULED = "scheduled"; // synthetic top section holding every timed task

// Urgency triage chip: a single field with two states. `critical` = must-do,
// `quickwin` = high value-to-effort. Anything else = no chip.
const URGENCY_LABEL = { critical: "critical", quickwin: "quick win" };
const URGENCY_OPTIONS = [
  { v: "", label: "none" },
  { v: "critical", label: "critical" },
  { v: "quickwin", label: "quick win" },
];

// Input pip: how much of Sam a task needs before Claude can finish it.
// green = zero questions (the /burn tasks auto-queue), yellow = up to 3, red = full
// back-and-forth. Untriaged rows render a hollow pip so a miss stays visible.
const INPUT_LABEL = {
  none: "no input needed — Claude can finish this alone",
  low: "low input — up to 3 questions",
  high: "hands-on — needs full back-and-forth",
};
const INPUT_OPTIONS = [
  { v: "none", label: "none" },
  { v: "low", label: "low" },
  { v: "high", label: "high" },
  { v: "", label: "untriaged" },
];

// A long-stale overdue item reads identically loud as one that just slipped —
// same red, same weight — which trains the eye to tune out the color entirely.
// Past this many days overdue, the chip drops to a muted "stale" treatment
// instead of full alarm red (home critique P2: overdue triage).
const STALE_OVERDUE_DAYS = 30;

// Live time-remaining for a countdown target (ISO local datetime from the API).
// Granularity is days + hours per the chip spec; under an hour collapses to
// "<1h", a passed target reads "overdue" (with elapsed days once it's been a
// day or more, so a 2-day slip and a 4-month one don't look the same).
function countdownParts(target, now) {
  const ms = new Date(target).getTime();
  if (Number.isNaN(ms)) return null;
  const diff = ms - now;
  if (diff <= 0) {
    const overdueDays = Math.floor(-diff / 86400000);
    const stale = overdueDays >= STALE_OVERDUE_DAYS;
    const text = overdueDays >= 1 ? `${overdueDays}d overdue` : "overdue";
    return { text, overdue: true, stale };
  }
  const totalHours = diff / 3600000;
  const days = Math.floor(totalHours / 24);
  const hours = Math.floor(totalHours % 24);
  let text;
  if (days >= 1) text = `${days}d ${hours}h`;
  else if (totalHours >= 1) text = `${hours}h`;
  else {
    // inside the final hour, a real ticking m:ss countdown
    const mins = Math.floor(diff / 60000);
    const secs = Math.floor((diff % 60000) / 1000);
    text = `${mins}:${String(secs).padStart(2, "0")}`;
  }
  return { text, overdue: false };
}

function TaskEditModal({ task, source, onRefresh, onClose }) {
  const [name, setName] = tasksUseState(task.name);
  const [urgency, setUrgency] = tasksUseState(task.urgency || "");
  const [inputLevel, setInputLevel] = tasksUseState(task.input_level || "");
  const [group, setGroup] = tasksUseState(task.group_label || "");
  const [desc, setDesc] = tasksUseState(task.description || "");

  function save() {
    const trimmed = name.trim();
    if (!trimmed) return;
    const to = { name: trimmed, description: desc.trim(), urgency, input_level: inputLevel, group_label: group.trim() };
    const put = (rows) => {
      const was = rows.find((t) => t.id === task.id);
      if (!was) return rows;
      const now = { ...was, ...to };
      return (was.group_label || "") === to.group_label ? rows.map((t) => (t === was ? now : t)) : homePut(rows.filter((t) => t !== was), now);
    };
    homeSave({ item: `task:${task.id}`, label: `Edit ${task.name}`, url: "/api/tasks/update", body: { id: task.id, ...to, source }, again: true, onRefresh,
      draw: { tasks: put, completed: put } });
    onClose();
  }

  const dref = useDialogA11y(onClose);

  return (
    <div className="task-modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="task-modal" ref={dref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="edit task">
        <div className="task-modal-label">edit task</div>
        {/* no autoFocus here — it's the first focusable control in the dialog,
            so useDialogA11y's own mount effect (dref, above) already focuses it */}
        <input
          className="task-edit-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && save()}
        />
        <textarea
          className="task-edit-textarea"
          value={desc}
          onChange={(e) => setDesc(e.target.value)}
          placeholder="description (optional)"
        />
        <input
          className="task-edit-input task-edit-group"
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          placeholder="group (optional) — tasks sharing a group cluster together"
        />
        <div className="task-modal-sub">input needed from you</div>
        <div className="task-urgency-row">
          {INPUT_OPTIONS.map((o) => (
            <button type="button"
              key={o.v || "untriaged"}
              className={`task-urgency-opt${inputLevel === o.v ? " on" : ""}`}
              onClick={() => setInputLevel(o.v)}
              title={INPUT_LABEL[o.v] || "not triaged yet"}
            >
              <span className={`task-input-pip ${o.v || "untriaged"}`} />
              {o.label}
            </button>
          ))}
        </div>
        <div className="task-modal-sub">urgency</div>
        <div className="task-urgency-row">
          {URGENCY_OPTIONS.map((o) => (
            <button type="button"
              key={o.v}
              className={`task-urgency-opt${urgency === o.v ? " on" : ""}${o.v ? ` ${o.v}` : ""}`}
              onClick={() => setUrgency(o.v)}
            >
              {o.label}
            </button>
          ))}
        </div>
        <div className="task-edit-actions">
          <button type="button" className="task-edit-save" onClick={save}>save</button>
          <button type="button" className="task-edit-cancel" onClick={onClose}>cancel</button>
        </div>
      </div>
    </div>
  );
}

// How many rows fall under each key.
function countBy(rows, keyFn) {
  const m = {};
  for (const t of rows) {
    const k = keyFn(t);
    if (k) m[k] = (m[k] || 0) + 1;
  }
  return m;
}

function Tasks({ initial, done: doneSent, hideDueThrough, hideHead, title, narrow, onTasks, onView, onRefresh }) {
  const [read, setCompleted] = tasksUseState(null); // read when its tab opens: null is not read yet, false could not be read

  // the lists the Hub sent, with the presses it has not answered yet laid over them (homeSave in Schedule.jsx)
  const tasks = useHomeList("tasks", initial || NO_TASKS), done = useHomeList("counts", doneSent), completed = useHomeList("completed", read);
  tasksUseEffect(() => { if (onTasks) onTasks(tasks); }, [tasks]); // Planner counts from the live list

  // Today's due/scheduled tasks live in the today zone (right column cap), so the
  // backlog panel hides active tasks due today or earlier — otherwise they'd
  // double-list. Completed tasks are unaffected (the completed tab stays a full
  // historical record). Falls back to the full list when no hideDueThrough is set.
  // `narrow` (Home's collapsed planner) is applied at render to the active tab's rows only, so
  // state holds the full list, a refetch keeps the view narrowed, and progress counts stay whole.
  const BL = window.BriefingLogic;
  const activeTasks = (hideDueThrough && BL)
    ? tasks.filter((t) => !(t.due_target && BL.taskDay(t) <= hideDueThrough))
    : tasks;
  const activeShown = narrow ? narrow(activeTasks) : activeTasks;

  const [tab, setTab] = tasksUseState("active");
  tasksUseEffect(() => {
    if (tab !== "completed") return;
    return hubRead("/api/tasks/completed", (d, { kept }) => setCompleted((was) => (was && (kept || !d) ? was : d || false)));
  }, [tab, doneSent]);
  const [drawn, setDrawn] = tasksUseState(FIRST_ROWS); // finished rows on the page so far
  const [selected, setSelected] = tasksUseState(new Set());
  const [ddOpen, setDdOpen] = tasksUseState(false);
  const [expanded, setExpanded] = tasksUseState(new Set());
  const [collapsedSecs, setCollapsedSecs] = tasksUseState(new Set());
  const [collapsedGroups, setCollapsedGroups] = tasksUseState(new Set());
  const [modalTask, setModalTask] = tasksUseState(null);
  const [now, setNow] = tasksUseState(() => Date.now());
  const ddRef = tasksUseRef(null);

  // Tick the countdown chips. A self-scheduling timer picks its own cadence: 1s
  // while any active task is inside its final hour (so the m:ss countdown moves
  // in real time), 30s otherwise (days/hours barely change — no reason to churn
  // re-renders all day in an always-open tab).
  tasksUseEffect(() => {
    let timer;
    const tick = () => {
      const t = Date.now();
      if (!document.hidden) setNow(t);
      const subHour = activeTasks.some((task) => {
        if (task.done || !task.due_target) return false;
        const diff = new Date(task.due_target).getTime() - t;
        return diff > 0 && diff < 3600000;
      });
      timer = setTimeout(tick, subHour ? 1000 : 30000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [tasks, hideDueThrough]);

  function toggleExpanded(id) {
    setExpanded((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  function toggleCollapsed(setFn, key) {
    setFn((prev) => {
      const next = new Set(prev);
      next.has(key) ? next.delete(key) : next.add(key);
      return next;
    });
  }

  tasksUseEffect(() => {
    if (!ddOpen) return;
    const handler = (e) => {
      if (ddRef.current && !ddRef.current.contains(e.target)) setDdOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [ddOpen]);

  const sectionCount = (sec) => progress(secOpen, sec).total;

  tasksUseEffect(() => { if (onView) onView({ tab, selected }); }, [tab, selected]); // Planner's toggle follows the tab and section filter
  const visibleTasks = (tab === "active" ? activeShown : completed || []).filter(
    (t) => selected.size === 0 || selected.has(t.section)
  );

  // progress totals span active + completed regardless of the section filter, so
  // a header reads "1/3 done" even when the done ones live on the other tab.
  // The done half is counted by the server (tasks.done_counts), under the same keys.
  const secOpen = countBy(activeTasks, (t) => t.section);
  const groupOpen = countBy(activeTasks, (t) =>
    t.group_label ? `${t.section}::${t.group_label}` : null
  );
  const progress = (open, key) => ({ done: done[key] || 0, total: (open[key] || 0) + (done[key] || 0) });

  const ddLabel =
    selected.size === 0
      ? "all sections"
      : selected.size === 1
      ? [...selected][0]
      : `${selected.size} sections`;

  function toggleSection(sec) {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(sec) ? next.delete(sec) : next.add(sec);
      return next;
    });
  }

  const handleComplete = (t) => homeTick(t.id, true, { task: t, onRefresh });
  const handleReopen = (t) => homeTick(t.id, false, { task: t, onRefresh });

  const activeCount = activeShown.length;
  const doneCount = Object.entries(done).reduce((n, [key, v]) => (key.includes("::") ? n : n + v), 0);
  const source = tab === "completed" ? "completed" : "active";

  // Section blocks to render, top-down. On the active tab every task with a due
  // date (anything carrying a countdown chip — timed events and all-day
  // deadlines alike) is pulled into a synthetic "scheduled" section at the top,
  // sorted soonest-due first, and removed from its normal section. The completed
  // tab keeps the plain section grouping (a countdown on a done task is moot).
  const groupTimed = tab === "active";
  const timedItems = groupTimed
    ? visibleTasks
        .filter((t) => t.due_target)
        .slice()
        .sort((a, b) => new Date(a.due_target).getTime() - new Date(b.due_target).getTime())
    : [];
  const sectionPool = groupTimed ? visibleTasks.filter((t) => !t.due_target) : visibleTasks;
  const blocks = [
    ...(timedItems.length ? [{ sec: SCHEDULED, items: timedItems }] : []),
    ...ALL_SECTIONS
      .map((sec) => ({ sec, items: sectionPool.filter((t) => t.section === sec) }))
      .filter(({ items }) => items.length > 0),
  ];

  // The finished tab opens on its first rows and the rest follow while the page is idle.
  let room = tab === "completed" ? drawn : Infinity;
  const shown = blocks.map((b) => {
    const items = b.items.slice(0, room);
    room -= items.length;
    return { ...b, items };
  }).filter((b) => b.items.length);
  const cut = tab === "completed" && blocks.reduce((n, b) => n + b.items.length, 0) > drawn;
  tasksUseEffect(() => {
    if (!cut) return;
    const id = setTimeout(() => React.startTransition(() => setDrawn((n) => n + 100)), 60);
    return () => clearTimeout(id);
  }, [cut, drawn]);

  // One task row. Shared by grouped and ungrouped rendering.
  function renderTask(t) {
    const isExpanded = expanded.has(t.id);
    const cd = (!t.done && t.due_target) ? countdownParts(t.due_target, now) : null;
    const uLabel = URGENCY_LABEL[t.urgency];
    return (
      <div key={t.id} className="task-item">
        <div className={`task-row${t.done ? " done" : ""}${isExpanded ? " open" : ""}`}>
          <button type="button"
            className="task-check"
            onClick={() => t.done ? handleReopen(t) : handleComplete(t)}
            title={t.done ? "reopen" : "complete"}
          >
            {t.done ? "✓" : ""}
          </button>
          {t.done
            ? <span className="task-input-slot" />
            : <span
                className={`task-input-pip ${t.input_level || "untriaged"}`}
                role="img"
                title={INPUT_LABEL[t.input_level] || "not triaged yet"}
                aria-label={INPUT_LABEL[t.input_level] || "not triaged yet"}
              />}
          <span
            className="task-name"
            onClick={() => toggleExpanded(t.id)}
            role="button"
            tabIndex={0}
            aria-expanded={isExpanded}
            onKeyDown={(e) => {
              if (e.key === "Enter") toggleExpanded(t.id);
              else if (e.key === " ") { e.preventDefault(); toggleExpanded(t.id); }
            }}
          >
            {t.name}
          </span>
          {uLabel && !t.done
            ? <span className={`task-urgency-chip ${t.urgency}`} title={`${uLabel} priority`}>{uLabel}</span>
            : <span className="task-urgency-slot" />}
          {cd
            ? <span
                className={`task-time-chip${cd.overdue ? " overdue" : ""}${cd.stale ? " stale" : ""}`}
                title={cd.stale ? "overdue for a long time — consider archiving" : "time remaining"}
              >{cd.text}</span>
            : <span className="task-time-slot" />}
        </div>
        <HubCollapse open={isExpanded}>
          <div className="task-detail">
            <div className="task-detail-head">
              <span>
                {t.description
                  ? t.description
                  : <span className="task-detail-empty">no details yet</span>}
              </span>
              <button type="button" className="task-edit-btn" onClick={() => setModalTask(t)}>
                edit
              </button>
            </div>
          </div>
        </HubCollapse>
      </div>
    );
  }

  // Render a section's items, clustering by group_label. The API already sorts
  // items so ungrouped come first and each group's tasks are contiguous.
  function renderSectionBody(sec, items) {
    const out = [];
    let run = [];   // current contiguous run of ungrouped tasks
    let curGroup = null;
    let groupRun = [];

    const flushUngrouped = () => {
      run.forEach((t) => { out.push(renderTask(t)); });
      run = [];
    };
    const flushGroup = () => {
      if (curGroup == null) return;
      const key = `${sec}::${curGroup}`;
      const collapsed = collapsedGroups.has(key);
      const p = progress(groupOpen, key);
      const items = groupRun;
      out.push(
        <div key={`g:${key}`} className="task-group">
          <button
            type="button"
            className="task-group-head"
            onClick={() => toggleCollapsed(setCollapsedGroups, key)}
            aria-expanded={!collapsed}
          >
            <span className="task-group-caret">{collapsed ? "▸" : "▾"}</span>
            <span className="task-group-name">{curGroup}</span>
            <span className="task-group-count">{p.done}/{p.total}</span>
          </button>
          <HubCollapse open={!collapsed}>{items.map((t) => renderTask(t))}</HubCollapse>
        </div>
      );
      curGroup = null;
      groupRun = [];
    };

    for (const t of items) {
      const g = t.group_label || "";
      if (!g) { flushGroup(); run.push(t); continue; }
      // grouped task
      flushUngrouped();
      if (g !== curGroup) { flushGroup(); curGroup = g; }
      groupRun.push(t);
    }
    flushUngrouped();
    flushGroup();
    return out;
  }

  return (
    <div className="panel flex">
      {modalTask && (
        <TaskEditModal
          task={modalTask}
          source={source}
          onRefresh={onRefresh}
          onClose={() => setModalTask(null)}
        />
      )}

      {!hideHead && (
        <div className="panel-head">
          <h2 className="panel-title">{title || "tasks"}</h2>
          {!title ? <span className="panel-meta">planner.md</span> : null}
        </div>
      )}

      <div className="task-tabs">
        <button type="button"
          className={`task-tab${tab === "active" ? " active" : ""}`}
          onClick={() => setTab("active")}
        >
          active <span className="task-tab-count">{activeCount}</span>
        </button>
        <button type="button"
          className={`task-tab${tab === "completed" ? " active" : ""}`}
          onClick={() => { setDrawn(FIRST_ROWS); setTab("completed"); }}
        >
          completed <span className="task-tab-count">{doneCount}</span>
        </button>
      </div>

      <div className="task-dd-wrap" ref={ddRef}>
        <button type="button" className="task-dd-trigger" onClick={() => setDdOpen((v) => !v)}>
          <span className="task-dd-label">{ddLabel}</span>
          <span className="task-dd-arrow" aria-hidden="true">
            <svg aria-hidden="true" viewBox="0 0 10 14" width="8" height="12"><path d="M2 5l3-3 3 3M2 9l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </span>
        </button>

        <HubCollapse open={ddOpen} float>
          <div className="task-dd-menu">
            {GROUPS.map((g) => (
              <div key={g.label} className="task-dd-group">
                <div className="task-dd-group-head">{g.label}</div>
                {g.sections.map((sec) => {
                  const checked = selected.has(sec);
                  return (
                    <label key={sec} className={`task-dd-row${checked ? " checked" : ""}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSection(sec)}
                      />
                      <span className="task-dd-sec">{sec}</span>
                      <span className="task-dd-n">{sectionCount(sec)}</span>
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        </HubCollapse>
      </div>

      <div className="panel-body scroll">
        <div className="task-list">
          {visibleTasks.length === 0 && (
            <div className="task-empty">{narrow && tab === "active" && activeTasks.some((t) => selected.size === 0 || selected.has(t.section)) ? "nothing critical or due soon" : tab === "active" || completed ? "no tasks" : completed === null ? "loading" : "couldn't load the finished tasks"}</div>
          )}
          {shown.map(({ sec, items }) => {
            const isScheduled = sec === SCHEDULED;
            const secCollapsed = collapsedSecs.has(sec);
            const p = isScheduled ? null : progress(secOpen, sec);
            return (
              <div key={sec} className="task-section">
                <button
                  type="button"
                  className="task-section-head"
                  onClick={() => toggleCollapsed(setCollapsedSecs, sec)}
                  aria-expanded={!secCollapsed}
                >
                  <span className="task-section-caret">{secCollapsed ? "▸" : "▾"}</span>
                  <span className="task-section-name">{sec}</span>
                  {p
                    ? <span className="task-section-count">{p.done}/{p.total}</span>
                    : <span className="task-section-count">{items.length}</span>}
                </button>
                <HubCollapse open={!secCollapsed}>
                  {isScheduled
                    ? items.map((t) => renderTask(t))
                    : renderSectionBody(sec, items)}
                </HubCollapse>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

Object.assign(window, { Tasks });

// Home's planner opens collapsed (picked "Inset grouped lists", 2026-12-09): critical tasks and
// tasks due after today within 7 days; due-today-and-earlier sit in the hero's due rows.
function plannerSplit(tasks, todayIso, hide = true) {
  const BL = window.BriefingLogic;
  const d = new Date(`${todayIso}T12:00:00`);
  d.setDate(d.getDate() + 7);
  const until = BL.localDayString(d);
  const day = (t) => (t.due_target ? BL.taskDay(t) : null);
  const rest = hide ? tasks.filter((t) => !(day(t) && day(t) <= todayIso)) : tasks; // due-today-and-earlier sit in the hero while today is shown
  const few = rest.filter((t) => t.urgency === "critical" || (day(t) && day(t) <= until));
  return { few, total: rest.length };
}

// biome-ignore lint/correctness/noUnusedVariables: shared global; App.jsx renders <Planner>
function Planner({ tasks, done, todayIso, showingToday = true, onRefresh }) {
  const [all, setAll] = tasksUseState(false);
  const [live, setLive] = tasksUseState(tasks); // Tasks' own list, so a complete inside it updates the count
  tasksUseEffect(() => setLive(tasks), [tasks]);
  const [v, setV] = tasksUseState({ tab: "active", selected: new Set() });
  const inView = (t) => v.selected.size === 0 || v.selected.has(t.section);
  const { few, total } = React.useMemo(() => plannerSplit(live.filter(inView), todayIso, showingToday), [live, todayIso, showingToday, v]);
  const narrow = React.useCallback((xs) => plannerSplit(xs, todayIso, showingToday).few, [todayIso, showingToday]);
  return (
    <>
      <Tasks initial={tasks} done={done} narrow={all ? null : narrow}
        hideDueThrough={showingToday ? todayIso : null} title="planner" onTasks={setLive} onView={setV} onRefresh={onRefresh} />
      {v.tab === "active" && few.length < total && <button type="button" className="hub-btn planner-more" onClick={() => setAll(!all)} aria-expanded={all}>
        {all ? `show ${few.length} soon and critical` : `show all ${total}`}
      </button>}
    </>
  );
}
