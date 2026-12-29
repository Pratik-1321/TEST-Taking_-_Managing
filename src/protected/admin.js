const state = {
  view: 'tests',
  mentor: window.__MENTOR_USER || null,
  tests: [],
  results: [],
  lanUrls: [],
  selectedTestCode: null,
  selectedResultId: null,
  currentResult: null,
  dataFiles: [],
  uploadedFile: null,
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateUpper(iso) {
  const d = iso ? new Date(iso) : new Date();
  return d
    .toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    .toUpperCase();
}

function getStudentShareUrl(code) {
  const origin = window.location.origin;
  return `${origin}/test/${encodeURIComponent(code)}`;
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  if (res.status === 401) {
    window.location.reload();
    throw new Error('Session expired. Please sign in again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function switchView(view) {
  state.view = view;
  $$('.nav-tab[data-view]').forEach((btn) => btn.classList.toggle('active', btn.dataset.view === view));
  $('#view-tests').classList.toggle('hidden', view !== 'tests');
  $('#view-results').classList.toggle('hidden', view !== 'results');

  if (view === 'results') {
    loadResultsList().then(() => {
      if (!state.selectedResultId && state.results.length > 0) {
        state.selectedResultId = state.results[0].id;
      }
      renderTestSelectOptions();
      loadClassResult();
    });
  }
}

async function loadResultsList() {
  const resData = await api('/api/results');
  state.results = resData.results || [];
  if (state.selectedResultId && !state.results.some((r) => r.id === state.selectedResultId)) {
    state.selectedResultId = null;
  }
  if (!state.selectedResultId && state.results.length > 0) {
    state.selectedResultId = state.results[0].id;
  }
}

async function loadTests() {
  const [data, resData] = await Promise.all([api('/api/tests'), api('/api/results')]);
  state.tests = data.tests || [];
  state.results = resData.results || [];
  state.lanUrls = data.lanUrls || [];

  if (!state.selectedTestCode && state.tests.length > 0) {
    state.selectedTestCode = state.tests[0].code;
  }
  if (state.selectedResultId && !state.results.some((r) => r.id === state.selectedResultId)) {
    state.selectedResultId = null;
  }
  if (!state.selectedResultId && state.results.length > 0) {
    state.selectedResultId = state.results[0].id;
  }

  renderLanNotice();
  renderTestsGrid();
  renderTestSelectOptions();
}

function renderLanNotice() {
  const box = $('#lanNotice');
  if (state.lanUrls.length > 0) {
    box.classList.remove('hidden');
    box.innerHTML = `<strong>Shareable Network URL:</strong> Students on your Wi-Fi / LAN can also open tests via <code>${escapeHtml(state.lanUrls[0])}/test/&lt;CODE&gt;</code> (in addition to <code>${escapeHtml(window.location.origin)}</code>).`;
  } else {
    box.classList.add('hidden');
  }
}

function renderTestsGrid() {
  const grid = $('#testsGrid');
  if (state.tests.length === 0) {
    grid.innerHTML = `
      <div class="cr-panel" style="grid-column:1/-1;text-align:center;padding:36px;">
        <h3 style="margin:0 0 8px;color:var(--navy);">No tests generated yet</h3>
        <p class="section-sub" style="margin-bottom:16px;">Click "+ Generate Test" to build a test from Vocab_Test3.</p>
      </div>`;
    return;
  }

  grid.innerHTML = state.tests
    .map((t) => {
      const shareUrl = getStudentShareUrl(t.code);
      const isActive = t.status === 'active';
      return `
        <article class="test-card">
          <div class="test-card-top">
            <div>
              <h3 class="test-card-title">${escapeHtml(t.title)}</h3>
              <p class="test-card-sub">${escapeHtml(t.subtitle || 'Practice Test')}</p>
            </div>
            <span class="pill ${isActive ? 'pill-active' : 'pill-closed'}">${isActive ? 'Active' : 'Closed'}</span>
          </div>

          <div class="test-meta-row">
            <span class="meta-chip">${t.questionCount} Q · ${t.maxScore} marks</span>
            <span class="meta-chip">${t.durationMinutes} min</span>
            <span class="meta-chip">+${t.positiveMarks} / −${t.negativeMarks}</span>
            ${t.accessCode ? `<span class="meta-chip">Code: ${escapeHtml(t.accessCode)}</span>` : '<span class="meta-chip">Open Access</span>'}
            <span class="meta-chip">Batch: ${escapeHtml(t.batch || 'Any')}</span>
            ${state.mentor?.role === 'admin' && t.createdByUsername ? `<span class="meta-chip">Mentor: ${escapeHtml(t.createdByUsername)}</span>` : ''}
          </div>

          <div class="test-stats-strip">
            <div>
              <div class="test-stat-val">${t.submissionCount}</div>
              <div class="test-stat-lbl">Appeared</div>
            </div>
            <div>
              <div class="test-stat-val">${t.avgScore !== null ? t.avgScore : '—'}</div>
              <div class="test-stat-lbl">Class Avg</div>
            </div>
            <div>
              <div class="test-stat-val">${t.highestScore !== null ? t.highestScore : '—'}</div>
              <div class="test-stat-lbl">Highest</div>
            </div>
          </div>

          <div class="share-box">
            <span class="share-url" title="${escapeHtml(shareUrl)}">${escapeHtml(shareUrl)}</span>
            <div style="display:flex;gap:6px;flex-shrink:0;">
              <button class="btn btn-outline btn-sm" data-copy-url="${escapeHtml(shareUrl)}">Copy Link</button>
              <a class="btn btn-navy btn-sm" href="${escapeHtml(shareUrl)}" target="_blank" rel="noopener">Open</a>
            </div>
          </div>

          <div class="test-card-actions">
            <button class="btn btn-gold btn-sm" data-view-result="${escapeHtml(t.code)}">View Class Result</button>
            <button class="btn btn-outline btn-sm" data-toggle-status="${escapeHtml(t.code)}" data-next-status="${isActive ? 'closed' : 'active'}">
              ${isActive ? 'Close Test' : 'Reopen Test'}
            </button>
            <button class="btn btn-danger btn-sm" data-delete-test="${escapeHtml(t.code)}">Delete</button>
          </div>
        </article>`;
    })
    .join('');

  grid.querySelectorAll('[data-copy-url]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const url = btn.dataset.copyUrl;
      await navigator.clipboard.writeText(url).catch(() => {});
      const prev = btn.textContent;
      btn.textContent = 'Copied!';
      setTimeout(() => (btn.textContent = prev), 1400);
    });
  });

  grid.querySelectorAll('[data-view-result]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.dataset.viewResult;
      state.selectedTestCode = code;
      const match = state.results.find((r) => r.code === code && !r.isTestDeleted) || state.results.find((r) => r.code === code);
      state.selectedResultId = match ? match.id : null;
      switchView('results');
    });
  });

  grid.querySelectorAll('[data-toggle-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/tests/${encodeURIComponent(btn.dataset.toggleStatus)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: btn.dataset.nextStatus }),
      });
      await loadTests();
    });
  });

  grid.querySelectorAll('[data-delete-test]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const code = btn.dataset.deleteTest;
      if (!confirm(`Delete test "${code}"?\nIts saved Class Results will remain preserved.`)) return;
      await api(`/api/tests/${encodeURIComponent(code)}`, { method: 'DELETE' });
      if (state.selectedTestCode === code) state.selectedTestCode = null;
      await loadTests();
    });
  });
}

