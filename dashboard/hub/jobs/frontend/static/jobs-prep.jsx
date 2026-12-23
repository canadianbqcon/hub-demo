/* Jobs · 4 of 5 (React): the prep surface, the interview-stage subsystem: pipeline and process
   steps, interviewers, stories, resumes, and the q&a bank. Ported from jobs-prep.js. Assigns into
   window.JobsUI and declares nothing at top level. Each plain renderX() that cleared and rebuilt a
   list keeps its name and now bumps that list's epoch, which is part of the list's React key. */
(() => {
  const { useRef } = React;
  const U = window.JobsUI;
  const S = U.S;
  const { ExTa, Card, surfaceCls } = U;


  // ── saving a row under a job ───────────────────────────────────────────────────

  const here = (app) => !!S.current && U.same(S.current.id, app.id);
  // the job as it stands now; it may have been read again since the press
  const nowOf = (app) => (here(app) ? S.current : app);
  const listOf = (app, key) => () => { const a = nowOf(app); return a[key] || (a[key] = []); };
  const idle = () => !U.savePending() && !document.activeElement?.matches("input, textarea, [contenteditable]");
  // a refused text edit is drawn back, unless he is in a box
  const redrawList = (name) => () => { if (idle()) S.ep[name] += 1; U.bump(); };

  function patchRow(app, kind, list, row, url, patch, label, shown, back = shown) {
    const id = row.id, was = {};
    for (const k in patch) was[k] = row[k];
    const set = (v) => { const r = list().find((x) => U.same(x.id, id)); if (r) Object.assign(r, v); };
    U.save(app.id, {
      item: U.lane(app, `job-${kind}:${U.keyOf(id)}`), label, url, method: "PATCH", body: patch, again: true,
      apply: () => { set(patch); shown(); }, undo: () => { set(was); back(); },
    });
  }

  function addRow(app, kind, list, url, row, label, shown) {
    const id = window.hubSave.newId(), body = Object.assign({}, row);
    row.id = id;
    U.save(app.id, {
      item: U.lane(app, `job-${kind}:${id}`), label, url, method: "POST", body, makes: id,
      apply: () => { const l = list(); if (!l.includes(row)) l.push(row); shown(); },
      undo: () => { const l = list(), i = l.indexOf(row); if (i >= 0) l.splice(i, 1); shown(); },
      done: (res) => {
        U.numbered(id, res.id);
        for (const k in res) if (!(k in row)) row[k] = res[k];
        row.id = res.id;
        U.bump();
      },
    });
  }

  function removeRow(app, kind, list, row, url, label, shown) {
    U.flushDebounced();  // what he typed in it goes first
    const i = list().indexOf(row), at = () => list().findIndex((x) => U.same(x.id, row.id));
    U.save(app.id, {
      item: U.lane(app, `job-${kind}:${U.keyOf(row.id)}`), label, url, method: "DELETE",
      apply: () => { const j = at(); if (j >= 0) list().splice(j, 1); shown(); },
      undo: () => { if (at() < 0) list().splice(i, 0, row); shown(); },
    });
  }

  const appUrl = (app) => `/jobs/api/applications/${U.real(app.id)}`;

  function patchStep(app, s, patch, shown, back) {
    patchRow(app, "step", listOf(app, "process_steps"), s, `${appUrl(app)}/process-steps/${U.real(s.id)}`, patch,
             `Save step ${s.label || ""}`.trim(), shown, back);
  }
  const drawSteps = (app) => () => { if (here(app)) { renderPipeline(); renderActiveStep(); U.renderRailPipeline(); } };

  // ── data and controllers ───────────────────────────────────────────────────────

  function renderPrep() {
    if (!S.current) return;
    renderPipeline();
    renderActiveStep();
    renderInterviewers();
    renderStories();
    renderResumes();
    renderQa();
    // questions-to-ask textareas (stored as research with category=prep)
    S.ep.prepQ += 1;
    U.bump();
  }

  function prepRow(sub) {
    return ((S.current?.research) || []).find((r) => r.category === "prep" && r.subcategory === sub);
  }

  // the server's own list (stage2.md): the "waiting on you" warning reads the type
  const STEP_TYPES = ["submitted", "screen", "assessment", "interview", "panel", "reference", "offer", "other"];

  function renderPipeline() {
    S.pipeDrawn = true;
    S.ep.pipe += 1;
    U.bump();
  }

  function activeStep() {
    const steps = (S.current?.process_steps) || [];
    if (S.activeStepId) {
      const found = steps.find((s) => U.same(s.id, S.activeStepId));
      if (found) return found;
    }
    return steps.find((s) => s.status !== "complete" && s.status !== "skipped") || steps[0] || null;
  }

  function renderActiveStep() {
    const s = activeStep();
    if (!s) {
      // the notes box of whichever step was drawn last stays, as it did on the plain page
      S.stepView = Object.assign({}, S.stepView, { title: "no active step", meta: "add a step to get started" });
      U.bump();
      return;
    }
    S.activeStepId = s.id;
    S.stepView = { title: s.label || "untitled step", meta: `${s.step_type || "step"} · ${s.status || "pending"}`, step: s };
    S.ep.step += 1;
    U.bump();
  }

  function addProcessStep() {
    const app = S.current;
    if (!app) return Promise.resolve();
    const label = prompt("step label (e.g. 'recruiter screen', 'hiring manager round'):", "");
    if (!label) return Promise.resolve();
    const typed = prompt(`step type (${STEP_TYPES.join(" | ")}). a take-home is an assessment:`, "interview");
    if (typed == null) return Promise.resolve();
    const stepType = typed.trim().toLowerCase() || "interview";
    if (!STEP_TYPES.includes(stepType)) {
      U.toast(`step not added: "${stepType}" is not one of the types`, "alert");
      return Promise.resolve();
    }
    U.flushDebounced();
    const row = { label, step_type: stepType, step_order: (app.process_steps || []).length, status: "pending" };
    addRow(app, "step", listOf(app, "process_steps"), `${appUrl(app)}/process-steps`, row, `Add step ${label}`,
           () => { if (here(app)) { S.activeStepId = row.id; if (!listOf(app, "process_steps")().length) { S.activeStepId = null; S.stepView = null; } drawSteps(app)(); } });
    return Promise.resolve();
  }

  function editStep(s) {
    const newLabel = prompt("rename step:", s.label || "");
    if (newLabel == null) return Promise.resolve();
    U.flushDebounced();
    patchStep(S.current, s, { label: newLabel }, drawSteps(S.current));
    return Promise.resolve();
  }

  function updateActiveStep(status) {
    const s = activeStep();
    if (!s) return Promise.resolve();
    U.flushDebounced();
    patchStep(S.current, s, { status }, drawSteps(S.current));
    return Promise.resolve();
  }

  function renderInterviewers() { S.ep.iv += 1; U.bump(); }

  function addInterviewer() {
    const app = S.current;
    if (!app) return Promise.resolve();
    addRow(app, "iv", listOf(app, "interviewers"), `${appUrl(app)}/interviewers`, { name: "", role: "" }, "Add interviewer", U.bump);
    return Promise.resolve();
  }

  function renderStories() { S.ep.stories += 1; U.bump(); }
  function renderResumes() { S.ep.resumes += 1; U.bump(); }
  function renderQa() { S.ep.qa += 1; U.bump(); }

  function openResumeDialog(isBase) {
    S.dialog = { kind: "resume", isBase };
    U.bump();
  }
  function addBaseResume() { openResumeDialog(true); }
  function addAppResume() {
    if (!S.current) return;
    openResumeDialog(false);
  }

  function cloneQaTemplate() {
    const app = S.current;
    if (!app) return Promise.resolve();
    U.save(app.id, {
      item: U.lane(app, `job-qa-clone:${app.id}`), label: `Clone questions for ${app.company || "job"}`,
      url: `${appUrl(app)}/interview-qa/from-template`, method: "POST", again: true,
      done: (rows) => {
        const list = listOf(app, "interview_qa")();
        for (const r of rows) if (!list.some((x) => U.same(x.id, r.id))) list.push(r);
        if (here(app)) U.bump();
      },
    });
    return Promise.resolve();
  }

  function addQa(data) {
    const app = S.current;
    if (!app) return Promise.resolve();
    addRow(app, "qa", listOf(app, "interview_qa"), `${appUrl(app)}/interview-qa`, Object.assign({}, data), "Add question", U.bump);
    return Promise.resolve();
  }

  // ── components ─────────────────────────────────────────────────────────────────

  // a one-line box the plain page filled once when it built the row; it saves what is in it when
  // the timer fires, so onInput hands over read()
  function LineField({ cls, placeholder, label, value, onInput }) {
    const ref = useRef(null);
    return (
      <input ref={ref} className={cls} type="text" defaultValue={value || ""} placeholder={placeholder} aria-label={label}
             onInput={() => { const el = ref.current; onInput(() => el.value); }} />  /* the element, so a card that moved still saves */
    );
  }

  const keyActivate = (fn) => (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(e); } };

  function PipelineRow() {
    if (!S.pipeDrawn) return <div className="pipe-empty">no steps</div>;
    const steps = (S.current?.process_steps) || [];
    if (!steps.length) return <div className="pipe-empty">no steps</div>;
    return (
      <React.Fragment>
        {steps.map((s, i) => {
          const stat = s.status || "pending";
          const isCurrent = U.same(S.activeStepId, s.id);
          const prevStat = i > 0 ? (steps[i - 1].status || "pending") : null;
          const isFirst = i === 0;
          const isLast = i === steps.length - 1;

          let segL = "pipe-seg seg-l";
          if (isFirst) segL += " ghost";
          else if (prevStat === "complete") segL += " done";

          let segR = "pipe-seg seg-r";
          if (isLast) segR += " ghost";
          else if (stat === "complete") segR += " done";

          const selectStep = () => {
            U.flushDebounced();
            S.activeStepId = s.id;
            renderPipeline();
            renderActiveStep();
          };
          const cycleStatus = (e) => {
            e.stopPropagation();
            const next = stat === "pending" ? "active" : stat === "active" ? "complete" : stat === "complete" ? "skipped" : "pending";
            U.flushDebounced();
            patchStep(S.current, s, { status: next }, drawSteps(S.current));
          };
          // the click rebuilds the row, so the double-click lands on a detached node that React's root
          // listener never sees; a native handler on the node itself fires like the plain page's did
          return (
            <div className={`pipe-step ${stat}${isCurrent ? " current" : ""}`} key={U.keyOf(s.id)} role="button" tabIndex={0}
                 aria-label={`${s.label || `step ${i + 1}`} · ${stat}`}
                 onClick={selectStep} onKeyDown={keyActivate(selectStep)}
                 ref={(n) => { if (n) n.ondblclick = () => editStep(s); }}>
              <div className="pipe-track">
                <div className={segL}></div>
                <div className="pipe-pip" role="button" tabIndex={0} aria-label="cycle step status"
                     onClick={cycleStatus} onKeyDown={keyActivate(cycleStatus)}></div>
                <div className={segR}></div>
              </div>
              <div className="pipe-label">{s.label || `step ${i + 1}`}</div>
              <div className="pipe-meta">{s.step_type || ""}</div>
            </div>
          );
        })}
      </React.Fragment>
    );
  }

  function StepFields() {
    const v = S.stepView;
    if (!v?.step) {
      return <div id="prepStepFields" className="hub-field-hint field-hint">prep fields appear here once a step is selected. field set varies by step type — screen / assessment / interview / panel / reference each have their own prompts.</div>;
    }
    const s = v.step;
    return (
      <div id="prepStepFields" className="hub-field-hint field-hint" key={S.ep.step}>
        <ExTa dynamic surface="prep" value={s.notes} placeholder="notes…" label="step notes"
              onInput={(read) => {
                const app = S.current;
                U.debounce(`step:${U.keyOf(s.id)}`, () => patchStep(app, s, { notes: read() }, () => {},
                                                                 () => { if (here(app) && idle()) renderActiveStep(); }), 800);
              }} />
      </div>
    );
  }

  function Interviewers() {
    const items = (S.current?.interviewers) || [];
    if (!items.length) return <div className="req-empty">none logged</div>;
    const app = S.current;
    const url = (iv) => `${appUrl(app)}/interviewers/${U.real(iv.id)}`;
    const patch = (iv, field, read) => U.debounce(`iv:${U.keyOf(iv.id)}:${field}`, () =>
      patchRow(app, "iv", listOf(app, "interviewers"), iv, url(iv), { [field]: read() }, "Save interviewer", U.bump, redrawList("iv")), 800);
    return (
      <React.Fragment>
        {items.map((iv) => (
          <div className="interviewer-card" key={U.keyOf(iv.id)}>
            <div className="grid-2">
              <LineField cls="field-input" value={iv.name} placeholder="name" label="interviewer name" onInput={(r) => patch(iv, "name", r)} />
              <LineField cls="field-input" value={iv.role} placeholder="role" label="interviewer role" onInput={(r) => patch(iv, "role", r)} />
            </div>
            <LineField cls="field-input" value={iv.linkedin_url} placeholder="linkedin url" label="interviewer linkedin url" onInput={(r) => patch(iv, "linkedin_url", r)} />
            <ExTa dynamic surface="prep" value={iv.notes} placeholder="notes…" label="interviewer notes" onInput={(r) => patch(iv, "notes", r)} />
            <div className="interviewer-foot">
              <button className="hub-btn hub-btn--lg alert sm" type="button"
                      onClick={() => {
                        if (!confirm("delete this interviewer?")) return;
                        removeRow(app, "iv", listOf(app, "interviewers"), iv, url(iv), "Delete interviewer", U.bump);
                      }}>delete</button>
            </div>
          </div>
        ))}
      </React.Fragment>
    );
  }

  // stories — read-only render here; full edit lives in another module
  function Stories() {
    const items = (S.current?.stories) || [];
    if (!items.length) return <div className="req-empty">no stories linked</div>;
    return (
      <React.Fragment>
        {items.map((s, i) => (
          <div className="story-card" key={i}>
            <div className="story-title">{s.title}</div>
            <div className="story-link-notes">{s.link_notes || ""}</div>
          </div>
        ))}
      </React.Fragment>
    );
  }

  function ResumeRow({ r, isBase }) {
    const fileName = String(r.file_path || "").split("/").pop();
    return (
      <div className="resume-row">
        <div className="resume-row-main">
          <div className="resume-row-label" title={r.file_path}>{r.label || fileName}</div>
          <div className="resume-row-meta">{r.variant || "—"}</div>
        </div>
        <div className="resume-row-actions">
        <button className="hub-btn hub-btn--lg sm" type="button" onClick={() => U.revealResume(r.id)}>open in folder</button>
        <a className="hub-btn hub-btn--lg sm" href={`/jobs/api/resumes/${r.id}/download`}>download</a>
        <button className="hub-btn hub-btn--lg alert sm" type="button"
                onClick={() => {
                  const kept = /\/base\//.test(r.file_path || ""); // the server keeps the shared masters
                  if (!confirm(`delete ${r.label || fileName}? ${kept ? "the file stays on disk" : "its file is deleted from disk too"}`)) return;
                  const app = S.current;
                  removeRow(app, "resume", isBase ? () => S.baseResumes : listOf(app, "resumes"), r,
                            `/jobs/api/resumes/${U.real(r.id)}`, `Delete ${r.label || fileName}`, renderResumes);
                }}>delete</button>
        </div>
      </div>
    );
  }

  function ResumeList({ items, empty, isBase }) {
    return (
      <React.Fragment>
        {!items.length ? <div className="req-empty">{empty}</div> : null}
        {items.map((r) => <ResumeRow r={r} isBase={isBase} key={U.keyOf(r.id)} />)}
      </React.Fragment>
    );
  }

  // the register dialog: the plain page read its boxes when "register" was pressed
  function ResumeDialog({ isBase }) {
    const filePath = useRef(null), label = useRef(null), variant = useRef(null), notes = useRef(null);
    return (
      <U.Modal title={isBase ? "register base resume" : "register application resume"} primary="register"
               onPrimary={() => {
                 const body = { file_path: filePath.current.value, label: label.current.value, variant: variant.current.value, notes: notes.current.value };
                 if (!body.file_path) { U.toast("file path required", "alert"); return false; }
                 const app = S.current;
                 const url = isBase ? "/jobs/api/resumes/base" : `${appUrl(app)}/resumes`;
                 addRow(app, "resume", isBase ? () => S.baseResumes || (S.baseResumes = []) : listOf(app, "resumes"), url, body,
                        `Register ${body.label || body.file_path}`, renderResumes);
                 return true;
               }}>
        <div className="hub-field field"><label htmlFor="rsf-path">file path</label>
          <input id="rsf-path" ref={filePath} className="field-input" type="text" placeholder="data/resumes/base/resume-hybrid.docx" aria-label="resume file path" /></div>
        <div className="hub-field field"><label htmlFor="rsf-label">label</label>
          <input id="rsf-label" ref={label} className="field-input" type="text" placeholder="label (e.g. 'hybrid')" aria-label="resume label" /></div>
        <div className="hub-field field"><label htmlFor="rsf-variant">variant</label>
          <input id="rsf-variant" ref={variant} className="field-input" type="text" placeholder="variant (e.g. 'management')" aria-label="resume variant" /></div>
        <div className="hub-field field"><label htmlFor="rsf-notes">notes</label>
          <textarea id="rsf-notes" ref={notes} className="field-textarea" placeholder="notes" aria-label="resume notes"
                    onInput={(e) => { e.target.style.height = "auto"; e.target.style.height = `${e.target.scrollHeight}px`; }} /></div>
      </U.Modal>
    );
  }

  const ORDERED_TYPES = ["intro", "motivation", "behavioral", "situational", "culture", "technical", "curveball", "ask_them"];

  function QaCard({ q }) {
    const app = S.current;
    const url = "/jobs/api/interview-qa/";
    const save = (patch, back) => patchRow(app, "qa", listOf(app, "interview_qa"), q, url + U.real(q.id), patch, "Save question", U.bump, back);
    const patchQ = (field, read) => U.debounce(`qa:${U.keyOf(q.id)}:${field}`, () => save({ [field]: read() }, redrawList("qa")), 800);
    const sel = useRef(null);
    return (
      <div className={`qa-card ${q.question_type || ""}`}>
        <div className="qa-head">
          <span className={`qa-type-pill ${q.question_type || ""}`}>{U.QA_TYPE_LABELS[q.question_type] || q.question_type || "other"}</span>
          <select ref={sel} className="field-input qa-type" aria-label="question type" defaultValue={q.question_type}
                  onChange={() => { U.flushDebounced(); save({ question_type: sel.current.value }, renderQa); }}>
            {Object.entries(U.QA_TYPE_LABELS).map(([k, label]) => <option value={k} key={k}>{label}</option>)}
          </select>
          <button className="hub-btn hub-btn--lg alert sm" type="button"
                  onClick={() => {
                    if (!confirm("delete this question?")) return;
                    removeRow(app, "qa", listOf(app, "interview_qa"), q, url + U.real(q.id), "Delete question", U.bump);
                  }}>delete</button>
        </div>
        <LineField cls="field-input qa-question" value={q.question} placeholder="question…" label="interview question" onInput={(r) => patchQ("question", r)} />
        <ExTa dynamic surface="prep" cls="qa-answer" value={q.answer} placeholder="answer…" label="interview answer" onInput={(r) => patchQ("answer", r)} />
      </div>
    );
  }

  function Qa() {
    const items = (S.current?.interview_qa) || [];
    if (!items.length) return <div className="req-empty">no questions</div>;
    const groups = {};
    for (const q of items) {
      const k = q.question_type || "other";
      groups[k] = groups[k] || [];
      groups[k].push(q);
    }
    const types = ORDERED_TYPES.filter((t) => groups[t]).concat(Object.keys(groups).filter((t) => !ORDERED_TYPES.includes(t)));
    return (
      <React.Fragment>
        {types.map((t) => (
          <React.Fragment key={t}>
            <div className="qa-group-head">{U.QA_TYPE_LABELS[t] || t}</div>
            {groups[t].map((q) => <QaCard q={q} key={U.keyOf(q.id)} />)}
          </React.Fragment>
        ))}
      </React.Fragment>
    );
  }

  function PrepSurface() {
    const sv = S.stepView;
    const ready = S.pipeDrawn;   // the template's own idle text shows until the first draw
    const gap = prepRow("gap"), standout = prepRow("standout");
    return (
      <div className={surfaceCls("prep")} data-surface-body="prep">

        <div className="section hub-plate-card">
          <div className="section-head hub-section-head">
            <span className="section-title hub-section-head-t">Process Pipeline</span>
          </div>
          <div className="pipeline-row" id="pipelineRow" key={S.ep.pipe}><PipelineRow /></div>
          <div className="hub-btn-row">
            <button type="button" className="hub-btn hub-btn--lg" id="btnAddStep" onClick={addProcessStep}>+ step</button>
          </div>
        </div>

        <div className="section" id="prepActiveStepBlock">
          <div className="prep-block-head">
            <span className={`prep-step-title${sv ? "" : " placeholder"}`} id="prepStepTitle">{sv ? sv.title : "no active step"}</span>
            <span className="prep-step-meta" id="prepStepMeta">{sv ? sv.meta : "no step selected"}</span>
          </div>
          <StepFields />
        </div>

        <Card title="questions to ask">
          <div className="questions-block">
            <div>
              <div className="questions-subhead">
                <span className="questions-subhead-l">gap-driven · from research</span>
              </div>
              <ExTa id="prepQuestionsGap" surface="prep" style={{ marginTop: "8px" }} value={gap ? gap.content : ""} epoch={S.ep.prepQ}
                    placeholder="questions about things research didn't tell you — comp specifics, progression, etc."
                    label="questions gap-driven from research"
                    onInput={(read) => U.debounce("prep:gap", () => U.saveResearch("prep", "gap", read()), 800)} />
            </div>
            <div>
              <div className="questions-subhead">
                <span className="questions-subhead-l">stand-out · depth + curiosity</span>
              </div>
              <ExTa id="prepQuestionsStandout" surface="prep" style={{ marginTop: "8px" }} value={standout ? standout.content : ""} epoch={S.ep.prepQ}
                    placeholder="questions that show deep understanding of the role and curiosity about the work"
                    label="questions stand-out depth and curiosity"
                    onInput={(read) => U.debounce("prep:standout", () => U.saveResearch("prep", "standout", read()), 800)} />
            </div>
          </div>
        </Card>

        <Card title="interviewers">
          <div id="interviewersList" key={S.ep.iv}>{ready ? <Interviewers /> : null}</div>
          <div className="hub-btn-row">
            <button type="button" className="hub-btn hub-btn--lg" id="btnAddInterviewer" onClick={addInterviewer}>+ interviewer</button>
          </div>
        </Card>

        <Card title="resumes">
          <div className="section" style={{ gap: "var(--s-2)" }}>
            <div className="section-head hub-section-head">
              <span className="section-title hub-section-head-t">Base templates</span>
            </div>
            <div id="resumesBase" key={`b${S.ep.resumes}`}>
              {ready ? <ResumeList items={S.baseResumes || []} empty="no base resumes registered" isBase={true} /> : null}
            </div>
            <div className="hub-btn-row">
              <button type="button" className="hub-btn hub-btn--lg" id="btnAddResumeBase" onClick={addBaseResume}>+ register base resume</button>
            </div>
          </div>
          <div className="section" style={{ gap: "var(--s-2)", marginTop: "var(--s-3)" }}>
            <div className="section-head hub-section-head">
              <span className="section-title hub-section-head-t">Tailored for this app</span>
            </div>
            <div id="resumesApp" key={`a${S.ep.resumes}`}>
              {ready ? <ResumeList items={(S.current?.resumes) || []} empty="no application-specific resumes yet" isBase={false} /> : null}
            </div>
            <div className="hub-btn-row">
              <button type="button" className="hub-btn hub-btn--lg" id="btnAddResumeApp" onClick={addAppResume}>+ register tailored resume</button>
            </div>
          </div>
        </Card>

        <Card title="interview Q&A">
          <div id="qaList" key={S.ep.qa}>{ready ? <Qa /> : null}</div>
          <div className="hub-btn-row">
            <button type="button" className="hub-btn hub-btn--lg" id="btnCloneQaTemplate" onClick={cloneQaTemplate}>↻ clone from template</button>
            <button type="button" className="hub-btn hub-btn--lg" id="btnAddQa" onClick={() => addQa({ question_type: "behavioral", question: "" })}>+ add question</button>
          </div>
        </Card>

        <Card title="stories — primed for this step">
          <div id="storiesList" key={S.ep.stories}>{ready ? <Stories /> : null}</div>
        </Card>

        <div className="section">
          <div className="hub-btn-row">
            <button type="button" className="hub-btn hub-btn--lg hub-btn--accent" id="btnMarkStepComplete" onClick={() => updateActiveStep("complete")}>→ mark step complete</button>
            <button type="button" className="hub-btn hub-btn--lg" id="btnSkipStep" onClick={() => updateActiveStep("skipped")}>skip this step</button>
          </div>
        </div>
      </div>
    );
  }

  Object.assign(U, { PrepSurface, ResumeDialog, renderPrep });
})();