function renderTestSelectOptions() {
  const sel = $('#resultTestSelect');
  sel.innerHTML = state.results
    .map(
      (r) =>
        `<option value="${r.id}" ${r.id === state.selectedResultId ? 'selected' : ''}>${escapeHtml(r.title)} (${r.submissionCount} submitted${r.isTestDeleted ? ' · Test Deleted' : ''})</option>`
    )
    .join('');
}

async function loadClassResult() {
  const container = $('#classResultContainer');
  await loadResultsList();
  renderTestSelectOptions();
  if (!state.selectedResultId) {
    state.currentResult = null;
    $('#btnDeleteResult').disabled = true;
    $('#btnCopyShareFromResult').disabled = true;
    container.innerHTML = '<div class="cr-panel"><p>No class results available.</p></div>';
    return;
  }

  const data = await api(`/api/results/${state.selectedResultId}`);
  state.currentResult = data;
  $('#btnDeleteResult').disabled = false;
  $('#btnCopyShareFromResult').disabled = Boolean(data.test?.isTestDeleted);
  $('#btnCopyShareFromResult').title = data.test?.isTestDeleted ? 'Original test was deleted' : '';
  renderClassResult(data);
}

function computeInsightBanner(summary, test) {
  if (summary.totalStudents === 0) {
    return {
      ratio: '0 / 0',
      text: 'No student submissions yet. Share the test link with students to see live class analytics here.',
    };
  }
  const acc = summary.avgAccuracy;
  let ratio = `${acc}%`;
  if (acc >= 72 && acc <= 78) ratio = '3 in 4';
  else if (acc >= 64 && acc < 72) ratio = '2 in 3';
  else if (acc >= 48 && acc <= 55) ratio = '1 in 2';
  else if (acc >= 79 && acc <= 85) ratio = '4 in 5';

  const attemptRatio = test.questionCount > 0 ? summary.avgAttempted / test.questionCount : 0;
  const attemptNote =
    attemptRatio >= 0.7
      ? 'most of the paper was attempted. Next step: speed on the tougher questions.'
      : 'students played selectively. Next step: build confidence and pacing to attempt more questions.';

  return {
    ratio,
    text: `attempted answers were <strong>right</strong>, and ${attemptNote}`,
  };
}

function renderPodiumCard(student, slotRank, test) {
  if (!student) {
    return `
      <div class="podium-card rank-${slotRank}" style="opacity:0.45;">
        <div class="rank-circle">${slotRank}</div>
        <div class="podium-name">Awaiting Entry</div>
        <div class="podium-score">— <span>/ ${test.maxScore}</span></div>
        <div class="podium-meta">No submission yet</div>
      </div>`;
  }
  return `
    <div class="podium-card rank-${slotRank}">
      <div class="rank-circle">${student.rank}</div>
      <div class="podium-name">${escapeHtml(student.studentName)}</div>
      <div class="podium-score">${student.score} <span>/ ${student.maxScore}</span></div>
      <div class="podium-meta"><strong>${student.correct}</strong> correct · <strong>${student.wrong}</strong> wrong · ${student.attempted} attempted</div>
      <div class="podium-acc">${student.accuracy}% accuracy</div>
      ${slotRank === 1 ? '<span class="topper-pill">BATCH TOPPER</span>' : ''}
    </div>`;
}

function renderClassResult(data) {
  const { test, summary, honoursBoard, topicWise, byDifficulty, scoreDistribution, toughestFive, mostSolved, allStudents } =
    data;
  const container = $('#classResultContainer');
  const insight = computeInsightBanner(summary, test);

  const r1 = honoursBoard[0] || null;
  const r2 = honoursBoard[1] || null;
  const r3 = honoursBoard[2] || null;
  const runners = honoursBoard.slice(3, 5);

  const maxDist = Math.max(...scoreDistribution.map((b) => b.count), 1);

  container.innerHTML = `
    <div class="cr-sheet">
      <div class="cr-banner">
        <div class="cr-banner-top">
          <div class="cr-institute">${escapeHtml(test.instituteHeader)}</div>
          <div class="cr-badge">CLASS RESULT</div>
        </div>
        <div class="cr-date">RESULT · ${formatDateUpper(test.createdAt)}</div>
        <h1 class="cr-title">${escapeHtml(test.title)}</h1>
        <div class="cr-subtitle">
          ${escapeHtml(test.subtitle)} &nbsp;|&nbsp; ${summary.totalStudents} student${summary.totalStudents === 1 ? '' : 's'} · ${test.questionCount} Q · +${test.positiveMarks} / −${test.negativeMarks}
          ${summary.inProgressCount > 0 ? ` · <span style="color:var(--gold-bright)">${summary.inProgressCount} currently writing</span>` : ''}
        </div>
      </div>

      <div class="cr-body">
        ${
          summary.totalStudents === 0
            ? `<div class="cr-panel" style="text-align:center;padding:34px 20px;margin-bottom:20px;">
                 <h3 style="font-family:var(--font-serif);color:var(--navy);margin:0 0 8px;">Waiting for Student Submissions</h3>
                 <p class="section-sub" style="margin-bottom:14px;">Share this test link with your students. As soon as a student submits, the Honours Board, Batch Analytics, and All Students table populate automatically.</p>
                 <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
                   <a class="btn btn-navy btn-sm" href="${escapeHtml(getStudentShareUrl(test.code))}" target="_blank" rel="noopener">Open Student Test Link</a>
                 </div>
               </div>`
            : ''
        }

        <div class="cr-kicker">HONOURS BOARD</div>
        <div class="honours-podium">
          ${renderPodiumCard(r2, 2, test)}
          ${renderPodiumCard(r1, 1, test)}
          ${renderPodiumCard(r3, 3, test)}
        </div>

        ${
          runners.length > 0
            ? `<div class="honours-runners">
                ${runners
                  .map(
                    (s) => `
                  <div class="runner-card">
                    <div class="runner-left">
                      <span class="runner-rank">${s.rank}</span>
                      <div>
                        <div class="runner-name">${escapeHtml(s.studentName)}</div>
                        <div class="runner-sub">${s.correct} correct · ${s.wrong} wrong · ${s.accuracy}% accuracy</div>
                      </div>
                    </div>
                    <div class="runner-score">${s.score}<span> / ${s.maxScore}</span></div>
                  </div>`
                  )
                  .join('')}
               </div>`
            : '<div style="margin-bottom:18px;"></div>'
        }

        <div class="cr-kicker">BATCH ANALYTICS</div>
        <div class="kpi-strip">
          <div class="kpi-box">
            <div class="kpi-val">${summary.classAverage}<span>/${test.maxScore}</span></div>
            <div class="kpi-lbl">CLASS AVERAGE</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-val">${summary.median}</div>
            <div class="kpi-lbl">MEDIAN</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-val">${summary.highest}</div>
            <div class="kpi-lbl">HIGHEST</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-val">${summary.avgAttempted}<span>/${test.questionCount}</span></div>
            <div class="kpi-lbl">AVG ATTEMPTED</div>
          </div>
          <div class="kpi-box">
            <div class="kpi-val">${summary.avgAccuracy}%</div>
            <div class="kpi-lbl">AVG ACCURACY</div>
          </div>
        </div>

        <div class="insight-banner">
          <div class="insight-ratio">${insight.ratio}</div>
          <div class="insight-text">${insight.text}</div>
        </div>

        <div class="cr-grid-2">
          <div class="cr-panel">
            <h3 class="cr-panel-title">Topic-wise</h3>
            <p class="cr-panel-sub">Bar = share of available marks captured · accuracy on attempted</p>
            ${topicWise
              .map(
                (t) => `
              <div class="bar-row">
                <div class="bar-row-head">
                  <span>${escapeHtml(t.topic)}</span>
                  <span><strong>${t.sharePct}%</strong> · ${t.accuracyPct}% acc.</span>
                </div>
                <div class="bar-track"><div class="bar-fill-navy" style="width:${t.sharePct}%"></div></div>
              </div>`
              )
              .join('')}
          </div>

          <div class="cr-panel">
            <h3 class="cr-panel-title">By difficulty</h3>
            <p class="cr-panel-sub">■ Accuracy &nbsp; <span style="color:var(--gold)">■</span> Questions attempted</p>
            ${byDifficulty
              .map(
                (d) => `
              <div class="bar-row">
                <div class="bar-row-head">
                  <span>${escapeHtml(d.difficulty)}</span>
                  <span><strong>${d.accuracyPct}%</strong> · ${d.attemptedPct}%</span>
                </div>
                <div class="bar-track"><div class="bar-fill-navy" style="width:${d.accuracyPct}%"></div></div>
                <div class="bar-track"><div class="bar-fill-gold" style="width:${d.attemptedPct}%"></div></div>
              </div>`
              )
              .join('')}
          </div>

          <div class="cr-panel">
            <h3 class="cr-panel-title">Score distribution</h3>
            <p class="cr-panel-sub">Students by net score (out of ${test.maxScore})</p>
            <div class="dist-chart">
              ${scoreDistribution
                .map((b) => {
                  const pctH = summary.totalStudents > 0 ? Math.max(6, Math.round((b.count / maxDist) * 76)) : 4;
                  return `
                    <div class="dist-col">
                      <div class="dist-count">${b.count}</div>
                      <div class="dist-bar ${b.highlight ? 'peak' : ''}" style="height:${pctH}px;"></div>
                      <div class="dist-lbl">${escapeHtml(b.label)}</div>
                    </div>`;
                })
                .join('')}
            </div>
          </div>

          <div class="cr-panel">
            <h3 class="cr-panel-title">Toughest five</h3>
            <p class="cr-panel-sub">% of batch that got it right</p>
            ${toughestFive
              .map(
                (q) => `
              <div class="tough-row">
                <span class="tough-q">Q${q.number}</span>
                <div class="tough-topic">
                  ${escapeHtml(q.word || q.topic)}
                  <small>${escapeHtml(q.topic)}</small>
                </div>
                <span class="tough-pct">${q.pctRight}%</span>
              </div>`
              )
              .join('')}
          </div>
        </div>

        <div class="most-solved-card">
          <div style="min-width:170px;">
            <h3 class="cr-panel-title">Most solved</h3>
            <p class="cr-panel-sub" style="margin:0;">${summary.mostSolvedThreshold}%+ of the batch got these right</p>
          </div>
          <div class="most-solved-items">
            ${mostSolved
              .map(
                (q) => `
              <div class="ms-item">
                <div class="ms-q">Q${q.number}</div>
                <div class="ms-sub">${escapeHtml(q.word || q.topic)} (${q.pctRight}%)</div>
              </div>`
              )
              .join('')}
          </div>
        </div>

        <div class="cr-footer">
          <div>
            <div>Your full report — every question, your time and your mistakes — is on your result page.</div>
            <div class="cr-footer-gold">One test is one data point; the trend across tests is what counts.</div>
          </div>
          <div class="cr-ims-badge">IMS</div>
        </div>

        <h2 style="font-family:var(--font-serif);color:var(--navy);margin:0 0 10px;font-size:20px;">
          All students · ${escapeHtml(test.title)}
        </h2>
        <div class="students-table-wrap">
          <table class="students-table">
            <thead>
              <tr>
                <th class="num">Rank</th>
                <th>Name</th>
                <th class="num">Score / ${test.maxScore}</th>
                <th class="num">Accuracy</th>
                <th class="num">Correct</th>
                <th class="num">Wrong</th>
                <th class="num">Skipped</th>
                <th class="num no-print">Batch</th>
                <th class="num no-print">Warnings</th>
                <th class="num no-print">Report</th>
              </tr>
            </thead>
            <tbody>
              ${
                allStudents.length === 0
                  ? `<tr><td colspan="10" style="text-align:center;padding:24px;color:var(--muted);">No students have submitted yet.</td></tr>`
                  : allStudents
                      .map(
                        (s) => `
                    <tr class="${s.rank <= 5 ? 'top5' : ''}">
                      <td class="num"><strong>${s.rank}</strong></td>
                      <td>
                        <strong>${escapeHtml(s.studentName)}</strong>
                        <div class="no-print" style="font-size:11px;color:var(--muted);">${escapeHtml(s.whatsapp)} · ${escapeHtml(s.email)}</div>
                      </td>
                      <td class="num"><strong>${s.score}</strong></td>
                      <td class="num">${s.accuracy}%</td>
                      <td class="num">${s.correct}</td>
                      <td class="num">${s.wrong}</td>
                      <td class="num">${s.skipped}</td>
                      <td class="num no-print">${escapeHtml(s.batch)}</td>
                      <td class="num no-print">
                        ${
                          s.tabSwitches > 0
                            ? `<span class="pill pill-closed">${s.tabSwitches}${s.autoSubmitted ? ' (Auto)' : ''}</span>`
                            : '<span style="color:var(--muted);">0</span>'
                        }
                      </td>
                      <td class="num no-print" style="white-space:nowrap;">
                        <button class="btn btn-outline btn-sm" data-view-sub="${s.id}">View</button>
                        <a class="btn btn-outline btn-sm" href="/api/results/${test.resultId}/submissions/${s.id}/pdf" title="Download Student Result PDF">PDF</a>
                        <button class="btn btn-gold btn-sm" data-send-wa="${s.id}" title="Send Result PDF to ${escapeHtml(s.whatsapp)}">Send PDF</button>
                        <button class="btn btn-danger btn-sm" data-del-sub="${s.id}" title="Delete submission to allow retake">Reset</button>
                      </td>
                    </tr>`
                      )
                      .join('')
              }
            </tbody>
          </table>
        </div>
        <p style="font-size:12px;color:var(--muted);margin-top:8px;">
          Accuracy = correct ÷ attempted. Equal scores share a rank.
        </p>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-view-sub]').forEach((btn) => {
    btn.addEventListener('click', () => openStudentReport(test.resultId, btn.dataset.viewSub));
  });

  container.querySelectorAll('[data-send-wa]').forEach((btn) => {
    btn.addEventListener('click', () => sendStudentPdfToMobile(test.resultId, btn.dataset.sendWa, btn));
  });

  container.querySelectorAll('[data-del-sub]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this student submission so they can retake the test?')) return;
      await api(`/api/results/${test.resultId}/submissions/${btn.dataset.delSub}`, {
        method: 'DELETE',
      });
      await loadClassResult();
      await loadTests();
    });
  });
}

async function sendStudentPdfToMobile(resultId, submissionId, btnEl) {
  const prevText = btnEl ? btnEl.textContent : '';
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = 'Preparing...';
  }
  try {
    const res = await api(`/api/results/${resultId}/submissions/${submissionId}/send-whatsapp`, {
      method: 'POST',
    });
    if (res.sentViaApi) {
      alert(`Result PDF sent directly to ${res.whatsapp} via WhatsApp.`);
    } else {
      // Download the PDF and open WhatsApp chat to the student's registered mobile number
      const a = document.createElement('a');
      a.href = res.pdfUrl;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.open(res.whatsappUrl, '_blank', 'noopener');
    }
  } catch (err) {
    alert(err.message);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = prevText;
    }
  }
}

async function openStudentReport(resultId, submissionId) {
  const rep = await api(`/api/results/${resultId}/submissions/${submissionId}`);
  $('#srModalTitle').textContent = `${rep.studentName} — Report Card`;
  $('#srModalBody').innerHTML = `
    <div style="display:flex;justify-content:flex-end;gap:8px;margin-bottom:12px;flex-wrap:wrap;">
      <a class="btn btn-outline btn-sm" href="/api/results/${resultId}/submissions/${submissionId}/pdf">Download Result PDF</a>
      <button class="btn btn-gold btn-sm" id="btnModalSendWa">Send PDF to ${escapeHtml(rep.whatsapp)}</button>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:16px;">
      <div class="kpi-box"><div class="kpi-val">${rep.score}<span>/${rep.maxScore}</span></div><div class="kpi-lbl">SCORE</div></div>
      <div class="kpi-box"><div class="kpi-val">#${rep.rank || '—'}</div><div class="kpi-lbl">RANK</div></div>
      <div class="kpi-box"><div class="kpi-val">${rep.accuracy}%</div><div class="kpi-lbl">ACCURACY</div></div>
      <div class="kpi-box"><div class="kpi-val">${rep.correct} / ${rep.wrong} / ${rep.skipped}</div><div class="kpi-lbl">C / W / S</div></div>
    </div>
    <div class="alert alert-info" style="display:flex;flex-wrap:wrap;gap:14px;">
      <span><strong>Email:</strong> ${escapeHtml(rep.email)}</span>
      <span><strong>WhatsApp:</strong> ${escapeHtml(rep.whatsapp)}</span>
      <span><strong>Batch:</strong> ${escapeHtml(rep.batch)}</span>
      ${rep.parentEmail ? `<span><strong>Parent:</strong> ${escapeHtml(rep.parentEmail)}</span>` : ''}
      <span><strong>Tab Switches:</strong> ${rep.tabSwitches}${rep.autoSubmitted ? ' (Auto-submitted)' : ''}</span>
    </div>
    <div class="students-table-wrap">
      <table class="students-table">
        <thead>
          <tr>
            <th class="num">#</th>
            <th>Word / Question</th>
            <th class="num">Selected</th>
            <th class="num">Correct</th>
            <th class="num">Marks</th>
          </tr>
        </thead>
        <tbody>
          ${rep.breakdown
            .map((b) => {
              const badge =
                b.status === 'correct'
                  ? `<span class="pill pill-active">+${b.marks}</span>`
                  : b.status === 'wrong'
                  ? `<span class="pill pill-closed">${b.marks}</span>`
                  : `<span class="pill" style="background:#eee;color:#555;">0</span>`;
              return `
                <tr>
                  <td class="num">${b.number}</td>
                  <td>
                    <strong>${escapeHtml(b.word || '')}</strong>
                    <div style="font-size:12px;color:var(--muted);">${escapeHtml(b.options[b.correct] || '')}</div>
                  </td>
                  <td class="num">${b.selected ? `${b.selected}. ${escapeHtml(b.options[b.selected] || '')}` : '—'}</td>
                  <td class="num"><strong>${b.correct}</strong></td>
                  <td class="num">${badge}</td>
                </tr>`;
            })
            .join('')}
        </tbody>
      </table>
    </div>
  `;
  $('#studentReportModal').classList.remove('hidden');
  $('#btnModalSendWa').addEventListener('click', (e) => sendStudentPdfToMobile(resultId, submissionId, e.target));
}

function parseAnswerKeyClient(rawText) {
  const raw = String(rawText || '').trim();
  const map = {};
  if (!raw) return map;
  if (raw.startsWith('[') || raw.startsWith('{')) {
    try {
      const obj = JSON.parse(raw);
      if (Array.isArray(obj)) {
        obj.forEach((v, i) => {
          const a = String(typeof v === 'object' ? v.correct || v.answer : v).trim().toUpperCase();
          if (['A', 'B', 'C', 'D'].includes(a)) map[String(i + 1)] = a;
        });
        return map;
      }
      if (obj && typeof obj === 'object') {
        Object.entries(obj).forEach(([k, v]) => {
          const a = String(v).trim().toUpperCase();
          if (['A', 'B', 'C', 'D'].includes(a)) map[String(k).trim()] = a;
        });
        return map;
      }
    } catch {
      // fall through
    }
  }
  const numbered = [...raw.matchAll(/(?:Q\.?\s*)?(\d{1,3})\s*[\.\-\:\)\s]\s*\(?([A-Da-d])\)?\b/g)];
  if (numbered.length > 0) {
    for (const m of numbered) map[String(Number(m[1]))] = m[2].toUpperCase();
    return map;
  }
  const tokens = raw.match(/\b([A-Da-d])\b/g) || [];
  tokens.forEach((l, i) => {
    map[String(i + 1)] = l.toUpperCase();
  });
  return map;
}

function updateAnswerKeyStatus() {
  const map = parseAnswerKeyClient($('#answerKeyInput').value);
  const qs = state.uploadedFile?.questions || [];
  const targetCount = Math.min(qs.length || 0, Number($('#createQuestionCount').value) || qs.length || 0);
  const statusEl = $('#answerKeyStatus');
  const keyCount = Object.keys(map).length;
  if (keyCount === 0) {
    statusEl.textContent = 'No answer key entered yet';
    statusEl.style.color = 'var(--muted)';
    return map;
  }
  if (qs.length === 0) {
    statusEl.textContent = `${keyCount} answers detected (upload Question file to verify)`;
    statusEl.style.color = 'var(--navy)';
    return map;
  }
  let matched = 0;
  for (let i = 0; i < targetCount; i++) {
    const qNum = String(qs[i].number || i + 1);
    const seq = String(i + 1);
    if (map[qNum] || map[seq]) matched++;
  }
  statusEl.textContent = `Answer Key mapped: ${matched} / ${targetCount} questions`;
  statusEl.style.color = matched === targetCount ? 'var(--green)' : 'var(--red)';
  return map;
}

function resetFilePickerState() {
  state.uploadedFile = null;
  $('#questionFileInput').value = '';
  $('#answerKeyInput').value = '';
  $('#answerKeyFileInput').value = '';
  $('#fileSourceStatus').textContent = 'No file selected';
  $('#fileSourceStatus').style.color = 'var(--muted)';
  $('#answerKeyStatus').textContent = 'No answer key entered yet';
  $('#answerKeyStatus').style.color = 'var(--muted)';
  const qInput = $('#createQuestionCount');
  qInput.removeAttribute('max');
  qInput.value = '';
}

function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function exportCsv() {
  if (!state.currentResult) return;
  const { test, allStudents } = state.currentResult;
  const header = ['Rank', 'Name', 'Email', 'WhatsApp', 'ParentEmail', 'Batch', 'Score', 'MaxScore', 'Accuracy%', 'Correct', 'Wrong', 'Skipped', 'TabSwitches', 'SubmittedAt'];
  const rows = allStudents.map((s) => [
    s.rank,
    s.studentName,
    s.email,
    s.whatsapp,
    s.parentEmail,
    s.batch,
    s.score,
    s.maxScore,
    s.accuracy,
    s.correct,
    s.wrong,
    s.skipped,
    s.tabSwitches,
    s.submittedAt,
  ]);
  const csv = [header, ...rows]
    .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
    .join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${test.code}_Class_Result.csv`;
  a.click();
}

// Event Wiring
$$('.nav-tab[data-view]').forEach((btn) => btn.addEventListener('click', () => switchView(btn.dataset.view)));

$('#btnRefreshTests').addEventListener('click', loadTests);
$('#btnRefreshResults').addEventListener('click', loadClassResult);
$('#resultTestSelect').addEventListener('change', (e) => {
  state.selectedResultId = Number(e.target.value) || null;
  loadClassResult();
});

$('#btnCopyShareFromResult').addEventListener('click', async () => {
  const code = state.currentResult?.test?.code;
  if (!code || state.currentResult?.test?.isTestDeleted) return;
  await navigator.clipboard.writeText(getStudentShareUrl(code)).catch(() => {});
  const btn = $('#btnCopyShareFromResult');
  btn.textContent = 'Copied!';
  setTimeout(() => (btn.textContent = 'Copy Student Link'), 1400);
});

$('#btnExportCsv').addEventListener('click', exportCsv);
$('#btnPrintResult').addEventListener('click', () => window.print());
$('#btnDeleteResult').addEventListener('click', async () => {
  if (!state.selectedResultId || !state.currentResult) return;
  const title = state.currentResult.test?.title || 'this test';
  if (!confirm(`Permanently delete the class result and all student submissions for "${title}"?\nThe test itself will not be deleted.`)) return;
  await api(`/api/results/${state.selectedResultId}`, { method: 'DELETE' });
  state.selectedResultId = null;
  await loadTests();
  await loadClassResult();
});

$('#btnOpenCreate').addEventListener('click', () => {
  resetFilePickerState();
  $('#createTestError').classList.add('hidden');
  $('#createTestModal').classList.remove('hidden');
});
$('#btnCloseCreate').addEventListener('click', () => $('#createTestModal').classList.add('hidden'));
$('#btnCancelCreate').addEventListener('click', () => $('#createTestModal').classList.add('hidden'));

$('#questionFileInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) {
    resetFilePickerState();
    return;
  }
  $('#createTestError').classList.add('hidden');
  $('#fileSourceStatus').textContent = `Parsing ${file.name}...`;
  $('#fileSourceStatus').style.color = 'var(--navy)';
  try {
    const fileBase64 = await readFileAsBase64(file);
    const preview = await api('/api/data-files/preview', {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, fileBase64 }),
    });
    state.uploadedFile = {
      fileName: file.name,
      questionCount: preview.questionCount,
      questions: preview.questions || [],
    };
    $('#fileSourceStatus').textContent = `Uploaded file: ${file.name} (${preview.questionCount} questions detected)`;
    $('#fileSourceStatus').style.color = 'var(--green)';
    const qInput = $('#createQuestionCount');
    qInput.max = preview.questionCount;
    qInput.value = preview.questionCount;
    updateAnswerKeyStatus();
  } catch (err) {
    state.uploadedFile = null;
    e.target.value = '';
    $('#fileSourceStatus').textContent = 'File could not be parsed';
    $('#fileSourceStatus').style.color = 'var(--red)';
    $('#createTestError').textContent = err.message;
    $('#createTestError').classList.remove('hidden');
  }
});

$('#answerKeyInput').addEventListener('input', updateAnswerKeyStatus);
$('#createQuestionCount').addEventListener('input', updateAnswerKeyStatus);

$('#answerKeyFileInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  $('#createTestError').classList.add('hidden');
  try {
    const fileBase64 = await readFileAsBase64(file);
    const res = await api('/api/data-files/answer-key-preview', {
      method: 'POST',
      body: JSON.stringify({ fileName: file.name, fileBase64 }),
    });
    const formatted = Object.entries(res.answers || {})
      .sort((a, b) => Number(a[0]) - Number(b[0]))
      .map(([k, v]) => `${k}-${v}`)
      .join(', ');
    $('#answerKeyInput').value = formatted || res.rawText || '';
    updateAnswerKeyStatus();
  } catch (err) {
    $('#createTestError').textContent = err.message;
    $('#createTestError').classList.remove('hidden');
  } finally {
    e.target.value = '';
  }
});

$('#createTestForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const answerKey = parseAnswerKeyClient($('#answerKeyInput').value);
  const payload = {
    title: fd.get('title'),
    subtitle: fd.get('subtitle'),
    questionCount: Number(fd.get('questionCount')),
    selectionMode: fd.get('selectionMode'),
    durationMinutes: Number(fd.get('durationMinutes')),
    positiveMarks: Number(fd.get('positiveMarks')),
    negativeMarks: Number(fd.get('negativeMarks')),
    batch: fd.get('batch'),
    accessCode: fd.get('accessCode'),
    instituteHeader: fd.get('instituteHeader'),
    proctoringEnabled: $('#proctoringToggle').checked,
    answerKey,
  };
  if (!state.uploadedFile || !state.uploadedFile.questions?.length) {
    $('#createTestError').textContent = 'Please upload a question file first.';
    $('#createTestError').classList.remove('hidden');
    return;
  }
  if (Object.keys(answerKey).length === 0) {
    $('#createTestError').textContent = 'Please enter or upload the Answer Key.';
    $('#createTestError').classList.remove('hidden');
    return;
  }
  payload.fileName = state.uploadedFile.fileName;
  payload.questions = state.uploadedFile.questions;
  try {
    const created = await api('/api/tests', { method: 'POST', body: JSON.stringify(payload) });
    $('#createTestModal').classList.add('hidden');
    resetFilePickerState();
    state.selectedTestCode = created.code;
    state.selectedResultId = created.resultId || null;
    await loadTests();
    switchView('tests');
  } catch (err) {
    $('#createTestError').textContent = err.message;
    $('#createTestError').classList.remove('hidden');
  }
});

$('#btnCloseStudentModal').addEventListener('click', () => $('#studentReportModal').classList.add('hidden'));

async function loadMentorsList() {
  const data = await api('/api/mentors');
  const tbody = $('#mentorsTbody');
  tbody.innerHTML = (data.mentors || [])
    .map(
      (m) => `
      <tr>
        <td><strong>${escapeHtml(m.username)}</strong></td>
        <td>${escapeHtml(m.displayName || m.username)}</td>
        <td class="num"><span class="pill ${m.role === 'admin' ? 'pill-gold' : 'pill-active'}">${escapeHtml(m.role)}</span></td>
        <td class="num">${m.testCount}</td>
        <td class="num">
          <button class="btn btn-outline btn-sm" data-reset-mentor="${m.id}" data-mentor-user="${escapeHtml(m.username)}">Reset PW</button>
          ${
            state.mentor && m.id !== state.mentor.id
              ? `<button class="btn btn-danger btn-sm" data-del-mentor="${m.id}" data-mentor-user="${escapeHtml(m.username)}">Delete</button>`
              : ''
          }
        </td>
      </tr>`
    )
    .join('');

  tbody.querySelectorAll('[data-reset-mentor]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const pw = prompt(`Enter new password (min 6 chars) for ${btn.dataset.mentorUser}:`);
      if (!pw) return;
      $('#mentorsError').classList.add('hidden');
      $('#mentorsOk').classList.add('hidden');
      try {
        await api(`/api/mentors/${btn.dataset.resetMentor}`, {
          method: 'PATCH',
          body: JSON.stringify({ password: pw }),
        });
        $('#mentorsOk').textContent = `Password updated for ${btn.dataset.mentorUser}.`;
        $('#mentorsOk').classList.remove('hidden');
      } catch (err) {
        $('#mentorsError').textContent = err.message;
        $('#mentorsError').classList.remove('hidden');
      }
    });
  });

  tbody.querySelectorAll('[data-del-mentor]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(`Delete mentor login "${btn.dataset.mentorUser}"?`)) return;
      await api(`/api/mentors/${btn.dataset.delMentor}`, { method: 'DELETE' });
      await loadMentorsList();
    });
  });
}

if (state.mentor) {
  $('#mentorHeaderSub').textContent = `IMS AHMEDABAD · SIGNED IN AS ${state.mentor.username.toUpperCase()} (${state.mentor.role.toUpperCase()})`;
  if (state.mentor.role === 'admin') {
    $('#btnManageMentors').classList.remove('hidden');
  }
}

$('#btnManageMentors').addEventListener('click', async () => {
  $('#mentorsError').classList.add('hidden');
  $('#mentorsOk').classList.add('hidden');
  $('#mentorsModal').classList.remove('hidden');
  await loadMentorsList();
});
$('#btnCloseMentors').addEventListener('click', () => $('#mentorsModal').classList.add('hidden'));

$('#addMentorForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#mentorsError').classList.add('hidden');
  $('#mentorsOk').classList.add('hidden');
  const fd = new FormData(e.target);
  try {
    await api('/api/mentors', {
      method: 'POST',
      body: JSON.stringify({
        username: fd.get('username'),
        displayName: fd.get('displayName'),
        password: fd.get('password'),
        role: fd.get('role'),
      }),
    });
    e.target.reset();
    $('#mentorsOk').textContent = 'Teacher / Mentor account created.';
    $('#mentorsOk').classList.remove('hidden');
    await loadMentorsList();
  } catch (err) {
    $('#mentorsError').textContent = err.message;
    $('#mentorsError').classList.remove('hidden');
  }
});

$('#btnLogout').addEventListener('click', async () => {
  await fetch('/api/mentor/logout', { method: 'POST' });
  window.location.reload();
});

$('#btnChangePassword').addEventListener('click', () => {
  $('#changePwError').classList.add('hidden');
  $('#changePwOk').classList.add('hidden');
  $('#changePwForm').reset();
  $('#changePwModal').classList.remove('hidden');
});
$('#btnCloseChangePw').addEventListener('click', () => $('#changePwModal').classList.add('hidden'));

$('#changePwForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#changePwError').classList.add('hidden');
  $('#changePwOk').classList.add('hidden');
  const fd = new FormData(e.target);
  try {
    await api('/api/mentor/change-password', {
      method: 'POST',
      body: JSON.stringify({
        currentPassword: fd.get('currentPassword'),
        newPassword: fd.get('newPassword'),
      }),
    });
    $('#changePwOk').textContent = 'Mentor password updated successfully.';
    $('#changePwOk').classList.remove('hidden');
    e.target.reset();
  } catch (err) {
    $('#changePwError').textContent = err.message;
    $('#changePwError').classList.remove('hidden');
  }
});

// Initial load + Live auto-refresh every 8 seconds
loadTests();
setInterval(() => {
  if (state.view === 'tests') loadTests().catch(() => {});
  else if (state.view === 'results') loadClassResult().catch(() => {});
}, 8000);
